import { useState } from "react";
import type { ContestAction, ContestEntry, ContestReceipt, JobResult, JobView, Money } from "../../../../vendor/agenc-wallet/types.js";
import { marketCall, marketDollars, useNow } from "../../market.js";
import { whenWords } from "./JobTerms.js";
import { ActionError, openWebAddress, useAction } from "./parts.js";
import { DeliveryAddresses, DeliveryText } from "./DeliveryText.js";
import { MissingDeliveryFiles, type CheckedDeliveryFiles } from "./MissingDeliveryFiles.js";
import { capital, contestDollars, contestExact, contestPartyWords, entrantWords, type WalletNames } from "./contestWords.js";

/** A web address the browser may open; anything else (agenc://) is written out behind Details. */
const WEB = /^https:\/\/[^\s]+$/i;

const labels = { winner: "Choose winner", reject: "Reject entry", release: "Release share", cancel: "Cancel contest", reclaim: "Recover claim", cleanup: "Collect deposits" };
const outcomes = { submitted: "Submitted", rejected: "Rejected", winner: "Winner", released: "Share released", closed: "Closed on the marketplace" };

function amount(value: Money) {
  return `${marketDollars(value) ?? "Price unavailable"} (${value.lamports} lamports)`;
}

function Entry({ entry, jobId, acceptance, live, release, busy, draft, names }: {
  entry: ContestEntry & CheckedDeliveryFiles; jobId: string; acceptance: readonly string[] | undefined;
  live: number; release: boolean; busy: boolean; names: WalletNames;
  draft: (entry: ContestEntry, action: ContestAction, reason?: string) => void;
}) {
  const [reason, setReason] = useState("");
  const [full, setFull] = useState<JobResult | null>(null);
  const text = full?.text ?? entry.text;
  const uri = full?.uri ?? entry.uri;
  const files = full?.files ?? entry.files ?? [];
  const read = useAction(() => {});
  const pending = entry.status === "submitted";
  return <li className="market-job-panel">
    <h4>{outcomes[entry.status]} · {whenWords(entry.submittedAt * 1000)}</h4>
    {/* rt12-a 3: the entrant in words, its addresses behind Details. */}
    <p>Entry from {entrantWords(entry, names)}</p>
    {pending && <MissingDeliveryFiles acceptance={acceptance} checked={entry}
      files={full?.verified ? full.files : entry.textTruncated ? undefined : entry.files} />}
    {/* rt13-a 3: an entry reads as plain text, the way a delivery does; an agenc:// address behind Details. */}
    {text ? <DeliveryText text={text} also={uri && !WEB.test(uri) ? [uri] : []} /> : <p>No hosted text available.</p>}
    {!full && (entry.textTruncated || (!text && !uri && !files.length)) && <button type="button" className="market-link" disabled={read.busy}
      onClick={() => void read.run(async () => setFull((await marketCall("jobs.delivery", { jobId, entryId: entry.id })).result))}>Read full entry</button>}
    {uri && WEB.test(uri) && <button type="button" className="market-link" onClick={() => openWebAddress(uri)}>Open verified delivery</button>}
    {uri && !WEB.test(uri) && !text && <DeliveryAddresses addresses={[uri]} />}
    {files.map(file => <button key={file.sha256} type="button" className="market-link" disabled={read.busy}
      onClick={() => void read.run(async () => {
        const saved = await window.agenc.marketSaveFile(jobId, file.sha256);
        if (!saved.ok && !saved.cancelled) throw new Error(saved.message);
      })}>Save {file.name}</button>)}
    <details><summary>Submission record</summary><p>Submitter <code>{entry.worker}</code></p><p>Payout wallet <code>{entry.recipient}</code></p><p>Fingerprint <code>{entry.hash}</code></p><p>Result data <code>{entry.dataHex}</code></p></details>
    {entry.settlement && <details><summary>Settlement receipt</summary>
      <p>Payment record <code>{entry.settlement.signature}</code></p>
      {entry.settlement.prize !== undefined && <p>Prize {entry.settlement.prize} lamports. Marketplace fee {entry.settlement.fee ?? "unknown"} lamports.</p>}
      {entry.settlement.changes?.map(row => <p key={row.address}><code>{row.address}</code> {row.lamports} lamports in this payment</p>)}
    </details>}
    {entry.reason && <p>Reason for rejection: {entry.reason}</p>}
    {pending && !release && <label className="market-field">Reason to reject this entry
      <textarea value={reason} maxLength={2000} onChange={e => setReason(e.target.value)} disabled={busy} />
    </label>}
    {pending && <div className="market-actions">
      {!release && <button type="button" className="market-button" disabled={busy || !reason.trim()}
        onClick={() => draft(entry, "reject", reason)}>Review rejection</button>}
      {(release || live === 1) && <button type="button" className="market-button" disabled={busy}
        onClick={() => draft(entry, release ? "release" : "winner")}>{release ? "Quote this share" : "Quote winner payout"}</button>}
    </div>}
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
    {own?.reason && <p>Reason for rejection: {own.reason}</p>}
  </section>;
  const text = own?.text ?? null;
  const uri = own?.uri ?? null;
  return <section aria-label="Your entry" className="market-contest">
    <h4>Your entry{own ? ` · ${outcomes[own.status]}` : ""}</h4>
    {text ? <DeliveryText text={text} also={uri && !WEB.test(uri) ? [uri] : []} /> : <p>Your agent sent its entry. Its text is not available here.</p>}
    {own?.reason && <p>Reason for rejection: {own.reason}</p>}
  </section>;
}

export function ContestEntries({ job, refresh, names = new Map() }: { job: JobView; refresh: () => void; names?: WalletNames }) {
  if (job.role === "working") return <OwnEntry job={job} />;
  return <PosterEntries job={job} refresh={refresh} names={names} />;
}

function PosterEntries({ job, refresh, names }: { job: JobView; refresh: () => void; names: WalletNames }) {
  const action = useAction(refresh);
  const [page, setPage] = useState<{ entries: ContestEntry[]; next: string | null } | null>(null);
  const [receipts, setReceipts] = useState<{ receipts: ContestReceipt[]; next: string | null } | null>(null);
  const entries = page?.entries ?? job.contestEntries ?? [];
  const next = page ? page.next : job.contestNext;
  const draftAction = (choice: ContestAction, entryId = "", reason?: string) => {
    void action.run(() => marketCall("jobs.quoteContest", { jobId: job.id, entryId, action: choice, ...(reason && { reason }) }));
  };
  const live = entries.filter(e => e.status === "submitted").length;
  const quote = job.contestQuote;
  const who = (address: string): string => contestPartyWords(address, names, { treasury: quote?.treasury, entrant: quote?.recipient });
  const now = useNow(1000);
  const draft = (entry: ContestEntry, choice: ContestAction, reason?: string) => {
    draftAction(choice, entry.id, reason);
  };
  return <section aria-label="Contest submissions" className="market-contest">
    <h4>Contest submissions</h4>
    {entries.length === 0 && <p>No submissions on this page.</p>}
    {live > 0 && <p>{job.contestReleaseOpen ? "Anyone can release one equal share of the remaining prize to each listed submitter." :
      `Choose a winner before ${whenWords(job.terms!.contest!.releaseAt * 1000)}. Reject the other entries first. After that time, the remaining submitters share the prize.`}</p>}
    <ul>{entries.map(entry => <Entry key={entry.id} entry={entry} jobId={job.id} acceptance={job.previewTruncated ? undefined : job.acceptance} live={live}
      release={job.contestReleaseOpen === true} busy={action.busy} draft={draft} names={names} />)}</ul>
    {page && <button type="button" className="market-link" onClick={() => setPage(null)}>Latest entries</button>}
    {next && <button type="button" className="market-link" disabled={action.busy} onClick={() => void action.run(async () => setPage(await marketCall("jobs.contestPage", { jobId: job.id, after: next })))}>Older entries</button>}
    {job.contestCancel && <button type="button" className="market-button" disabled={action.busy} onClick={() => draftAction("cancel")}>Quote contest refund</button>}
    {job.contestClaims?.map(c => <p key={c.claim}>Outstanding claim for {contestPartyWords(c.workerAuthority, names)} <details><summary>Details</summary><code>{c.workerAuthority}</code></details> <button type="button" className="market-button" disabled={action.busy} onClick={() => draftAction("reclaim", c.claim)}>Quote claim recovery</button></p>)}
    {job.contestCleanup && <button type="button" className="market-button" disabled={action.busy} onClick={() => draftAction("cleanup")}>Quote deposit return</button>}
    {job.contestReceipt && <details><summary>Owner decisions</summary>
      {(receipts?.receipts ?? [job.contestReceipt]).map(r => <section key={r.quoteId}><h4>{labels[r.action]}</h4>
        <p>Payment record <code>{r.signature}</code></p>{r.entryId && <p>Entry <code>{r.entryId}</code></p>}
        {r.networkFee && <p>Network fee {amount(r.networkFee)}</p>}
        {r.transfers.map((t, i) => <p key={i}>{t.label} · {amount(t.amount)} to <code>{t.recipient}</code></p>)}
      </section>)}
      {(!receipts || receipts.next) && <button type="button" onClick={() => void action.run(async () => setReceipts(await marketCall("jobs.contestReceipts", { jobId: job.id, ...(receipts?.next && { after: receipts.next }) })))}>Read receipt history</button>}
    </details>}
    {quote && <section className="market-warn-box" aria-label="Contest decision quote">
      <h4>{labels[quote.action]}</h4>
      {quote.entryId && <p>Entry from {who(quote.recipient)}</p>}
      {quote.reason && <p>Reason for rejection: {quote.reason}</p>}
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
      <div className="market-actions">
        <button type="button" className="market-button market-button-primary" disabled={action.busy || quote.expiresAt <= now || quote.prize.usdCents === null}
          onClick={() => void action.run(() => marketCall("jobs.decideContest", { jobId: job.id, quoteId: quote.id, approve: true }))}>
          {quote.action === "winner" ? "Confirm and pay winner" : quote.action === "release" ? "Confirm and release share" : quote.action === "reject" ? "Confirm rejection" : `Confirm ${labels[quote.action].toLowerCase()}`}
        </button>
        <button type="button" className="market-button" disabled={action.busy}
          onClick={() => void action.run(() => marketCall("jobs.decideContest", { jobId: job.id, quoteId: quote.id, approve: false }))}>Decline</button>
      </div>
    </section>}
    <ActionError error={action.error} detail={action.detail} />
  </section>;
}
