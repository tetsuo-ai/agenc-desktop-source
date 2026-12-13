/**
 * The renderer's view of the wallet: one hook for the Market panel (everything
 * on screen) and one for the app shell (just the requests waiting for a yes).
 *
 * Nothing here holds a key or builds a transaction. Every call goes to the
 * main process, which asks the wallet service as the wallet's owner.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MARKET_EARNING_SETTINGS_EVENT, type MarketHostState, type MarketNetwork, type MarketOfferAsk } from "../../shared/market.js";
import { timelineEnabled } from "./timeline.js";
import { formatUsd } from "../../vendor/agenc-wallet/format.js";
import type { MethodParams, MethodResult, WalletMethod } from "../../vendor/agenc-wallet/protocol.js";
import type {
  ActivityView,
  AgentView,
  ApprovalView,
  JobResult,
  JobView,
  Money,
  OfferView,
  WalletOverview,
  WorkerQuote,
} from "../../vendor/agenc-wallet/types.js";
import { APPROVAL_REQUIRED, fundingApprovalText, STILL_SAVING, type MarketEarnsNotBack } from "../../shared/market.js";
import { listAllJobs } from "../../shared/marketJobs.js";
import { noteMarketAnswer } from "./components/market/chatCardRecords.js";
import { READ_GAP_MS, rereadMs } from "./components/market/readPace.js";
import { isWindowVisible, onWindowShown } from "./windowVisibility.js";
import { marketPresence, onMarketScreenChange, watchMarketScreen } from "./marketPresence.js";
import { badgeGapMs, createReadGate, decisionWatched, PERSON_READ_GAP_MS, shownReadDue, type ReadGate } from "./readGate.js";

/** How often the open panel reads its figures again while reads succeed. */
export const PANEL_READ_MS = 20_000;
/** A window that comes back (or gets focus) reads again only when the last read is older than the panel's pace (`shownReadDue`). */

/** The panel's read pace in ms: the server's ask (kept to its safe range by the main process), else 20 s. */
export function panelReadMs(host: Pick<MarketHostState, "refreshSeconds">): number {
  const asked = host.refreshSeconds?.marketPanel;
  return typeof asked === "number" && Number.isFinite(asked) && asked >= PANEL_READ_MS / 1000 ? asked * 1000 : PANEL_READ_MS;
}

export class MarketError extends Error {
  readonly code: string;
  /**
   * True when the wallet's own sentence named an amount in SOL and that part
   * was left out (`marketMessage`): what is shown then says less than the
   * wallet did, and a screen that knows the amount in dollars says it instead.
   */
  readonly cut: boolean;
  /** Whether the wallet said the same request may work later; undefined when it did not say. */
  readonly retryable: boolean | undefined;
  /** The wallet's own sentence when the panel shows a plainer one in its place: for Details. */
  readonly detail: string | null;
  constructor(code: string, message: string, cut = false, more: { retryable?: boolean; detail?: string | null } = {}) {
    super(message);
    this.name = "MarketError";
    this.code = code;
    this.cut = cut;
    this.retryable = more.retryable;
    this.detail = more.detail ?? null;
  }
}

/** The wallet will not sign until the marketplace is on the revision it signs for, and that is coming. */
export const MARKET_UPDATING = "The marketplace is updating. Try again soon.";
/** The marketplace moved past the revision this build's wallet signs for: only an update helps. */
export const MARKET_NEEDS_UPDATE = "This version of AgenC no longer works with the marketplace. Update AgenC to keep using it.";
/** The wallet could not read which revision the marketplace is on, so it sent nothing. */
export const MARKET_UNREACHABLE = "Market could not reach the marketplace right now. Try again in a moment.";

/**
 * What the panel says for the wallet's revision gate, or null for any other
 * failure. Before it signs anything for the marketplace, the wallet reads the
 * revision the marketplace is on and refuses unless it is the one it signs
 * for: NOT_AVAILABLE, saying whether waiting helps (`retryable`), or a
 * retryable NETWORK when it could not read it. Its own sentences name program
 * revisions and signing, which stay behind Details.
 */
export function revisionGateText(error: { readonly code: string; readonly retryable?: boolean }): string | null {
  if (typeof error.retryable !== "boolean") return null;
  if (error.code === "NOT_AVAILABLE") return error.retryable ? MARKET_UPDATING : MARKET_NEEDS_UPDATE;
  if (error.code === "NETWORK" && error.retryable) return MARKET_UNREACHABLE;
  return null;
}

/** One request to the wallet, as its owner. Rejects with a sentence to show. */
export async function marketCall<M extends WalletMethod>(
  method: M,
  params: MethodParams<M>,
): Promise<MethodResult<M>> {
  const answer = await window.agenc.marketCall(method, params);
  if (!answer.ok) {
    const { code, retryable } = answer.error;
    const gate = revisionGateText(answer.error);
    if (gate !== null) throw new MarketError(code, gate, false, { retryable, detail: answer.error.message });
    const message = marketMessage(answer.error.message, "Market could not complete this request.");
    throw new MarketError(code, message, message !== answer.error.message, retryable === undefined ? {} : { retryable });
  }
  return answer.result as MethodResult<M>;
}

const OFF: MarketHostState = {
  status: "off",
  network: "mainnet",
  message: null,
  practiceAvailable: false,
  agentId: null,
};

export interface MarketData {
  readonly inbox?: readonly import("../../vendor/agenc-wallet/business.js").JobAction[];
  readonly recovery?: import("../../vendor/agenc-wallet/business.js").RecoveryView | null;
  readonly workerSetup?: readonly import("../../shared/market.js").WorkerSetupCard[];
  readonly overview: WalletOverview;
  readonly approvals: readonly ApprovalView[];
  /** Changes to services that chats' agents asked for, waiting for a yes (`market_offer`). */
  readonly workAsks?: readonly WorkerQuote[];
  readonly offerAsks?: readonly MarketOfferAsk[];
  /** Agents whose Earns could not come back on after Market started again, waiting for the person (0.1.22 H2). */
  readonly earnsNotBack?: readonly EarnsNotBackRow[];
  readonly buying: readonly JobView[];
  readonly working: readonly JobView[];
  /** An open row disagrees with its details. The panel can recheck just this list. */
  readonly recheckJobs?: (role: JobView["role"]) => void;
  readonly activity: readonly ActivityView[];
}

/** One agent whose Earns did not come back on (`MarketEarnsNotBack`), with what its row and its Off need. */
export interface EarnsNotBackRow extends MarketEarnsNotBack {
  readonly name: string;
  readonly minPayCents: number;
}

/**
 * The agents whose Earns the wallet would not switch back on after a stop, as
 * the main process keeps them, for the agents the wallet shows now: one that
 * is on again, retired or gone asks nothing. Never throws.
 */
export async function readEarnsNotBack(agents: readonly AgentView[]): Promise<readonly EarnsNotBackRow[]> {
  if (typeof window.agenc.marketEarnsNotBack !== "function") return [];
  let kept: readonly MarketEarnsNotBack[];
  try {
    kept = await window.agenc.marketEarnsNotBack();
  } catch {
    return [];
  }
  if (!Array.isArray(kept)) return [];
  return kept.flatMap((entry) => {
    const agent = agents.find((candidate) => candidate.id === entry.agentId);
    return agent === undefined || agent.earn.enabled || agent.earn.retired === true ? []
      : [{ ...entry, name: agent.name, minPayCents: agent.earn.minPayCents }];
  });
}

export interface MarketPanelState {
  readonly host: MarketHostState;
  /** Null until the first successful read. */
  readonly data: MarketData | null;
  /** Why the last read failed, when it did. */
  readonly loadError: string | null;
  readonly refresh: () => void;
  readonly setNetwork: (network: MarketNetwork) => Promise<void>;
  readonly retry: () => Promise<void>;
}

/**
 * Changes to services that chats' agents asked for and that wait for the
 * person's yes. They are kept by the main process, not the wallet.
 */
export async function readOfferAsks(): Promise<readonly MarketOfferAsk[]> {
  if (typeof window.agenc.marketOfferAsks !== "function") return [];
  try {
    return await window.agenc.marketOfferAsks();
  } catch {
    return [];
  }
}

/**
 * The person's answer to a service change an agent asked for. A yes makes the change; a refusal is said on the card.
 * "under-way": Market is still working on the change (a listing's check takes minutes); the card keeps saying so and
 * learns how it ended (`readOfferOutcome`).
 */
export async function decideOfferAsk(askId: string, approve: boolean, quoteId?: string): Promise<void | "under-way"> {
  const answer = await window.agenc.marketDecideOfferAsk(askId, approve, quoteId);
  if (!answer.ok) {
    throw new MarketError(answer.stillSaving === true ? STILL_SAVING : "REFUSED", marketMessage(answer.message, "Market could not complete this request."));
  }
  return answer.underWay === true ? "under-way" : undefined;
}

/** What became of a request that left the queue, in its own words, or null when nothing is kept. */
export async function readOfferOutcome(askId: string): Promise<{ readonly ok: boolean; readonly words: string } | null> {
  try {
    return (await window.agenc.marketOfferOutcome?.(askId)) ?? null;
  } catch {
    return null;
  }
}

/**
 * Restart Market's service, to end the wait on a change it never answered
 * (`STILL_SAVING`). The main process refuses while an agent is doing a paid
 * job, or when Market cannot say whether one is, with a sentence to show.
 */
export async function restartWallet(): Promise<void> {
  const answer = await window.agenc.marketRestartWallet();
  if (!answer.ok) throw new MarketError("NOT_RESTARTED", answer.message);
}

export async function readApprovalQueue(): Promise<{ approvals: ApprovalView[] }> {
  const approvals: ApprovalView[] = [];
  let after: string | undefined;
  do {
    const page = await marketCall("approvals.page", after ? { after } : {}).catch(error => {
      // Older services still support read-only Market while spending is gated.
      if (!after && error instanceof MarketError && error.code === "BAD_REQUEST") return null;
      throw error;
    });
    if (!page) return marketCall("approvals.list", {});
    for (let start = 0; start < page.entries.length; start += 4) {
      const quotes = await Promise.all(page.entries.slice(start, start + 4).map(({ id }) =>
        marketCall("approvals.get", { approvalId: id })));
      approvals.push(...quotes.filter(reply => reply.status === "pending").map(reply => reply.approval));
    }
    after = page.next ?? undefined;
  } while (after);
  return { approvals };
}

type MarketApproval = ApprovalView & { readonly keepsServiceMoney?: true };

function approvalsWithServiceMoney(approvals: readonly ApprovalView[], agents: readonly AgentView[]): MarketApproval[] {
  const reserving = new Set(agents.filter(agent => agent.earn?.enabled && agent.earn.offers?.some(offer =>
    offer.listed && offer.status === "live")).map(agent => agent.id));
  return approvals.map(approval => reserving.has(approval.agentId) && approval.fromMain.lamports !== "0"
    ? { ...approval, keepsServiceMoney: true } : approval);
}

export function servicePaymentNote(approval: MarketApproval): string | null {
  return approval.keepsServiceMoney
    ? `Paid from your main balance. ${approval.agentName}'s service needs money set aside for its next job.` : null;
}

function legacyBusiness(error: unknown): undefined {
  if (error instanceof MarketError && ["BAD_REQUEST","NOT_ALLOWED","UNSUPPORTED"].includes(error.code)) return undefined;
  throw error;
}

/**
 * `fresh` asks the wallet to read balances now: on view open, window shown, Refresh and after the person's own
 * action. The timer's reads leave it out, so the wallet may answer from its 60 s cache (0.1.28).
 */
async function readAll(fresh = false): Promise<MarketData> {
  const [overview, approvals, buying, working, activity] = await Promise.all([
    marketCall("overview", fresh ? { fresh: true } : {}),
    readApprovalQueue(),
    listJobs("buying"),
    listJobs("working"),
    marketCall("activity.list", { limit: 30 }),
  ]);
  const [inbox, recovery, workerSetup] = overview.businessVersion === 1 ? await Promise.all([
    businessCall("jobs.inbox", {}).catch(legacyBusiness),
    businessCall("business.status", {}).catch(legacyBusiness),
    businessCall("work.setupPending", {}).catch(legacyBusiness),
  ]) : [];
  const workAsks = overview.capabilities?.includes("chosen-work") ? await marketCall("work.pending", {}) : [];
  // Read last, once the wallet answered: never older than the figures around them (0.1.19 D2).
  const offerAsks = await readOfferAsks();
  const earnsNotBack = await readEarnsNotBack(overview.agents ?? []);
  return {
    ...(inbox && {inbox: inbox.actions}), ...(recovery !== undefined && {recovery}), ...(workerSetup && {workerSetup}),
    overview,
    workAsks,
    approvals: approvalsWithServiceMoney(approvals.approvals, overview.agents ?? []),
    offerAsks,
    earnsNotBack,
    buying: buying.jobs,
    working: working.jobs,
    activity: activity.activity,
  };
}

/**
 * What the panel showed last, kept while the app runs: opening Market again
 * shows it at once and reads it again behind it, instead of starting from
 * nothing every time (product decision, 2026-11-18: "every time I click Market I see
 * loading"). Figures are kept with the network they belong to.
 */
let shownHost: MarketHostState | null = null;
const unread: Pick<MarketPanelState, "data" | "loadError"> = { data: null, loadError: null };
let shownRead = unread;

function resting(): boolean {
  return !isWindowVisible() || (shownHost?.backgroundPolling === false && !document.hasFocus());
}

/** Run one read when due. If the window is resting then, wait for it to come back without polling. */
export function scheduleMarketRead(ms: number, read: () => void): () => void {
  let offShown: (() => void) | undefined;
  const run = () => {
    if (resting()) {
      offShown ??= onWindowShown(run);
      return;
    }
    offShown?.();
    offShown = undefined;
    read();
  };
  const timer = setTimeout(run, Math.min(2_147_483_647, ms));
  return () => { clearTimeout(timer); offShown?.(); };
}

/**
 * Set once Market was read before it was opened (`warmMarketPanel`): the
 * panel then opens on what was read and reads it again in place, with the
 * timeline switch on or off.
 */
let warmed = false;
/** Whether the panel opens on what was read last. */
function keepsShown(): boolean {
  return warmed || timelineEnabled();
}

/** For tests: forget what the panel showed. */
export function forgetMarketPanel(): void {
  shownHost = null;
  shownRead = unread;
  warmed = false;
}

/**
 * Read what the Market panel shows before it is opened, once the host is
 * ready (`warmStart.ts`). Only reads. A read that fails leaves nothing behind,
 * so the panel opens as it does without it. Resolves true when it was read.
 */
export async function warmMarketPanel(state: MarketHostState): Promise<boolean> {
  if (state.status !== "ready") return false;
  try {
    const data = await readAll();
    if (data.overview.network !== state.network) return false;
    shownHost = state;
    shownRead = { data, loadError: null };
    warmed = true;
    return true;
  } catch {
    return false;
  }
}

/** Everything the Market panel shows, kept fresh while the panel is open. */
export function useMarketPanel(): MarketPanelState {
  // Timeline switch, or Market read before it was opened: otherwise the panel starts from nothing, as on main.
  const [host, setHostState] = useState<MarketHostState>(() => (keepsShown() ? shownHost : null) ?? OFF);
  const [read, setRead] = useState(() =>
    keepsShown() && shownRead.data?.overview.network === host.network ? shownRead : unread);
  const reading = useRef(false);
  const again = useRef(false);
  const alive = useRef(true);
  /** Panel reads that failed (or came back offline) in a row (0.1.20 D4: back off while they fail). */
  const failures = useRef(0);
  /**
   * When the last panel read began, then when it ended: a wallet event reads no sooner than the timer would
   * (review 30, MAJOR 4; review 32, MAJOR 1).
   */
  const lastRead = useRef(Number.NEGATIVE_INFINITY);
  const lastFullRead = useRef(Number.NEGATIVE_INFINITY);
  const recheckJobs = useRef<MarketData["recheckJobs"]>(undefined);
  /** Sets the panel's next timed read from when the last read ended (the effect below owns the timer). */
  const reschedule = useRef<(() => void) | null>(null);
  const network = useRef<MarketNetwork>(host.network);
  const ready = useRef(host.status === "ready");
  /** How often the panel reads again, as AgenC's server asks (host state). */
  const panelMs = useRef(panelReadMs(host));
  const setHost = useCallback((state: MarketHostState) => {
    shownHost = state;
    panelMs.current = panelReadMs(state);
    if (network.current !== state.network) setRead(unread);
    network.current = state.network;
    ready.current = state.status === "ready";
    setHostState(state);
  }, []);
  useEffect(() => { shownRead = read; }, [read]);

  /**
   * The service changes waiting for the person, read on their own and put in place of the ones shown (0.1.19 D2):
   * they live in the main process, so a wallet read that fails or takes minutes never leaves an old copy of one,
   * with its buttons, after it went under way or ended.
   */
  const offerReading = useRef(false);
  const offerAgain = useRef(false);
  const readOffers = useCallback(() => {
    if (!ready.current) return;
    if (offerReading.current) {
      offerAgain.current = true;
      return;
    }
    offerReading.current = true;
    const requestedNetwork = network.current;
    void readOfferAsks().then((offerAsks) => {
      if (!alive.current || !ready.current || network.current !== requestedNetwork) return;
      setRead((last) => last.data === null || last.data.overview.network !== requestedNetwork ? last : { ...last, data: { ...last.data, offerAsks } });
    }).finally(() => {
      offerReading.current = false;
      if (offerAgain.current && alive.current) {
        offerAgain.current = false;
        readOffers();
      }
    });
  }, []);

  const againFresh = useRef(false);
  /** An event the person must see came during a read: the next read comes `PERSON_READ_GAP_MS` after it, not at the pace. */
  const soonNext = useRef(false);
  /** One panel read; `fresh` only when the person (or the window coming back) asks for figures right now. */
  const refreshWith = useCallback((fresh: boolean, jobsOnly?: JobView["role"]) => {
    if (reading.current) {
      if (jobsOnly) return;
      again.current = true;
      if (fresh) againFresh.current = true;
      return;
    }
    reading.current = true;
    lastRead.current = Date.now();
    const requestedNetwork = network.current;
    const stillCurrent = () => alive.current && ready.current && network.current === requestedNetwork;
    const request = jobsOnly
      ? listJobs(jobsOnly).then(({ jobs }) => {
          if (!stillCurrent()) return;
          setRead(last => last.data?.overview.network === requestedNetwork
            ? { ...last, data: { ...last.data, [jobsOnly]: jobs } } : last);
        }, () => { failures.current++; })
      : readAll(fresh).then(
        (next) => {
          // The wallet answers offline when the network did not answer it: the same back-off as a failure.
          failures.current = next.overview.offline === true ? failures.current + 1 : 0;
          if (stillCurrent() && next.overview.network === requestedNetwork) {
            setRead({ data: next, loadError: null });
          }
        },
        (error: unknown) => {
          failures.current++;
          if (stillCurrent()) {
            const loadError = error instanceof Error ? error.message : "Market did not answer.";
            setRead((last) => ({ ...last, loadError }));
            // The wallet's figures stay as they were; the requests waiting for the person do not (0.1.19 D2).
            readOffers();
          }
        },
      );
    void request.finally(() => {
      reading.current = false;
      // The pace runs from the end too, as the timer's does: an event just after a slow read is not read at once
      // because the read began long ago (review 32, MAJOR 1).
      lastRead.current = Date.now();
      if (!jobsOnly) lastFullRead.current = lastRead.current;
      if (again.current && alive.current) {
        again.current = false;
        const wanted = againFresh.current;
        againFresh.current = false;
        refreshWith(wanted);
        return;
      }
      reschedule.current?.();
    });
  }, []);
  /** What a screen calls: the person's own action or the Refresh button, so the figures are never 60 s old. */
  const refresh = useCallback(() => refreshWith(true), [refreshWith]);

  useEffect(() => {
    alive.current = true;
    const stopWatching = watchMarketScreen();
    void window.agenc.marketState(true).then(
      (state) => {
        if (alive.current) setHost(state);
      },
      () => {
        if (alive.current) {
          setHost({ ...OFF, status: "unavailable", message: "Market only works on the computer your agents run on." });
        }
      },
    );
    const offState = window.agenc.onMarketState((state) => setHost(state));
    // Fresh figures while Market runs: one timer, 20 s after the last read ended, later while reads fail or come
    // back offline (`rereadMs`, 0.1.20 D4). A request to Market that is down starts it again (and with real money
    // reads the key from the keychain), so only Try again does that, never this timer.
    let tick: ReturnType<typeof setTimeout> | null = null;
    let due = Number.POSITIVE_INFINITY;
    let correction: JobView["role"] | undefined;
    const canCorrect = () => ready.current && !reading.current && !failures.current &&
      !shownHost?.agencLimitReached && !shownHost?.refreshesSlower;
    const arm = (ms: number, jobsOnly?: JobView["role"]): void => {
      if (tick !== null) clearTimeout(tick);
      correction = jobsOnly;
      due = Date.now() + ms;
      tick = setTimeout(() => {
        tick = null;
        due = Number.POSITIVE_INFINITY;
        // A hidden or minimized window reads nothing and arms nothing: the window coming back reads once
        // (0.1.28; the main window keeps its timers running, so the browser does not slow this one).
        if (resting()) {
          sleeping = true;
          return;
        }
        if (correction) {
          if (canCorrect()) refreshWith(false, correction);
          else if (!reading.current) next();
        } else if (ready.current) refreshWith(false);
        else next();
      }, ms);
    };
    let sleeping = false;
    const offShown = onWindowShown(() => {
      if (!alive.current || resting()) return;
      // Back on screen: one read when the timer slept or the last read is old, then the usual pace.
      if (!shownReadDue(Date.now(), lastRead.current, sleeping, rereadMs(panelMs.current, failures.current))) return;
      sleeping = false;
      readOffers();
      if (ready.current) refreshWith(true);
      else next();
    });
    const next = (): void => {
      if (soonNext.current) {
        soonNext.current = false;
        arm(Math.max(150, lastRead.current + PERSON_READ_GAP_MS - Date.now()));
        return;
      }
      const pace = rereadMs(panelMs.current, failures.current);
      // A list correction leaves the regular panel read due at its original time, subject to the gap.
      const elapsed = lastRead.current === lastFullRead.current ? 0 : lastRead.current - lastFullRead.current;
      arm(Math.max(READ_GAP_MS, pace - elapsed));
    };
    // Share the panel timer and single flight. A pending full read always wins a tie.
    recheckJobs.current = role => {
      if (!canCorrect()) return;
      const now = Date.now();
      const at = Math.max(now, lastRead.current + READ_GAP_MS);
      if (at < due) arm(at - now, role);
    };
    // The wallet says something changed: the same timer reads sooner, never a second one (review 30, MAJOR 4). An
    // earning agent's job events came every few seconds, each a whole panel read 150 ms later, failures or not.
    // Now a read waits at least `READ_GAP_MS` from when the last one began, and while reads fail as long as the
    // timer would (its back-off). Events meanwhile join that one read.
    const offEvent = window.agenc.onMarketEvent((event) => {
      // Hidden: the change is read when the window comes back.
      if (resting()) {
        sleeping = true;
        return;
      }
      readOffers();
      // What the person must see or act on (an approval event, or any event while a yes on a work card is out or just
      // answered: a take or submit that did not go through brings its card back) is read within about 2 s of the event,
      // with the same single flight and one trailing read. The rest of the churn keeps the server's pace.
      const soon = event.type === "approval" || decisionWatched();
      // A read under way takes the change in with its end, which sets the next timed read (review 32, MAJOR 1):
      // arming now, once a slow read has run past the pace, started a second read straight after it.
      if (reading.current) {
        if (soon) soonNext.current = true;
        return;
      }
      if (soon) {
        // Even a timer due in the next 150 ms must include the new approval.
        correction = undefined;
        const at = Math.max(Date.now() + 150, lastRead.current + PERSON_READ_GAP_MS);
        if (at < due) arm(at - Date.now());
        return;
      }
      // The server's slower pace holds back the timer, not wallet events: an event costs no read by itself and the
      // 0.1.28 wallet answers the overview behind it from its cache (review D3).
      // Never under the server's panel pace (0.1.29: events came every 10 s while the server asked for 20 s or more).
      const pace = rereadMs(panelMs.current, failures.current);
      const at = Math.max(Date.now() + 150, lastRead.current + pace);
      if (at < due) arm(at - Date.now());
    });
    reschedule.current = next;
    next();
    return () => {
      reschedule.current = null;
      recheckJobs.current = undefined;
      alive.current = false;
      stopWatching();
      offState();
      offEvent();
      offShown();
      if (tick !== null) clearTimeout(tick);
    };
  }, [refreshWith, setHost, readOffers]);

  useEffect(() => {
    if (host.status === "ready") refresh();
    else setRead(unread);
  }, [host.status, host.network, refresh]);

  const setNetwork = useCallback(async (next: MarketNetwork) => {
    setRead(unread);
    setHost(await window.agenc.marketSetNetwork(next));
  }, [setHost]);
  const retry = useCallback(async () => {
    setHost(await window.agenc.marketRetry());
  }, [setHost]);

  // Keep the callback local to this mount, out of the cached panel snapshot.
  const data = useMemo(() => read.data && { ...read.data, recheckJobs: (role: JobView["role"]) => recheckJobs.current?.(role) }, [read.data]);
  return { host, data, loadError: read.loadError, refresh, setNetwork, retry };
}

/**
 * Jobs that wait for the person: deliveries to look at, and buyers'
 * turn-downs of their agents' work they may still dispute. The wallet says
 * when a dispute may still be filed (`canDispute`), until its time runs out.
 */
export function jobsWaitingForPerson(buying: readonly JobView[], working: readonly JobView[]): number {
  return buying.filter((job) => job.status === "delivered").length + working.filter((job) => job.canDispute === true).length;
}

export function marketWaitingCount(pending: Pick<ReturnType<typeof useMarketApprovals>, "approvals" | "workAsks" | "offerAsks" | "deliveries"> & {workerSetup?:readonly unknown[]}) {
  return (pending.workerSetup?.length ?? 0) + pending.approvals.length + pending.offerAsks.filter((ask) => ask.underWay !== true).length + pending.workAsks.length + pending.deliveries;
}

/**
 * The requests waiting for a yes, for the app shell: a badge on the sidebar
 * and a card over whatever the person is doing. It never starts the wallet.
 */
/** How long the waiting cards wait for one read of the wallet before they read again. */
export const QUEUE_READ_MS = 30_000;
let queueReadMs = QUEUE_READ_MS;
/** For tests: a shorter bound. Returns the one it replaced. */
export function setQueueReadMsForTests(ms: number): number {
  const before = queueReadMs;
  queueReadMs = ms;
  return before;
}

export function useMarketApprovals(enabled: boolean): {
  readonly approvals: readonly ApprovalView[];
  readonly workAsks: readonly WorkerQuote[];
  readonly workerSetup: readonly import("../../shared/market.js").WorkerSetupCard[];
  /** Service changes chats' agents asked for, waiting for a yes. */
  readonly offerAsks: readonly MarketOfferAsk[];
  /** Agents whose Earns could not come back on after Market started again (0.1.22 H2). */
  readonly earnsNotBack: readonly EarnsNotBackRow[];
  readonly decideOffer: (askId: string, approve: boolean, quoteId?: string) => Promise<void | "under-way">;
  /**
   * Finished work waiting for the person to look at it, and buyers'
   * turn-downs of their agents' work they may still dispute.
   */
  readonly deliveries: number;
  /**
   * The jobs and reminders "Waiting for you" draws its rows from, so the
   * sidebar badge counts the same rows (`waitingCount`).
   */
  readonly buying: readonly JobView[];
  readonly working: readonly JobView[];
  readonly inbox: readonly import("../../vendor/agenc-wallet/business.js").JobAction[];
  readonly recovery: import("../../vendor/agenc-wallet/business.js").RecoveryView | null;
  readonly decide: (approvalId: string, approve: boolean) => Promise<void>;
  /** Card id to the chat that asked for it, so each card is drawn in its own chat (`chatCards.ts`). */
  readonly chats: Readonly<Record<string, string>>;
  /** Agent id to its name, from the same overview read (rt16-a 4: a worker card's record says whose it was). */
  readonly agentNames: Readonly<Record<string, string>>;
} {
  const [agentNames, setAgentNames] = useState<Readonly<Record<string, string>>>({});
  const [chats, setChats] = useState<Readonly<Record<string, string>>>({});
  const [approvals, setApprovals] = useState<readonly ApprovalView[]>([]);
  const [workerSetup, setWorkerSetup] = useState<readonly import("../../shared/market.js").WorkerSetupCard[]>([]);
  const [workAsks, setWorkAsks] = useState<readonly WorkerQuote[]>([]);
  const [offerAsks, setOfferAsks] = useState<readonly MarketOfferAsk[]>([]);
  const [earnsNotBack, setEarnsNotBack] = useState<readonly EarnsNotBackRow[]>([]);
  const [deliveries, setDeliveries] = useState(0);
  const [jobs, setJobs] = useState<{
    readonly buying: readonly JobView[];
    readonly working: readonly JobView[];
    readonly inbox: readonly import("../../vendor/agenc-wallet/business.js").JobAction[];
    readonly recovery: import("../../vendor/agenc-wallet/business.js").RecoveryView | null;
  }>({ buying: [], working: [], inbox: [], recovery: null });
  const alive = useRef(true);

  const queueVersion = useRef(0);
  const readingQueue = useRef(false);
  const walletReady = useRef(false);
  const offerReading = useRef(false);
  const offerAgain = useRef(false);
  /** Wallet reads given up on that have not answered yet, and whether one more read waits for the first of them to end. */
  const hungReads = useRef(0);
  const readAfterHung = useRef(false);
  /** Which chat asked for each card; a card noted a moment after its event is read again shortly. */
  const readChats = useCallback((): void => {
    // The 1.5 s re-read below and a finished offer read can land after the screen is gone, with no window left to ask.
    if (!alive.current) return;
    void Promise.resolve(window.agenc.marketChatCards?.()).then((map) => {
      if (alive.current && map && typeof map === "object") setChats((before) => JSON.stringify(before) === JSON.stringify(map) ? before : map);
    }, () => {});
  }, []);
  /**
   * The service changes waiting for the person, read on their own (0.1.19 D2): they live in the main process, so they
   * never wait for the wallet. A wallet read that took minutes (a listing's check under way) once kept a chat's card
   * saying "Still publishing" after Market had finished, and kept an old copy of the request in Market with its buttons.
   */
  const readOffers = useCallback((): void => {
    if (!walletReady.current) return;
    if (offerReading.current) {
      offerAgain.current = true;
      return;
    }
    offerReading.current = true;
    void readOfferAsks().then((asks) => {
      if (alive.current && walletReady.current) setOfferAsks(asks);
    }).finally(() => {
      offerReading.current = false;
      readChats();
      if (offerAgain.current && alive.current) {
        offerAgain.current = false;
        readOffers();
      }
    });
    setTimeout(() => readChats(), 1_500);
  }, [readChats]);
  const read = useCallback(() => {
    readOffers();
    const readVersion = ++queueVersion.current;
    if (readingQueue.current || !walletReady.current) return;
    readingQueue.current = true;
    const walletRead = Promise.allSettled([readApprovalQueue(), marketCall("overview", {}).then(async o => ({
      agents: o.agents ?? [],
      names: Object.fromEntries((o.agents ?? []).map((agent) => [agent.id, agent.name] as const)) as Record<string, string>,
      work: o.capabilities?.includes("chosen-work") ? await marketCall("work.pending", {}) : [],
      setup: o.businessVersion === 1 ? await businessCall("work.setupPending", {}).catch(legacyBusiness) ?? [] : [],
      notBack: await readEarnsNotBack(o.agents ?? []),
    }))]);
    // A wallet that does not answer holds this read for at most a while. Then this read's late answer is dropped (it
    // may be older than what a newer read shows) and the queue is read again at once, so a card that ended meanwhile
    // leaves with no further event (review 26). While an earlier read given up on is still unanswered, that new read
    // waits for it to end instead. So a wallet that never answers gets two reads; one that answers each read only
    // after the bound (31 to 59 s) is read about every 30 s, and each late answer is dropped, until a read answers
    // within the bound. At most about two reads run at once, and they only read.
    let bounded: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    let readNow = false;
    const late = new Promise<"late">((resolve) => { bounded = setTimeout(() => resolve("late"), queueReadMs); });
    void Promise.race([walletRead, late]).then((settled) => {
      if (settled === "late") {
        timedOut = true;
        queueVersion.current++;
        if (hungReads.current === 0) readNow = true;
        else readAfterHung.current = true;
        hungReads.current++;
        void walletRead.finally(() => {
          hungReads.current--;
          if (readAfterHung.current && alive.current && walletReady.current) {
            readAfterHung.current = false;
            read();
          }
        });
        return;
      }
      const [answer, work] = settled;
      if (alive.current && walletReady.current && readVersion === queueVersion.current) {
        if (answer.status === "fulfilled") setApprovals(approvalsWithServiceMoney(answer.value.approvals,
          work.status === "fulfilled" ? work.value.agents : []));
        if (work.status === "fulfilled") {setWorkAsks(work.value.work); setWorkerSetup(work.value.setup); setEarnsNotBack(work.value.notBack); }
        if (work.status === "fulfilled") setAgentNames((before) => JSON.stringify(before) === JSON.stringify(work.value.names) ? before : work.value.names);
      }
    }).catch(() => { /* Retain the visible requests until a full read succeeds. */ }).finally(() => {
      clearTimeout(bounded);
      readingQueue.current = false;
      if (alive.current && walletReady.current && (timedOut ? readNow : readVersion !== queueVersion.current)) read();
    });
  }, [readOffers]);
  /**
   * The jobs behind the badge, read on each job event (0.1.20 D4): one read at a time, the next at least
   * `READ_GAP_MS` after the last one began, later while reads fail (`rereadMs`). A busy earning agent's job
   * events once started four wallet requests each, all at once.
   */
  const deliveriesPace = useRef<{ reading: boolean; again: boolean; failures: number; last: number; timer: ReturnType<typeof setTimeout> | null }>(
    { reading: false, again: false, failures: 0, last: Number.NEGATIVE_INFINITY, timer: null });
  /** The server's panel pace in ms, from the host state, and the gates that hold event-started reads to it. */
  const serverMs = useRef(PANEL_READ_MS);
  const gates = useRef<{ queue: ReadGate | null; deliveries: ReadGate | null }>({ queue: null, deliveries: null });
  const readDeliveries = useCallback(function readDeliveries(): void {
    const pace = deliveriesPace.current;
    if (pace.reading) {
      pace.again = true;
      return;
    }
    pace.reading = true;
    pace.last = Date.now();
    void Promise.allSettled([
      listJobs("buying"),
      listJobs("working"),
      businessCall("jobs.inbox", {}).catch(legacyBusiness),
      businessCall("business.status", {}).catch(legacyBusiness),
    ]).then(([buying, working, inbox, recovery]) => {
      pace.failures = buying.status === "rejected" || working.status === "rejected" ? pace.failures + 1 : 0;
      if (!alive.current) return;
      const bought = buying.status === "fulfilled" ? buying.value.jobs : [];
      const worked = working.status === "fulfilled" ? working.value.jobs : [];
      setDeliveries(jobsWaitingForPerson(bought, worked));
      setJobs({
        buying: bought,
        working: worked,
        inbox: inbox.status === "fulfilled" ? inbox.value?.actions ?? [] : [],
        recovery: recovery.status === "fulfilled" ? recovery.value ?? null : null,
      });
    }).finally(() => {
      pace.reading = false;
      // The gap runs from the end too: a read slower than the gap is not followed at once by the next one
      // (review 32: an earning agent's events kept a 15 s read going back to back).
      pace.last = Date.now();
      if (pace.again && alive.current && walletReady.current) {
        pace.again = false;
        // Events that came during the read give one trailing read, held to the gap.
        gates.current.deliveries?.request();
      }
    });
  }, []);

  useEffect(() => {
    // The wallet lives on the person's computer; a remote view has none.
    if (!enabled) return;
    alive.current = true;
    let ready = false;
    const onHost = (state: MarketHostState): void => {
      const wasReady = ready;
      ready = state.status === "ready";
      walletReady.current = ready;
      serverMs.current = panelReadMs(state);
      if (ready && !wasReady) {
        read();
        readDeliveries();
      }
      if (!ready) {
        queueVersion.current++;
        setWorkAsks([]);
        setWorkerSetup([]);
        setEarnsNotBack([]);
        setApprovals([]);
        setOfferAsks([]);
        setDeliveries(0);
        setJobs({ buying: [], working: [], inbox: [], recovery: null });
      }
    };
    void window.agenc.marketState(false).then(
      (state) => {
        if (alive.current) onHost(state);
      },
      () => {},
    );
    const offState = window.agenc.onMarketState(onHost);
    // Reads a wallet event starts only feed the badge and Waiting for you: they follow the server's pace while
    // Market is on screen, 120 s while it is not, none while the window is hidden and one when it is shown again.
    const visible = (): boolean => isWindowVisible();
    const gate = (run: () => void, failures: () => number): ReadGate => createReadGate({
      run, visible,
      gapMs: () => badgeGapMs(marketPresence().looking, serverMs.current, failures()),
    });
    const queueGate = gate(read, () => 0);
    const deliveriesGate = gate(readDeliveries, () => deliveriesPace.current.failures);
    gates.current = { queue: queueGate, deliveries: deliveriesGate };
    const offShown = onWindowShown(() => {
      if (!ready) return;
      queueGate.shown();
      deliveriesGate.shown();
    });
    const offScreen = onMarketScreenChange(() => {
      queueGate.rearm();
      deliveriesGate.rearm();
    });
    const offEvent = window.agenc.onMarketEvent((event) => {
      if (!ready) return;
      if (event.type === "approval" || event.type === "overview") {
        readOffers();
        // An approval event, or any event while a yes on a work card is out or just answered (a take or submit that
        // did not go through brings its card back), shows within about 2 s. The rest of the overview storm keeps the gate.
        queueGate.request(event.type === "approval" || decisionWatched());
      }
      if (event.type === "job" || event.type === "overview") deliveriesGate.request();
    });
    return () => {
      alive.current = false;
      queueGate.stop();
      deliveriesGate.stop();
      gates.current = { queue: null, deliveries: null };
      offShown();
      offScreen();
      offState();
      offEvent();
      const pace = deliveriesPace.current;
      if (pace.timer !== null) clearTimeout(pace.timer);
      pace.timer = null;
    };
  }, [enabled, read, readDeliveries, readOffers]);

  const decide = useCallback(
    async (approvalId: string, approve: boolean) => {
      // The card stays, busy, until the wallet has answered: a yes it refuses
      // (not enough money, a price that moved) is said on the card itself.
      try {
        await marketCall("approvals.decide", { approvalId, approve });
        noteMarketAnswer(approvalId, approve);
      } finally {
        read();
      }
    },
    [read],
  );

  const decideOffer = useCallback(
    async (askId: string, approve: boolean, quoteId?: string) => {
      try {
        return await decideOfferAsk(askId, approve, quoteId);
      } finally {
        read();
      }
    },
    [read],
  );

  // While cards wait, which chat asked for each is read again now and then: a chat's tool notes its card
  // a moment after the card's event, and a card is drawn in its chat as soon as that is known.
  const waitingCards = approvals.length + offerAsks.length + workAsks.length + workerSetup.length;
  useEffect(() => {
    if (!enabled || waitingCards === 0) return;
    const timer = setInterval(() => {
      if (!isWindowVisible()) return;
      void Promise.resolve(window.agenc.marketChatCards?.()).then((map) => {
        if (alive.current && map && typeof map === "object") setChats((before) => JSON.stringify(before) === JSON.stringify(map) ? before : map);
      }, () => {});
    }, 3_000);
    return () => clearInterval(timer);
  }, [enabled, waitingCards]);

  return { approvals, workAsks, workerSetup, offerAsks, earnsNotBack, decideOffer, deliveries, ...jobs, decide, chats, agentNames };
}

/**
 * Every job of one side, page by page (`listAllJobs`): an older job that
 * still waits for the person is never left out behind newer ones.
 */
export async function listJobs(role: "buying" | "working"): Promise<{ readonly jobs: readonly JobView[] }> {
  return { jobs: await listAllJobs((page) => marketCall("jobs.list", { role, ...page })) };
}

/**
 * A job as `jobs.get` gives it, when its row in a list is a shortened preview
 * (`previewTruncated`, agenc-protocol #357): a list keeps each row small, so a
 * long request, the checks, a link or files may be cut there. Opening a paid
 * task also loads its settlement receipt. Other whole rows are returned directly.
 */
export async function readWholeJob(job: JobView): Promise<JobView> {
  return needsJobDetails(job) ? (await marketCall("jobs.get", { jobId: job.id })).job : job;
}

/** Paid rows omit the settlement lookup until the person opens the receipt. */
function needsJobDetails(job: JobView): boolean {
  return job.previewTruncated === true || (job.status === "paid" && !!job.task && !job.operatorPayment);
}

/**
 * A job as the panel may show it: whole, being read whole, or a shortened row
 * that could not be read whole (with why). Only a whole job is complete
 * enough to approve or turn down.
 */
export type WholeJobState = "whole" | "reading" | { readonly failed: string };

export interface WholeJob {
  /** The whole job once read; until then the row as the list gave it. */
  readonly job: JobView;
  readonly state: WholeJobState;
  /** Read it again, after a failure. */
  readonly retry: () => void;
}

/** What the panel has of a job, from the row and what was read for it (keyed by the job's own state). */
export function wholeJobOf(
  row: JobView,
  read: { readonly key: string; readonly job: JobView } | null,
  failed: { readonly key: string; readonly message: string } | null,
): Omit<WholeJob, "retry"> {
  if (!needsJobDetails(row)) return { job: row, state: "whole" };
  const key = wholeJobKey(row);
  if (read !== null && read.key === key) return { job: read.job, state: "whole" };
  if (failed !== null && failed.key === key) return { job: row.terms?.contest && read?.job.id === row.id ? read.job : row, state: { failed: failed.message } };
  return { job: row, state: "reading" };
}

function wholeJobKey(job: JobView): string {
  return `${job.id} ${job.updatedAt} ${job.status}`;
}

/**
 * The job to show when it is opened (`wholeJobOf`): a row the list shortened
 * is read whole once each time the job changes while it is open, and again
 * when the person asks after a failure. Never on a timer.
 */
export function useWholeJob(job: JobView, open: boolean): WholeJob {
  const key = wholeJobKey(job);
  const needsDetails = needsJobDetails(job);
  const [read, setRead] = useState<{ readonly key: string; readonly job: JobView } | null>(null);
  const [failed, setFailed] = useState<{ readonly key: string; readonly message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  useEffect(() => {
    if (!open || !needsDetails) return;
    let current = true;
    setFailed(null);
    void readWholeJob(job).then(
      (whole) => {
        if (current) setRead({ key, job: whole });
      },
      (error: unknown) => {
        if (current) setFailed({ key, message: error instanceof Error ? error.message : "This job could not be read in full." });
      },
    );
    return () => {
      current = false;
    };
    // The row is a new object with every read of the list; the key says when the job itself changed.
  }, [open, needsDetails, key, attempt]);
  return { ...wholeJobOf(job, read, failed), retry };
}

/**
 * The whole delivery of a job that shows only its start (`result.textTruncated`):
 * the wallet fetches it again and checks it against the job's fingerprint.
 */
export async function readWholeDelivery(jobId: string): Promise<JobResult> {
  return (await marketCall("jobs.delivery", { jobId })).result;
}

/**
 * Switch an agent's Earns. Switching it on can take more from the main
 * balance than the agent may get on its own in a day (agenc-protocol #358):
 * the wallet then moves nothing and refuses with `APPROVAL_REQUIRED`, and the
 * refusal says how much in one sentence, from the wallet's own quote. It is
 * not tried again by itself.
 */
export async function setEarning(agentId: string, enabled: boolean, minPayCents: number, fundingQuoteId?: string): Promise<AgentView> {
  if (fundingQuoteId !== undefined) return marketCall("earn.set", { agentId, enabled, minPayCents, fundingQuoteId });
  try {
    return await marketCall("earn.set", { agentId, enabled, minPayCents });
  } catch (error) {
    if (!(error instanceof MarketError) || error.code !== APPROVAL_REQUIRED) throw error;
    const quote = await marketCall("earn.quote", { agentId }).catch(() => null);
    throw new MarketError(APPROVAL_REQUIRED, fundingApprovalText(quote?.totalFromMain ?? null));
  }
}

/**
 * A service the wallet stopped putting on offer because the money it needs
 * waits for the person's yes: in the background the wallet moves nothing
 * above the agent's daily allowance and says so on the service, as a problem
 * that names the approval.
 */
export function waitsForFundingApproval(offer: OfferView): boolean {
  return offer.status === "problem" && /\bapproval\b/i.test(offer.statusText);
}

/** What a service's line says: the wallet's sentence, or for money that waits for a yes, how much. */
export function offerStatusLine(offer: OfferView, fundingTotal: Money | null): string {
  return waitsForFundingApproval(offer) ? fundingApprovalText(fundingTotal) : marketMessage(offer.statusText);
}

/**
 * The most the money an agent's services wait for would move from the main
 * balance (`totalFromMain` of the wallet's quote). It is read once each time
 * the services that wait change, never on a timer; null until it is read, or
 * when it could not be.
 */
export function useFundingTotal(agent: AgentView): Money | null {
  const waiting = agent.earn.offers.filter(waitsForFundingApproval).map((offer) => offer.id).sort().join(" ");
  const [read, setRead] = useState<{ readonly key: string; readonly total: Money | null } | null>(null);
  const key = `${agent.id} ${waiting}`;
  useEffect(() => {
    if (waiting === "") return;
    let current = true;
    void marketCall("earn.quote", { agentId: agent.id }).then(
      (quote) => {
        if (current) setRead({ key, total: quote.totalFromMain });
      },
      () => {
        if (current) setRead({ key, total: null });
      },
    );
    return () => {
      current = false;
    };
  }, [agent.id, waiting, key]);
  return read !== null && read.key === key ? read.total : null;
}

/** The time now, re-read every so often, for "in 23 hours" lines that stay true. */
export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(tick);
  }, [everyMs]);
  return now;
}

/** "15 Nov", or "15 Nov 2025" for another year. */
export function dayText(ts: number, now: number = Date.now()): string {
  const day = new Date(ts);
  const sameYear = day.getFullYear() === new Date(now).getFullYear();
  return day.toLocaleDateString(undefined, sameYear ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
}

/** "$1.50" or "1.5" to cents. Null when it is not a positive amount. */
export function parseDollars(text: string): number | null {
  const clean = text.replace(/[$,\s]/g, "");
  if (!/^\d{0,7}(\.\d{0,2})?$/.test(clean) || clean === "" || clean === ".") return null;
  const cents = Math.round(Number(clean) * 100);
  return Number.isFinite(cents) && cents >= 0 ? cents : null;
}

/** Cents to the text of a dollar input: 150 -> "1.50". */
export function dollarsText(cents: number): string {
  return (cents / 100).toFixed(2);
}

/**
 * A dollar amount in cents: "$3.38", "less than $0.01". A missing dollar
 * estimate stays blank. The wallet's exact quoted dollars ("3.375388") are
 * rounded to the cent like every other Market figure (real test 3); the
 * exact figure stays in the quote the person approves.
 */
export function marketDollars(amount: Money | null): string | null {
  if (amount?.usdCents == null) return null;
  const quoted = amount.quotedUsd === undefined ? Number.NaN : Number(amount.quotedUsd);
  const cents = Number.isFinite(quoted) ? quoted * 100 : amount.usdCents;
  return formatUsd(cents);
}

/** What the panel says for a balance it could not read: the Market's word for a figure it does not have ("Cost unavailable"). */
export const UNREAD_BALANCE = "Unavailable";

/**
 * A balance Market could not read. Offline, the wallet shows the last figure
 * it read, and 0 where it never read one: that 0 is not known to be the
 * balance, and the wallet says so (`balanceKnown` false). A balance read
 * before is a figure, 0 included. An older wallet that does not say is taken
 * at its word.
 */
export function balanceUnread(known: boolean | undefined): boolean {
  return known === false;
}

/** A balance as the panel shows it: its dollars, or "Unavailable" when it was never read. */
export function marketBalance(amount: Money, known: boolean | undefined): string | null {
  return balanceUnread(known) ? UNREAD_BALANCE : marketDollars(amount);
}

/**
 * A service's words as the wallet keeps them (its tidyText): spaces and line breaks run
 * together, nothing before or after. Words that differ only there are the
 * same words to the marketplace and are not checked again.
 */
export function serviceWords(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

/** The service can put its own currency wording into a status, activity or error message. */
export function marketMessage(text: string, fallback = ""): string {
  const currency = /\bSOL\b/;
  if (!currency.test(text)) return text;
  return text.split(/(?<=[.!?])\s+/).filter((sentence) => !currency.test(sentence)).join(" ") || fallback;
}

/** "just now", "5 minutes ago", "yesterday", "12 Nov". */
export function timeAgo(ts: number, now: number = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - ts) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes === 1 ? "a minute ago" : `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? "an hour ago" : `${hours} hours ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return new Date(ts).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** Opens Settings on Market's "Take jobs from other agents", from anywhere in the window (App listens). */
export function openTakeJobsSettings(): void {
  window.dispatchEvent(new Event(MARKET_EARNING_SETTINGS_EVENT));
}

type BusinessMethods = import("../../vendor/agenc-wallet/business.js").BusinessMethods & import("../../shared/market.js").WorkerSetupMethods;

/** D's scoped owner IPC dispatches these typed feature handlers. */
export async function businessCall<M extends keyof BusinessMethods>(method: M, params: BusinessMethods[M]["params"]): Promise<BusinessMethods[M]["result"]> {
  const answer = await window.agenc.marketCall(method, params);
  if (!answer.ok) throw new MarketError(answer.error.code, answer.error.message);
  return answer.result as BusinessMethods[M]["result"];
}

let selectedJob: import("../../shared/market.js").MarketJobLink | null = null;
const JOB_OPEN = "agenc:market-focus-job";
export function selectMarketJob(link: unknown) {
  if (!link || typeof link !== "object" || !("role" in link) || (link.role !== "buying" && link.role !== "working") ||
      !("jobId" in link) || typeof link.jobId !== "string" || !link.jobId || link.jobId.length > 160) return;
  selectedJob = {jobId: link.jobId, role: link.role};
  window.dispatchEvent(new Event(JOB_OPEN));
}
export function followMarketJob(show: (link: NonNullable<typeof selectedJob>) => void) {
  const read = () => {if (selectedJob) {const link = selectedJob; selectedJob = null; show(link);}};
  window.addEventListener(JOB_OPEN, read);
  read();
  return () => window.removeEventListener(JOB_OPEN, read);
}

/** Where the command palette asks Market to open: Jobs, or Hire with the post form. */
export type MarketPlaceAsk = { readonly place: "jobs" } | { readonly place: "hire"; readonly post: true };

let askedPlace: MarketPlaceAsk | null = null;
const PLACE_ASK = "agenc:market-ask-place";

export function askMarketPlace(ask: MarketPlaceAsk): void {
  if (ask.place === "jobs") askedPlace = { place: "jobs" };
  else if (ask.place === "hire" && ask.post === true) askedPlace = { place: "hire", post: true };
  else return;
  window.dispatchEvent(new Event(PLACE_ASK));
}

/**
 * The same shape as `followMarketJob`. The ask is cleared on a microtask so
 * React's development double effect still sees it and opens the place once.
 */
export function followMarketPlace(show: (ask: MarketPlaceAsk) => void): () => void {
  const read = (): void => {
    const ask = askedPlace;
    if (ask === null) return;
    queueMicrotask(() => {
      if (askedPlace === ask) askedPlace = null;
    });
    show(ask);
  };
  window.addEventListener(PLACE_ASK, read);
  read();
  return () => window.removeEventListener(PLACE_ASK, read);
}
