/**
 * "Waiting for you": everything in Market that waits for the person, in one
 * list in Notifications.
 *
 * One row per item: what it is, who asks, the amount in dollars and one main
 * action. Anything that moves money opens with Review, which shows the very
 * card that asks today (its quote, its figures, its checks and its yes) under
 * the row; a delivery or a turn-down opens its job. After a few rows the rest
 * wait behind "Show all".
 *
 * Only how things look and where they sit lives here: every approval, quote,
 * check and idempotency key stays in the card that owns it.
 */
import { shownPrice } from "./displayAmount.js";
import { operations, submission, useSubmissions, failedSubmissions } from "../../marketSubmissions.js";
import { jobTitle } from "../../../../shared/jobTitle.js";
import { MarketBoundary } from "./MarketBoundary.js";
import { useId, useRef, useState, type ReactNode } from "react";
import type { JobLink, RecoveryView, JobAction } from "../../../../vendor/agenc-wallet/business.js";
import { formatUsd, formatWait, USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { ApprovalView, JobView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { setupCardId, versionWords, type MarketOfferAsk, type WorkerSetupCard } from "../../../../shared/market.js";
import { marketMessage, setEarning, useNow, type EarnsNotBackRow, type MarketData } from "../../market.js";
import { deliveryReadWarning, missingFileWords } from "../../../../shared/deliveryUnread.js";
import { askedBySelf, forgetAsked, lookedAtAsked } from "./askedBySelf.js";
import { BusinessRestore } from "./BusinessRestore.js";
import { InboxDetails, inboxLine } from "./JobInbox.js";
import { WorkApproval } from "./MarketWorkerJobs.js";
import { useWorkQuote, workNeedsAnswer, workSlot } from "./workQuoteExpiry.js";
import { ApprovalCard, CardReadyNote, LapsedPrice, OfferAskCard, useButtonMovement, useCardGuard, useFocusBack } from "./parts.js";
import { shortApprovalCard } from "./chatCardWords.js";
import { disputeNeed, jobStatusText } from "./turnDown.js";
import { lastTryWords } from "./roomResultWords.js";
import type { MarketNotice } from "./takeWords.js";
import { WorkerSetup } from "./WorkerSetup.js";
import { whenWords } from "./JobTerms.js";
import { renewalDue, renewalLine, RenewButton, RENEW_LABEL } from "./OfferRenewal.js";
import "./waiting.css";

/** How many rows show before "Show all". */
export const WAITING_SHOWN = 12;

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
  readonly action: { readonly label: string; readonly run: () => void } | { readonly label: string; readonly details: ReactNode }
    | { readonly label: string; readonly button: ReactNode };
  /** What else there is, opened with Details when the main action does something else. */
  readonly more?: ReactNode;
  /** The yes was given and is being carried out: shown, but it asks for nothing and is not counted. */
  readonly running?: boolean;
}

/** A delivery waiting to be looked at. A request's title is its first words, not a name. */
export function readyTitle(job: JobView): string {
  if (job.terms?.contest) return `Contest entries for ${jobTitle(job.title)}`;
  return job.kind === "request" ? `Delivered: ${jobTitle(job.title)}` : `${jobTitle(job.title)} is ready`;
}

function requestWords(entry: JobView): string {
  const line = (entry.request ?? "").replace(/\s+/g, " ").trim();
  return line.length > 40 ? line.slice(0, 40).replace(/\s+\S*$/, "") + "..." : line;
}

/** Compare what will actually be shown. Index each delivery once, including when many share a title. */
function deliveryGroups(jobs: readonly JobView[]) {
  const groups = new Map<string, Set<JobView>>();
  for (const job of jobs) {
    const title = readyTitle(job);
    let group = groups.get(title);
    if (!group) {
      group = new Set();
      groups.set(title, group);
    }
    group.add(job);
  }
  return groups;
}

function requestCounts(group: Iterable<JobView>) {
  const counts = new Map<string, number>();
  for (const job of group) {
    const words = requestWords(job);
    counts.set(words, (counts.get(words) ?? 0) + 1);
  }
  return counts;
}

/** A request's first words, or the time when even those words would look the same. */
function requestHint(job: JobView, counts: ReadonlyMap<string, number>): string {
  const mine = requestWords(job);
  if (mine && counts.get(mine) === 1) return "Asked for: " + mine;
  return (job.kind === "request" ? "Posted " : "Hired ") + whenWords(job.createdAt);
}

export function apartWords(job: JobView, others: readonly JobView[]): string {
  const title = readyTitle(job);
  const group = new Set(others.filter(other => readyTitle(other) === title));
  return requestHint(job, requestCounts(group.add(job)));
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
  const price = shownPrice(approval.price);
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
  const reward = shownPrice(quote.job.reward);
  return {
    key: `work:${workSlot(quote)}`,
    work: quote,
    title: `${quote.job.cleanup ? "Close an overdue job" : WORK_TITLES[quote.action]}: ${jobTitle(quote.job.title)}`,
    meta: [`${name} asks`, reward === null ? null : `${reward} pay`],
    // A card that comes back after a try that did not go through says so first (0.1.23).
    note: lastTryWords(quote.lastTry) ?? (quote.action !== "submit" ? null
      : quote.job.proposal ? "Agent proposal. Review it before replacing your work."
      : quote.job.ownDeliveryText !== undefined ? "Your delivery is ready for review." : "The room's result is ready."),
    action: { label: "Review", details: <WorkApproval key={quote.id} quote={quote} name={name} refresh={refresh} onNotice={onNotice} /> },
  };
}

function setupRow(card: WorkerSetupCard, refresh: () => void): WaitingRow {
  const total = card.funding ? shownPrice(card.funding.totalFromMain) : null;
  return {
    key: `setup:${setupCardId(card)}`,
    title: card.paid ? `Set up ${card.paid.name} for paid jobs` : `Set up ${card.name} to take work`,
    meta: [`${card.name} asks`, total === null ? null : `${total} from your balance`],
    // Market starts its money service again while it carries out the yes, which closes this row.
    note: card.preparing ? "Setting up now. This can take a few minutes." : null,
    running: card.preparing === true,
    action: { label: card.preparing ? "Details" : "Review", details: <WorkerSetup card={card} refresh={refresh} /> },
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
  const keep = useFocusBack(busy);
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
      <button type="button" className="market-button" disabled={busy} onClick={event => { keep(event); keepOff(); }}>Keep Earns off</button>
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
    action: { label: "Open Home", run: () => onHome() },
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
export function waitingInbox(
  inbox: readonly JobAction[],
  buying: readonly JobView[],
  working: readonly JobView[],
  now: number,
): JobAction[] {
  if (inbox.length === 0) return [];
  // Keep only jobs named by a reminder. Buyer and worker lists can
  // contain the same ID, and the last matching row wins within a list.
  const buyers = new Map<string, JobView | undefined>();
  const workers = new Map<string, JobView | undefined>();
  for (const row of inbox) (row.role === "buying" ? buyers : workers).set(row.jobId, undefined);
  if (buyers.size) {
    for (const job of buying) if (buyers.has(job.id)) buyers.set(job.id, job);
  }
  if (workers.size) {
    for (const job of working) if (workers.has(job.id)) workers.set(job.id, job);
  }
  const seen = new Set<string>();
  return inbox.filter((row) => {
    const job = (row.role === "buying" ? buyers : workers).get(row.jobId);
    const once = `${row.role}:${row.jobId}:${row.event}`;
    if (seen.has(once)) return false;
    seen.add(once);
    // A delivery has its own row. An older inbox can still ask about one already answered.
    if (row.event === "review") return !job || !["delivered", "paid", "refunded", "changes_requested", "in_review"].includes(job.status);
    if (row.event === "dispute") return job === undefined || disputeNeed(job, now) === null;
    if (job === undefined || job.status === "waiting" || job.status === "starting" || job.status === "needs_approval") return false;
    return job.status === "in_review" || job.status === "problem";
  });
}

/** A closed card can still be dismissed, but needs no decision. */
function actionableCount(rows: readonly WaitingRow[], now: number): number {
  return rows.filter(row => !row.running && (!row.work || workNeedsAnswer(row.work, now))).length;
}

export type WaitingData = Pick<MarketData, "approvals" | "buying" | "working" | "inbox" | "recovery" | "workerSetup" | "workAsks" | "offerAsks" | "earnsNotBack">
  & { readonly overview?: MarketData["overview"] | null };

/** The tab badge is read on every App render, even outside Market. Select once
 * by the same rules as the list, without building cards, labels or callbacks. */
function waitingItems(data: WaitingData, now: number) {
  const disputes: { job: JobView; text: string }[] = [];
  for (const job of data.working) {
    if (submission(job)) continue;
    const text = disputeNeed(job, now);
    if (text !== null) disputes.push({ job, text });
  }
  // Changes requested by Market are shown once, until the person looks at the job.
  forgetAsked(data.buying);
  const notices: { job: JobView; notice: string }[] = [];
  const delivered: JobView[] = [];
  for (const job of data.buying) {
    if (job.status === "delivered" && !submission(job)) delivered.push(job);
    const notice = askedBySelf(job);
    if (notice !== null) notices.push({ job, notice });
  }
  return {
    failures: operations().filter(op => op.failure),
    recovery: data.recovery?.requiresConsent ? [data.recovery] : [],
    setup: data.workerSetup ?? [],
    approvals: data.approvals,
    offers: (data.offerAsks ?? []).filter(ask => ask.underWay !== true),
    work: data.workAsks ?? [],
    earns: data.earnsNotBack ?? [],
    renewals: (data.overview?.agents ?? []).flatMap(agent => agent.earn?.enabled && !agent.earn.retired
      ? (agent.earn.offers ?? []).filter(offer => renewalDue(offer, now)).map(offer => ({ agent, offer })) : []),
    failedJobs: failedSubmissions(data.buying, data.working),
    delivered, disputes, notices,
    inbox: waitingInbox(data.inbox ?? [], data.buying, data.working, now),
  };
}

export function waitingCount(data: WaitingData, now: number): number {
  // Each selected item has one row. Only a work card can be dismiss-only, only a setup can be under way.
  const { work, setup, ...groups } = waitingItems(data, now);
  const count = Object.values(groups).reduce((sum, group) => sum + group.length, 0);
  return count + setup.filter(card => !card.preparing).length + work.filter(quote => workNeedsAnswer(quote, now)).length;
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
  readonly onHome?: (service?: { agentId: string; offerId: string }) => void;
}): WaitingRow[] {
  const rows: WaitingRow[] = [];
  const items = waitingItems(data, now);
  for (const op of items.failures) rows.push({
    key: op.key, title: op.title, meta: [], note: op.failure ?? null,
    action: { label: "Check on Home", run: () => { onHome(); refresh(); } },
  });
  for (const state of items.recovery) rows.push(recoveryRow(state, open, refresh));
  for (const card of items.setup) rows.push(setupRow(card, refresh));
  for (const approval of items.approvals) rows.push(approvalRow(approval, (approve) => onDecide(approval.id, approve)));
  // A change Market is still working on waits for nobody: it is not a row to answer.
  for (const ask of items.offers) rows.push(offerRow(ask, (approve) => onDecideOffer(ask.id, approve, ask.quote?.quoteId)));
  for (const quote of items.work) rows.push(workRow(quote, names.get(quote.agentId) ?? quote.agentId, refresh, onNotice));
  for (const row of items.earns) rows.push(earnsRow(row, onHome, refresh));
  for (const { agent, offer } of items.renewals) rows.push({
    key: `renew:${agent.id}:${offer.id}`, title: offer.name, meta: [agent.name], note: renewalLine(agent.id, offer),
    action: offer.renewal === "refused"
      ? { label: "Edit on Home", run: () => onHome({ agentId: agent.id, offerId: offer.id }) }
      : { label: RENEW_LABEL, button: <RenewButton agentId={agent.id} agentName={agent.name} offer={offer} refresh={refresh} /> },
  });
  for (const { job, failure } of items.failedJobs) {
    rows.push({
      key: `check:${job.id}`, title: jobTitle(job.title), meta: [], note: failure,
      action: { label: "Check job", run: () => onLook(job) },
    });
  }
  const { delivered } = items;
  const hints = new Map<string, Map<string, number>>();
  for (const [title, group] of deliveryGroups(delivered)) {
    if (group.size > 1) hints.set(title, requestCounts(group));
  }
  // Previously each urgent row was prepended. Reverse them once to preserve that order.
  const urgentRows: WaitingRow[] = [];
  // rt14-c: the wallet names the main balance "", so what the person ordered is not "for your agent".
  const whose = (job: JobView) => job.agentId === "" ? "For you" : `For ${names.get(job.agentId) ?? "your agent"}`;
  for (const job of delivered) {
    const price = shownPrice(job.price);
    // rt12-a 3: two jobs of one service read the same; the request (or the time) tells them apart.
    const title = readyTitle(job);
    const counts = hints.get(title);
    const wait = !job.terms?.contest && job.autoApproveAt !== null ? `Paid by itself ${formatWait(job.autoApproveAt, now)} if nobody looks` : null;
    const urgent = "finalMissingFile" in job && job.finalMissingFile && job.autoApproveAt !== null;
    const choice = urgent ? `${missingFileWords(job)} Review before you pay or turn it down. Review ends ${formatWait(job.autoApproveAt!, now)}.` : null;
    (urgent ? urgentRows : rows).push({
      key: `delivery:${job.id}`,
      title,
      meta: [versionWords(job), counts ? requestHint(job, counts) : null, whose(job), job.canApprove && price !== null ? `${price} to pay` : null],
      note: choice ?? deliveryReadWarning(job) ?? (job.canApprove ? wait : jobStatusText(job)),
      action: { label: "Look at it", run: () => onLook(job) },
    });
  }
  for (const { job, text } of items.disputes) {
    rows.push({
      key: `turned-down:${job.id}`,
      title: `A buyer turned down ${names.get(job.agentId) ?? "your agent"}'s work`,
      meta: [jobTitle(job.title), shownPrice(job.price)],
      note: text,
      action: { label: "Look at it", run: () => onLook(job) },
    });
  }
  for (const { job, notice } of items.notices) {
    rows.push({
      key: `asked:${job.id}`,
      title: `Asked for changes: ${jobTitle(job.title)}`,
      meta: [whose(job)],
      note: notice,
      action: { label: "Look at it", run: () => { lookedAtAsked(job); onLook(job); } },
    });
  }
  for (const row of items.inbox) rows.push(inboxRow(row, open, refresh));
  return urgentRows.length ? urgentRows.reverse().concat(rows) : rows;
}

// A wallet event can remove the row before or after the reply. Only the row
// that still owns focus at removal hands it back to its tab.
function returnToNotifications(row: HTMLLIElement | null) {
  if (!row) return;
  return () => {
    if (!row.contains(document.activeElement)) return;
    const tab = row.closest(".market-workspace")?.querySelector<HTMLElement>('[id="market-tab-notifications"]');
    queueMicrotask(() => {
      if (tab?.getAttribute("aria-selected") === "true" && document.contains(tab) && !document.contains(row)
          && (!document.activeElement || document.activeElement === document.body || row.contains(document.activeElement)))
        tab.focus({ preventScroll: true });
    });
  };
}

function Row({ row, open, onToggle }: { readonly row: WaitingRow; readonly open: boolean; readonly onToggle: () => void }) {
  const detailsId = useId();
  const details = useRef<HTMLDivElement>(null);
  const place = useButtonMovement(details, open, "button");
  const guard = useCardGuard(place.moved);
  const { card, expired } = useWorkQuote<HTMLDivElement>(row.work, !!row.work);
  const lapse = expired && row.work;
  const meta = row.meta.filter((part): part is string => part !== null && part !== "");
  const { action } = row;
  const opens = "details" in action;
  const body = opens ? action.details : row.more;
  return (
    <li ref={returnToNotifications} className={`market-wait-row market-need${open ? " open" : ""}`} aria-label={row.title}>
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
            <button type="button" className={`market-button${open || row.running ? "" : " market-button-primary"} market-wait-more`} aria-expanded={open} aria-controls={detailsId} onClick={onToggle}>
              {open ? "Hide" : action.label}
            </button>
          ) : "button" in action ? action.button : (
            <button type="button" className="market-button market-button-primary" onClick={action.run}>{action.label}</button>
          )}
        </div>
      </div>
      {/* Keep live details mounted across a Hide. A closed lapsed row has one price button, in its header. */}
      {body !== undefined && (!lapse || open) && <div ref={details} className="market-wait-details" id={detailsId} hidden={!open}
        onClickCapture={event => {
          if (!open || !(event.target as Element).closest("button")) return;
          place.measure();
          if (!guard.take()) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}>
        {body}
        {guard.held && <CardReadyNote guard={guard} />}
      </div>}
    </li>
  );
}

/** The list itself, for any set of rows: a heading, the rows, and "Show all" after a few. */
export function WaitingList({ rows }: { readonly rows: readonly WaitingRow[] }) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const [all, setAll] = useState(false);
  if (rows.length === 0) return null;
  const shown = all ? rows : rows.slice(0, WAITING_SHOWN);
  const toggle = (key: string): void => setOpened((now) => {
    const next = new Set(now);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  return (
    <section className="market-needs market-waiting" aria-labelledby="market-needs-title">
      <h3 id="market-needs-title" tabIndex={-1}>
        <span className="market-needs-dot" aria-hidden="true" />
        Waiting for you
        <span className="market-count">{actionableCount(rows, Date.now())}</span>
      </h3>
      <ul className="market-wait-list market-approvals">
        {shown.map((row) => (
          <MarketBoundary key={row.key} what="This" of={row} row><Row row={row} open={opened.has(row.key)} onToggle={() => toggle(row.key)} /></MarketBoundary>
        ))}
      </ul>
      {rows.length > WAITING_SHOWN && (
        <button type="button" className="market-link market-wait-all" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </button>
      )}
    </section>
  );
}

/** The tab badge and inbox use the very same rows, including expired work. */
export function useWaitingRows(props: Omit<Parameters<typeof waitingRows>[0], "now" | "names" | "data"> & { readonly data: MarketData | null }) {
  const now = useNow();
  useSubmissions();
  if (!props.data) return { rows: [], count: 0 };
  const names = new Map(props.data.overview.agents.map((agent) => [agent.id, agent.name]));
  const rows = waitingRows({ ...props, data: props.data, now, names });
  // As the list's heading and the sidebar count: `now` can be half a minute behind a card that ran out.
  return { rows, count: actionableCount(rows, Date.now()) };
}

export function WaitingForYou(props: Parameters<typeof useWaitingRows>[0]) {
  const { rows } = useWaitingRows(props);
  return <WaitingList rows={rows} />;
}
