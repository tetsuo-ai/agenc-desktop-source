/**
 * A counting stand-in wallet for Market's read loops (0.1.20 D4).
 *
 * The whole Market panel and the app shell's waiting-cards hook are mounted in
 * the mini DOM on a fake clock, over the preview's pretend Market
 * (`devMockMarket.ts`), with every wallet request counted. Three wallet moods:
 *
 *  - "answers": every request answers as the pretend Market does.
 *  - "slow": requests answer, but what mainnet answered under the proxy's 429s:
 *    every service row's record and description still loading, the overview
 *    offline, and a delivered job whose payment terms could not be read.
 *  - "late": as "slow", but every request answers only after 45 s, as a wallet that waits out the proxy's
 *    refusals before it answers.
 *  - "fails": every request fails with the network error the wallet gives for
 *    a 429 ("The network could not be reached.").
 */
import { act, createElement, type ReactNode } from "react";
import { vi } from "vitest";
import { installMiniDom, MiniEvent, type MiniDom } from "./mini-dom.js";
import type { JobView, ServiceView } from "../../src/vendor/agenc-wallet/types.js";

export type WalletMood = "answers" | "slow" | "fails" | "late";
export type MarketPlace = "home" | "hire" | "jobs";

const NOW = Date.now();
const TASK = "Task1111111111111111111111111111111111111111";

/** One delivered job the person hired, as Jobs showed it on 2026-11-30. */
export function deliveredJob(): JobView {
  return {
    id: "job_storm", role: "buying", kind: "hire", agentId: "agent_1", title: "Plain English Summary", request: "Sum this up.",
    price: { lamports: "5000000", usdCents: 50 }, status: "delivered", statusText: "Delivered. Approve it to pay the provider.",
    createdAt: NOW - 3_600_000, updatedAt: NOW - 60_000, task: TASK, listing: "PlainSummary111111111111111111111111111111",
    provider: "Provider11111111111111111111111111111111111",
    result: { text: "Three short points.", uri: null, hash: "958ae81c", verified: true, files: [] },
    autoApproveAt: NOW + 23 * 3_600_000, autoRefundAt: null, reviewEndsAt: null, turnDown: null, canDispute: false,
    canApprove: true, canAskChanges: false, canRefund: true, canRate: false, rating: null, ratingCost: null,
    turnDownRecorded: true, firstRecordCost: null, receiptUrl: null, error: null,
  } as JobView;
}

const usd = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });
export const NETWORK = { ok: false as const, error: { code: "NETWORK", message: "The network could not be reached. Try again in a moment.", retryable: true } };

export interface Counter {
  readonly dom: MiniDom;
  /** Wallet requests since the last `reset`, by method. */
  readonly calls: () => Readonly<Record<string, number>>;
  readonly total: () => number;
  readonly reset: () => void;
  readonly mood: (next: WalletMood) => void;
  /** Take the panel off screen: its timers and listeners end. */
  readonly unmount: () => Promise<void>;
  /** How long each request takes in the "late" mood (45 s unless set). */
  readonly lateFor: (ms: number) => void;
  /** The most requests in flight at once since the last reset, by method and item. */
  readonly maxInFlight: () => number;
  readonly text: () => string;
  readonly go: (place: MarketPlace) => Promise<void>;
  readonly openJob: () => Promise<void>;
  /** Press the first button whose text starts with `label`, inside `within` (a selector) when given. */
  readonly press: (label: string, within?: string) => Promise<void>;
  /** The text inside `selector`, or "" when nothing matches it. */
  readonly textOf: (selector: string) => string;
  /** A key pressed in Hire's search box: the person using Hire. */
  readonly typeInHire: () => Promise<void>;
  /** The app's window comes on screen or goes away (hidden, minimized). */
  readonly setVisible: (visible: boolean) => Promise<void>;
  readonly advance: (ms: number) => Promise<void>;
  /** A wallet event, as the main process passes it on to every window listening. */
  readonly emit: (event: { readonly type: string; readonly jobId?: string }) => Promise<void>;
}

export interface CountedMarketOptions {
  readonly job?: JobView;
  /**
   * Stands in for the answer to `market.find` (the Hire list), given the pretend Market's own answer. Runs before the
   * mood, so the list can change or fail on its own.
   */
  readonly find?: (params: Record<string, unknown>, answer: () => Promise<unknown>) => Promise<unknown>;
  /** The pretend Market on real money's network, as for a person who has a wallet. Practice money unless set. */
  readonly mainnet?: boolean;
}

/**
 * Mount Market as the app does (the panel, and the shell's `useMarketApprovals`) on the pretend wallet.
 * Call with fake timers already on.
 */
export async function mountCountedMarket(start: WalletMood = "answers", options: CountedMarketOptions = {}): Promise<Counter> {
  const dom = installMiniDom();
  Object.assign(dom.window, {
    setInterval: (callback: () => void, ms?: number) => setInterval(callback, ms),
    clearInterval: (handle: ReturnType<typeof setInterval>) => clearInterval(handle),
    setTimeout: (callback: () => void, ms?: number) => setTimeout(callback, ms),
    clearTimeout: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
  });
  vi.stubGlobal("crypto", globalThis.crypto);
  const { createMockMarket } = await import("../../src/renderer/src/devMockMarket.js");
  const api = createMockMarket() as unknown as Record<string, unknown> & {
    marketCall: (method: string, params: unknown) => Promise<{ ok: boolean; result?: unknown }>;
    marketSetNetwork: (next: "mainnet") => Promise<unknown>;
  };
  if (options.mainnet) await api.marketSetNetwork("mainnet");
  let mood = start;
  /** How long each request takes in the "late" mood. */
  let lateMs = 45_000;
  let counts: Record<string, number> = {};
  const inFlight = new Map<string, number>();
  let maxInFlight = 0;
  const job = options.job ?? deliveredJob();
  const slow = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
    const answer = await api.marketCall(method, params);
    if (!answer.ok) return answer;
    const result = answer.result as Record<string, unknown>;
    if (method === "overview") return { ...answer, result: { ...result, offline: true } };
    if (method === "market.find") {
      const services = (result.services as ServiceView[]).map((row) => ({ ...row, details: "loading", record: "loading" }));
      return { ...answer, result: { ...result, services, pending: true } };
    }
    if (method === "jobs.reviewRecord") return { ...answer, result: { ...result, termsAvailable: false, quote: null } };
    return answer;
  };
  const marketCall = async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
    counts[method] = (counts[method] ?? 0) + 1;
    const item = `${method} ${JSON.stringify(params)}`;
    inFlight.set(item, (inFlight.get(item) ?? 0) + 1);
    maxInFlight = Math.max(maxInFlight, inFlight.get(item)!);
    try {
      if (method === "market.find" && options.find) {
        return await options.find(params, () => (mood === "slow" || mood === "late" ? slow(method, params) : api.marketCall(method, params)));
      }
      if (mood === "fails") return NETWORK;
      if (mood === "late") await new Promise((resolve) => setTimeout(resolve, lateMs));
      // The delivered job, in both lists the panel reads.
      if (method === "jobs.list" && params.role === "buying") {
        return { ok: true, result: { jobs: [{ ...job }], next: null } };
      }
      if (method === "jobs.get" && params.jobId === job.id) return { ok: true, result: { job } };
      if (method === "jobs.reviewRecord" && params.jobId === job.id) {
        const record = { entries: [], draft: null, historyAvailable: true, termsAvailable: mood !== "slow" && mood !== "late",
          quote: mood === "slow" || mood === "late" ? null : { actions: ["change", "reject"], canPay: true, submissionCount: 1, id: "quote_1", deliveryHash: "958ae81c",
            fee: usd(1), bond: usd(100), rejectionRent: usd(0), rejectionTotal: usd(1), disputeTotal: usd(117), disputeRent: usd(16),
            reviewEndsAt: NOW + 86_400_000, reviewWindowSeconds: 86_400, estimatedResubmitBy: NOW + 86_400_000 } };
        return { ok: true, result: record };
      }
      return mood === "slow" || mood === "late" ? await slow(method, params) : await api.marketCall(method, params);
    } finally {
      inFlight.set(item, inFlight.get(item)! - 1);
    }
  };
  const listeners = new Set<(event: unknown) => void>();
  const onMarketEvent = (listener: (event: unknown) => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  dom.window.agenc = { ...api, timeline: true, marketCall, onMarketEvent };
  const { MarketPane } = await import("../../src/renderer/src/components/market/MarketPane.js");
  const { useMarketApprovals } = await import("../../src/renderer/src/market.js");
  function Shell(): ReactNode {
    useMarketApprovals(true);
    return createElement(MarketPane, {});
  }
  const { createRoot } = await import("react-dom/client");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => { root.render(createElement(Shell)); });
  const advance = async (ms: number): Promise<void> => {
    // In steps, so React's effects run between timers as they do in the app.
    for (let left = ms; left > 0; left -= 250) {
      await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(250, left)); });
    }
  };
  const click = async (label: string, from: () => readonly { textContent: string; dispatchEvent: (event: MiniEvent) => void }[]): Promise<void> => {
    const node = from().find((entry) => entry.textContent.trim().startsWith(label));
    if (!node) throw new Error(`nothing named ${label}: ${container.textContent?.slice(0, 400)}`);
    await act(async () => { node.dispatchEvent(new MiniEvent("click")); });
  };
  /** The mini DOM matches compound selectors only: `#id .class tag` is found one part at a time. */
  const inside = (selector: string) => selector.trim().split(/\s+/u).reduce<ReturnType<typeof dom.document.querySelector>>(
    (found, part) => found?.querySelector(part.startsWith("#") ? `[id="${part.slice(1)}"]` : part) ?? null,
    dom.document.documentElement);
  await advance(1_000);
  return {
    dom,
    calls: () => counts,
    total: () => Object.values(counts).reduce((sum, count) => sum + count, 0),
    reset: () => { counts = {}; maxInFlight = 0; },
    mood: (next) => { mood = next; },
    unmount: async () => { await act(async () => { root.unmount(); }); },
    lateFor: (ms) => { lateMs = ms; },
    maxInFlight: () => maxInFlight,
    text: () => container.textContent ?? "",
    go: (place) => click(place === "home" ? "Home" : place === "hire" ? "Hire" : "Jobs", () => dom.document.querySelectorAll("button").filter((node) => node.getAttribute("role") === "tab")),
    openJob: () => click("Delivered", () => dom.document.querySelectorAll("button").filter((node) => node.className === "market-job-row")),
    press: (label, within) => click(label, () => within === undefined ? dom.document.querySelectorAll("button")
      : inside(within)?.querySelectorAll("button") ?? []),
    textOf: (selector) => inside(selector)?.textContent ?? "",
    typeInHire: async () => {
      const box = inside("#market-place-hire input");
      if (!box) throw new Error("Hire has no search box");
      await act(async () => { box.dispatchEvent(new MiniEvent("keydown", { key: "Shift" })); });
    },
    setVisible: async (visible) => {
      Object.assign(dom.document, { hidden: !visible, visibilityState: visible ? "visible" : "hidden" });
      await act(async () => { dom.document.dispatchEvent(new MiniEvent("visibilitychange")); });
    },
    advance,
    emit: async (event) => {
      await act(async () => { for (const listener of [...listeners]) listener(event); });
    },
  };
}
