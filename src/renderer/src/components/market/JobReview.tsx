import { useEffect, useState } from "react";
import type { JobView, Money } from "../../../../vendor/agenc-wallet/types.js";
import type { ReviewAction, ReviewAttachment, ReviewQuote, ReviewRecord } from "../../../../vendor/agenc-wallet/reviews.js";
import { formatSol } from "../../../../vendor/agenc-wallet/format.js";
import { deliveryFileProblem, MAX_DELIVERY_FILE_BYTES } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { marketCall, marketDollars } from "../../market.js";
import { whenWords } from "./JobTerms.js";
import { reviewPayerWords, type ReviewPayer } from "./reviewMoney.js";
import { unsentDecision, unsentWords } from "./unsentDecision.js";

const date = (ms: number) => whenWords(ms);
/** A review's amount in cents, as every Market figure (real test 3 read "1,000,000 lamports"); SOL only when there are no dollars. */
export const reviewAmount = (value: Money | null) => value === null ? "Unavailable" : marketDollars(value) ?? formatSol(value.lamports);
const title = { approve: "Buyer’s payment", change: "Change request", reject: "Buyer’s reason", dispute: "Seller’s evidence" };

/** A buyer's job nobody has taken yet has no review to read: the wallet answers "unavailable" for it (real test 4). */
export const NO_REVIEW_YET: ReadonlySet<JobView["status"]> = new Set(["needs_approval", "declined", "starting", "waiting"]);
/** A read that came back partial is tried again this many times, quietly, before the job says so. */
export const QUIET_REVIEW_RETRIES = 3;
export const QUIET_REVIEW_RETRY_MS = 10_000;
/** A job whose record keeps changing starts its quiet tries over at most this often. */
export const QUIET_REVIEW_RESTART_MS = 600_000;

const quietRounds = new Map<string, { tries: number; startedAt: number }>();

/**
 * The quiet tries a job and quote have used (0.1.29). They are kept by job id and quote id, not by the job's
 * `updatedAt`, so a job that changes again does not get three more tries: a spent round starts over only after
 * 10 minutes.
 */
export function quietTriesUsed(retryKey: string, now = Date.now()): number {
  const round = quietRounds.get(retryKey);
  if (!round) return 0;
  if (round.tries >= QUIET_REVIEW_RETRIES && now - round.startedAt >= QUIET_REVIEW_RESTART_MS) {
    quietRounds.delete(retryKey);
    return 0;
  }
  return round.tries;
}

export function noteQuietTry(retryKey: string, now = Date.now()): number {
  const round = quietRounds.get(retryKey) ?? { tries: 0, startedAt: now };
  round.tries = Math.min(QUIET_REVIEW_RETRIES, round.tries + 1);
  quietRounds.set(retryKey, round);
  return round.tries;
}

export function spendQuietTries(retryKey: string, now = Date.now()): void {
  const round = quietRounds.get(retryKey) ?? { tries: 0, startedAt: now };
  round.tries = QUIET_REVIEW_RETRIES;
  quietRounds.set(retryKey, round);
}

/** Test hook. */
export function forgetQuietTries(): void { quietRounds.clear(); }
/**
 * The record a job shows: the terms read's costs with the history read's entries. The terms read waits for the
 * costs (REVIEW_TERMS_MS); the history read bounds them short and can come back without them. So everything that
 * is checked against the costs comes from the terms read too: its quote, a chat's draft (kept only while its quote
 * is the one shown) and the resubmission deadline. A history read without costs once hid the chat's draft
 * (0.1.29 E2E).
 */
export function recordWithHistory(terms: ReviewRecord, page: ReviewRecord, entries: ReviewRecord["entries"], missing: boolean): ReviewRecord {
  return { ...terms, ...page, quote: terms.quote, termsAvailable: terms.termsAvailable, draft: terms.draft,
    resubmitBy: terms.resubmitBy, entries: [...entries], historyAvailable: page.historyAvailable && !missing };
}

/** True when the record came back whole. */
export const reviewRecordWhole = (record: ReviewRecord | null | undefined) =>
  !!record && record.termsAvailable && record.historyAvailable;

export function useReviewRecord(job: JobView, open: boolean) {
  const key = JSON.stringify([job.id, job.status, job.updatedAt, job.reviewEndsAt, job.result?.hash]);
  const [loaded, setLoaded] = useState<{ key: string; record: ReviewRecord | null; settled?: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  // The terms read in flight, if any: on AgenC's connection the wallet may take up to 40 s for them (0.1.22 K).
  const [termsReading, setTermsReading] = useState<string | null>(null);
  const [, bump] = useState(0);
  const current = loaded?.key === key ? loaded : null;
  const retryKey = `${job.id}:${current?.record?.quote?.id ?? ""}`;
  const tries = quietTriesUsed(retryKey);
  // A partial read is read again by itself, and its notes wait until those reads also come back partial.
  useEffect(() => {
    if (!open || !current?.settled || reviewRecordWhole(current.record) || tries >= QUIET_REVIEW_RETRIES) return;
    const timer = setTimeout(() => {
      noteQuietTry(retryKey);
      bump(n => n + 1);
      setAttempt(n => n + 1);
    }, QUIET_REVIEW_RETRY_MS * 2 ** tries);
    return () => clearTimeout(timer);
  }, [open, current, tries, retryKey]);
  useEffect(() => {
    if (!open || !job.task || (job.role === "buying" && NO_REVIEW_YET.has(job.status))) return;
    let current = true;
    const reading = `${key}#${attempt}`;
    setTermsReading(reading);
    void (async () => {
      const terms = await marketCall("jobs.reviewRecord", { jobId: job.id, termsOnly: true })
        .finally(() => setTermsReading(now => now === reading ? null : now));
      if (!current) return;
      setLoaded({ key, record: terms });
      const entries: ReviewRecord["entries"] = [];
      let before: string | undefined;
      const seen = new Set<string>();
      let missing = false;
      do {
        const page = await marketCall("jobs.reviewRecord", { jobId: job.id, ...(before && { before }) });
        if (!current) return;
        entries.unshift(...page.entries);
        missing ||= page.historyIncomplete === true;
        setLoaded({ key, record: recordWithHistory(terms, page, entries, missing) });
        before = page.continuation;
        if (!before || seen.has(before)) break;
        seen.add(before);
      } while (current);
      if (current) setLoaded(prev => prev?.key === key ? { ...prev, settled: true } : prev);
    })().catch(() => {
      if (current) setLoaded(prev => prev?.key === key ? { ...prev, settled: true } : { key, record: null, settled: true });
    });
    return () => { current = false; };
  }, [key, job.id, job.task, job.status, open, attempt]);
  const record = current?.record;
  return {
    record,
    /** A read of the costs and deadlines is under way: the panel says so on its ticker line. */
    reading: open && termsReading !== null,
    /** Whether the notes about a partial read may show: only after the quiet reads, and never while one runs. */
    showGaps: !!current?.settled && tries >= QUIET_REVIEW_RETRIES,
    retry: () => { spendQuietTries(retryKey); bump(n => n + 1); setAttempt(n => n + 1); },
  };
}

/**
 * `again`: the job still allows the decision the wallet knows was not sent (`unsentDecision`), so its
 * words end with "Try again." (0.1.22 K).
 */
export function ReviewHistory({ jobId, record, retry, showGaps = true, again = false }: { jobId: string; record: ReviewRecord; retry: () => void; showGaps?: boolean; again?: boolean }) {
  const unsent = unsentDecision(record);
  const [saved, setSaved] = useState("");
  async function save(file: ReviewAttachment) {
    try {
      const result = await window.agenc.marketSaveFile(jobId, file.hash);
      setSaved(result.ok ? `Saved to ${result.path}` : result.cancelled ? "" : result.message);
    } catch { setSaved("The file could not be saved."); }
  }
  return <>
    {showGaps && !record.termsAvailable && <p role="status">Current costs and deadlines are unavailable. <button className="market-link" onClick={retry}>Try again</button></p>}
    {showGaps && !record.historyAvailable && <p role="status">Some review history is unavailable. <button className="market-link" onClick={retry}>Try again</button></p>}
    {record.publication && !record.publication.confirmed && <section role="status">
      {record.publication.intendedDelivery && <p className="market-delivery-address">Reviewed delivery {record.publication.intendedDelivery.submissionCount} · {record.publication.intendedDelivery.deliveryHash}</p>}
      {unsent !== null
        ? <p>{record.publication.hashes.length > 0 && (record.publication.published?.length ? "Evidence is public. " : "Evidence may already be public. ")}
          {unsentWords(unsent.action, again)}</p>
        : record.publication.hashes.length > 0 && <p>{record.publication.published?.length ? "Evidence is public." : "Evidence may already be public."}
          {!record.publication.signature && " The decision has not been confirmed."}</p>}
      {record.publication.hashes.map(hash => <small className="market-delivery-address" key={hash}>{record.publication?.published?.includes(hash) ? "Published" : "Publication unconfirmed"} · {hash}</small>)}
      {record.publication.signature && <p>Transaction awaiting confirmation · {record.publication.signature}</p>}
    </section>}
    {record.entries.map(entry => <section key={entry.hash + entry.signature}>
      <h4>{title[entry.action]}</h4>
      <small>{date(entry.at)}</small>
      {entry.deliveryNotice && <p role="alert">{entry.deliveryNotice}</p>}
      {entry.action !== "approve" && <blockquote className="market-request">{entry.note ?? "The original note could not be verified."}</blockquote>}
      {entry.action !== "approve" && entry.note === null && <p><button className="market-link" onClick={retry}>Try again</button></p>}
      {entry.evidenceUri && <p>{entry.evidenceVerified ? "Verified evidence." : "Evidence that could not be verified."}</p>}
      {entry.attachments.map(file => new URL(file.uri).pathname.endsWith("/" + file.hash) && new URL(file.uri).hash
        ? <button key={file.uri + file.hash} type="button" className="market-button" onClick={() => void save(file)}>Save file</button> : null)}
      {/* Fingerprints and addresses wait behind Details (real test 4). */}
      {(entry.intendedDelivery || entry.appliedDelivery || entry.paidDeliveryHash || entry.action !== "approve" || entry.evidenceUri || entry.attachments.length > 0) &&
        <details className="market-details" data-market-review-details="">
          <summary>Details</summary>
          {entry.intendedDelivery && <p className="market-delivery-address">{entry.appliedDelivery && !entry.deliveryNotice ? "Confirmed" : "Reviewed"} delivery {entry.intendedDelivery.submissionCount} · {entry.intendedDelivery.deliveryHash}</p>}
          {entry.deliveryNotice && entry.appliedDelivery && <p className="market-delivery-address">Affected delivery {entry.appliedDelivery.submissionCount} · {entry.appliedDelivery.deliveryHash}</p>}
          {entry.deliveryNotice && !entry.appliedDelivery && entry.paidDeliveryHash && <p className="market-delivery-address">Paid delivery · {entry.paidDeliveryHash}</p>}
          {entry.action !== "approve" && <p className="market-delivery-address">Review fingerprint · {entry.hash}</p>}
          {entry.evidenceUri && <p className="market-delivery-address">{entry.evidenceVerified ? "Verified evidence" : "Unverified evidence address"} · {entry.evidenceUri}</p>}
          {entry.attachments.map(file => <div key={file.uri + file.hash} className="market-delivery-link">
            <span className="market-delivery-address">{file.uri}</span>
            <small>{file.hash}</small>
          </div>)}
        </details>}
      <dl className="market-facts">
        <div><dt>Network fee paid</dt><dd>{reviewAmount(entry.fee)}</dd></div>
        {(entry.action === "dispute" || entry.action === "reject") && <div><dt>{entry.action === "dispute" ? "Refundable seller deposit" : "Buyer’s record cost"}</dt><dd>{reviewAmount(entry.rent)}</dd></div>}
        {entry.action === "dispute" && <div><dt>Seller’s bond</dt><dd>{reviewAmount(entry.bond)}</dd></div>}
      </dl>
      {entry.deadline !== null && <p>{entry.action === "change" ? "Revised delivery due" : entry.action === "dispute" ? "Ruling deadline" : "Dispute deadline"} · {date(entry.deadline)}</p>}
    </section>)}
    {record.resubmitBy !== null && !record.entries.some(entry => entry.action === "change" && entry.deadline === record.resubmitBy) && <p>Revised delivery due {date(record.resubmitBy)}</p>}
    {saved && <small role="status">{saved}</small>}
  </>;
}

export function ReviewTerms({ action, quote, job, payers = [] }: { action: ReviewAction; quote: ReviewQuote; job: JobView; payers?: readonly ReviewPayer[] }) {
  // The balance that pays is named on every form that takes money (rt16-b bug 1).
  const paidFrom = action === "change" ? null : reviewPayerWords(quote, payers);
  const rows = [
    ["Price held", reviewAmount(job.price)],
    ["Estimated network fee", reviewAmount(quote.fee)],
    ...(action === "change" ? [] : [
      ["Seller’s bond at risk", reviewAmount(quote.bond)],
      ["Refundable seller deposit", reviewAmount(quote.disputeRent)],
      ...(action === "reject" ? [["Buyer’s record cost", reviewAmount(quote.rejectionRent)]] : []),
    ]),
    ...(action !== "change" ? [["Total needed now", reviewAmount(action === "dispute" ? quote.disputeTotal : quote.rejectionTotal)]] : []),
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
