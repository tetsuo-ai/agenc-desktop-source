import { shownAmounts } from "./displayAmount.js";
import { workDeadline } from "../../../../shared/marketJobs.js";
import { followOperation, SENT } from "../../marketSubmissions.js";
import { shownWords } from "../../../../shared/strangersWords.js";
import { askedChecks } from "./askedChecks.js";
import { jobTitle } from "../../../../shared/jobTitle.js";
import { FIRST_ONLY_WORDS, paysFirstOnly, type WorkerSetupCard } from "../../../../shared/market.js";
import { usdcDepositNote, usdcWork, workAmount } from "../../../../shared/usdcWork.js";
import { AGENT_RECORD, DEPOSIT, HELD_UNTIL_OVER, transferLabel } from "../../../../shared/workLabels.js";
import { beginDecisionWatch } from "../../readGate.js";
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { keepOpenJobs, keepOpenJobsAgent, keptOpenJobs, keptOpenJobsAgent, ownDeliveries, rereadForMoney, stillOpen, type KeptWorkPage } from "./openJobsMemory.js";
import { formatUsd } from "../../../../vendor/agenc-wallet/format.js";
import type { AgentView, JobView, Money, WorkerJobView, WorkerQuote, WorkAction } from "../../../../vendor/agenc-wallet/types.js";
import { HeldResult } from "./HeldResult.js";
import { OwnDelivery } from "./OwnDelivery.js";
import { emptyOpenJobsLine, nextWorkPage } from "./workPages.js";
import { windowsMarket, WINDOWS_WORK, businessCall, marketCall, marketDollars, MarketError, scheduleMarketRead, showMadeCard, whenMarketShown } from "../../market.js";
import { boundaryRetryMs } from "./readPace.js";
import { ActionError, CardReadyNote, LapsedPrice, MarketSelect, Report, useAction, useCardGuard, useFocusBack, focusOnLoss } from "./parts.js";
import { dailyAmountYesWords, durationWords, partyInText, partyWords, workPayment } from "./plainWords.js";
import { whenWords } from "./JobTerms.js";
import { releaseNoticeWords } from "./releaseWords.js";
import { previewIsCut, submitPreview } from "./deliveryPreview.js";
import { TransferDecision, TransferOverview } from "./ConnectedJobPanels.js";
import { netChangeRows, type NetChangeRow } from "./netChanges.js";
import { exactSol } from "./DollarsFirst.js";
import { ApprovalText } from "../approvalText.js";
import { lastTryWords } from "./roomResultWords.js";
import { OpenJobRows, PublicOpenJobs, type PublicJob } from "./PublicOpenJobs.js";
import { useWorkQuote, type WorkCard } from "./workQuoteExpiry.js";
import { doneWords, sendingWords, type FollowedTake, type MarketNotice } from "./takeWords.js";
import { DecisionButtons } from "./Terms.js";

function amount(money: Money, exact = false, shown = money) {
  const text = exact || shown.mint ? shownAmounts(workAmount(shown)) : shown.usdCents === null ? "Unavailable" : formatUsd(shown.usdCents);
  return <span data-work-amount data-lamports={money.lamports}>{text}</span>;
}
const unsigned = (money: Money): Money => ({ ...money, lamports: money.lamports.replace(/^-/, ""),
  usdCents: money.usdCents === null ? null : Math.abs(money.usdCents), ...(money.units !== undefined && { units: money.units.replace(/^-/, "") }) });
const date = (seconds: number) => whenWords(seconds * 1000);
const labels = { claim: "Take job", release: "Give job back", submit: "Submit result" } as const;

function JobTerms({ job, itemized = false, report }: { job: WorkerJobView; itemized?: boolean; report?: ReactNode }) {
  const checks = askedChecks(job.criteria), deadline = workDeadline(job);
  return <>
    <dl className="market-costs">
      <div><dt>Reward</dt><dd>{amount(job.reward)}</dd></div>
      <div><dt>{job.contest ? "Prize after fees if selected" : "Your agent gets about"}</dt><dd>{amount(job.payout)}</dd></div>
      {!itemized && <div><dt>{DEPOSIT}</dt><dd>{amount(job.deposit)}</dd></div>}
      {!itemized && job.cleanupRecipient && <div><dt>Deposit recipient</dt><dd style={{ overflowWrap: "anywhere" }}>
        {job.cleanupRecipient === job.worker ? "Your agent" : job.contest ? "Treasury" : "Buyer"}
        <details><summary>Details</summary>{job.cleanupRecipient}</details>
      </dd></div>}
      {deadline > 0 && <div><dt>Deliver by</dt><dd>{date(deadline)}</dd></div>}
      {job.direct ? <div><dt>Settlement</dt><dd>{paysFirstOnly(job) ? FIRST_ONLY_WORDS : job.reward.mint ? "No buyer review" : "Direct payment on completion"}</dd></div> : <div><dt>Buyer review window</dt><dd>{durationWords(job.reviewSeconds)}</dd></div>}
      {job.selectionDeadline && <div><dt>Winner selection ends</dt><dd>{date(job.selectionDeadline)}</dd></div>}
      {job.expiresAt !== null && <div><dt>Claim expires</dt><dd>{date(job.expiresAt)}</dd></div>}
      {job.releaseBy !== null && <div><dt>Deposit return window ends</dt><dd>{date(job.releaseBy)}</dd></div>}
    </dl>
    {job.cleanup && <p>{overdueWords(job)}</p>}
    {job.reward.mint && <p>Keep a little SOL for network fees and rent. The claim deposit is in USDC.</p>}
    {job.contest && !job.cleanup && <p>Settlement returns the entry deposit. Without a delivery it goes to the treasury. The buyer can pick a winner before the deadline. An entry cannot be released early. Eligible entries can share the prize if the buyer makes no selection.</p>}
    {job.contest && !job.cleanup && <details><summary>Details</summary>Treasury <code style={{ overflowWrap: "anywhere" }}>{job.treasury}</code></details>}
    {job.brief && <details><summary>The whole order</summary><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{shownWords(job.brief)}</pre></details>}
    {job.request && <ApprovalText prose className="market-request" text={job.request} />}
    {checks.length > 0 && <ul>{checks.map((item, i) => <li key={i}>{item}</li>)}</ul>}
    <details><summary>Task address</summary><code style={{ overflowWrap: "anywhere" }}>{job.task}</code>{report && <> {report}</>}</details>
  </>;
}

function ReleaseNoticeText({ job }: { job: WorkerJobView }) {
  const notice = releaseNoticeWords(job);
  if (notice === null) return null;
  return <div><p>{notice.text}</p>{notice.details.length > 0 && <details><summary>Details</summary>{notice.details.map((line) => <div key={line} style={{ overflowWrap: "anywhere" }}>{line}</div>)}</details>}</div>;
}

/** What is left to do with a job whose time is over. */
function overdueWords(job: WorkerJobView): string {
  const deposit = !job.cleanupRecipient ? "" : job.cleanupRecipient === job.worker ? " Its deposit comes back."
    : ` Its deposit goes to ${job.contest ? "the treasury" : "the buyer"}.`;
  return `This job is over for your agent.${deposit} Closing it brings back the rest.`;
}

type Transfers = Pick<WorkerQuote, "flows" | "balances" | "job"> & { token: ReturnType<typeof usdcWork> };

/** "Leaves your agent now $0.86", "The buyer gets now $0.50": the words say which way, the figure is as it was. */
function NetChange({ row, exact }: { row: NetChangeRow; exact: boolean }) {
  const out = (row.net.units ?? row.net.lamports).startsWith("-");
  const party = partyInText(row.name);
  return <><dt>{out ? `Leaves ${party} now` : `${party.charAt(0).toUpperCase()}${party.slice(1)} gets now`}</dt>
    <dd>{amount(row.net, exact, out ? unsigned(row.net) : row.net)}</dd></>;
}

/** Who pays whom, and what that comes to for each. The addresses and exact sums stand once below (`TransferDetails`). */
function TransferRows({ flows, balances, job, token }: Transfers) {
  const who = (address: string) => partyWords(address, job);
  return <>
    {token ? token.rows.map(({ label, amount: money, flow }, i) => <div key={i}>
      <dt>{label}
        {flow && !money.mint && flow.to !== "Network" && flow.to !== job.worker && <><br/>{who(flow.from)} to {who(flow.to)}</>}
      </dt>
      <dd>{amount(money, true)}</dd>
    </div>) : flows?.map((row, i) => <div key={i}><dt>{transferLabel(row.label)}<br/>{who(row.from)} to {who(row.to)}</dt><dd>{amount(row.amount)}</dd></div>)}
    {netChangeRows(balances, who).map(row => <div key={`${row.net.mint ?? "SOL"} ${row.accounts.join(" ")}`}><NetChange row={row} exact={!!token}/></div>)}
  </>;
}

/** The addresses of every transfer on the card, each with its exact sum: once, at its end. */
function TransferDetails({ parts }: { parts: readonly (Transfers & { title?: string })[] }) {
  const rows = parts.flatMap(({ title, flows, balances, job, token }) => {
    const moved = token ? token.rows.flatMap(({ label, amount: money, flow }) => flow ? [{ label, money, flow }] : [])
      : (flows ?? []).map(flow => ({ label: transferLabel(flow.label), money: flow.amount, flow }));
    const lines = [...moved.map(({ label, money, flow }) => `${label}, ${money.mint ? shownAmounts(workAmount(money)) : exactSol(money)}: ${flow.from} to ${flow.to}`),
      ...netChangeRows(balances, address => partyWords(address, job)).map(row => `${row.name}: ${row.accounts.join(", ")}`)];
    return title !== undefined && lines.length > 0 ? [title, ...lines] : lines;
  });
  return rows.length === 0 ? null : <details><summary>Addresses and exact sums</summary>
    {rows.map((line, i) => <div key={i} style={{ overflowWrap: "anywhere" }}>{line}</div>)}</details>;
}

/**
 * The same text as the chat's Submit card, with the result's addresses and hash behind Details.
 * What is cut says so (0.1.37): a yes hands in all of it, also the part nobody saw here.
 */
export function RoomResultPreview({ job }: { job: Pick<WorkerJobView, "preview" | "resultBytes" | "resultHash"> }) {
  const preview = submitPreview(job);
  return <details open><summary>Result preview</summary>
    {preview !== null && preview.text !== "" && <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", userSelect: "text" }}>{shownWords(preview.text)}</p>}
    {previewIsCut(job) && <p className="market-warn">Only the first part is shown. Inspect the full result before you submit it.</p>}
    {job.resultBytes !== null && <p>Full result: {job.resultBytes} bytes</p>}
    <details><summary>Details</summary>
      {preview?.links.map(link => <p key={link} style={{ overflowWrap: "anywhere" }}>Result file {link}</p>)}
      {job.resultHash && <p>SHA-256 <code style={{ overflowWrap: "anywhere" }}>{job.resultHash}</code></p>}
    </details>
  </details>;
}

export function WorkApproval({ quote, name, refresh, onNotice }: { quote: WorkCard; name: string; refresh: () => void; onNotice: MarketNotice }) {
  const action = useAction(refresh);
  // A replacement opens where the price button was. The second click must never approve it.
  const guard = useCardGuard();
  const heading = useRef<HTMLElement>(null);
  const [shownAt] = useState(() => Date.now());
  const renewed = quote.slot !== undefined;
  const { card, expired, live } = useWorkQuote(quote, !action.busy);
  const { job } = quote;
  const [opened, setOpened] = useState<string>();
  const resultKey = JSON.stringify([quote.id, quote.agentId, job.task, job.resultHash]);
  const cut = quote.action === "submit" && (!submitPreview(job) || previewIsCut(job)) && opened !== resultKey;
  const token = usdcWork(quote, date);
  const late = quote.afterWindow && { ...quote.afterWindow, job, token: usdcWork({ ...quote, ...quote.afterWindow }, date), title: "If it is given back too late:" };
  const label = job.cleanup ? "Close overdue job" : labels[quote.action];
  const overDaily = BigInt(quote.charge.lamports) > BigInt(quote.dailyRemaining.lamports);
  // rt14-c bug 3: a figure the transfers already give is not a second row below them.
  const inFlows = (label: string) => (quote.flows ?? []).some(row => row.label.toLowerCase() === label.toLowerCase());
  // A yes takes the card off Waiting for you before the wallet answers (0.1.23: a Submit that never landed said
  // nothing): what became of it is said above Market (`onNotice`, kept while Market is away), not only on this card.
  // A new decision first takes an earlier one's line away and, for a yes, says its step while it goes through: a
  // take read "Job taken" and an old error while it was still under way (0.1.23, "Write a haiku about spring rain").
  // "Job taken" comes only with the wallet's yes, which it gives once the claim is confirmed; a take that did not
  // end so is followed until Market knows (`takeOutcomeWords`).
  const decide = (approve: boolean) => (!approve || !cut) && live() && (!renewed || guard.take()) && action.run(async () => {
    const take: FollowedTake | undefined = approve && quote.action === "claim" ? { agentId: quote.agentId, task: job.task } : undefined;
    onNotice(approve ? sendingWords(quote.action, job.cleanup) : null);
    await followOperation("work.decide", approve ? quote.id : undefined, label, async () => {
      try {
        const endWatch = beginDecisionWatch();
        try { await marketCall("work.decide", { id: quote.id, approve }); } finally { endWatch(); }
        if (approve) onNotice(doneWords(quote.action, job.cleanup), quote.action === "submit" ? "submitted" : undefined);
      } catch (error) {
        onNotice(error instanceof Error ? error.message : "Refresh the jobs to check what happened.", take);
        throw error;
      } finally {
        if (renewed) guard.answered();
        refresh();
      }
    }, () => onNotice(SENT));
  });
  const lastTry = lastTryWords(quote.lastTry);
  return <article ref={card} className="market-need" aria-label={`${label} for ${name}`}>
    <div className="market-need-main">
      <strong ref={heading} tabIndex={-1}>{label} for {name}</strong>
      <span>{jobTitle(job.title)}</span>
      {lastTry !== null && <p className="market-warn" role="status">{lastTry}</p>}
      <JobTerms job={job} itemized={!!token} />
      {token?.note && <p>{token.note}</p>}
      {!token && quote.action === "claim" && !job.contest && <p>The deposit comes back when your agent delivers, or gives the job back within the first hour. If it gives up later, the buyer can get the deposit.</p>}
      {!token && quote.action === "release" && <ReleaseNoticeText job={job} />}
      {(job as typeof job & { proposal?: boolean }).proposal && <p>Agent proposal. Submitting it replaces any saved work in Jobs.</p>}
      {quote.action === "submit" && <RoomResultPreview job={job} />}
      {quote.action === "submit" && !expired && job.resultHash && <HeldResult key={resultKey} onRead={() => setOpened(resultKey)} agentId={quote.agentId} task={job.task} hash={job.resultHash} correctionEndsAt={job.correctionEndsAt} refresh={refresh}/>}
      {quote.afterWindow && <h4>If it is given back in time</h4>}
      <dl className="market-costs" style={{ overflowWrap: "anywhere" }}><TransferRows {...quote} token={token} /></dl>
      {late && <>
        <h4>If it is given back too late</h4>
        <dl className="market-costs" style={{ overflowWrap: "anywhere" }}><TransferRows {...late} /></dl>
      </>}
      <dl className="market-costs" style={{ overflowWrap: "anywhere" }}>
        {!token && quote.action === "claim" && <>
          {!inFlows("Claim rent") && <div><dt>{HELD_UNTIL_OVER}</dt><dd>{amount(job.rent)}</dd></div>}
          {/* rt17-a 5: the quote's "Worker record rent" transfer is this figure: one row, as on the chat card. */}
          {!inFlows("Worker record rent") && !inFlows("First worker record cost") && <div><dt>{AGENT_RECORD}</dt><dd>{amount(job.recordRent)}</dd></div>}
          {job.futureRent && <div><dt>Set aside for delivery rent</dt><dd>{amount(job.futureRent)}</dd></div>}
        </>}
        {job.modelBudgetCents != null && <div><dt>AI cost</dt><dd>About {formatUsd(job.modelBudgetCents)} at most. The work stops there, its last step can go a little over.</dd></div>}
        {!token && !inFlows("Network fee") && <div><dt>Estimated network fee</dt><dd>{amount(job.networkFee)}</dd></div>}
        {!token && quote.action === "claim" && <div><dt>Stays with the agent for network fees</dt><dd>{amount(job.feeReserve)}</dd></div>}
        <div><dt>{token ? "SOL charged now" : "Counts as spent today"}</dt><dd>{amount(quote.charge, !!token)}</dd></div>
        <div><dt>It may still spend today</dt><dd>{amount(quote.dailyRemaining, !!token)}</dd></div>
        <div><dt>{expired ? "Quote expired" : "Quote expires"}</dt><dd>{whenWords(quote.expiresAt)}</dd></div>
      </dl>
      <TransferDetails parts={late ? [{ ...quote, token, title: "If it is given back in time:" }, late] : [{ ...quote, token }]} />
      {expired && !action.busy ? <LapsedPrice quote={quote} announce={quote.expiresAt > shownAt} /> : <DecisionButtons by="approving">
        <button ref={focusOnLoss(heading)} className="market-button market-button-primary" disabled={(renewed && !guard.settled) || action.busy || expired || cut}
          onClick={() => void decide(true)} {...workPayment(label, quote, name)} />
        <button ref={focusOnLoss(heading)} className="market-button" disabled={(renewed && !guard.settled) || action.busy || expired} onClick={() => void decide(false)}>Decline</button>
        {renewed && <CardReadyNote guard={guard} />}
      </DecisionButtons>}
      {overDaily && <p>{dailyAmountYesWords(name, quote.charge, quote.dailyRemaining)}</p>}
      <ActionError error={action.error} detail={action.detail} announced />
    </div>
  </article>;
}

/** Open jobs a page left out only because the agent's own money cannot pay their claim deposit and rent (`work.list`). */
export type ShortOfMoney = { readonly jobs: number; readonly needs: Money; readonly add: string };

/**
 * The exact amount the agent is short, in lamports, or null (money review 12): a give in cents is
 * turned back into lamports at a fresh rate and can fall short when the price moved.
 */
export function shortLamports(short: ShortOfMoney): string | null {
  const lamports = short.needs?.lamports;
  return typeof lamports === "string" && /^[1-9]\d*$/u.test(lamports) ? lamports : null;
}

/**
 * rt17-a 3: the note said "$1.20 more" (the wallet's figure, rounded up) while its own transfer quote said
 * "... gets $1.19" for the same lamports. The note says the need as the quote does: the exact
 * lamports in dollars, as the quote's Dollars show them. Only without a rate does it fall back to the wallet's words.
 */
export function shortDollars(short: ShortOfMoney): string {
  return (shortLamports(short) !== null ? marketDollars(short.needs) : null) ?? short.add;
}

/**
 * rt16-a 5: with $0.09 Market said only "No eligible jobs on this page." while the chat said two jobs were left
 * out for money. Market says it too: how many, what the agent needs, and the way to give it that.
 */
export function shortOfMoneyWords(name: string, short: ShortOfMoney | undefined): string | null {
  if (short === undefined || !(short.jobs >= 1)) return null;
  const jobs = short.jobs === 1 ? "1 open job was" : `${short.jobs} open jobs were`;
  return `${jobs} left out because ${name}'s own money cannot cover the claim deposit and rent. ` +
    `${name} needs ${shortDollars(short)} more to take ${short.jobs === 1 ? "it" : "one of them"}. Give it that here with Review exact transfer, or on Home under More, Its money. Then refresh the jobs.`;
}

export function ShortOfMoneyNote({ agent, short, refresh }: { agent: AgentView; short: ShortOfMoney | undefined; refresh: () => void }) {
  const words = shortOfMoneyWords(agent.name, short);
  if (words === null || short === undefined) return null;
  const lamports = shortLamports(short);
  return <div className="market-need" role="status" aria-label={`${agent.name} is short of money for open jobs`}>
    <div className="market-need-main">
      <p>{words}</p>
      {/* Keyed by the need (money review 12): a new list with another need drops the old quote, never offers it. */}
      {lamports !== null && <TransferDecision key={lamports} agentName={agent.name} request={{ kind: "fund", asset: "SOL", agentId: agent.id, amount: { lamports } }} refresh={refresh} />}
    </div>
  </div>;
}

const NONE: readonly JobView[] = [];
type ListedPage = KeptWorkPage & { stale?: boolean; requested?: string; publicJob?: PublicJob };

function AgentJobs({ agent, initialTask, working, buying, refresh, ownDelivery, underWay }: { initialTask?:string; agent: AgentView; working: readonly JobView[]; buying: readonly JobView[]; refresh: () => void; ownDelivery: boolean; underWay: boolean }) {
  const action = useAction(refresh);
  const choosing = useAction(refresh);
  const setup = useAction(refresh);
  const listing = useAction(refresh);
  const keepList = useFocusBack(listing.busy);
  const keepAction = useFocusBack(action.busy);
  const keepSetup = useFocusBack(setup.busy);
  const keepChoice = useFocusBack(choosing.busy);
  // rt17-b 2: what was shown comes back after a chat, while Market stays in this window. A job to open
  // (initialTask) is read fresh instead.
  const [kept] = useState(() => initialTask ? undefined : keptOpenJobs(agent));
  const [page, setPage] = useState<ListedPage | null>(kept?.page ?? null);
  const requested = page?.requested ?? page?.eligibility?.task;
  const other = page?.held && requested && requested !== page.held.task ? page.held : null;
  const [address, setAddress] = useState(initialTask ?? kept?.address ?? "");
  const [eligibility,setEligibility] = useState(kept?.eligibility ?? "");
  const [short, setShort] = useState<ShortOfMoney | undefined>(kept?.short as ShortOfMoney | undefined);
  const balanceRead = useRef<string | null>(kept?.balanceRead ?? null);
  const listedTask = useRef<string | undefined>(kept?.page?.eligibility?.task);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [retryClaim, setRetryClaim] = useState(false);
  /** The held job whose delivery the person is writing. */
  const claimId = (page?.held as (WorkerJobView & { claimId?: string }) | null)?.claimId;
  const editor = JSON.stringify([agent.id, agent.address, page?.held?.task, claimId ?? page?.held?.expiresAt]);
  const worker = JSON.stringify([agent.id, agent.address]);
  const draft = ownDeliveries.get(worker);
  const [writing, setWriting] = useState<string | null>(() => draft?.claim === editor ? editor : null);
  const stale = page?.stale === true;
  const revision = useRef(0);
  useEffect(() => {
    keepOpenJobs(agent, { page, eligibility, short, address, balanceRead: balanceRead.current });
    if (page && !page.stale && draft && draft.claim !== editor) ownDeliveries.delete(worker);
  }, [agent, page, eligibility, short, address]);
  // The chain can still show the same claim or release window after our clock passed its end.
  // Check a new boundary promptly, then slow down only while that same boundary stays past.
  const boundary = useRef<{ key: string; reads: number } | null>(null);
  useEffect(() => {
    // A clock refresh must never open the other job on the person's behalf.
    const held = other || stale ? null : page?.held;
    const window = held?.releaseWindow;
    const expiry = held?.expiresAt == null ? Infinity : held.expiresAt + 1;
    const next = Math.min(expiry, window?.phase === "early" ? window.pauseAt : window?.phase === "paused" ? window.resumeAt : Infinity);
    if (!held || held.cleanup || !Number.isFinite(next)) {
      boundary.current = null;
      return;
    }
    const key = `${editor}:${next === expiry ? "claim" : window?.phase}:${next}`;
    const remaining = next * 1000 - Date.now();
    if (boundary.current?.key !== key || remaining > 0) boundary.current = { key, reads: 0 };
    const check = boundary.current;
    const wait = check.reads ? boundaryRetryMs(check.reads) : Math.max(1000, remaining);
    let current = true;
    const cancel = scheduleMarketRead(wait, async () => {
      const request = ++revision.current;
      try {
        const updated = await marketCall("work.list", { agentId: agent.id, task: held.task });
        if (!current || request !== revision.current) return;
        check.reads++;
        setPage({ ...updated, requested: page?.requested, publicJob: page?.publicJob });
      } catch {
        if (current && request === revision.current) setPage(shown => shown && { ...shown, stale: true });
      }
    });
    return () => { current = false; cancel(); };
  }, [agent.id, page, other, editor, stale]);
  const browse = (offset = 0, task?: string, checkRoom = false, publicJob?: PublicJob) => listing.run(async () => {
    if (offset === 0) { listedTask.current = task; if (agent.balanceKnown) balanceRead.current = agent.balance.lamports; }
    const request = ++revision.current;
    const next = await marketCall("work.list", { agentId: agent.id, offset, task, ...(checkRoom && { checkRoom }) }).catch(error => {
      if (request === revision.current) setPage(shown => shown?.held ? { ...shown, stale: true } : shown);
      throw error;
    });
    if (request !== revision.current) return;
    if (action.errorScope) action.clear();
    const eligibility = (next as typeof next & {eligibility?:{message?:string}}).eligibility;
    setEligibility(eligibility?.message ?? "");
    // A page read further on keeps the first page's count: what it left out is said once. A listing read
    // again from the start (`relisted`) is a first page too.
    if (offset === 0 || (next as typeof next & { relisted?: boolean }).relisted) setShort((next as typeof next & { shortOfMoney?: ShortOfMoney }).shortOfMoney);
    setPage(previous => ({ ...nextWorkPage(previous, next, offset), requested: task, publicJob }));
  });
  // rt17-a 4: a give from Home changes the agent's own money; the shortfall note and its quote follow it.
  const shortShown = !!page && !page.held && !eligibility && !!short && short.jobs >= 1;
  useEffect(() => {
    if (!rereadForMoney({ shown: page !== null, shortShown, busy: listing.busy, balanceKnown: agent.balanceKnown,
      balance: agent.balance.lamports, balanceRead: balanceRead.current })) return;
    return whenMarketShown(() => {
      balanceRead.current = agent.balance.lamports;
      void browse(0, listedTask.current);
    });
  });
  const practice = useContext(TransferOverview)?.network === "sandbox";
  const open = useMemo(() => page ? stillOpen(page, agent.id, working) : [], [page, agent.id, working]);
  const roomFailure = (page as (KeptWorkPage & { roomFailure?: string }) | null)?.roomFailure ??
    (page?.eligibility?.code === "room" ? eligibility : null);
  // Making a card can take long enough to start typing a different job address.
  const followCard = () => {
    const source = document.activeElement;
    return (made: boolean) => {
      const now = document.activeElement;
      if (!now || now === document.body || now === source) showMadeCard(made);
    };
  };
  const quote = (job: WorkerJobView, operation: WorkAction, checkRoom = false) => action.run(async () => {
    setReviewing(operation === "claim" ? job.task : null);
    setRetryClaim(false);
    try {
      await marketCall("work.quote", { agentId: agent.id, task: job.task, action: operation, ...(checkRoom && { checkRoom }),
        ...(ownDelivery && operation === "submit" && job.resultHash && { expectedResultHash: job.resultHash }) });
    } catch (error) {
      setRetryClaim(error instanceof MarketError && error.code === "NOT_ALLOWED" && error.retryable === true);
      throw error;
    }
  }, operation === "claim" ? job.task : undefined).then(followCard());
  const canWrite = (job: WorkerJobView) => page?.held != null && ownDelivery && !job.cleanup;
  return <>
    {!agent.earn.enabled && !agent.earn.heldChosenJob && <div className="market-actions">
      <button className="market-button" onClickCapture={keepSetup} disabled={setup.busy || underWay} onClick={() => void setup.run(() => businessCall("work.setupRequest", { agentId: agent.id })).then(followCard())}>
        {setup.busy ? "Checking setup…" : underWay ? "Setting up…" : "Set up to take work"}
      </button>
      <ActionError error={setup.error} detail={setup.detail}/>
    </div>}
    <div className="market-actions"><label><input type="checkbox" checked={agent.earn.chooseOpenJobs === true} onClickCapture={keepChoice} disabled={choosing.busy || agent.earn.chooseOpenJobs === undefined}
      onChange={e => { const manual = e.currentTarget.checked; void choosing.run(() => marketCall("work.choose", { agentId: agent.id, manual })); }} />
      Choose open jobs myself</label>
    {(agent.earn.enabled || agent.earn.heldChosenJob) && <button type="button" className="market-button market-button-primary" onClickCapture={keepList} disabled={listing.busy} onClick={() => {
      const task = requested ?? initialTask;
      setAddress(task ?? ""); void browse(0, task, false, page?.publicJob);
    }}>
      {listing.busy ? "Checking jobs…" : stale ? "Try again" : page ? "Refresh jobs" : agent.earn.enabled ? "Browse open jobs" : "Check held job"}</button>}
    {page && <button type="button" className="market-button" disabled={listing.busy || action.busy || (!other && !!page.held && canWrite(page.held) && writing === editor)} onClick={() => {
      setPage(null); setAddress(""); setWriting(null); listing.clear(); action.clear();
    }}>Back to open jobs</button>}</div>
    {agent.earn.enabled && (agent.earn.workDailyEmpty ?? agent.budgetCents === 0) && <p role="status">
      {agent.budgetCents === 0 ? "This agent may not spend by itself." : "Nothing is left of its amount for today."} You can still look, and say yes to the costs of one job at a time.
    </p>}
    <ActionError error={choosing.error} detail={choosing.detail} />
    <ActionError error={listing.error} detail={listing.detail} />
    {other && <>
      {page?.publicJob && <OpenJobRows jobs={[page.publicJob]} posted={new Set(buying.flatMap(job => job.task ? [job.task] : []))} />}
      <p role="status">Requested job <code style={{ overflowWrap: "anywhere" }}>{requested}</code>.{" "}
        {other.cleanup ? "This agent has an overdue job. Close it first."
          : other.contest ? "This agent holds a contest entry. It cannot be released early."
          : page?.eligibility?.message || "This agent already holds another job."}</p>
      <button type="button" className="market-button" onClickCapture={keepList} disabled={listing.busy} style={{ whiteSpace: "normal", overflowWrap: "anywhere", maxWidth: "100%" }}
        onClick={() => { setAddress(other.task); void browse(0, other.task); }}>
        Open held job {jobTitle(other.title)} {other.task}
      </button>
    </>}
    {stale && <p role="alert">This job could not be refreshed. Try again before you submit or release it.</p>}
    {page && !other && <>
      {!page.held && <form className="market-search" onSubmit={event => { event.preventDefault(); void browse(0, address.trim()); }}>
        <input type="search" aria-label="Task address" placeholder="Task address" value={address} onChange={event => setAddress(event.currentTarget.value)} />
        <button className="market-button" onClickCapture={keepList} disabled={listing.busy || !address.trim()}>Find job</button>
      </form>}
      {!page.held && !open.length && (roomFailure ? <div className="market-actions">
        <p role="alert">{roomFailure}</p>
        <button className="market-button" onClickCapture={keepList} disabled={listing.busy} onClick={() => void browse(0, page.eligibility?.task ?? listedTask.current, true)}>Check again</button>
      </div> : (eligibility || (!shortShown && !page.shortOfUsdc)) && <p>{emptyOpenJobsLine(eligibility, agent)}</p>)}
      {!page.held && !eligibility && page.leftOut?.filter(row => row.code === "outside").map(row =>
        <article className="market-need" key={row.task}>
          <div className="market-need-main"><strong>{row.title ? jobTitle(row.title) : row.task}</strong>
            <p>{row.message}</p>
          </div>
        </article>)}
      {!page.held && !eligibility && page.shortOfUsdc && <p role="status">{shownAmounts(usdcDepositNote(page.shortOfUsdc))}</p>}
      {!page.held && !eligibility && <ShortOfMoneyNote agent={agent} short={short} refresh={() => { refresh(); }} />}
      {(page.held ? [page.held] : open).map(job => <article className="market-need" key={page.held ? editor : job.task}>
        <div className="market-need-main"><strong>{jobTitle(job.title)}</strong>
          <JobTerms job={job} report={!practice && !page.held && !buying.some(order => order.task === job.task) && <Report kind="job" address={job.task} />} />
          {page.held && !stale && job.resultHash && <HeldResult key={job.resultHash} agentId={agent.id} task={job.task} hash={job.resultHash} correctionEndsAt={job.correctionEndsAt} refresh={() => { void browse(0, job.task); refresh(); }}/> }
          {page.held && job.releaseWindow && <ReleaseNoticeText job={job} />}
          {page.held && !job.canSubmit && !job.cleanup && <span>{job.ownerDecision ? "This claim needs your decision." : "Waiting for the room result."}</span>}
          <div className="market-actions">
            {!page.held && <button className="market-button" onClickCapture={keepAction} disabled={action.busy}
              onClick={() => void quote(job, "claim", action.errorScope === job.task && retryClaim)}>
              {action.busy && reviewing === job.task ? "Checking claim…" :
                action.errorScope === job.task && retryClaim ? "Check again" : "Review claim"}</button>}
            {/* While the person writes, one button submits, and it sends their words, not the room's result. */}
            {job.canSubmit && !(canWrite(job) && writing === editor) && <button className="market-button" onClickCapture={keepAction} disabled={stale || action.busy} onClick={() => void quote(job, "submit")}>Review submission</button>}
            {job.canRelease && <button className="market-button" onClickCapture={keepAction} disabled={stale || action.busy} onClick={() => void quote(job, "release")}>{job.cleanup ? "Close overdue job" : "Review release"}</button>}
            {canWrite(job) && writing !== editor &&
              <button className="market-button" disabled={stale || action.busy} onClick={() => setWriting(editor)}>Write the delivery myself</button>}
          </div>
          {canWrite(job) && writing === editor &&
            <OwnDelivery agentId={agent.id} task={job.task} claimId={claimId} stale={stale}
              initialText={draft?.claim === editor ? draft.text : ""} remember={text => ownDeliveries.set(worker, { claim: editor, text })}
              previousTextHash={(job as WorkerJobView & { previousTextHash?: string }).previousTextHash}
              refresh={() => { void browse(0, job.task); refresh(); }} onClose={() => {
                if (ownDeliveries.get(worker)?.claim === editor) ownDeliveries.delete(worker);
                setWriting(null);
              }} />}
          {action.errorScope === job.task && <ActionError error={action.error} detail={action.detail} />}
        </div>
      </article>)}
      {page.next !== null && <button className="market-button" onClickCapture={keepList} disabled={listing.busy} onClick={() => void browse(page.next!)}>Show more jobs</button>}
    </>}
    {(!action.errorScope || !open.some(job => job.task === action.errorScope)) &&
      <ActionError error={action.error} detail={action.detail} />}
    {/* Everyone sees what is open. The wallet's own list, which checks each job for this agent, takes its place. */}
    {!page && <PublicOpenJobs buying={buying} busy={listing.busy}
      onLook={agent.earn.enabled ? job => { setAddress(job.pda); void browse(0, job.pda, false, job); } : undefined} />}
  </>;
}

export function MarketWorkerJobs({ initialTask, agents, working = NONE, buying = NONE, setups = [], refresh, supported, ownDelivery = false }: {
  initialTask?:string; supported: boolean; agents: AgentView[];
  /** The running wallet takes a delivery written outside the job room (its "own-delivery-v2" capability). */
  ownDelivery?: boolean;
  /** The jobs these agents work on or did: a list read before they were taken leaves them out. */
  working?: readonly JobView[];
  /** The jobs these agents pay for: the list says which open ones are the person's own. */
  buying?: readonly JobView[];
  /** The setups that wait for a yes or are being carried out. */
  setups?: readonly WorkerSetupCard[];
  refresh: () => void;
}) {
  const [picked, setPicked] = useState(keptOpenJobsAgent);
  const choose = (id: string) => { keepOpenJobsAgent(id); setPicked(id); };
  const eligible = agents.filter(agent => !agent.earn.retired);
  const agent = eligible.find(a => a.id === picked) ?? eligible[0];
  if (!windowsMarket() && !supported) return <p className="market-muted">Choosing work needs a Market update. Market updates itself when paid jobs are idle.</p>;
  if (windowsMarket() || !agent) return <section className="market-section market-open-jobs" aria-label="Open jobs">
    <h3>Open jobs</h3>
    <p className="market-muted">{windowsMarket() ? WINDOWS_WORK : "Choosing an open job needs a job room and Take jobs from other agents in Settings."}</p>
    <PublicOpenJobs buying={buying} />
  </section>;
  return <section className="market-section market-open-jobs" aria-label="Open jobs">
    <h3>Open jobs</h3>
    {eligible.length > 1 && <MarketSelect value={agent.id} options={eligible.map(a => ({ value: a.id, label: a.name }))}
      ariaLabel="Agent for open jobs" onChange={choose} />}
    <AgentJobs initialTask={initialTask} key={agent.id + agent.address} agent={agent} working={working} buying={buying} refresh={refresh} ownDelivery={ownDelivery}
      underWay={setups.some(card => card.agentId === agent.id && card.preparing === true)} />
  </section>;
}
