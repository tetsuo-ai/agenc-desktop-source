/**
 * 0.1.23, a mainnet test on 2026-12-03: "Submit room result for $0.13" was pressed in Waiting for you. The
 * item left at once, the job's row in Jobs > Working on said "Your agent is working on this job.", and about a minute
 * later the wallet logged only that the transaction expired with its outcome unknown. Nothing in the app said so; only
 * Refresh jobs brought Submit back. Before that, the row had flickered between "The room's result is ready" and
 * "working" while nothing changed.
 *
 * Now the wallet (agenc-protocol 0.1.23) checks the send at once and answers in plain words, marks a step that waits
 * for the network (`JobView.sending`, with its own line) and a result that waits for a Submit (`JobView.resultReady`),
 * and the next card says when the last try did not go through (`WorkerQuote.lastTry`). Market keeps those words where
 * the person looks: the line above Market, kept while Market is away, the job's row, and the card that comes back.
 * The real Market pane, mounted in a minimal DOM over a pretend wallet.
 */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";
import type { JobView, Money, WalletOverview, WorkerQuote } from "../src/vendor/agenc-wallet/types.js";
import { lastTryWords, ROOM_RESULT_READY, resultReadyNow, workingJobText } from "../src/renderer/src/components/market/roomResultWords.js";

const NOW = Date.now();
const TASK = "35uvArfpQ1bqv1yDdV3wq9ZQq2C8a4x8dVnq7mW5r7C4";
const usd = (cents: number): Money => ({ lamports: String(cents * 100_000), usdCents: cents });
const WORKING = "Your agent is working on this job.";
const SUBMITTING = "Submitting. Waiting for the network to confirm.";
const NOT_LANDED = "The submission did not reach the network. Nothing was sent and nothing was spent. Submit it again.";
const PENDING = "The submission was sent, but the network has not confirmed it yet. Market checks again by itself. If it did not go through, Submit comes back in Waiting for you.";

function heldJob(patch: Partial<JobView> = {}): JobView {
  return {
    id: `earn_agent_codex_${TASK}`, role: "working", kind: "request", agentId: "agent_codex", title: "Write a haiku about autumn leaves",
    request: "Write a haiku about autumn leaves.", acceptance: [], price: usd(125), status: "working", statusText: WORKING,
    createdAt: NOW - 600_000, updatedAt: NOW - 60_000, task: TASK, listing: null, provider: null, result: null,
    autoApproveAt: null, autoRefundAt: null, reviewEndsAt: null, turnDown: null, canDispute: false, canApprove: false,
    canAskChanges: false, canRefund: false, canRate: false, rating: null, ratingCost: null, turnDownRecorded: false,
    firstRecordCost: null, receiptUrl: null, error: null, marketplaceDeadline: Math.floor(NOW / 1000) + 7200, resultReady: true,
    ...patch,
  } as JobView;
}

function submitQuote(id: string, lastTry?: WorkerQuote["lastTry"]): WorkerQuote {
  return {
    id, agentId: "agent_codex", action: "submit", charge: usd(13), dailyRemaining: usd(500), expiresAt: NOW + 300_000,
    flows: [{ label: "Submission rent", from: "Agent1111111111111111111111111111111111111111", to: "Submission11111111111111111111111111111111111", amount: usd(12) }],
    balances: [{ account: "Agent1111111111111111111111111111111111111111", net: usd(-13) }],
    ...(lastTry && { lastTry }),
    job: {
      task: TASK, title: "Write a haiku about autumn leaves", brief: "Write a haiku about autumn leaves.", request: "Write a haiku about autumn leaves.",
      criteria: [], direct: false, contest: false, selectionDeadline: null, buyer: "Buyer11111111111111111111111111111111111111", worker: "Agent1111111111111111111111111111111111111111",
      treasury: "Treasury1111111111111111111111111111111111111", reward: usd(125), payout: usd(119), deposit: usd(13), rent: usd(12), recordRent: usd(0),
      futureRent: null, feeReserve: usd(1), networkFee: usd(1), modelBudgetCents: 50, deadline: Math.floor(NOW / 1000) + 7200, reviewSeconds: 3600,
      releaseBy: null, releaseWindow: null, expiresAt: null, depositReturns: null, resultHash: "ab".repeat(32), resultBytes: 64,
      preview: "Crimson leaves drift down\nwhispering to the cold earth\nautumn lets them go", canSubmit: true, canRelease: true,
    } as unknown as WorkerQuote["job"],
  };
}

function overview(): WalletOverview {
  return {
    network: "mainnet", capabilities: ["earn-finishing", "chosen-work"],
    main: { address: "Main1111111111111111111111111111111111111111", balance: usd(5_000), balanceKnown: true, spent: usd(0) },
    held: usd(0), solUsd: 100, pendingApprovals: 0, offline: false, earning: "open", backup: { at: NOW, upToDate: true }, postCost: null,
    agents: [{
      id: "agent_codex", name: "Codex", scope: null, budgetCents: 500, address: "Agent1111111111111111111111111111111111111111",
      balance: usd(300), balanceKnown: true, held: usd(0), spent: usd(0), earned: usd(0),
      policy: { askAboveCents: 500, refill: { enabled: true, topUpToCents: 1, perDayCents: 500 } },
      earn: { enabled: true, state: "working", lastError: null, jobsDone: 0, minPayCents: 10, setAside: usd(100), offers: [], offer: null,
        offerCost: null, wordsCost: null, retired: false, retire: null, chooseOpenJobs: true, heldChosenJob: true },
      createdAt: NOW - 86_400_000,
    }] as unknown as WalletOverview["agents"],
  };
}

describe("the words for a chosen step the network did not confirm (0.1.23)", () => {
  it("says the step on the job's line while it waits for the network, never that the agent is working", () => {
    const sending = heldJob({ sending: "submit", resultReady: undefined, statusText: SUBMITTING });
    expect(workingJobText(sending, [], sending.statusText, NOW)).toBe(SUBMITTING);
    // Even with a card still listed (it never is while one waits), the step waiting for the network comes first.
    expect(workingJobText(sending, [submitQuote("work_old")], sending.statusText, NOW)).toBe(SUBMITTING);
    for (const words of ["Taking the job. Waiting for the network to confirm.", "Giving the job back. Waiting for the network to confirm."]) {
      expect(workingJobText(heldJob({ sending: "claim", resultReady: undefined, statusText: words }), [], words, NOW)).toBe(words);
    }
  });

  it("keeps saying the result is ready while its Submit card is quoted again, so the line does not flicker", () => {
    const ready = heldJob();
    // The card is listed, then gone a moment (it ran out and is being asked for again), then back: one line throughout.
    for (const asks of [[submitQuote("work_1")], [], [submitQuote("work_2")]]) expect(workingJobText(ready, asks, WORKING, NOW)).toBe(ROOM_RESULT_READY);
    // Not ready: the wallet's own words. Past its time to deliver nothing can be submitted, so it is not said to be ready.
    expect(workingJobText(heldJob({ resultReady: undefined }), [], WORKING, NOW)).toBe(WORKING);
    const late = heldJob({ marketplaceDeadline: Math.floor(NOW / 1000) - 60 });
    expect(resultReadyNow(late, NOW)).toBe(false);
    expect(workingJobText(late, [], WORKING, NOW)).toBe(WORKING);
    expect(resultReadyNow(heldJob({ status: "delivered" }), NOW)).toBe(false);
    expect(resultReadyNow(heldJob({ role: "buying" }), NOW)).toBe(false);
  });

  it("words a card that comes back after a try that did not go through", () => {
    expect(lastTryWords("not_landed")).toBe("The last try did not go through. Nothing was sent.");
    expect(lastTryWords("failed")).toBe("The last try did not go through. Only its network fee was spent.");
    expect(lastTryWords(undefined)).toBeNull();
    for (const words of [SUBMITTING, NOT_LANDED, PENDING, lastTryWords("not_landed")!, lastTryWords("failed")!, ROOM_RESULT_READY]) {
      expect(words).not.toMatch(/—|\breal\b/i);
    }
  });
});

describe("Market after a Submit whose transaction was not confirmed", { timeout: 30_000 }, () => {
  let dom: MiniDom;
  const settle = (ms = 60) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    dom = installMiniDom();
    Object.assign(dom.window, { setInterval: (callback: () => void, ms?: number) => setInterval(callback, ms),
      clearInterval: (handle: ReturnType<typeof setInterval>) => clearInterval(handle) });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** The pretend wallet: the held job, the cards that wait, and a yes that answers when the test says. */
  function wallet() {
    const state = { job: heldJob(), pending: [submitQuote("work_1")] as WorkerQuote[], decides: [] as string[],
      answer: null as null | ((reply: { ok: boolean; error?: { code: string; message: string } }) => void) };
    const listeners: Array<(event: { type: string }) => void> = [];
    const emit = () => { for (const listener of listeners) listener({ type: "overview" }); };
    dom.window.agenc = {
      timeline: true,
      marketState: async () => ({ status: "ready", network: "mainnet", message: null, practiceAvailable: false, agentId: "agent_codex" }),
      onMarketState: () => () => {},
      onMarketEvent: (callback: (event: { type: string }) => void) => { listeners.push(callback); return () => {}; },
      marketOfferAsks: async () => [],
      marketChatCards: async () => ({}),
      marketCall: async (method: string, params: Record<string, unknown>) => {
        switch (method) {
          case "overview": return { ok: true, result: overview() };
          case "approvals.page": return { ok: true, result: { entries: [] } };
          case "jobs.list": return { ok: true, result: { jobs: params.role === "working" ? [state.job] : [], next: null } };
          case "activity.list": return { ok: true, result: { activity: [] } };
          case "work.pending": return { ok: true, result: state.pending };
          case "work.decide": {
            state.decides.push(String(params.id));
            // As the wallet does: the card leaves the list before the send, the job's journal holds the signed attempt.
            state.pending = state.pending.filter((quote) => quote.id !== params.id);
            state.job = heldJob({ sending: "submit", resultReady: undefined, statusText: SUBMITTING });
            emit();
            return new Promise((resolve) => { state.answer = resolve; });
          }
          default: return { ok: true, result: null };
        }
      },
    };
    return { state, emit };
  }

  async function mount() {
    const memory = await import("../src/renderer/src/components/market/openJobsMemory.js");
    // Market as a tester had it: Jobs, Working on.
    memory.keepMarketPlace({ place: "jobs", role: "working" });
    const { createRoot } = await import("react-dom/client");
    const { MarketPane } = await import("../src/renderer/src/components/market/MarketPane.js");
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    await act(async () => { root.render(createElement(MarketPane)); });
    await settle(300);
    return {
      text: () => (container.textContent ?? "").replace(/\s+/g, " "),
      banner: () => container.querySelector("div.market-banner")?.textContent ?? null,
      unmount: () => act(async () => { root.unmount(); container.remove(); }),
    };
  }
  const press = async (label: string) => {
    const button = buttonNamed(dom, label);
    if (!button) throw new Error(`no ${label} button`);
    await act(async () => { button.dispatchEvent(new MiniEvent("click")); });
    await settle(100);
  };

  it("says what became of the Submit after its card left, on the job's row, above Market and on the card that comes back", async () => {
    const { state, emit } = wallet();
    let view = await mount();
    expect(view.text()).toContain("Submit finished work: Write a haiku about autumn leaves");
    expect(view.text()).toContain(ROOM_RESULT_READY);
    await press("Review");
    await press("Submit room result for $0.13");
    expect(state.decides).toEqual(["work_1"]);
    // The wallet answers about a minute later. Meanwhile Market reads again: the card is gone, and the job's row says
    // the Submit waits for the network, where it said "Your agent is working on this job."
    await settle(11_000);
    expect(view.text()).not.toContain("Submit finished work");
    expect(view.text()).toContain(SUBMITTING);
    expect(view.text()).not.toContain(WORKING);
    // The person goes to a chat before the answer comes.
    await view.unmount();
    state.answer!({ ok: false, error: { code: "NOT_AVAILABLE", message: NOT_LANDED } });
    await settle(100);
    // The wallet cleared the attempt: the result waits for a Submit again, and Market comes back saying what happened.
    state.job = heldJob();
    view = await mount();
    expect(view.banner()).toContain(NOT_LANDED);
    expect(view.text()).toContain(ROOM_RESULT_READY);
    expect(view.text()).not.toContain(SUBMITTING);
    // The Submit comes back (Market's own watch asks for it), saying the last try did not go through.
    state.pending = [submitQuote("work_2", "not_landed")];
    emit();
    await settle(11_000);
    expect(view.text()).toContain("Submit finished work: Write a haiku about autumn leaves");
    expect(view.text()).toContain("The last try did not go through. Nothing was sent.");
    await press("Review");
    expect(dom.document.querySelectorAll("p.market-warn").map((node) => node.textContent)).toContain("The last try did not go through. Nothing was sent.");
    // Dismissed, the line goes, and stays gone when Market is opened again.
    await act(async () => { dom.document.querySelector("button.market-close")!.dispatchEvent(new MiniEvent("click")); });
    expect(view.banner()).toBeNull();
    await view.unmount();
    view = await mount();
    expect(view.banner()).toBeNull();
    await view.unmount();
  });

  it("keeps the job's row on the ready line while its Submit card runs out and is asked for again", async () => {
    const { state, emit } = wallet();
    const view = await mount();
    const lines: string[] = [];
    for (const pending of [[submitQuote("work_1")], [], [submitQuote("work_2")], []]) {
      state.pending = pending;
      emit();
      await settle(11_000);
      lines.push(view.text().includes(ROOM_RESULT_READY) ? "ready" : view.text().includes(WORKING) ? "working" : "other");
    }
    expect(lines).toEqual(["ready", "ready", "ready", "ready"]);
    await view.unmount();
  });

  it("says a Submit the network has not confirmed yet, and the row keeps the step's line until Market knows", async () => {
    const { state, emit } = wallet();
    const view = await mount();
    await press("Review");
    await press("Submit room result for $0.13");
    state.answer!({ ok: false, error: { code: "NOT_AVAILABLE", message: PENDING } });
    await settle(11_000);
    expect(view.banner()).toContain(PENDING);
    expect(view.text()).toContain(SUBMITTING);
    // The wallet settles it by itself once its blockhash ran out unlanded, and says so with an event.
    state.job = heldJob();
    state.pending = [submitQuote("work_2", "not_landed")];
    emit();
    await settle(11_000);
    expect(view.text()).not.toContain(SUBMITTING);
    expect(view.text()).toContain(ROOM_RESULT_READY);
    expect(view.text()).toContain("The last try did not go through. Nothing was sent.");
    await view.unmount();
  });
});

describe("a chat's Submit card whose yes did not go through", { timeout: 30_000 }, () => {
  let dom: MiniDom;
  beforeEach(() => {
    vi.resetModules();
    dom = installMiniDom();
    Object.assign(dom.window, { setInterval: (callback: () => void, ms?: number) => setInterval(callback, ms),
      clearInterval: (handle: ReturnType<typeof setInterval>) => clearInterval(handle) });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("keeps the wallet's words with the card when the chat is closed and opened again", async () => {
    const decides: unknown[] = [];
    dom.window.agenc = {
      marketCall: async (method: string, params: unknown) => {
        if (method !== "work.decide") return { ok: true, result: null };
        decides.push(params);
        return { ok: false, error: { code: "NOT_AVAILABLE", message: NOT_LANDED } };
      },
    };
    const { createRoot } = await import("react-dom/client");
    const { ChatWorkCard } = await import("../src/renderer/src/components/market/ChatWorkCards.js");
    const draw = async (waiting: boolean) => {
      const container = dom.document.createElement("div");
      dom.document.body.appendChild(container);
      const root = createRoot(container as unknown as Element);
      await act(async () => { root.render(createElement(ChatWorkCard, { quote: submitQuote("work_9"), waiting, onOpenMarket: () => {} })); });
      return { text: () => (container.textContent ?? "").replace(/\s+/g, " "), unmount: () => act(async () => { root.unmount(); container.remove(); }) };
    };
    const card = await draw(true);
    // A card takes clicks once it has been on screen a moment (useCardGuard).
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)); });
    await act(async () => { buttonNamed(dom, "Submit room result for $0.13")!.dispatchEvent(new MiniEvent("click")); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(decides).toEqual([{ id: "work_9", approve: true }]);
    expect(card.text()).toContain(NOT_LANDED);
    await card.unmount();
    // The chat opened again: the card left the queue with its yes, and still says what became of it.
    const again = await draw(false);
    expect(again.text()).toContain(NOT_LANDED);
    expect(again.text()).not.toContain("no longer waiting for you");
    await again.unmount();
  });
});
