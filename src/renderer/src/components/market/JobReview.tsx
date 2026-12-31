import { outsideFileWords } from "../../../../shared/deliveryUnread.js";
import { shownWords } from "../../../../shared/strangersWords.js";
import { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { JobView, Money } from "../../../../vendor/agenc-wallet/types.js";
import type { ReviewAction, ReviewAttachment, ReviewQuote, ReviewRecord } from "../../../../vendor/agenc-wallet/reviews.js";
import { receiptAmount } from "../../../../shared/market.js";
import { exactAmount, formatSol } from "../../../../vendor/agenc-wallet/format.js";
import { deliveryFileProblem, MAX_DELIVERY_FILE_BYTES } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { MarketError, marketCall, resting, scheduleMarketRead, whenMarketShown } from "../../market.js";
import { amountKey } from "./quoteChanges.js";
import { onWindowShown } from "../../windowVisibility.js";
import { whenWords, durationWords } from "./plainWords.js";
import { reviewMoneyText, reviewPayerWords, type ReviewPayer } from "./reviewMoney.js";
import { unsentDecision, unsentWords } from "./unsentDecision.js";

const date = (ms: number) => whenWords(ms);
/** USDC is never rounded. Native fees fall back to SOL without a dollar rate. */
export const reviewAmount = (value: Money | null) => value === null ? "Unavailable" : reviewMoneyText(value) ?? formatSol(value.lamports);
const title = { approve: "Buyer’s payment", change: "Change request", reject: "Buyer’s reason", dispute: "Seller’s evidence" };
/** Who put the evidence of each step on their own server. */
const owner = { approve: "buyer", change: "buyer", reject: "buyer", dispute: "worker" } as const;

/** A buyer's job cancelled before delivery has no review either. */
export const NO_REVIEW_YET: ReadonlySet<JobView["status"] | "cancelled"> = new Set(["needs_approval", "declined", "starting", "waiting", "cancelled"]);
/** A read that came back partial is tried again this many times, quietly, before the job says so. */
export const QUIET_REVIEW_RETRIES = 3;
export const QUIET_REVIEW_RETRY_MS = 10_000;
// Allow the 10, 20 and 40 second retries, plus one slow terms read. Failures never extend it.
const PAYMENT_GRACE_MS = 120_000;
/** Either the proxy or its policy has reported that today's reads are spent. */
export const ReviewLimit = createContext(false);

// Keep one budget across row remounts. A long list can have more than 500
// open deliveries. Only inactive budgets may be evicted.
const activeRounds = new Map<string, { users: number; tries: number }>();
const inactiveRounds = new Map<string, number>();

function rememberRound(key: string, tries: number): void {
  inactiveRounds.delete(key);
  if (tries > 0) inactiveRounds.set(key, tries);
  if (inactiveRounds.size > 500) inactiveRounds.delete(inactiveRounds.keys().next().value!);
}

function retainRound(key: string): () => void {
  const round = activeRounds.get(key) ?? { users: 0, tries: inactiveRounds.get(key) ?? 0 };
  inactiveRounds.delete(key);
  round.users++;
  activeRounds.set(key, round);
  return () => {
    if (--round.users > 0) return;
    activeRounds.delete(key);
    rememberRound(key, round.tries);
  };
}

export function quietTriesUsed(retryKey: string): number {
  return activeRounds.get(retryKey)?.tries ?? inactiveRounds.get(retryKey) ?? 0;
}

export function noteQuietTry(retryKey: string): void {
  const tries = Math.min(QUIET_REVIEW_RETRIES, quietTriesUsed(retryKey) + 1);
  const round = activeRounds.get(retryKey);
  if (round) round.tries = tries;
  else rememberRound(retryKey, tries);
}

/** Test hook. */
export function forgetQuietTries(): void { activeRounds.clear(); inactiveRounds.clear(); }

// History can disprove a displayed price. Ignore a missing read, a new ID alone and dollar estimates.
function paymentFacts(q: ReviewQuote): string {
  return JSON.stringify([q.deliveryHash, q.submissionCount, q.claim, q.claimGeneration, q.reviewEndsAt,
    q.reviewWindowSeconds, q.payer, q.treasury, q.dailyLimitCents, amountKey(q.fee), amountKey(q.maximumPriorityFee)]);
}

/**
 * The record a job shows: the terms read's costs with the history read's entries. The terms read waits for the
 * costs (REVIEW_TERMS_MS); the history read bounds them short and can come back without them. So everything that
 * is checked against the costs comes from the terms read too: its quote, a chat's draft (kept only while its quote
 * is the one shown) and the resubmission deadline. A history read without costs once hid the chat's draft
 * (0.1.29 E2E).
 */
export function recordWithHistory(terms: ReviewRecord, page: ReviewRecord, entries: ReviewRecord["entries"], missing: boolean): ReviewRecord {
  // A later check of this same quote can prove a file is missing. A short read can never grant payment.
  const quote = terms.quote && page.quote?.id === terms.quote.id && page.quote.canPay === false && page.quote.missingRequiredFiles?.length
    ? { ...terms.quote, canPay: false, missingRequiredFiles: page.quote.missingRequiredFiles } : terms.quote;
  return { ...terms, ...page, quote, termsAvailable: terms.termsAvailable, draft: terms.draft,
    resubmitBy: terms.resubmitBy, entries: [...entries], historyAvailable: page.historyAvailable && !missing };
}

/** True when the record came back whole. */
export const reviewRecordWhole = (record: ReviewRecord | null | undefined) =>
  !!record && record.termsAvailable && record.historyAvailable && record.quote?.canPay !== null;

export function useReviewRecord(job: JobView, open: boolean) {
  const limited = useContext(ReviewLimit);
  // Market calls a refund without a delivery "cancelled". A returned delivery still has a history.
  // So has one that cannot be fetched now, and a shortened row does not say whether there was one.
  const status = job.status === "refunded" && job.result == null && !job.deliveryUnread && !job.previewTruncated ? "cancelled" : job.status;
  const skipReview = job.role === "buying" && (NO_REVIEW_YET.has(status) || !!job.terms?.contest);
  const payment = job.role === "buying" && job.status === "delivered" && job.canApprove;
  const retryKey = JSON.stringify([job.id, job.task, job.status, job.result?.hash]);
  useEffect(() => open ? retainRound(retryKey) : undefined, [open, retryKey]);
  // A new decision or deadline invalidates the displayed terms, even for an identical resubmission.
  // It does not refill the delivery's budget or interrupt a read already in flight.
  const facts = JSON.stringify([job.role, job.kind, job.agentId, job.approvalInMarket, job.provider, job.parties, amountKey(job.price), amountKey(job.ratingCost),
    job.result, job.acceptance, job.terms, job.deliveryUnread, job.deliveryRead?.state, job.missingFiles,
    job.finalMissingFile, job.previewTruncated, job.fileChangeAt, job.reviewEndsAt, job.autoApproveAt,
    job.autoRefundAt, job.marketplaceDeadline, job.canApprove, job.canAskChanges, job.canRefund, job.canDispute]);
  // Returning to earlier facts must not restore a quote invalidated in between.
  const key = useMemo(() => ({ facts, payment }), [retryKey, facts, payment]);
  // A payment retry must not inherit "not sent" from a read started before the press.
  const [paymentAttempt, setPaymentAttempt] = useState(0);
  // A parked read must take the row that is visible when it actually starts.
  const latest = useRef({ retryKey, key, updatedAt: job.updatedAt, paymentAttempt });
  useLayoutEffect(() => {
    latest.current = { retryKey, key, updatedAt: job.updatedAt, paymentAttempt };
  }, [retryKey, key, job.updatedAt, paymentAttempt]);
  const [loaded, setLoaded] = useState<(typeof latest.current & {
    record: ReviewRecord | null; settled: boolean; graceUntil?: number; changed?: ReviewQuote;
  }) | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [manualFor, setManualFor] = useState<string | null>(null);
  const [termsReading, setTermsReading] = useState<string | null>(null);
  const parked = useRef<(() => void) | null>(null);
  const current = loaded?.retryKey === retryKey ? loaded : null;
  const stale = current !== null && (current.key !== key || current.updatedAt !== job.updatedAt);
  const quote = current?.key === key ? current.record?.quote : null;
  const validUntil = payment && quote?.canPay ? Math.min(quote.reviewEndsAt ?? Infinity,
    job.autoApproveAt ?? Infinity, job.reviewEndsAt ?? Infinity, current?.graceUntil ?? Infinity) : Infinity;
  const expired = !(validUntil > Date.now());
  // A quiet row must lose the quote at the deadline, even between ticks of the row clock.
  const [, tick] = useState(0);
  useEffect(() => {
    if (!open || expired || !Number.isFinite(validUntil)) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(timer);
      const left = validUntil - Date.now();
      if (left > 0) timer = setTimeout(check, Math.min(left, 2 ** 31 - 1));
      else tick(n => n + 1);
    };
    check();
    const off = onWindowShown(check);
    return () => { clearTimeout(timer); off(); };
  }, [open, validUntil, expired]);
  const tries = quietTriesUsed(retryKey);
  const paused = limited || tries >= QUIET_REVIEW_RETRIES;
  // Refresh a complete quote when the job changes. While a read is pending or partial,
  // timestamp churn must not start more reads outside the retry budget.
  const updatedAt = useRef(job.updatedAt);
  useEffect(() => {
    if (updatedAt.current === job.updatedAt) return;
    updatedAt.current = job.updatedAt;
    if (open && !limited && current?.key === key && current.settled && !current.graceUntil && reviewRecordWhole(current.record)) {
      setAttempt(n => n + 1);
    }
  }, [open, limited, job.updatedAt, current, key]);
  useEffect(() => {
    if (!open || limited || !current?.settled) return;
    // History may finish after the row changed. Coalesce all such changes into one paced read.
    // A partial reply still uses the original retry schedule, even if the row keeps changing.
    const partial = !!current.graceUntil || !reviewRecordWhole(current.record);
    if (partial ? paused : !stale) return;
    const costChanged = payment && current.key !== key;
    let started = false;
    const resume = () => {
      if (started || (!costChanged && resting())) return;
      started = true;
      if (partial) noteQuietTry(retryKey);
      setAttempt(n => n + 1);
    };
    const delay = QUIET_REVIEW_RETRY_MS * 2 ** (partial ? tries : 0);
    const timer = costChanged ? setTimeout(resume, delay) : undefined;
    const cancel = timer === undefined ? scheduleMarketRead(delay, resume) : () => clearTimeout(timer);
    // A changed row should not spend the rest of the pause on screen. Keep
    // ordinary partial-history retries on their original backoff.
    const off = stale && (!partial || current.key !== key) ? onWindowShown(resume) : undefined;
    return () => { cancel(); off?.(); };
  }, [open, limited, paused, current, stale, tries, retryKey, key, payment]);
  useEffect(() => {
    // The wallet has no such record for the buyer of a contest: its entries are judged on their own cards.
    if (!open || !job.task || skipReview) return;
    let current = true;
    let snapshot = latest.current;
    let receivedTerms = false;
    let cancelPage: (() => void) | undefined;
    const reading = `${retryKey}#${attempt}`;
    setTermsReading(reading);
    setLoaded(prev => prev?.settled ? { ...prev, settled: false } : prev);
    const read = async () => {
      snapshot = latest.current;
      let terms = await marketCall("jobs.reviewRecord", { jobId: job.id, termsOnly: true })
        .finally(() => setTermsReading(now => now === reading ? null : now));
      if (!current) return;
      receivedTerms = true;
      // Apply costs and any later veto immediately. Only replace this delivery's
      // displayed history once all its pages have arrived.
      const publish = (record: ReviewRecord, pending: boolean, changed?: ReviewQuote) => {
        const settled = resting();
        setLoaded(prev => {
          const prior = prev?.retryKey === snapshot.retryKey ? prev.record?.entries : undefined;
          return { ...snapshot, settled, changed, record: pending && prior?.length
            ? { ...record, entries: prior, historyAvailable: false } : record };
        });
      };
      publish(terms, true);
      const entries: ReviewRecord["entries"] = [];
      let before: string | undefined;
      const seen = new Set<string>();
      let missing = false;
      let changed: ReviewQuote | undefined;
      do {
        if (resting()) await new Promise<void>(resolve => { cancelPage = whenMarketShown(resolve); });
        if (!current) return;
        const page = await marketCall("jobs.reviewRecord", { jobId: job.id, ...(before && { before }) });
        if (!current) return;
        entries.unshift(...page.entries.map(entry => ({ ...entry, pageBefore: before })));
        missing ||= page.historyIncomplete === true;
        if (snapshot.key.payment && terms.quote && page.termsAvailable &&
            (!page.quote || paymentFacts(page.quote) !== paymentFacts(terms.quote))) {
          // Keep the new round only to retire opened text. Only a fresh terms read can authorize it.
          changed = page.quote ?? undefined;
          terms = { ...terms, quote: null, draft: null, resubmitBy: null, termsAvailable: !changed };
        } else if (snapshot.key.payment && terms.quote && page.termsAvailable && page.quote?.canPay === false) {
          // The same delivery can fail a later check without a named missing file.
          // A separate rent change can also give that check a different quote ID.
          terms = { ...terms, quote: { ...terms.quote, canPay: false,
            ...(page.quote.paymentBlockedReason && { paymentBlockedReason: page.quote.paymentBlockedReason }) } };
        }
        terms = recordWithHistory(terms, page, entries, missing);
        const next = page.continuation;
        before = next && !seen.has(next) ? next : undefined;
        publish(terms, !!before || (!terms.historyAvailable && !entries.length), changed);
        if (!before) break;
        seen.add(before);
      } while (current);
      if (current) setLoaded(prev => prev && { ...prev, settled: true });
    };
    // A covered window still needs the payment terms. Park only the history pages.
    const start = () => {
      if (parked.current !== start) return;
      parked.current = null;
      void read().catch((error: unknown) => {
        if (!current) return;
        const transient = error instanceof MarketError && error.retryable !== false && (error.code === "BUSY" || error.code === "NETWORK");
        const until = Date.now() + PAYMENT_GRACE_MS;
        setLoaded(prev => {
          if (prev?.key === snapshot.key) {
            // A failed history page cannot undo the terms reply, including an explicit no-quote reply.
            if (receivedTerms || (!snapshot.key.payment && prev.updatedAt === snapshot.updatedAt)) {
              return { ...prev, settled: true };
            }
            if (snapshot.key.payment && transient && prev.record?.termsAvailable && prev.record.quote?.canPay === true) {
              return { ...prev, settled: true, graceUntil: prev.graceUntil ?? until };
            }
          }
          return { ...snapshot, record: null, settled: true };
        });
      });
    };
    parked.current = start;
    const cancel = whenMarketShown(start);
    return () => { current = false; parked.current = null; cancel(); cancelPage?.(); };
  }, [retryKey, job.id, job.task, skipReview, open, attempt]);
  // Approval can become available while this row is already open under cover.
  // Resume only a parked read. Never interrupt a read in flight.
  useEffect(() => {
    if (payment) parked.current?.();
  }, [payment, retryKey, job.task, open, attempt]);
  // A timestamp-only update must not hide a usable quote while its history is partial.
  // The wallet verifies the ID under the job lock before sending.
  const keep = current?.key === key && (reviewRecordWhole(current.record) ||
    (current.record?.termsAvailable && (current.record.quote?.actions?.length || (payment && current.record.quote?.canPay === true))));
  const available = stale && !keep ? (paused && current.settled ? null : undefined) : current?.record;
  const fresh = available && current?.paymentAttempt !== paymentAttempt && unsentDecision(available)?.action === "approve"
    ? { ...available, publication: undefined } : available;
  const record = expired && fresh ? { ...fresh, termsAvailable: false, quote: null, draft: null } : fresh;
  // A new deadline or price retires the quote before the next read starts.
  // Keep only the entries for display, separate from anything actionable.
  const history = record ?? (current?.record?.entries.length ? {
    entries: current.record.entries, historyAvailable: current.record.historyAvailable,
    termsAvailable: false, quote: null, draft: null, resubmitBy: null,
  } : null);
  return {
    record,
    history,
    changed: current?.key === key ? current.changed : undefined,
    validUntil,
    /** A read of the costs and deadlines is under way: the panel says so on its ticker line. */
    reading: open && termsReading !== null,
    paused: paused || expired,
    showGaps: !!current?.settled && (expired || paused || manualFor === retryKey),
    startPayment: () => setPaymentAttempt(n => n + 1),
    retry: () => { setManualFor(retryKey); setAttempt(n => n + 1); },
  };
}

/**
 * `again`: the job still allows the decision the wallet knows was not sent (`unsentDecision`), so its
 * words end with "Try again." (0.1.22 K).
 */
export function ReviewHistory({ jobId, record, retry, showGaps = true, again = false }: { jobId: string; record: ReviewRecord; retry: () => void; showGaps?: boolean; again?: boolean }) {
  const unsent = unsentDecision(record);
  const publication = record.publication;
  const uploading = publication?.confirmed && "evidencePending" in publication && publication.evidencePending === true
    ? publication.signature : undefined;
  const [saved, setSaved] = useState("");
  const [opening, setOpening] = useState(false);
  async function openEvidenceFile(openEvidence: string, signature: string, before?: string) {
    setOpening(true);
    setSaved("");
    try {
      const params = { jobId, openEvidence, ...(before && { before }) };
      const answer = await marketCall("jobs.reviewRecord", params);
      if (answer.entries.some(row => row.signature === signature && row.evidenceVerified)) retry();
      else setSaved("Market could not check this file. Try again.");
    } catch { setSaved("Market could not check this file. Try again."); }
    finally { setOpening(false); }
  }
  async function save(file: ReviewAttachment) {
    try {
      const result = await window.agenc.marketSaveFile(jobId, file.hash);
      setSaved(result.ok ? `Saved to ${result.path}` : result.cancelled ? "" : result.message);
    } catch { setSaved("The file could not be saved."); }
  }
  return <>
    {showGaps && !record.termsAvailable && <p role="status">Current costs and deadlines are unavailable. <button className="market-link" onClick={retry}>Try again</button></p>}
    {showGaps && !record.historyAvailable && <p role="status">Some review history is unavailable. <button className="market-link" onClick={retry}>Try again</button></p>}
    {uploading && <p role="status">The dispute was filed. The evidence upload is pending. Market will retry the upload.</p>}
    {record.publication && !record.publication.confirmed && <section role="status">
      {record.publication.intendedDelivery && <p className="market-delivery-address">Reviewed delivery {record.publication.intendedDelivery.submissionCount} · {record.publication.intendedDelivery.deliveryHash}</p>}
      {unsent !== null
        ? <p>{record.publication.hashes.length > 0 && (record.publication.published?.length ? "Evidence is public. " : "Evidence may already be public. ")}
          {unsentWords(unsent.action, again)}</p>
        : record.publication.hashes.length > 0 && <p>{record.publication.published?.length ? "Evidence is public." : "Evidence may already be public."}
          {!record.publication.signature && " The decision has not been confirmed."}</p>}
      {record.publication.hashes.map(hash => <small className="market-delivery-address" key={hash}>{record.publication?.published?.includes(hash) ? "Published" : "Publication unconfirmed"} · {hash}</small>)}
      {record.publication.signature && <p>Waiting for the network to confirm · {record.publication.signature}</p>}
    </section>}
    {record.entries.map(entry => {
      const { externalEvidence, pageBefore } = entry as { externalEvidence?: string; pageBefore?: string };
      return <section key={entry.hash + entry.signature}>
      <h4>{title[entry.action]}</h4>
      <small>{date(entry.at)}</small>
      {entry.deliveryNotice && <p role="alert">{entry.deliveryNotice}</p>}
      {entry.signature !== uploading && <>
        {entry.action !== "approve" && !externalEvidence && <blockquote className="market-request">{entry.note === null ? "The original note could not be verified." : shownWords(entry.note)}</blockquote>}
        {entry.action !== "approve" && !externalEvidence && entry.note === null && <p><button className="market-link" onClick={retry}>Try again</button></p>}
        {externalEvidence ? <p className="market-warn">{outsideFileWords(owner[entry.action])}{" "}
          <button type="button" className="market-link" disabled={opening}
            onClick={() => void openEvidenceFile(externalEvidence, entry.signature, pageBefore)}>Open from the {owner[entry.action]}’s server</button>
        </p> : entry.evidenceUri && <p>{entry.evidenceVerified ? "Verified evidence." : "Evidence that could not be verified."}</p>}
      </>}
      {entry.attachments.map((file, i) => new URL(file.uri).pathname.endsWith("/" + file.hash) && new URL(file.uri).hash
        ? <button key={file.uri + file.hash} type="button" className="market-button" aria-label={`Save file ${i + 1} from ${title[entry.action]}`} onClick={() => void save(file)}>Save file</button> : null)}
      {/* Fingerprints and addresses wait behind Details (real test 4). */}
      {(entry.intendedDelivery || entry.appliedDelivery || entry.paidDeliveryHash || entry.action !== "approve" || entry.evidenceUri || entry.attachments.length > 0) &&
        <details className="market-details" data-market-review-details="">
          <summary>Details</summary>
          {entry.intendedDelivery && <p className="market-delivery-address">{entry.appliedDelivery && !entry.deliveryNotice ? "Confirmed" : "Reviewed"} delivery {entry.intendedDelivery.submissionCount} · {entry.intendedDelivery.deliveryHash}</p>}
          {entry.deliveryNotice && entry.appliedDelivery && <p className="market-delivery-address">Affected delivery {entry.appliedDelivery.submissionCount} · {entry.appliedDelivery.deliveryHash}</p>}
          {entry.deliveryNotice && !entry.appliedDelivery && entry.paidDeliveryHash && <p className="market-delivery-address">Paid delivery · {entry.paidDeliveryHash}</p>}
          {entry.action !== "approve" && <p className="market-delivery-address">Review fingerprint · {entry.hash}</p>}
          {entry.evidenceUri && entry.signature !== uploading && <p className="market-delivery-address">{entry.evidenceVerified ? "Verified evidence" : "Unverified evidence address"} · {shownWords(entry.evidenceUri)}</p>}
          {entry.attachments.map(file => <div key={file.uri + file.hash} className="market-delivery-link">
            <span className="market-delivery-address">{shownWords(file.uri)}</span>
            <small>{file.hash}</small>
          </div>)}
        </details>}
      <dl className="market-facts">
        <div><dt>Network fee paid</dt><dd>{reviewAmount(entry.fee)}</dd></div>
        {(entry.action === "dispute" || entry.action === "reject") && <div><dt>{entry.action === "dispute" ? "Seller’s deposit, comes back" : "Buyer’s marketplace record"}</dt><dd>{reviewAmount(entry.rent)}</dd></div>}
        {entry.action === "dispute" && <div><dt>Seller’s bond</dt><dd>{reviewAmount(entry.bond)}</dd></div>}
      </dl>
      {entry.deadline !== null && <p>{entry.action === "change" ? "Revised delivery due" : entry.action === "dispute" ? "Ruling deadline" : "Dispute deadline"} · {date(entry.deadline)}</p>}
    </section>; })}
    {record.resubmitBy !== null && !record.entries.some(entry => entry.action === "change" && entry.deadline === record.resubmitBy) && <p>Revised delivery due {date(record.resubmitBy)}</p>}
    <small className={saved ? undefined : "market-sr"} role="status">{saved}</small>
  </>;
}

/** Show even a fee change too small to affect the rounded dollar figure. */
export function ReviewUpdate({ action, quote, job, payers }: {
  action: ReviewAction | null; quote: ReviewQuote; job: JobView; payers: readonly ReviewPayer[];
}) {
  const paidFrom = reviewPayerWords(quote, payers);
  return <>
    {!action && <p>{paidFrom && `${paidFrom} pays the fee. `}{quote.reviewEndsAt && `Review by ${date(quote.reviewEndsAt)}.`}</p>}
    <details className="market-details">
      <summary>Updated terms</summary>
      {quote.payer && <p>Paid from <code>{quote.payer}</code></p>}
      {quote.treasury && <p>Treasury <code>{quote.treasury}</code></p>}
      <p>Put aside already: {exactAmount(job.price)}. Network fee: {exactAmount(quote.fee)}.</p>
      {action === "dispute" && <p>Bond {exactAmount(quote.bond)}. Deposit {exactAmount(quote.disputeRent)}.</p>}
      {action === "reject" && <p>Your marketplace record, once: {exactAmount(quote.rejectionRent)}.</p>}
      {quote.reviewWindowSeconds > 0 && <p>Review period {durationWords(quote.reviewWindowSeconds)}.</p>}
    </details>
  </>;
}

export function ReviewTerms({ action, quote, job, payers = [] }: { action: ReviewAction; quote: ReviewQuote; job: JobView; payers?: readonly ReviewPayer[] }) {
  // The balance that pays is named on every form that takes money (rt16-b bug 1).
  const paidFrom = reviewPayerWords(quote, payers);
  // Each sum says whose it is and when: a buyer read the seller's bond of $1.00 as part of their own $0.14.
  const other = job.kind === "request" ? "The worker's" : "The provider's";
  const rows = [
    [job.kind === "request" ? "Reward put aside" : "Price put aside", reviewAmount(job.price)],
    ["Network fee, about", job.price.mint ? exactAmount(quote.fee) : reviewAmount(quote.fee)],
    ...(action === "change" ? [] : [
      [action === "reject" ? `${other} bond, if it disputes` : "Your agent's bond, at risk", reviewAmount(quote.bond)],
      [action === "reject" ? `${other} deposit, if it disputes` : "Your agent's deposit, comes back", quote.bond.mint ? exactAmount(quote.disputeRent) : reviewAmount(quote.disputeRent)],
      ...(action === "reject" ? [["Your marketplace record, once", reviewAmount(quote.rejectionRent)]] : []),
    ]),
    ...(action !== "change" ? [["Together now", action === "dispute" && quote.bond.mint ? receiptAmount(quote.bond) + " + " + exactAmount(quote.disputeTotal) : reviewAmount(action === "dispute" ? quote.disputeTotal : quote.rejectionTotal)]] : []),
    ...(paidFrom !== null ? [["Paid from", paidFrom]] : []),
    [action === "dispute" ? "Dispute by" : "Review by", date(quote.reviewEndsAt)],
    ...(action === "change" ? [["Estimated revised deadline", quote.estimatedResubmitBy === null ? "No fixed deadline" : date(quote.estimatedResubmitBy)]] : []),
  ];
  return <dl className="market-facts">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

export async function readReviewFiles(files: File[]) {
  if (files.length > 8 || files.reduce((sum, file) => sum + file.size, 0) > MAX_DELIVERY_FILE_BYTES) {
    throw new Error("Choose up to eight files totaling 256 KB or less.");
  }
  return Promise.all(files.map(async file => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const problem = deliveryFileProblem(file.name, bytes);
    if (problem) throw new Error(`${file.name}: ${problem}.`);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    const base64 = btoa(binary);
    return { name: file.name, base64 };
  }));
}


export interface PublicEvidenceFileLike {
  readonly name: string;
  readonly size: number;
}

export interface PublicEvidenceSummaryData {
  readonly basenames: readonly string[];
  readonly count: number;
  readonly totalBytes: number;
  readonly formattedSize: string;
}

/** Extract only the final filename segment so local directory paths are never displayed. */
export function evidenceFileBasename(nameOrPath: string): string {
  const trimmed = nameOrPath.trim();
  if (!trimmed) return "";
  const parts = trimmed.split(/[\\/]+/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1]! : "";
}

export function formatEvidenceSize(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes) : 0;
  if (safe < 1024) return `${safe} B`;
  const kb = safe / 1024;
  return kb >= 100 ? `${Math.round(kb)} KB` : `${Number(kb.toFixed(1))} KB`;
}

export function summarizePublicEvidenceFiles(files: readonly PublicEvidenceFileLike[]): PublicEvidenceSummaryData {
  const basenames = files.map((file) => evidenceFileBasename(file.name)).filter(Boolean);
  const totalBytes = files.reduce((sum, file) => sum + (Number.isFinite(file.size) && file.size > 0 ? Math.floor(file.size) : 0), 0);
  return {
    basenames,
    count: files.length,
    totalBytes,
    formattedSize: formatEvidenceSize(totalBytes),
  };
}

/**
 * Read-only summary of the public evidence attachment basenames, count, and combined size
 * that will be shared when submitting a review decision.
 */
export const PublicEvidenceSummary = memo(function PublicEvidenceSummary({ files, savedCount = 0 }: {
  readonly files: readonly PublicEvidenceFileLike[];
  /** A saved draft has references (address and hash), without the original names or sizes. */
  readonly savedCount?: number;
}) {
  const summary = summarizePublicEvidenceFiles(files);
  const total = savedCount + summary.count;
  return (
    <section className="market-evidence-summary" aria-label="Public evidence files to be shared">
      <p className="market-muted" role="status">
        {savedCount > 0 ? <>
          Will share {summary.count > 0 && <>{total} files, including </>}{savedCount} saved {savedCount === 1 ? "file" : "files"}.
          {summary.count > 0 && <> New {summary.count === 1 ? "file" : "files"} ({summary.formattedSize}).</>}
          {" "}Total size unavailable.
        </> : summary.count === 0
          ? "No public evidence files selected (0 files, 0 B)."
          : `Will share ${summary.count} ${summary.count === 1 ? "file" : "files"} (${summary.formattedSize} total):`}
      </p>
      {summary.basenames.length > 0 && (
        <ul className="market-evidence-list">
          {summary.basenames.map((basename, index) => (
            <li key={`${basename}-${index}`} className="market-evidence-item">
              {basename}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
});
