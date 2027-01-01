import { OUTSIDE_FILE, outsideFile } from "../../../../shared/deliveryUnread.js";
import { shownWords } from "../../../../shared/strangersWords.js";
import { useEffect, useRef, useState } from "react";
import { DELIVERY_UNREAD_WORDS, type ContestAction, type ContestEntry, type ContestReceipt, type JobResult, type JobView, type Money } from "../../../../vendor/agenc-wallet/types.js";
import { marketCall, marketDollars, readWholeDelivery, shownDelivery } from "../../market.js";
import { amountKey, useCurrentQuote, useQuoteChanges } from "./quoteChanges.js";
import { whenWords } from "./JobTerms.js";
import { useFundingScope, type ReviewPayer } from "./reviewMoney.js";
import { ActionError, add, openWebAddress, useAction, focusOnLoss, MarketStatus } from "./parts.js";
import { SingleFile, useFileReview } from "./SingleFile.js";
import { DeliveryAddresses, DeliveryText } from "./DeliveryText.js";
import { MissingDeliveryFiles, missingFromDelivery, needsUnnamedFile, type CheckedDeliveryFiles } from "./MissingDeliveryFiles.js";
import { isKeptDelivery, isWebAddress, OWN_ADDRESS, shownAddress } from "./webAddress.js";
import { DecisionButtons } from "./Terms.js";
import { capital, contestDollars, contestExact, contestPartyWords, entrantWords, type WalletNames } from "./contestWords.js";

const labels = { winner: "Choose winner", reject: "Reject entry", release: "Release share", cancel: "Cancel contest", reclaim: "Recover claim", cleanup: "Collect deposits" };
const outcomes = { submitted: "Submitted", rejected: "Rejected", winner: "Winner", released: "Share released", closed: "Closed on the marketplace" };

function amount(value: Money) {
  return `${marketDollars(value) ?? "Price unavailable"} (${value.lamports} lamports)`;
}

type EntryView = ContestEntry & CheckedDeliveryFiles & Pick<JobResult, "file"> & Pick<JobView, "deliveryUnread">;

/** The receipt of a decision can be here before the new list of entries, or without it. */
function decided(entry: EntryView, receipt: ContestReceipt | null | undefined): EntryView {
  if (entry.status !== "submitted" || receipt?.entryId !== entry.id || (receipt.proof && receipt.proof !== entry.hash)) return entry;
  if (receipt.action === "winner") return { ...entry, status: "winner" };
  if (receipt.action === "release") return { ...entry, status: "released" };
  if (receipt.action === "reject") return { ...entry, status: "rejected", reason: receipt.reason ?? entry.reason };
  return entry;
}

function incomplete(entry: EntryView, acceptance: readonly string[] | undefined, full?: JobResult) {
  if (entry.deliveryUnread || entry.fileCheckUnavailable) return true;
  if (entry.missingRequiredFiles) return entry.missingRequiredFiles.length > 0;
  if (entry.file || full?.file) return !needsUnnamedFile(acceptance) && missingFromDelivery(acceptance, []).length > 0;
  return missingFromDelivery(acceptance, full?.files ?? (entry.textTruncated ? undefined : entry.files)).length > 0;
}

function Entry({ entry, open, jobId, acceptance, live, release, busy, draft, names, full, show, held, review }: {
  review: ReturnType<typeof useFileReview> | undefined;
  full: JobResult | undefined; show: (result: JobResult) => void; held: boolean;
  open: () => void; entry: EntryView; jobId: string; acceptance: readonly string[] | undefined;
  live: number; release: boolean; busy: boolean; names: WalletNames;
  draft: (entry: ContestEntry, action: ContestAction, reason?: string) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [saved, setSaved] = useState("");
  const [reason, setReason] = useState("");
  const missing = incomplete(entry, acceptance, full);
  const single = full?.file ?? entry.file;
  const text = full?.text ?? entry.text;
  const uri = single ? null : full?.uri ?? entry.uri;
  // A web address the browser may open; anything else (agenc://) is written out behind Details.
  const opens = !!uri && isWebAddress(uri);
  const files = full?.files ?? entry.files ?? [];
  const read = useAction(() => {});
  const pending = live > 0 && entry.status === "submitted";
  return <li className="market-job-panel">
    <h4 tabIndex={-1} ref={heading}>{outcomes[entry.status]} · {whenWords(entry.submittedAt * 1000)}</h4>
    {/* rt12-a 3: the entrant in words, its addresses behind Details. */}
    <p>Entry from {entrantWords(entry, names)}</p>
    {outsideFile(entry.deliveryUnread) ? <p className="market-warn" role="status">{OUTSIDE_FILE}{" "}
      <button type="button" className="market-link" disabled={busy} onClick={open}>Open from the worker’s server</button>
    </p> : entry.deliveryUnread ? <p className="market-warn" role="status">{DELIVERY_UNREAD_WORDS[entry.deliveryUnread]}</p> :
      pending && missing && <MissingDeliveryFiles acceptance={acceptance} checked={entry}
        files={full?.verified ? full.files : single ? [] : entry.textTruncated ? undefined : entry.files} />}
    {pending && entry.fileCheckUnavailable && release && <p>Only shares remain. You cannot reject entries or ask for changes.</p>}
    {pending && release && missing && !entry.fileCheckUnavailable && !entry.deliveryUnread && <p className="market-warn">
      Selection ended. You cannot reject the entry or ask for changes. Checking again cannot add an omitted file.
      Only shares remain. Market cannot release this share. Contact support with job {jobId} and entry {entry.id}.
    </p>}
    {single ? <SingleFile jobId={jobId} hash={entry.hash} file={{ ...single, entryId: entry.id }} review={review} /> :
      text ? <DeliveryText text={text} also={uri && !opens ? [uri] : []} /> : !entry.deliveryUnread && !entry.fileCheckUnavailable && <p>No hosted text available.</p>}
    {!single && !full && !entry.deliveryUnread && (entry.textTruncated || (!text && !uri && !files.length && !entry.fileCheckUnavailable)) && <button type="button" className="market-link" ref={focusOnLoss(heading)} disabled={read.busy}
      onClick={() => void read.run(async () => show(await readWholeDelivery(jobId, entry.hash, false, entry.id)))}>Read full entry</button>}
    {!entry.deliveryUnread && opens && !isKeptDelivery(uri, entry.hash) && <p className="market-muted">{OWN_ADDRESS} <span className="market-delivery-address" title={uri}>{shownAddress(uri)}</span></p>}
    {!entry.deliveryUnread && opens && <button type="button" className="market-link" onClick={() => openWebAddress(uri)}>{isKeptDelivery(uri, entry.hash) ? "Open verified delivery" : "Open the link"}</button>}
    {uri && !opens && !text && <DeliveryAddresses addresses={[uri]} />}
    {files.map(file => <button key={file.sha256} type="button" className="market-link" ref={focusOnLoss(heading)} disabled={read.busy}
      onClick={() => void read.run(async () => {
        setSaved("");
        const saved = await window.agenc.marketSaveFile(jobId, file.sha256);
        if (saved.ok) setSaved("Saved to " + saved.path);
        if (!saved.ok && !saved.cancelled) throw new Error(saved.message);
      })}>Save {file.name}</button>)}
    <details><summary>Submission record</summary><p>Submitter <code>{entry.worker}</code></p><p>Payout address <code>{entry.recipient}</code></p><p>Fingerprint <code>{entry.hash}</code></p><p>Result data <code>{entry.dataHex}</code></p></details>
    {entry.settlement && <details><summary>Settlement receipt</summary>
      <p>Payment record <code>{entry.settlement.signature}</code></p>
      {entry.settlement.prize !== undefined && <p>Prize {entry.settlement.prize} lamports. Marketplace fee {entry.settlement.fee ?? "unknown"} lamports.</p>}
      {entry.settlement.changes?.map(row => <p key={row.address}><code>{row.address}</code> {row.lamports} lamports in this payment</p>)}
    </details>}
    {entry.reason && <p>Reason for rejection: {shownWords(entry.reason)}</p>}
    {pending && !release && <label className="market-field">Reason to reject this entry
      <textarea value={reason} maxLength={2000} onChange={e => setReason(e.target.value)} disabled={busy} />
    </label>}
    {pending && <div className="market-actions">
      {!release && <button type="button" className="market-button" ref={focusOnLoss(heading)} disabled={busy || !reason.trim()}
        onClick={() => draft(entry, "reject", reason)}>Reject this entry</button>}
      {(release || live === 1) && <button type="button" className="market-button" ref={focusOnLoss(heading)} disabled={busy || held || missing}
        onClick={() => draft(entry, release ? "release" : "winner")}>{release ? "Release this share" : "Pay this winner"}</button>}
    </div>}
    <MarketStatus text={saved} />
    <ActionError error={read.error} detail={read.detail} />
  </li>;
}

/** The worker's own entry (rt14-a): the wallet lists entries only for the poster, so the worker reads its own delivery. */
function OwnEntry({ job }: { job: JobView }) {
  const own = job.contestEntries?.[0] ?? null;
  // The job view shows the delivery itself right below (with its files and Show all): the text is not said twice.
  if (job.result && (job.result.text !== null || job.result.uri !== null)) return <section aria-label="Your entry" className="market-contest">
    <h4>Your entry{own ? ` · ${outcomes[own.status]}` : ""}</h4>
    <p className="market-muted">What your agent entered is below.</p>
    {own?.reason && <p>Reason for rejection: {shownWords(own.reason)}</p>}
  </section>;
  const text = own?.text ?? null;
  const uri = own?.uri ?? null;
  return <section aria-label="Your entry" className="market-contest">
    <h4>Your entry{own ? ` · ${outcomes[own.status]}` : ""}</h4>
    {text ? <DeliveryText text={text} also={uri && !isWebAddress(uri) ? [uri] : []} /> : <p>Your agent sent its entry. Its text is not available here.</p>}
    {own?.reason && <p>Reason for rejection: {shownWords(own.reason)}</p>}
  </section>;
}

export function ContestEntries({ job, refresh, names = new Map(), fileReview = true, payers = [] }: { job: JobView; payers?: readonly ReviewPayer[]; refresh: () => void; names?: WalletNames; fileReview?: boolean }) {
  if (job.role === "working") return <OwnEntry job={job} />;
  return <PosterEntries job={job} payers={payers} refresh={refresh} names={names} held={!fileReview && needsUnnamedFile(job.acceptance)} />;
}

function PosterEntries({ job, refresh, names, held, payers }: { job: JobView; payers: readonly ReviewPayer[]; refresh: () => void; names: WalletNames; held: boolean }) {
  const action = useAction(refresh);
  const heading = useRef<HTMLHeadingElement>(null);
  const [result, setResult] = useState("");
  const [page, setPage] = useState<{ entries: ContestEntry[]; next: string | null } | null>(null);
  const [receipts, setReceipts] = useState<{ receipts: ContestReceipt[]; next: string | null } | null>(null);
  const entries = (page?.entries ?? job.contestEntries ?? []).map(entry => decided(entry, job.contestReceipt));
  const next = page ? page.next : job.contestNext;
  const draftAction = (choice: ContestAction, entryId = "", reason?: string) => {
    void action.run(() => marketCall("jobs.quoteContest", { jobId: job.id, entryId, action: choice, ...(reason && { reason }) }), entryId);
  };
  const now = Date.now();
  const release = job.contestReleaseOpen ?? job.contestQuote?.action === "release";
  const selectionEnds = (job.terms?.contest?.releaseAt ?? Infinity) * 1000;
  const receipt = job.contestReceipt;
  const deciding = !["paid", "refunded", "failed", "declined", "cancelled"].includes(job.status) &&
    receipt?.action !== "winner" && receipt?.action !== "cancel" && (release || now < selectionEnds);
  // A receipt can arrive in the list before the new page of entries.
  const live = deciding ? entries.filter(e => e.status === "submitted" && e.id !== receipt?.entryId).length : 0;
  // The entry ID is the wallet's commitment to this claim and submission, including a repeated entry.
  const [opened, setOpened] = useState(new Map<string, JobResult>());
  const key = (entry: ContestEntry) => JSON.stringify([job.id, entry.id, entry.hash]);
  const offered = job.contestQuote;
  const quote = offered && (offered.action === "winner" || offered.action === "reject" || offered.action === "release") &&
    (!deciding || offered.entryId === receipt?.entryId || release !== (offered.action === "release")) ? undefined : offered;
  // Only selection and quote expiry can change these controls while the job stands still.
  const due = Math.min(deciding && !release ? selectionEnds : Infinity,
    quote && quote.expiresAt > now ? quote.expiresAt : Infinity);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!Number.isFinite(due)) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const left = due - Date.now();
      if (left > 0) timer = setTimeout(check, Math.min(left, 2 ** 31 - 1));
      else tick(n => n + 1);
    };
    check();
    return () => clearTimeout(timer);
  }, [due]);
  const funds = useFundingScope(action, payers.find(p => p.address === quote?.payer),
    quote && add(quote.networkFee, quote.recordCost));
  const payout = quote?.action === "winner" || quote?.action === "release";
  const selected = entries.find(e => e.id === quote?.entryId && e.hash === quote.proof && e.status === "submitted");
  const retry = entries.find(entry => entry.id === action.errorScope) ?? selected;
  const full = selected && opened.get(key(selected));
  const shown = full ?? (selected && (selected.file || (!selected.textTruncated && selected.text !== null))
    ? { text: selected.text, uri: selected.uri, files: selected.files ?? [], hash: selected.hash, verified: true, ...(selected.file && { file: selected.file }) } : undefined);
  const unavailable = held || job.previewTruncated || !shown || !selected || incomplete(selected, job.acceptance, full);
  const facts = quote ? {
    costs: JSON.stringify([[quote.gross, quote.grossLimit, quote.feeLimit, quote.prize, quote.marketFee, quote.entryRefund,
      quote.networkFee, quote.recordCost].map(amountKey), quote.transfers?.map(t => [t.label, amountKey(t.amount)]),
      quote.allowanceExceeded, quote.overageMicrocents]),
    payer: quote.payer,
    recipient: JSON.stringify([quote.treasury, quote.recipient, quote.transfers?.map(t => t.recipient)]),
    deadline: JSON.stringify([job.terms?.contest?.releaseAt]),
    delivery: JSON.stringify([quote.entryId, quote.proof, quote.claim, quote.claimGeneration, quote.submissionCount]),
  } : null;
  const review = useFileReview(payout && !unavailable && shown?.file && shown.hash === quote.proof && quote.claim && quote.claimGeneration && quote.submissionCount
    ? JSON.stringify([job.id, quote.id, quote.action, facts, shown.file]) : null);
  const blocked = payout && (unavailable || (shown?.file && !review.checked));
  const changes = useQuoteChanges(quote?.action ?? null, facts);
  const decision = JSON.stringify([job.id, quote?.id, quote?.action, quote?.reason, quote?.stateHash, quote?.chainExpiry,
    quote?.expiresAt, facts, blocked, shown?.text, shown?.files, shown?.file]);
  const current = useCurrentQuote(decision);
  const who = (address: string): string => contestPartyWords(address, names, { treasury: quote?.treasury, entrant: quote?.recipient });
  const draft = (entry: ContestEntry, choice: ContestAction, reason?: string) => {
    if (!release && Date.now() >= selectionEnds) return;
    draftAction(choice, entry.id, reason);
  };
  return <section aria-label="Contest submissions" className="market-contest">
    <h4 ref={heading} tabIndex={-1}>Contest submissions</h4>
    <MarketStatus text={result} />
    <MarketStatus text={quote && (quote.expiresAt <= now ? "This contest quote expired." :
      changes ? changes + " Check the new terms before confirming." : labels[quote.action] + ". Review the quote.")} />
    {held && <p role="status">Market cannot check a required file without a name. Payment is paused. This opens again when the update is finished.</p>}
    {entries.length === 0 && <p>No submissions on this page.</p>}
    {live > 0 && <p>{release ? "Selection ended. Only equal shares of the remaining prize can be released. You can no longer reject entries or cancel." :
      `Choose a winner before ${whenWords(job.terms!.contest!.releaseAt * 1000)}. For that, reject every other entry first. Reject incomplete entries in any case: whoever is left after that time shares the prize. If you choose before the delivery deadline, agents that are still working lose their deposit.`}</p>}
    <ul>{entries.map(entry => <Entry key={key(entry)} entry={entry} held={held} review={entry === selected ? review : undefined}
      open={() => void action.run(async () => {
        const params = { jobId: job.id, openSource: entry.id };
        await marketCall("jobs.get", params);
        if (page) setPage(null);
      }, entry.id)}
      full={opened.get(key(entry))} show={result => setOpened(old => new Map(old).set(key(entry), result))} jobId={job.id} acceptance={job.previewTruncated ? undefined : job.acceptance}
      live={entry.id === receipt?.entryId ? 0 : live}
      release={release} busy={action.busy} draft={draft} names={names} />)}</ul>
    {(entries.some(e => e.fileCheckUnavailable) || action.error?.startsWith("The store did not respond.")) &&
      <button type="button" className="market-link" ref={focusOnLoss(heading)} disabled={action.busy}
        onClick={() => void action.run(async () => {
          if (retry?.file && !retry.fileCheckUnavailable) {
            await readWholeDelivery(job.id, retry.hash, false, retry.id);
          } else {
            await marketCall("jobs.get", { jobId: job.id });
            setPage(null);
          }
        }, retry?.id)}>Check files again</button>}
    {page && <button type="button" className="market-link" onClick={() => setPage(null)}>Latest entries</button>}
    {next && <button type="button" className="market-link" ref={focusOnLoss(heading)} disabled={action.busy} onClick={() => void action.run(async () => setPage(await marketCall("jobs.contestPage", { jobId: job.id, after: next })))}>Older entries</button>}
    {job.contestCancel && <button type="button" className="market-button" ref={focusOnLoss(heading)} disabled={action.busy} onClick={() => draftAction("cancel")}>Quote contest refund</button>}
    {job.contestClaims?.map(c => <p key={c.claim}>Outstanding claim for {contestPartyWords(c.workerAuthority, names)} <details><summary>Details</summary><code>{c.workerAuthority}</code></details> <button type="button" className="market-button" ref={focusOnLoss(heading)} disabled={action.busy} onClick={() => draftAction("reclaim", c.claim)}>Quote claim recovery</button></p>)}
    {job.contestCleanup && <button type="button" className="market-button" ref={focusOnLoss(heading)} disabled={action.busy} onClick={() => draftAction("cleanup")}>Quote deposit return</button>}
    {job.contestReceipt && <details><summary>Owner decisions</summary>
      {(receipts?.receipts ?? [job.contestReceipt]).map(r => <section key={r.quoteId}><h4>{labels[r.action]}</h4>
        <p>Payment record <code>{r.signature}</code></p>{r.entryId && <p>Entry <code>{r.entryId}</code></p>}
        {r.networkFee && <p>Network fee {amount(r.networkFee)}</p>}
        {r.transfers.map((t, i) => <p key={i}>{t.label} · {amount(t.amount)} to <code>{t.recipient}</code></p>)}
      </section>)}
      {(!receipts || receipts.next) && <button type="button" onClick={() => void action.run(async () => setReceipts(await marketCall("jobs.contestReceipts", { jobId: job.id, ...(receipts?.next && { after: receipts.next }) })))}>Read receipt history</button>}
    </details>}
    {quote && <section key={decision} className="market-warn-box" aria-label="Contest decision quote">
      <h4>{labels[quote.action]}</h4>
      {changes && <p aria-hidden="true">{changes} Check the new terms before confirming.</p>}
      {payout && !shown && !selected?.deliveryUnread && !selected?.fileCheckUnavailable && <p role="status">Open the current entry and choose Read full entry before paying.</p>}
      {quote.entryId && <p>Entry from {who(quote.recipient)}</p>}
      {quote.reason && <p>Reason for rejection: {shownWords(quote.reason)}</p>}
      {/* rt12-a 3: dollars and who in the open; addresses and exact figures behind Details. */}
      <dl className="market-costs">
        {quote.transfers?.map((t, i) => <div key={i}><dt>{t.label} to {who(t.recipient)}</dt><dd>{contestDollars(t.amount)}</dd></div>)}
        <div><dt>New marketplace records</dt><dd>{contestDollars(quote.recordCost)}</dd></div>
        <div><dt>Network fee limit</dt><dd>{contestDollars(quote.networkFee)}</dd></div>
      </dl>
      {quote.allowanceExceeded && <p>This expense exceeds the agent's remaining daily allowance. Confirming approves an extra ${(Number(quote.overageMicrocents) / 1e8).toLocaleString("en-US", { maximumFractionDigits: 8 })}.</p>}
      <p>{capital(who(quote.payer))} pays the fees. Quote expires {whenWords(quote.expiresAt)}.</p>
      <details className="market-details"><summary>Details</summary>
        <p>Recipient <code>{quote.recipient}</code></p>
        {quote.proof && <p>Entry fingerprint <code>{quote.proof}</code></p>}
        <p>Treasury <code>{quote.treasury}</code></p>
        <p>Fees paid by <code>{quote.payer}</code></p>
        {quote.transfers?.map((t, i) => <p key={i}>{t.label} to <code>{t.recipient}</code> {contestExact(t.amount)}</p>)}
        <p>New marketplace records {contestExact(quote.recordCost)}</p>
        <p>Network fee limit {contestExact(quote.networkFee)}</p>
      </details>
      <DecisionButtons by="confirming">
        <button type="button" className="market-button market-button-primary" ref={focusOnLoss(heading)} disabled={action.busy || blocked || quote.expiresAt <= now || quote.prize.usdCents === null}
          onClick={() => !blocked && void action.run(async () => {
            setResult("");
            const proof = payout ? await shownDelivery(job.id, quote, shown!, quote.entryId) : {};
            if (!current() || quote.expiresAt <= Date.now() || ((quote.action === "winner" || quote.action === "reject") && Date.now() >= selectionEnds)) {
              throw new Error("The entry or quote changed. Review it again.");
            }
            await marketCall("jobs.decideContest", { jobId: job.id, quoteId: quote.id, approve: true, ...proof,
              ...(payout && shown?.file && shown.hash && review.checked && { checkedFile: shown.hash }) });
            setResult("Contest decision submitted.");
          }, funds)}>
          {quote.action === "winner" ? "Confirm and pay winner" : quote.action === "release" ? "Confirm and release share" : quote.action === "reject" ? "Confirm rejection" : `Confirm ${labels[quote.action].toLowerCase()}`}
        </button>
        <button type="button" className="market-button" ref={focusOnLoss(heading)} disabled={action.busy}
          onClick={() => void action.run(() => marketCall("jobs.decideContest", { jobId: job.id, quoteId: quote.id, approve: false }))}>Decline</button>
      </DecisionButtons>
    </section>}
    <ActionError error={action.error} detail={action.detail} />
  </section>;
}
