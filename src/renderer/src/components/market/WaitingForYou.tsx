/**
 * "Waiting for you": everything in Market that waits for the person, in one
 * open list shared by Home, Hire and Jobs.
 *
 * One row per item: what it is, who asks, the amount in dollars and one main
 * action. Anything that moves money opens with Review, which shows the very
 * card that asks today (its quote, its figures, its checks and its yes) under
 * the row; a delivery or a turn-down opens its job. After a few rows the rest
 * wait behind "Show all", so the balance and the agents keep their place.
 *
 * Only how things look and where they sit lives here: every approval, quote,
 * check and idempotency key stays in the card that owns it.
 */
import { jobTitle } from "../../../../shared/jobTitle.js";
import { useId, useState, type ReactNode } from "react";
import type { JobLink, RecoveryView, JobAction } from "../../../../vendor/agenc-wallet/business.js";
import { formatUsd, formatWait, USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { ApprovalView, JobView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { setupCardId, type MarketOfferAsk, type WorkerSetupCard } from "../../../../shared/market.js";
import { marketDollars, marketMessage, setEarning, useNow, type EarnsNotBackRow, type MarketData } from "../../market.js";
import { deliveryReadWarning, missingFileWords } from "../../../../shared/deliveryUnread.js";
import { askedBySelf, forgetAsked, lookedAtAsked } from "./askedBySelf.js";
import { BusinessRestore } from "./BusinessRestore.js";
import { InboxDetails, inboxLine } from "./JobInbox.js";
import { WorkApproval } from "./MarketWorkerJobs.js";
import { useWorkQuote, workNeedsAnswer, workSlot } from "./workQuoteExpiry.js";
import { ApprovalCard, LapsedPrice, OfferAskCard } from "./parts.js";
import { shortApprovalCard } from "./chatCardWords.js";
import { disputeNeed, jobStatusText } from "./turnDown.js";
import { lastTryWords } from "./roomResultWords.js";
import type { MarketNotice } from "./takeWords.js";
import { WorkerSetup } from "./WorkerSetup.js";
import { whenWords } from "./JobTerms.js";
import "./waiting.css";

/** How many rows show before "Show all". */
export const WAITING_SHOWN = 3;

/** One thing that waits for the person. */
export interface WaitingRow {
  readonly key: string;
  readonly work?: WorkerQuote;
  /** What it is, in a few words. */
  readonly title: string;
  /** Who asks, the amount and when, each a short phrase; empty ones are left out. */
  readonly meta: readonly (string | null)[];
  /** One more plain sentence under the row, or null. */
  readonly note: string | null;
  /** The one main action: opens the details under the row, or does something else (open a job). */
  readonly action: { readonly label: string; readonly run: () => void } | { readonly label: string; readonly details: ReactNode };
  /** What else there is, opened with Details when the main action does something else. */
  readonly more?: ReactNode;
}

/** A delivery waiting to be looked at. A request's title is its first words, not a name. */
export function readyTitle(job: JobView): string {
  if (job.terms?.contest) return `Contest entries for ${jobTitle(job.title)}`;
  return job.kind === "request" ? `Delivered: ${jobTitle(job.title)}` : `${jobTitle(job.title)} is ready`;
}

/** What tells a delivery apart from another of the same service: its request's first words, else when it was hired. */
export function apartWords(job: JobView, others: readonly JobView[]): string {
  const words = (entry: JobView): string => {
    const line = (entry.request ?? "").replace(/\s+/g, " ").trim();
    return line.length > 40 ? line.slice(0, 40).replace(/\s+\S*$/, "") + "..." : line;
  };
  const mine = words(job);
  const unique = mine !== "" && !others.some((other) => other !== job && readyTitle(other) === readyTitle(job) && words(other) === mine);
  // rt17-b 4: the person's own posted request was never hired: it reads "Posted".
  return unique ? `Asked for: ${mine}` : `${job.kind === "request" ? "Posted" : "Hired"} ${whenWords(job.createdAt)}`;
}

const WORK_TITLES = { claim: "Take a job", submit: "Submit finished work", release: "Give a job back" } as const;

const OFFER_TITLES: Record<MarketOfferAsk["kind"], (name: string) => string> = {
  new: (name) => `Offer ${name}`,
  terms: (name) => `New terms for ${name}`,
  words: (name) => `New words for ${name}`,
  delivery: (name) => `Delivery time for ${name}`,
  price: (name) => `New price for ${name}`,
  back: (name) => `Put ${name} back on offer`,
  pause: (name) => `Take ${name} off offer`,
  retire: (name) => `Retire ${name}`,
};

const cents = (value: number | null | undefined): string | null => (value === null || value === undefined ? null : formatUsd(value));

function approvalRow(approval: ApprovalView, onDecide: (approve: boolean) => Promise<void>): WaitingRow {
  const postKind = approval.contestCosts ? "contest" : "request";
  const title = approval.service === null ? `Post a ${postKind}` : `Hire ${approval.service.name}`;
  const price = marketDollars(approval.price);
  const amount = approval.price?.mint === USDC_MINT
    ? shortApprovalCard(approval).total
    : price === null ? null : `${price} ${approval.service === null ? "reward" : "price"}`;
  return {
    key: `approval:${approval.id}`,
    title,
    meta: [approval.agentId === "" ? "You asked" : `${approval.agentName} asks`, amount],
    note: null,
    action: { label: "Review", details: <ApprovalCard approval={approval} onDecide={onDecide} /> },
  };
}

function offerRow(ask: MarketOfferAsk, onDecide: (approve: boolean) => Promise<void>): WaitingRow {
  const fromMain = cents(ask.funding?.fromMainCents ?? (ask.quote ? ask.quote.totalFromMain.usdCents : null));
  return {
    key: `offer:${ask.id}`,
    title: OFFER_TITLES[ask.kind](ask.name),
    meta: [`${ask.agentName} asks`, fromMain !== null ? `${fromMain} from your balance` : ask.priceCents !== null ? `${formatUsd(ask.priceCents)} a hire` : null],
    note: null,
    action: { label: "Review", details: <OfferAskCard ask={ask} onDecide={onDecide} /> },
  };
}

function workRow(quote: WorkerQuote, name: string, refresh: () => void, onNotice: MarketNotice): WaitingRow {
  const reward = marketDollars(quote.job.reward);
  return {
    key: `work:${workSlot(quote)}`,
    work: quote,
    title: `${quote.job.cleanup ? "Close an expired claim" : WORK_TITLES[quote.action]}: ${jobTitle(quote.job.title)}`,
    meta: [`${name} asks`, reward === null ? null : `${reward} pay`],
    // A card that comes back after a try that did not go through says so first (0.1.23).
    note: lastTryWords(quote.lastTry) ?? (quote.action !== "submit" ? null
      : quote.job.proposal ? "Agent proposal. Review it before replacing your work."
      : quote.job.ownDeliveryText !== undefined ? "Your delivery is ready for review." : "The room's result is ready."),
    action: { label: "Review", details: <WorkApproval key={quote.id} quote={quote} name={name} refresh={refresh} onNotice={onNotice} /> },
  };
}

function setupRow(card: WorkerSetupCard, refresh: () => void): WaitingRow {
  const total = card.funding ? marketDollars(card.funding.totalFromMain) : null;
  return {
    key: `setup:${setupCardId(card)}`,
    title: card.paid ? `Set up ${card.paid.name} for paid jobs` : `Set up ${card.name} to take work`,
    meta: [`${card.name} asks`, total === null ? null : `${total} from your balance`],
    note: null,
    action: { label: "Review", details: <WorkerSetup card={card} refresh={refresh} /> },
  };
}

function recoveryRow(state: RecoveryView, open: (link: JobLink) => void, refresh: () => void): WaitingRow {
  return {
    key: `recovery:${state.restoredAt}`,
    title: "Review restored work",
    meta: ["From your backup", "Earning is paused"],
    note: null,
    action: { label: "Review", details: <BusinessRestore state={state} open={open} refresh={refresh} /> },
  };
}

/**
 * The person keeps an agent's Earns off: the same Off as its switch on Home, which Market takes as the person's own
 * choice, so the row goes. Nothing here switches Earns on: that is the switch on Home, with its own yes.
 */
function KeepEarnsOff({ row, refresh }: { readonly row: EarnsNotBackRow; readonly refresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const keepOff = (): void => {
    setBusy(true);
    setProblem(null);
    void setEarning(row.agentId, false, row.minPayCents).then(refresh, (error: unknown) => {
      setProblem(marketMessage(error instanceof Error ? error.message : "Market did not answer. Try again in a moment."));
    }).finally(() => setBusy(false));
  };
  return (
    <div className="market-wait-earns">
      <p>Switch its Earns on in Home to take paid jobs again, or keep them off.</p>
      <button type="button" className="market-button" disabled={busy} onClick={keepOff}>Keep Earns off</button>
      {problem !== null && <p className="market-error" role="alert">{problem}</p>}
    </div>
  );
}

/**
 * An agent that was taking paid jobs before Market stopped (a quit, an update), whose Earns the wallet would not
 * switch back on by itself: most often the money it moves waits for the person's yes (0.1.22 H2). Its switch is on
 * Home, with that yes.
 */
function earnsRow(row: EarnsNotBackRow, onHome: () => void, refresh: () => void): WaitingRow {
  return {
    key: `earns:${row.agentId}`,
    title: `Switch Earns back on for ${row.name}`,
    meta: [`${row.name} was taking paid jobs before Market started again`],
    note: row.reason === null ? "Market could not switch its Earns back on." : marketMessage(row.reason),
    action: { label: "Open Home", run: onHome },
    more: <KeepEarnsOff row={row} refresh={refresh} />,
  };
}

function inboxRow(row: JobAction, open: (link: JobLink) => void, refresh: () => void): WaitingRow {
  return {
    key: `inbox:${row.id}`,
    title: row.title,
    meta: inboxLine(row),
    note: null,
    action: { label: "Open job", run: () => open(row) },
    more: <InboxDetails row={row} refresh={refresh} />,
  };
}

/**
 * The wallet's reminders that still need the person, one per thing (real
 * test 3). A delivery already has its own row, and so has a turn-down the
 * person may dispute: their reminder would be a second row for the same job.
 * A job nobody has started yet refunds itself (the wallet's autoRefundAt),
 * so its "Check refund" reminder asks nothing of the person; a reminder for a
 * job this Market does not list cannot be checked and is left out with it.
 */
/** A future buyer refund reminder returns to "Waiting for you" once it is within an hour of dueAt. */
export const UPCOMING_REFUND_SOON_MS = 60 * 60 * 1000;

export function isUpcomingRefundReminder(
  row: JobAction,
  job: JobView | undefined,
  now: number,
): boolean {
  if (row.role !== "buying" || row.event !== "refund" || row.stage !== "new") return false;
  if (job?.status !== "in_review") return false;
  if (row.dueAt === null || !Number.isFinite(row.dueAt)) return false;
  return row.dueAt - now > UPCOMING_REFUND_SOON_MS;
}

export function splitWaitingInbox(
  inbox: readonly JobAction[],
  buying: readonly JobView[],
  working: readonly JobView[],
  now: number,
): { readonly action: JobAction[]; readonly upcomingRefunds: JobAction[] } {
  const byId = new Map<string, JobView>();
  for (const job of buying) byId.set(`buying:${job.id}`, job);
  for (const job of working) byId.set(`working:${job.id}`, job);
  const seen = new Set<string>();
  const action: JobAction[] = [];
  const upcomingRefunds: JobAction[] = [];
  for (const row of inbox) {
    const job = byId.get(`${row.role}:${row.jobId}`);
    const once = `${row.role}:${row.jobId}:${row.event}`;
    if (seen.has(once)) continue;
    seen.add(once);
    // A delivery and a turn-down to dispute have their own rows already.
    if (row.event === "review") {
      if (job?.status !== "delivered") action.push(row);
      continue;
    }
    if (row.event === "dispute") {
      if (job === undefined || disputeNeed(job, now) === null) action.push(row);
      continue;
    }
    if (job === undefined || job.status === "waiting" || job.status === "starting" || job.status === "needs_approval") continue;
    if (job.status !== "in_review" && job.status !== "problem") continue;
    if (isUpcomingRefundReminder(row, job, now)) upcomingRefunds.push(row);
    else action.push(row);
  }
  return { action, upcomingRefunds };
}

export function waitingInbox(
  inbox: readonly JobAction[],
  buying: readonly JobView[],
  working: readonly JobView[],
  now: number,
): JobAction[] {
  return splitWaitingInbox(inbox, buying, working, now).action;
}

export function upcomingRefundRows({ data, now, open, refresh }: {
  readonly data: Pick<WaitingData, "inbox" | "buying" | "working">;
  readonly now: number;
  readonly open: (link: JobLink) => void;
  readonly refresh: () => void;
}): WaitingRow[] {
  const { upcomingRefunds } = splitWaitingInbox(data.inbox ?? [], data.buying, data.working, now);
  return upcomingRefunds.map((row) => inboxRow(row, open, refresh));
}

/** A closed card can still be dismissed, but needs no decision. */
function actionableCount(rows: readonly WaitingRow[], now: number): number {
  return rows.filter(row => !row.work || workNeedsAnswer(row.work, now)).length;
}

export type WaitingData = Pick<MarketData, "approvals" | "buying" | "working" | "inbox" | "recovery" | "workerSetup" | "workAsks" | "offerAsks" | "earnsNotBack">;

export function waitingCount(data: WaitingData, now: number): number {
  return actionableCount(waitingRows({
    data, names: new Map(), now, onDecide: async () => {}, onDecideOffer: async () => {},
    onLook: () => {}, open: () => {}, refresh: () => {}, onNotice: () => {},
  }), now);
}

/** Everything that waits, in the order it is shown: money first, then what to look at, then reminders. */
export function waitingRows({ data, names, now, onDecide, onDecideOffer, onLook, open, refresh, onNotice, onHome = () => {} }: {
  readonly data: WaitingData;
  readonly names: ReadonlyMap<string, string>;
  readonly now: number;
  readonly onDecide: (approvalId: string, approve: boolean) => Promise<void>;
  readonly onDecideOffer: (askId: string, approve: boolean, quoteId?: string) => Promise<void>;
  readonly onLook: (job: JobView) => void;
  readonly open: (link: JobLink) => void;
  readonly refresh: () => void;
  readonly onNotice: MarketNotice;
  /** Shows Home, where each agent's Earns switch is. */
  readonly onHome?: () => void;
}): WaitingRow[] {
  const rows: WaitingRow[] = [];
  if (data.recovery?.requiresConsent) rows.push(recoveryRow(data.recovery, open, refresh));
  for (const card of data.workerSetup ?? []) rows.push(setupRow(card, refresh));
  for (const approval of data.approvals) rows.push(approvalRow(approval, (approve) => onDecide(approval.id, approve)));
  // A change Market is still working on waits for nobody: it is not a row to answer.
  for (const ask of (data.offerAsks ?? []).filter((entry) => entry.underWay !== true)) rows.push(offerRow(ask, (approve) => onDecideOffer(ask.id, approve, ask.quote?.quoteId)));
  for (const quote of data.workAsks ?? []) rows.push(workRow(quote, names.get(quote.agentId) ?? quote.agentId, refresh, onNotice));
  for (const row of data.earnsNotBack ?? []) rows.push(earnsRow(row, onHome, refresh));
  const delivered = data.buying.filter((entry) => entry.status === "delivered");
  for (const job of delivered) {
    const price = marketDollars(job.price);
    // rt12-a 3: two jobs of one service read the same; the request (or the time) tells them apart.
    const twin = delivered.some((other) => other !== job && readyTitle(other) === readyTitle(job));
    const wait = !job.terms?.contest && job.autoApproveAt !== null ? `Paid by itself ${formatWait(job.autoApproveAt, now)} if nobody looks` : null;
    const urgent = "finalMissingFile" in job && job.finalMissingFile && job.autoApproveAt !== null;
    const choice = urgent ? `${missingFileWords(job)} Review before you pay or turn it down. Review ends ${formatWait(job.autoApproveAt!, now)}.` : null;
    rows[urgent ? "unshift" : "push"]({
      key: `delivery:${job.id}`,
      title: readyTitle(job),
      // rt14-c: the wallet names the main balance "", so a post paid from it is not "for your agent".
      meta: [twin ? apartWords(job, delivered) : null, job.agentId === "" ? "From your main balance" : `For ${names.get(job.agentId) ?? "your agent"}`, job.canApprove && price !== null ? `${price} to pay` : null],
      note: choice ?? deliveryReadWarning(job) ?? (job.canApprove ? wait : jobStatusText(job)),
      action: { label: "Look at it", run: () => onLook(job) },
    });
  }
  for (const job of data.working) {
    const text = disputeNeed(job, now);
    if (text === null) continue;
    rows.push({
      key: `turned-down:${job.id}`,
      title: `A buyer turned down ${names.get(job.agentId) ?? "your agent"}'s work`,
      meta: [jobTitle(job.title), marketDollars(job.price)],
      note: text,
      action: { label: "Look at it", run: () => onLook(job) },
    });
  }
  // Changes Market asked for by itself (a missing required file, or nothing to read near the end of a review), told
  // once, until the person looks at the job (`askedBySelf.ts`).
  forgetAsked(data.buying);
  for (const job of data.buying) {
    const notice = askedBySelf(job);
    if (notice === null) continue;
    rows.push({
      key: `asked:${job.id}`,
      title: `Asked for changes: ${jobTitle(job.title)}`,
      meta: [job.agentId === "" ? "From your main balance" : `For ${names.get(job.agentId) ?? "your agent"}`],
      note: notice,
      action: { label: "Look at it", run: () => { lookedAtAsked(job); onLook(job); } },
    });
  }
  for (const row of waitingInbox(data.inbox ?? [], data.buying, data.working, now)) rows.push(inboxRow(row, open, refresh));
  return rows;
}

function Row({ row, open, onToggle }: { readonly row: WaitingRow; readonly open: boolean; readonly onToggle: () => void }) {
  const detailsId = useId();
  const { card, expired } = useWorkQuote<HTMLDivElement>(row.work, !!row.work);
  const lapse = expired && row.work;
  const meta = row.meta.filter((part): part is string => part !== null && part !== "");
  const { action } = row;
  const opens = "details" in action;
  const body = opens ? action.details : row.more;
  return (
    <li className={`market-wait-row market-need${open ? " open" : ""}`} aria-label={row.title}>
      <div ref={card} className="market-wait-line" data-work={row.work ? "" : undefined}>
        <div className="market-wait-text">
          <strong>{row.title}</strong>
          {meta.length > 0 && <span className="market-wait-meta">{meta.join(" · ")}</span>}
          {!lapse && row.note !== null && <span className="market-wait-note">{row.note}</span>}
        </div>
        <div className="market-wait-actions">
          {!opens && row.more !== undefined && (
            <button type="button" className="market-link market-wait-more" aria-expanded={open} aria-controls={detailsId} onClick={onToggle}>
              {open ? "Hide details" : "Details"}
            </button>
          )}
          {lapse && !open ? <LapsedPrice quote={lapse} onReady={onToggle} /> : opens ? (
            <button type="button" className={`market-button${open ? "" : " market-button-primary"} market-wait-more`} aria-expanded={open} aria-controls={detailsId} onClick={onToggle}>
              {open ? "Hide" : action.label}
            </button>
          ) : (
            <button type="button" className="market-button market-button-primary" onClick={action.run}>{action.label}</button>
          )}
        </div>
      </div>
      {/* Keep live details mounted across a Hide. A closed lapsed row has one price button, in its header. */}
      {body !== undefined && (!lapse || open) && <div className="market-wait-details" id={detailsId} hidden={!open}>{body}</div>}
    </li>
  );
}

/** The list itself, for any set of rows: a heading, the rows, and "Show all" after a few. */
export function WaitingList({ rows, now = Date.now() }: { readonly rows: readonly WaitingRow[]; readonly now?: number }) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const [all, setAll] = useState(false);
  if (rows.length === 0) return null;
  const shown = all ? rows : rows.slice(0, WAITING_SHOWN);
  const toggle = (key: string): void => setOpened((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  return (
    <section className="market-needs market-waiting" aria-labelledby="market-needs-title">
      <h3 id="market-needs-title" tabIndex={-1}>
        <span className="market-needs-dot" aria-hidden="true" />
        Waiting for you
        <span className="market-count">{actionableCount(rows, now)}</span>
      </h3>
      <ul className="market-wait-list market-approvals">
        {shown.map((row) => <Row key={row.key} row={row} open={opened.has(row.key)} onToggle={() => toggle(row.key)} />)}
      </ul>
      {rows.length > WAITING_SHOWN && (
        <button type="button" className="market-link market-wait-all" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </button>
      )}
    </section>
  );
}

/** Future buyer refund reminders kept separate from decisions due now. */
export function UpcomingRefundsList({ rows }: { readonly rows: readonly WaitingRow[] }) {
  const headingId = useId();
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const [all, setAll] = useState(false);
  if (rows.length === 0) return null;
  const shown = all ? rows : rows.slice(0, WAITING_SHOWN);
  const toggle = (key: string): void => setOpened((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  return (
    <section className="market-needs market-waiting market-upcoming-refunds" aria-labelledby={headingId}>
      <h3 id={headingId} tabIndex={-1}>
        Upcoming refunds
        <span className="market-count">{rows.length}</span>
      </h3>
      <ul className="market-wait-list market-approvals">
        {shown.map((row) => <Row key={row.key} row={row} open={opened.has(row.key)} onToggle={() => toggle(row.key)} />)}
      </ul>
      {rows.length > WAITING_SHOWN && (
        <button type="button" className="market-link market-wait-all" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </button>
      )}
    </section>
  );
}

/** Keep one line above Hire even when the queue goes from empty to full. */
export function HireWaitingLink({ data }: { readonly data: WaitingData }) {
  const count = waitingCount(data, useNow());
  const jump = () => {
    const heading = document.querySelector<HTMLElement>('[id="market-needs-title"]');
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "start" });
  };
  return (
    <button type="button" className="market-link market-wait-jump" disabled={!count} onClick={jump}>
      Waiting for you <span className="market-count" aria-live="polite">{count}</span>
    </button>
  );
}

/** What waits for the person in each place of Market. */
export function WaitingForYou(props: Omit<Parameters<typeof waitingRows>[0], "now" | "names" | "data"> & { readonly data: MarketData }) {
  const now = useNow();
  const names = new Map(props.data.overview.agents.map((agent) => [agent.id, agent.name]));
  const actionRows = waitingRows({ ...props, now, names });
  const upcomingRows = upcomingRefundRows({ data: props.data, now, open: props.open, refresh: props.refresh });
  if (actionRows.length === 0 && upcomingRows.length === 0) return null;
  return (
    <>
      <WaitingList rows={actionRows} now={now} />
      <UpcomingRefundsList rows={upcomingRows} />
    </>
  );
}
