import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import type { MethodResult } from "../../../../vendor/agenc-wallet/protocol.js";
import { jobTitle } from "../../../../shared/jobTitle.js";
import { resting, scheduleMarketRead, useNow, whenMarketShown } from "../../market.js";
import type { PurchaseCheck } from "./marketDraftStore.js";
import { postedAfterRefresh, purchaseJournal, purchaseOutcome } from "./purchaseJournal.js";
import { READ_GAP_MS, rereadMs } from "./readPace.js";
import { ApprovalText } from "../approvalText.js";
import { approvalButton, JobQuoteDetails, useAction, focusOnLoss } from "./parts.js";
import { DecisionButtons } from "./Terms.js";

type Outcome = MethodResult<"approvals.outcome">;

/** The yes reached the wallet: the job is in Jobs, whatever became of it since. */
const arrived = (value: Outcome) => value.status === "approved" || postedAfterRefresh(value);
/** Nothing was paid, and this quote can never be. */
const unpaid = (value: Outcome) => !arrived(value) && (value.status === "expired" || value.status === "declined");

/** So long after it was set aside a purchase is asked about by itself. */
const ASK_AFTER_MS = 3 * 60_000;
/** The answer is usually there at once. The card waits so long for it before it shows, so that it does not flash up. */
const SHOW_AFTER_MS = 1000;

/**
 * A purchase set aside while its answer was missing. Market asks the wallet about it again by itself, at the pace of
 * `readPace.ts`. One that went through goes, its job is in Jobs. One that did not says so in a line. While it is not known
 * the card stays as it was, and nothing is ever posted or paid from here.
 */
export function PurchaseSetAside({ check, scope, shown, finish }: {
  check: PurchaseCheck; scope: string; shown: boolean; finish: (job?: JobView) => Promise<void>;
}) {
  const due = () => Math.max(0, (check.at ?? 0) + ASK_AFTER_MS - Date.now());
  const [waits, setWaits] = useState(() => due() === 0);
  const [ended, setEnded] = useState<Outcome>();
  // The person asked, and the card shows them the answer: it stays until they close it.
  const [answered, setAnswered] = useState(false);
  const last = useRef(0);
  const close = useRef(finish);
  close.current = finish;
  useEffect(() => {
    if (!shown || ended || answered) return;
    let live = true, misses = 0;
    const show = setTimeout(() => setWaits(false), SHOW_AFTER_MS);
    const read = async () => {
      last.current = Date.now();
      try {
        const value = await purchaseOutcome(check.id, check.jobId);
        if (!live) return;
        if (arrived(value)) return await close.current();
        if (unpaid(value)) return setEnded(value);
      } catch { /* Not known yet, or the list could not be saved: ask again later. */ }
      if (!live) return;
      setWaits(false);
      stop = scheduleMarketRead(rereadMs(0, ++misses), () => void read());
    };
    let stop = scheduleMarketRead(Math.max(due(), last.current + READ_GAP_MS - Date.now()), () => void read());
    return () => { live = false; clearTimeout(show); stop(); };
  }, [check.id, check.jobId, check.at, shown, ended, answered]);
  if (ended) {
    const what = jobTitle(ended.job.title || check.draft?.fields.request || "an earlier purchase");
    return <p className="market-muted market-hire-over" role="status">
      <span>{ended.job.kind === "hire" ? "Not hired" : "Not posted"}: {what}. {ended.status === "expired" ? "The quote ran out" : "It was declined"} and nothing was paid.</span>{" "}
      <button type="button" className="market-link" onClick={() => void finish().catch(() => {})}>Close</button>
    </p>;
  }
  return waits ? null : <PurchaseRecovery id={check.id} check={check} scope={scope} shown={shown} finish={finish} onAnswer={() => setAnswered(true)} />;
}

export function PurchaseRecovery({ id, scope, shown, finish, keep, check, onAnswer }: {
  keep?: () => Promise<void>;
  check?: PurchaseCheck;
  /** A press of "Check result" got an answer that ends the question. */
  onAnswer?: () => void;
  id: string; scope: string; shown: boolean; finish: (job?: JobView, unfunded?: boolean) => Promise<void>;
}) {
  const heading = useRef<HTMLElement>(null);
  const toTitle = focusOnLoss(heading);
  const [result, setResult] = useState<Outcome | null>(null);
  const [refusal, setRefusal] = useState(check?.refusal);
  const [revision, setRevision] = useState<string>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const action = useAction(() => {});
  const now = useNow(1000);
  const generation = useRef(0);
  useLayoutEffect(() => () => { generation.current++; }, [id, scope, shown, attempt]);
  const detached = !!check;
  useEffect(() => {
    if (!shown || (detached && !attempt)) return;
    let live = true;
    const read = async () => {
      const journal = purchaseJournal(scope);
      const pending = detached ? null : (await journal.read()).pending;
      const retry = pending?.id === id ? pending.retry : undefined;
      const reason = pending?.id === id ? pending.refusal : check?.refusal;
      if (live) setRefusal(reason);
      const value = await purchaseOutcome(id, check?.jobId);
      const q = value.approval;
      if (!live) return;
      if (arrived(value) || unpaid(value)) onAnswer?.();
      setRevision(value.status === "pending" && q?.jobId && retry?.jobId === q.jobId &&
        value.job.status === "needs_approval" ? retry.revision : undefined);
      setRefusal(value.status === "pending" && value.job.status === "needs_approval" ? reason : undefined);
      setResult(value);
      setError("");
    };
    setResult(null);
    setRevision(undefined);
    const cancel = whenMarketShown(() => void read().catch(failure => {
      if (live) setError(failure instanceof Error ? failure.message : "The previous purchase could not be read.");
    }));
    return () => { live = false; cancel(); };
  }, [id, scope, attempt, shown, detached, check?.jobId, check?.refusal]);

  const refreshed = result && postedAfterRefresh(result);
  const unfunded = result && unpaid(result);
  const approved = result && arrived(result);
  const q = result?.status === "pending" ? result.approval : undefined;
  const payment = q && approvalButton(q, "Approve");
  const expired = q && (!(q.expiresAt > now) || (q.terms && q.terms.deadline * 1000 <= now));
  const displayed = JSON.stringify(q);
  const again = () => setAttempt(n => n + 1);
  const decide = (approve: boolean) => {
    if (!revision || (approve && !payment) || action.busy || !shown) return;
    const active = generation.current;
    void action.run(async () => {
      try {
        const job = await purchaseJournal(scope).answer(id, revision, displayed, approve,
          () => active === generation.current && !resting());
        if (!job) return again();
        if (job.status === "declined") await finish(undefined, true);
        else await finish(job);
      } catch (failure) {
        again();
        throw failure;
      }
    });
  };
  const fields = check?.draft?.fields;
  const checkLater = keep && ((q && !revision) || error) ? keep : undefined;
  const problem = error || (action.error !== refusal && action.error);
  return <section className="market-approval market-purchase-check" aria-label="Previous purchase">
    <strong ref={heading} tabIndex={-1}>{!check || refusal || approved || unfunded ? "Previous purchase" : "Unconfirmed purchase"}</strong>
    {refusal && <p className="market-error" role="alert">{refusal} Your request is under Notifications.</p>}
    {check && <>
      {fields && <>
        <blockquote className="market-request">{fields.request}</blockquote>
        {(fields.criteria || fields.fileNames) && <details className="market-details">
          <summary>Request details</summary>
          {fields.criteria && <p className="market-request">Checks · {fields.criteria}</p>}
          {fields.fileNames && <p className="market-request">Required files · {fields.fileNames}</p>}
        </details>}
      </>}
      <p className="market-muted">Check Jobs before repeating this purchase. Reference <code>{check.jobId ?? id}</code></p>
    </>}
    {check && !attempt && <button ref={toTitle} className="market-button" onClick={again}>Check result</button>}
    {(!check || attempt > 0) && !result && !error && <p className="market-muted">Checking your previous purchase.</p>}
    {q && <>
      {q.service && <strong>Hire {q.service.name}</strong>}
      <ApprovalText prose className="market-request" text={q.request} />
      <JobQuoteDetails approval={q} />
      {revision ? <>
        <p>{action.busy ? "Waiting for Market." : "The connection failed. Nothing was paid."}</p>
        {expired ? <p role="alert">The quote expired. Decline it and get a new price.</p> :
          !q.terms && <p>The quote is incomplete. Decline it and get a new price.</p>}
        <DecisionButtons by={q.service ? "hiring" : "posting"}>
          {!expired && q.terms && <button ref={toTitle} className="market-button market-button-primary market-purchase-decision"
            {...(payment ?? { children: "Cost unavailable" })} disabled={action.busy || !payment} onClick={() => decide(true)} />}
          <button ref={toTitle} className="market-button" disabled={action.busy} onClick={() => decide(false)}>Decline</button>
        </DecisionButtons>
      </> : !refusal && <p>It is not known yet whether this went through. Look into Notifications and Jobs before you order it again.</p>}
    </>}
    <p className={approved ? undefined : "market-sr"} role="status">
      {approved && (refreshed ? "The job went ahead on a new quote." : "Market already received your approval.")}
    </p>
    {result && approved && <>
      <button ref={toTitle} className="market-button" disabled={action.busy} onClick={() => void action.run(() => finish(result.job))}>View job</button>
    </>}
    <p className={unfunded ? undefined : "market-sr"} role="status">{unfunded && "The previous quote expired or was declined."}</p>
    {unfunded && <>
      <button ref={toTitle} className="market-button" disabled={action.busy} onClick={() => void action.run(() => finish(undefined, true))}>
        {check ? "Close check" : "Return to services"}
      </button>
    </>}
    {problem && <p className="market-error" role="alert">{problem}</p>}
    {checkLater && <p className="market-muted">Check later puts it aside, and you can go on.</p>}
    {(q || error || action.error) && <div className="market-actions">
      <button ref={toTitle} className="market-button" disabled={action.busy} onClick={again}>Check again</button>
      {checkLater &&
        <button ref={toTitle} className="market-button" disabled={action.busy} onClick={() => void action.run(checkLater)}>Check later</button>}
    </div>}
  </section>;
}
