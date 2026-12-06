/**
 * 0.1.23, a mainnet test on 2026-12-03 ("Write a haiku about spring rain", from a tester's Mac): on the
 * Linux PC the person said yes to "Take job for $0.45". Market's line said "Job taken. The room will prepare a result
 * for you to submit." while the take was still under way, then only "The worker could not confirm this action.
 * Refresh the jobs before trying again."; the claim never landed. On the next take that error stood next to it for
 * 40 s. Now a new decision takes the old line away at once and says the take is under way, "Job taken" comes only
 * with the wallet's yes (once the claim is confirmed), a take the network has not confirmed is followed until Market
 * knows, and one that never reached the network says so while its card comes back by itself (agenc-protocol
 * fix/0.1.23-take-words). The Market pane itself, mounted in a minimal DOM over a pretend wallet.
 */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";
import type { JobView, Money, WalletOverview, WorkerQuote } from "../src/vendor/agenc-wallet/types.js";
import { doneWords, JOB_TAKEN, sendingWords, TAKE_NOT_SENT, TAKE_REFUSED, takeOutcomeWords } from "../src/renderer/src/components/market/takeWords.js";
import { workLaterWords } from "../src/renderer/src/components/market/workLaterWords.js";

const NOW = Date.now();
const TASK = "6cWhVbzYcPfz8vD3c2TYbVnCD7sQe4a3EowkBQx9mBqA";
const usd = (cents: number): Money => ({ lamports: String(cents * 100_000), usdCents: cents });
const TAKING = "Taking the job. Waiting for the network to confirm.";
const OLD_ERROR = "The worker could not confirm this action. Refresh the jobs before trying again.";
const LAST_TRY = "The last try did not go through. Nothing was sent.";

function takenJob(patch: Partial<JobView> = {}): JobView {
  return {
    id: `earn_agent_codex_${TASK}`, role: "working", kind: "request", agentId: "agent_codex", title: "Write a haiku about spring rain",
    request: "Write a haiku about spring rain.", acceptance: [], price: usd(45), status: "working", statusText: "Your agent is working on this job.",
    createdAt: NOW - 60_000, updatedAt: NOW - 30_000, task: TASK, listing: null, provider: null, result: null,
    autoApproveAt: null, autoRefundAt: null, reviewEndsAt: null, turnDown: null, canDispute: false, canApprove: false,
    canAskChanges: false, canRefund: false, canRate: false, rating: null, ratingCost: null, turnDownRecorded: false,
    firstRecordCost: null, receiptUrl: null, error: null, marketplaceDeadline: Math.floor(NOW / 1000) + 7200,
    ...patch,
  } as JobView;
}
const takingRow = () => takenJob({ sending: "claim", statusText: TAKING });

function takeQuote(id: string, lastTry?: WorkerQuote["lastTry"]): WorkerQuote {
  return {
    id, agentId: "agent_codex", action: "claim", charge: usd(45), dailyRemaining: usd(500), expiresAt: NOW + 300_000,
    flows: [{ label: "Claim deposit", from: "Agent1111111111111111111111111111111111111111", to: "Claim111111111111111111111111111111111111111", amount: usd(5) }],
    balances: [{ account: "Agent1111111111111111111111111111111111111111", net: usd(-45) }],
    ...(lastTry && { lastTry }),
    job: {
      task: TASK, title: "Write a haiku about spring rain", brief: "Write a haiku about spring rain.", request: "Write a haiku about spring rain.",
      criteria: [], direct: false, contest: false, selectionDeadline: null, buyer: "Buyer11111111111111111111111111111111111111", worker: "Agent1111111111111111111111111111111111111111",
      treasury: "Treasury1111111111111111111111111111111111111", reward: usd(45), payout: usd(43), deposit: usd(5), rent: usd(12), recordRent: usd(0),
      futureRent: usd(12), feeReserve: usd(1), networkFee: usd(1), modelBudgetCents: 40, deadline: Math.floor(NOW / 1000) + 7200, reviewSeconds: 3600,
      releaseBy: null, releaseWindow: null, expiresAt: null, depositReturns: null, resultHash: null, resultBytes: null, preview: null,
      canSubmit: false, canRelease: false,
    } as unknown as WorkerQuote["job"],
  };
}

function overview(): WalletOverview {
  return {
    network: "mainnet", capabilities: ["earn-finishing", "chosen-work"],
    main: { address: "Main1111111111111111111111111111111111111111", balance: usd(5_000), balanceKnown: true, spent: usd(0) },
    held: usd(0), solUsd: 150, pendingApprovals: 0, offline: false, earning: "open", backup: { at: NOW, upToDate: true }, postCost: null,
    agents: [{
      id: "agent_codex", name: "Codex", scope: null, budgetCents: 500, address: "Agent1111111111111111111111111111111111111111",
      balance: usd(300), balanceKnown: true, held: usd(0), spent: usd(0), earned: usd(0),
      policy: { askAboveCents: 500, refill: { enabled: true, topUpToCents: 1, perDayCents: 500 } },
      earn: { enabled: true, state: "watching", lastError: null, jobsDone: 0, minPayCents: 10, setAside: usd(100), offers: [], offer: null,
        offerCost: null, wordsCost: null, retired: false, retire: null, chooseOpenJobs: true, heldChosenJob: false },
      createdAt: NOW - 86_400_000,
    }] as unknown as WalletOverview["agents"],
  };
}

describe("the words for a take while it goes through (0.1.23)", () => {
  it("says the step while it goes through and Job taken only for a confirmed claim", () => {
    expect(sendingWords("claim")).toBe(TAKING);
    expect(sendingWords("submit")).toBe("Submitting. Waiting for the network to confirm.");
    expect(sendingWords("release")).toBe("Giving the job back. Waiting for the network to confirm.");
    expect(sendingWords("release", true)).toBe("Closing the expired claim. Waiting for the network to confirm.");
    expect(doneWords("claim")).toBe(JOB_TAKEN);
    const take = { agentId: "agent_codex", task: TASK };
    // Nothing known yet, and the take waiting for the network on its row: never "taken".
    expect(takeOutcomeWords(take, { working: [], workAsks: [] })).toBeNull();
    expect(takeOutcomeWords(take, { working: [takingRow()] })).toBeNull();
    // Held with no step waiting: the claim is confirmed.
    expect(takeOutcomeWords(take, { working: [takenJob()] })).toBe(JOB_TAKEN);
    // Another agent's job, or another job, says nothing about this take.
    expect(takeOutcomeWords(take, { working: [takenJob({ agentId: "agent_other" })] })).toBeNull();
    // Its card back after a try that did not go through: the take's own words.
    expect(takeOutcomeWords(take, { working: [], workAsks: [takeQuote("work_2", "not_landed")] })).toBe(TAKE_NOT_SENT);
    expect(takeOutcomeWords(take, { working: [], workAsks: [takeQuote("work_2", "failed")] })).toBe(TAKE_REFUSED);
    expect(takeOutcomeWords(take, { working: [], workAsks: [takeQuote("work_2")] })).toBeNull();
    // A chat's card that left the queue says what became of its job only once no step waits for the network.
    expect(workLaterWords("claim", takenJob({ status: "problem", sending: "claim", statusText: TAKING }), NOW)).toBeNull();
    expect(workLaterWords("claim", takenJob({ status: "delivered" }), NOW)).toContain("Job taken.");
    for (const words of [TAKING, JOB_TAKEN, TAKE_NOT_SENT, TAKE_REFUSED, sendingWords("release", true)]) expect(words).not.toMatch(/—|\breal\b/i);
  });
});

describe("Market's line while a take goes through", { timeout: 30_000 }, () => {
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

  /** The pretend wallet: the Take card that waits, the agent's jobs, and a yes that answers when the test says. */
  function wallet() {
    const state = { jobs: [] as JobView[], pending: [takeQuote("work_1")] as WorkerQuote[], decides: [] as string[],
      answer: null as null | ((reply: { ok: boolean; result?: unknown; error?: { code: string; message: string } }) => void) };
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
          case "jobs.list": return { ok: true, result: { jobs: params.role === "working" ? state.jobs : [], next: null } };
          case "activity.list": return { ok: true, result: { activity: [] } };
          case "work.pending": return { ok: true, result: state.pending };
          case "work.decide": {
            state.decides.push(String(params.id));
            // As the wallet does: the card leaves the list before the send, and once the claim is written ahead the
            // job's row says the take waits for the network.
            state.pending = state.pending.filter((quote) => quote.id !== params.id);
            state.jobs = [takingRow()];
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
  /** An earlier decision's error, kept above Market as 0.1.23 keeps it until dismissed. */
  const oldError = async () => (await import("../src/renderer/src/components/market/openJobsMemory.js")).keepMarketNotice(OLD_ERROR);

  it("takes an old error away when the take starts, never says Job taken before the wallet's yes, and says it after", async () => {
    const { state } = wallet();
    await oldError();
    const view = await mount();
    expect(view.banner()).toContain(OLD_ERROR);
    expect(view.text()).toContain("Take a job: Write a haiku about spring rain");
    await press("Review");
    await press("Take job for $0.45");
    expect(state.decides).toEqual(["work_1"]);
    // At once: the take is under way, in place of the old error.
    expect(view.banner()).toContain(TAKING);
    expect(view.banner()).not.toContain(OLD_ERROR);
    // About 40 s of mainnet: Market reads again meanwhile, the row says the take waits for the network, and nothing
    // says "Job taken".
    for (let i = 0; i < 4; i++) {
      await settle(11_000);
      expect(view.banner()).toContain(TAKING);
      expect(view.text()).not.toContain("Job taken");
      expect(view.text()).not.toContain(OLD_ERROR);
    }
    // The wallet's yes comes once the claim is confirmed.
    state.jobs = [takenJob()];
    state.answer!({ ok: true, result: { approved: true } });
    await settle(100);
    expect(view.banner()).toContain(JOB_TAKEN);
    await view.unmount();
  });

  it("follows a take the network has not confirmed, and says Job taken only once its claim is held", async () => {
    const { state, emit } = wallet();
    const view = await mount();
    await press("Review");
    await press("Take job for $0.45");
    state.answer!({ ok: false, error: { code: "NOT_AVAILABLE", message: TAKING } });
    await settle(11_000);
    expect(view.banner()).toContain(TAKING);
    expect(view.text()).not.toContain("Job taken");
    // Still waiting for the network: the same line, also after Market reads again and while Market is away.
    emit();
    await settle(11_000);
    expect(view.banner()).toContain(TAKING);
    await view.unmount();
    // The wallet's own look finds the claim landed: the job is held with no step waiting.
    state.jobs = [takenJob()];
    const again = await mount();
    await settle(11_000);
    expect(again.banner()).toContain(JOB_TAKEN);
    await again.unmount();
  });

  it("says a take that never reached the network did not go through, and its card comes back by itself", async () => {
    const { state, emit } = wallet();
    const view = await mount();
    await press("Review");
    await press("Take job for $0.45");
    // Nothing was sent: the wallet cleared it, so there is no row, and it offers the take again by itself.
    state.jobs = [];
    state.answer!({ ok: false, error: { code: "NOT_AVAILABLE", message: TAKE_NOT_SENT } });
    await settle(100);
    expect(view.banner()).toContain(TAKE_NOT_SENT);
    state.pending = [takeQuote("work_2", "not_landed")];
    emit();
    await settle(11_000);
    expect(view.banner()).toContain(TAKE_NOT_SENT);
    expect(view.text()).toContain("Take a job: Write a haiku about spring rain");
    expect(view.text()).toContain(LAST_TRY);
    expect(view.text()).not.toContain("Job taken");
    // The next yes takes the line away at once and says the take is under way.
    await press("Review");
    await press("Take job for $0.45");
    expect(state.decides).toEqual(["work_1", "work_2"]);
    expect(view.banner()).toContain(TAKING);
    state.jobs = [takenJob()];
    state.answer!({ ok: true, result: { approved: true } });
    await settle(100);
    expect(view.banner()).toContain(JOB_TAKEN);
    await view.unmount();
  });
});

describe("a chat's Take card while its yes goes through", { timeout: 30_000 }, () => {
  let dom: MiniDom;
  beforeEach(() => {
    vi.resetModules();
    dom = installMiniDom();
    Object.assign(dom.window, { setInterval: (callback: () => void, ms?: number) => setInterval(callback, ms),
      clearInterval: (handle: ReturnType<typeof setInterval>) => clearInterval(handle) });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("says the take is under way, never Job taken, until the wallet's yes", async () => {
    let answer: ((reply: { ok: boolean; result?: unknown }) => void) | null = null;
    dom.window.agenc = {
      marketCall: async (method: string) => method === "work.decide"
        ? new Promise((resolve) => { answer = resolve; })
        : { ok: true, result: null },
    };
    const { createRoot } = await import("react-dom/client");
    const { ChatWorkCard } = await import("../src/renderer/src/components/market/ChatWorkCards.js");
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    await act(async () => { root.render(createElement(ChatWorkCard, { quote: takeQuote("work_9"), waiting: true, onOpenMarket: () => {} })); });
    const text = () => (container.textContent ?? "").replace(/\s+/g, " ");
    // A card takes clicks once it has been on screen a moment (useCardGuard).
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)); });
    await act(async () => { buttonNamed(dom, "Take job for $0.45")!.dispatchEvent(new MiniEvent("click")); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(text()).toContain(TAKING);
    expect(text()).not.toContain("Job taken");
    await act(async () => { answer!({ ok: true, result: { approved: true } }); await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(text()).toContain(JOB_TAKEN);
    await act(async () => { root.unmount(); container.remove(); });
  });

  it("keeps a take the network has not confirmed as under way, and says Job taken once its job is held", async () => {
    dom.window.agenc = {
      marketCall: async (method: string) => method === "work.decide"
        ? { ok: false, error: { code: "NOT_AVAILABLE", message: TAKING } }
        : { ok: true, result: null },
    };
    const { createRoot } = await import("react-dom/client");
    const { ChatWorkCard } = await import("../src/renderer/src/components/market/ChatWorkCards.js");
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    const draw = (waiting: boolean, job?: JobView) => act(async () => {
      root.render(createElement(ChatWorkCard, { quote: takeQuote("work_8"), waiting, onOpenMarket: () => {}, ...(job && { job }) }));
    });
    const text = () => (container.textContent ?? "").replace(/\s+/g, " ");
    await draw(true);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)); });
    await act(async () => { buttonNamed(dom, "Take job for $0.45")!.dispatchEvent(new MiniEvent("click")); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    // The card left the queue with its yes; its job waits for the network.
    await draw(false, takingRow());
    expect(text()).toContain(TAKING);
    expect(text()).not.toContain("Job taken");
    // The claim landed: the job is held with no step waiting.
    await draw(false, takenJob());
    expect(text()).toContain(JOB_TAKEN);
    await act(async () => { root.unmount(); container.remove(); });
  });
});
