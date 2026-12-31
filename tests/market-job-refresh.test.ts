import { createHash } from "node:crypto";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MarketHostState } from "../src/shared/market.js";
import type { WalletEvent } from "../src/vendor/agenc-wallet/protocol.js";
import { parseUsdc } from "../src/vendor/agenc-wallet/format.js";
import type { ActivityView, JobView } from "../src/vendor/agenc-wallet/types.js";
import type { MarketData } from "../src/renderer/src/market.js";
import { deliveredJob, NETWORK } from "./helpers/market-read-counter.js";
import { buttonNamed, installMiniDom, MiniElement, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";

let dom: MiniDom;
let root: Root;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  dom = installMiniDom();
  Object.assign(dom.document, { compatMode: "CSS1Compat" });
  Object.assign(dom.window, { setInterval, clearInterval });
  const { createRoot } = await import("react-dom/client");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  root = createRoot(container as unknown as Element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  (await import("../src/renderer/src/market.js")).forgetMarketPanel();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const row = () => dom.document.querySelector(".market-job-row")?.textContent;
const held = () => dom.document.querySelectorAll(".market-job-panel").map(panel => panel.hasAttribute("disabled"));
/** The same wait in steps, so React draws and reads between timers as it does in the app. */
const run = async (ms: number, each?: () => void) => {
  for (let left = ms; left > 0; left -= 250) {
    await advance(Math.min(250, left));
    each?.();
  }
};
const later = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const otherDelivery = (): JobView => ({ ...deliveredJob(), id: "job_other", task: "OtherTask" });
const waiting = (): JobView => ({
  ...deliveredJob(), status: "waiting", statusText: "Waiting for the provider to start.",
  canApprove: false, result: null, autoApproveAt: null,
});
const openRow = (index = 0) => act(async () => { dom.document.querySelectorAll(".market-job-row")[index]!.dispatchEvent(new MiniEvent("click")); });
/** How many cancel buttons are on screen and free to press: neither the button nor the card around it is disabled. */
const cancels = () => dom.document.querySelectorAll("button")
  .filter(node => node.textContent.trim() === "Cancel and get the price back" && node.closest("[disabled]") === null).length;

/** Mount just the panel so each change can be checked against the list reads. */
async function show(job: JobView, host: Partial<MarketHostState> = {}, others: JobView[] = [], notifications = false) {
  const { WaitingForYou } = await import("../src/renderer/src/components/market/WaitingForYou.js");
  const { useMarketPanel } = await import("../src/renderer/src/market.js");
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const { createMockMarket } = await import("../src/renderer/src/devMockMarket.js");
  const mock = createMockMarket();
  let event: ((event: WalletEvent) => void) | undefined;
  let push: ((state: MarketHostState) => void) | undefined;
  const reads = { buying: 0, working: 0, overview: 0 };
  const fresh: boolean[] = [];
  /** Why the window says "Offline", if it does. */
  const shown = { trouble: null as string | null, data: null as MarketData | null, refresh: () => {} };
  const state = { job, delay: 0, workingDelay: 0, fail: false as boolean | JobView["role"], offline: false,
    approve: undefined as (() => Promise<JobView>) | undefined,
    activityDelay: 0,
    activity: undefined as ActivityView[] | undefined,
    /** What a list that fails is answered with. */
    refusal: NETWORK as { ok: false; error: { code: string; message: string } },
    /** The balances are asked for and never answer. */
    parked: false,
    /** Only the activity list fails. */
    activityFails: false,
    /** What a cancel returns, in the wallet's words. Its list rows say it too. */
    quote: "Cancelling refunds the full price.",
    /** What the wallet does for `jobs.get` before it answers. */
    look: undefined as ((jobId: string) => Promise<void>) | undefined };
  const whole = { asked: 0, answered: 0 };
  const view = (row: JobView): JobView => ({ ...row, ...(row.status === "waiting" && row.canRefund && { refundQuote: state.quote }) });
  dom.window.agenc = {
    ...mock,
    marketState: async () => ({ ...await mock.marketState(true), refreshSeconds: { marketPanel: 900, settingsOverview: 800 }, ...host }),
    onMarketState: (listener: typeof push) => { push = listener; return () => { push = undefined; }; },
    onMarketEvent: (listener: typeof event) => { event = listener; return () => { event = undefined; }; },
    marketCall: async (method: string, params: { role: JobView["role"]; jobId: string }) => {
      if (job.status === "needs_approval") {
        if (method === "approvals.page") return { ok: true, result: { entries: [{ id: "hire", jobId: job.id }], next: null } };
        if (method === "approvals.get") return { ok: true, result: { status: "pending", approval: { id: "hire", jobId: job.id, agentId: job.agentId } } };
      }
      if (method === "overview") {
        reads.overview++;
        fresh.push("fresh" in params && params.fresh === true);
        if (state.parked) return new Promise(() => {});
        if (state.offline) return { ok: true, result: { network: "sandbox", agents: [], offline: true } };
      }
      if (method === "activity.list" && state.activityFails) return NETWORK;
      if (method === "activity.list" && state.activity) {
        const activity = state.activity;
        if (state.activityDelay) await later(state.activityDelay);
        return { ok: true, result: { activity } };
      }
      if (method === "jobs.approve" && state.approve) return { ok: true, result: { job: await state.approve() } };
      if (method === "jobs.list") {
        reads[params.role]++;
        const jobs = [state.job, ...others].filter(row => row.role === params.role).map(view);
        const delay = state.delay + (params.role === "working" ? state.workingDelay : 0);
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        return state.fail === true || state.fail === params.role ? state.refusal : { ok: true, result: { jobs } };
      }
      if (method === "jobs.get") {
        whole.asked++;
        await state.look?.(params.jobId);
      }
      const current = others.find(row => row.id === params.jobId) ?? state.job;
      if (method === "jobs.get") {
        whole.answered++;
        return { ok: true, result: { job: { ...view(current), previewTruncated: false } } };
      }
      if (method === "jobs.reviewRecord") return { ok: true, result: {
        quote: { id: current.id, canPay: current.canApprove, actions: ["reject"], deliveryHash: current.result?.hash,
          fee: current.price, bond: current.price, disputeRent: current.price, rejectionRent: current.price,
          rejectionTotal: current.price, reviewEndsAt: current.autoApproveAt },
        termsAvailable: true, entries: [], historyAvailable: true, draft: null,
      } };
      return mock.marketCall(method, params);
    },
  };
  function Panel() {
    const { data, loadError, refresh } = useMarketPanel();
    shown.trouble = loadError;
    shown.data = data;
    shown.refresh = refresh;
    if (notifications) return createElement(WaitingForYou, {
      data, refresh, onNotice() {}, onLook() {}, open() {}, async onDecide() {}, async onDecideOffer() {},
    });
    return data && createElement(MarketJobs, {
      data, role: job.role, onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh,
    });
  }
  await act(async () => root.render(createElement(Panel)));
  const emit = (change: WalletEvent = { type: "job", jobId: job.id }) => act(async () => { event?.(change); });
  const answer = (job: JobView | undefined, activity?: ActivityView) => act(async () => {
    push?.({ ...await mock.marketState(true), ...host, ...(job && { panelJob: job }), ...(activity && { panelActivity: activity }) });
  });
  /** The wallet saves its record of a job and says so. */
  const change = (patch: Partial<JobView> = {}, jobId = job.id) => {
    const saved = (row: JobView) => ({ ...row, ...patch, updatedAt: Date.now() });
    const other = others.findIndex(row => row.id === jobId);
    if (other < 0) state.job = saved(state.job);
    else others[other] = saved(others[other]!);
    event?.({ type: "job", jobId });
  };
  return { reads, state, emit, fresh, answer, whole, change, shown };
}

it("updates a waiting buyer card on a burst of job events without refreshing balances", async () => {
  const { state, emit, reads } = await show(waiting());
  expect(row()).toContain("Waiting for the provider to start");
  state.job = deliveredJob();
  for (let i = 0; i < 10; i++) await emit();
  await advance(2_000);
  expect(row()).toContain("Delivered");
  expect(reads).toEqual({ buying: 2, working: 2, overview: 1 });
});

it("leaves Placing the order on an overview event even at a slow panel pace", async () => {
  const { state, emit } = await show({ ...waiting(), status: "starting", statusText: "Placing the order." });
  expect(row()).toContain("Placing the order.");
  state.job = { ...waiting(), status: "failed", statusText: "The order failed.", canRefund: false };
  await emit({ type: "overview" });
  await advance(2_000);
  expect(row()).toContain("The order failed.");
  expect(row()).not.toContain("Placing the order.");
});

it("replaces a delivered seller card with the paid wallet row", async () => {
  const words = "Delivered. Waiting for the buyer to approve it.";
  const job = deliveredJob();
  const { state, emit } = await show({ ...job, id: `earn_${job.agentId}_${job.task}`, role: "working", statusText: words, canApprove: false, canRefund: false });
  expect(row()).toContain(words);
  await emit({ type: "job", jobId: job.id });
  expect(held()).toEqual([false]);
  state.job = { ...state.job, status: "paid", statusText: "Done. Your agent earned $0.50." };
  await emit();
  expect(held()).toEqual([true]);
  await advance(2_000);
  expect(held()).toEqual([false]);
  expect(row()).toContain("Your agent earned $0.50.");
  expect(dom.document.body.textContent).not.toContain(words);
});

it("keeps a focused turn-down note editable while another delivery changes", async () => {
  const other = otherDelivery();
  const { emit } = await show(deliveredJob(), {}, [other]);
  await act(async () => { buttonNamed(dom, "Turn it down")!.dispatchEvent(new MiniEvent("click")); });
  const note = dom.document.querySelector("textarea")!;
  note.focus();
  await act(async () => {
    note.value = "The last section is missing.";
    note.dispatchEvent(new MiniEvent("input"));
  });
  const checkNote = () => {
    expect(dom.document.querySelector("textarea")).toBe(note);
    expect(dom.document.activeElement).toBe(note);
    expect(note.value).toBe("The last section is missing.");
    expect(note.closest("[disabled]")).toBeNull();
    expect(buttonNamed(dom, "Yes, turn it down")!.hasAttribute("disabled")).toBe(false);
  };
  await emit({ type: "job", jobId: other.id });
  expect(held()).toEqual([false, true]);
  checkNote();
  await emit({ type: "overview" });
  checkNote();
  await advance(2_000);
  expect(held()).toEqual([false, false]);
  checkNote();
});

it("refreshes both lists for an overview without holding a card", async () => {
  const { emit, reads } = await show(deliveredJob());
  await emit({ type: "overview" });
  expect(held()).toEqual([false]);
  await advance(2_000);
  expect(reads).toEqual({ buying: 2, working: 2, overview: 1 });
  expect(held()).toEqual([false]);
});

it("releases only the jobs whose last change preceded the read of both lists", async () => {
  const other = otherDelivery();
  const { state, emit, reads } = await show(deliveredJob(), {}, [other]);
  state.workingDelay = 1_000;
  await emit();
  await emit({ type: "job", jobId: other.id });
  await advance(2_000); // The buying list alone cannot release either buyer card.
  expect(held()).toEqual([true, true]);
  await emit({ type: "job", jobId: other.id });
  await emit({ type: "overview" });
  await advance(1_000);
  expect(held()).toEqual([false, true]);
  await advance(9_999);
  expect(held()).toEqual([false, true]);
  await advance(1);
  expect(held()).toEqual([false, false]);
  expect(reads).toEqual({ buying: 3, working: 3, overview: 1 });
});

it.each(["list", "full", "offline"])("holds every card after a failed or offline read (%s)", async problem => {
  const { state, emit, reads } = await show(deliveredJob(), {}, [otherDelivery()]);
  if (problem === "offline") state.offline = true;
  else state.fail = "working";
  await emit();
  if (problem !== "list") await emit({ type: "approval", approvalId: "approval_1" });
  expect(held()).toEqual([true, false]);
  await advance(2_000);
  expect(reads.overview).toBe(problem === "list" ? 1 : 2);
  expect(held()).toEqual([true, true]);
  // Reads work again: the cards do not wait for the 15 minutes the server asks for between reads.
  Object.assign(state, { offline: false, fail: false });
  await run(21_000);
  expect(held()).toEqual([false, false]);
});

it("keeps all cards held on wake until the new full read, then only jobs changed during it", async () => {
  const { state, emit, reads } = await show(deliveredJob(), {}, [otherDelivery()]);
  state.delay = 1_000;
  await emit({ type: "overview" });
  await advance(2_000);
  Object.assign(dom.document, { hidden: true });
  await emit({ type: "overview" });
  Object.assign(dom.document, { hidden: false });
  await act(async () => { dom.document.dispatchEvent(new MiniEvent("visibilitychange")); });
  expect(held()).toEqual([true, true]);
  await advance(1_000); // The lists started before the window came back.
  expect(reads.overview).toBe(2);
  expect(held()).toEqual([true, true]);
  await emit();
  await advance(1_000);
  expect(held()).toEqual([true, false]);
});

it("uses the timer only while visible, applies a covered event once and catches up on return", async () => {
  const { state, reads, emit, fresh } = await show(waiting());
  state.job = deliveredJob();
  await advance(10_000);
  expect(row()).toContain("Delivered");
  expect(reads).toEqual({ buying: 2, working: 1, overview: 1 });
  await advance(50_000);
  expect(reads).toEqual({ buying: 3, working: 2, overview: 1 });
  Object.assign(dom.document, { hidden: true });
  state.job = { ...state.job, status: "paid", statusText: "Paid to the provider.", canApprove: false };
  for (let i = 0; i < 10; i++) await emit();
  await advance(2_000);
  expect(row()).toContain("Paid to the provider.");
  await advance(120_000);
  expect(reads).toEqual({ buying: 4, working: 3, overview: 1 });
  expect(fresh).toEqual([true]);
  Object.assign(dom.document, { hidden: false });
  await act(async () => { dom.document.dispatchEvent(new MiniEvent("visibilitychange")); });
  expect(reads.buying).toBe(5);
  expect(fresh).toEqual([true, true]);
  await emit();
  await act(async () => root.render(null));
  await advance(1_000_000);
  expect(reads.buying).toBe(5);
});

it("opens while covered and handles unfocused events with background polling off", async () => {
  let focused = false;
  Object.assign(dom.document, { hidden: true, hasFocus: () => focused });
  const { reads, emit, state, fresh } = await show(waiting(), { backgroundPolling: false });
  expect(row()).toContain("Waiting for the provider");
  expect(fresh).not.toContain(true);
  Object.assign(dom.document, { hidden: false });
  await act(async () => { dom.document.dispatchEvent(new MiniEvent("visibilitychange")); });
  state.job = deliveredJob();
  await emit();
  await advance(2_000);
  expect(row()).toContain("Delivered");
  const afterChange = { ...reads };
  await advance(120_000);
  expect(reads).toEqual(afterChange);
  expect(fresh).not.toContain(true);
  focused = true;
  await act(async () => { dom.window.dispatchEvent(new MiniEvent("focus")); });
  expect(fresh.at(-1)).toBe(true);
});

it("reads immediately even after a short native occlusion without a wallet event", async () => {
  const { state, reads } = await show(waiting());
  let visible = false;
  Object.assign(dom.window.agenc, { windowVisible: () => visible });
  await act(async () => { dom.document.dispatchEvent(new MiniEvent("visibilitychange")); });
  state.job = deliveredJob();
  await advance(1_000);
  visible = true;
  await act(async () => {
    dom.document.dispatchEvent(new MiniEvent("visibilitychange"));
    dom.window.dispatchEvent(new MiniEvent("focus"));
  });
  expect(row()).toContain("Delivered");
  expect(reads.buying).toBe(2);
});

it.each([false, true])("shows the amount at confirmation during a 25 s transaction read and 30 s lists (hidden %s)", async hidden => {
  Object.assign(dom.document, { hasFocus: () => true });
  const price = { ...parseUsdc("3.00")!, lamports: "3000000", usdCents: 300 };
  // In one run the computer clock has stepped back since the delivered row was written.
  const delivered = { ...deliveredJob(), price, ...(hidden && { updatedAt: Date.now() + 60_000 }) };
  const { state, emit, answer, reads, whole, shown } = await show(delivered, { backgroundPolling: false });
  const card = dom.document.querySelector(".market-job-row");
  const place = dom.document.querySelector(".market-job")!;
  Object.assign(place, { getBoundingClientRect: () => ({ height: 527 }) });
  const text = () => dom.document.body.textContent;
  const pay = () => dom.document.querySelectorAll("button").find(b => b.textContent.startsWith("Approve and pay"));
  const approval = vi.fn(async () => {
    await later(1_800 + 25_000);
    return state.job;
  });
  state.approve = approval;
  // Both lists and Lately take their snapshots before the payment.
  state.activity = [];
  state.delay = state.activityDelay = 30_000;
  await act(async () => shown.refresh());
  expect(reads.buying).toBe(2);
  const button = pay()!;
  expect(button.textContent).toContain("3.00 USDC");
  await act(async () => {
    button.dispatchEvent(new MiniEvent("click"));
    button.dispatchEvent(new MiniEvent("click"));
  });
  expect.soft(approval).toHaveBeenCalledTimes(1);
  Object.assign(dom.document, { hidden, hasFocus: () => !hidden });
  await advance(1_799);
  expect(text()).toContain("Paying…");
  expect(row()).toContain("Delivered");
  await advance(1);
  const confirmed = Date.now();
  const paid: JobView = { ...delivered, status: "paid", statusText: "Paid to the provider.", updatedAt: confirmed,
    canApprove: false, canRefund: false, result: null };
  const line: ActivityView = { id: "a1", kind: "paid", jobId: paid.id, agentId: paid.agentId, amount: price,
    text: "Paid to the provider.", ts: confirmed, signature: null };
  state.activity = [line];
  state.job = paid;
  await answer(paid, line);
  await emit();
  let kept = "527px";
  const check = () => {
    expect(dom.document.querySelector(".market-job-row")).toBe(card);
    expect(row()).toContain("Paid");
    expect(row()).toContain("3.00 USDC");
    expect.soft(place.style.minHeight).toBe(kept);
    expect.soft(place.style.overflowY).toBeFalsy();
    expect(text()).not.toMatch(/Paying…|Approve and pay/);
    expect.soft(shown.data?.activity.slice(0, state.activity!.length)).toEqual(state.activity);
    expect(shown.data?.buying.filter(job => job.status === "delivered")).toHaveLength(0);
  };
  check();
  expect(Date.now() - confirmed).toBe(0);
  expect(reads.buying).toBe(2);
  expect.soft(whole.asked).toBe(0);
  await advance(24_999);
  check();
  const back: ActivityView = { ...line, id: "a2", kind: "tidied", amount: deliveredJob().price, text: "Part of the deposit came back." };
  state.activity = [back, line];
  await answer(undefined, back);
  await answer(undefined, back);
  check();
  state.job = { ...paid, receiptUrl: "https://explorer.solana.com/tx/paid", result: delivered.result,
    operatorPayment: { address: "provider", paid: price, forfeited: price, sellerNet: price } };
  await answer(state.job);
  await advance(1);
  expect(text()).toContain("View the receipt");
  check();
  // The receipt was the last thing the card had to say. The space under it closes without a scroll or a press.
  await advance(400);
  kept = "";
  check();
  // The next regular list has the same payment but omits its payout split.
  const { operatorPayment, ...preview } = state.job;
  state.job = preview;
  state.delay = state.activityDelay = 0;
  // The stale list and activity replies arrive last.
  await advance(3_200);
  await advance(5);
  check();
  expect(text()).toContain("View the receipt");
  expect(shown.data?.buying[0]?.operatorPayment).toEqual(operatorPayment);
  expect(whole.asked).toBe(0);
  expect(approval).toHaveBeenCalledTimes(1);
  await openRow();
  await openRow();
  expect(place.style.minHeight).toBeFalsy();
});

it("uses the open card's one detail read after a missing payment body becomes available at 13 s", async () => {
  Object.assign(dom.document, { hasFocus: () => true });
  const delivered = deliveredJob();
  const { state, answer, whole } = await show(delivered);
  let finish!: (job: JobView) => void;
  state.approve = () => new Promise(resolve => { finish = resolve; });
  const pay = dom.document.querySelectorAll("button").find(b => b.textContent.startsWith("Approve and pay"))!;
  await act(async () => { pay.dispatchEvent(new MiniEvent("click")); });
  const paid: JobView = { ...delivered, status: "paid", statusText: "Paid to the provider.", updatedAt: Date.now(),
    canApprove: false, canRefund: false, receiptUrl: "https://agenc.ag/receipt/paid" };
  state.job = paid;
  await answer(paid);
  await act(async () => finish(paid));
  expect(row()).toContain("Paid");
  expect(dom.document.body.textContent).toContain("View the receipt");
  await run(13_000);
  expect.soft(whole.asked).toBe(0);
  // Only jobs.get has the split. No other job event, list change or click follows.
  state.look = async () => {
    const price = paid.price;
    state.job = { ...paid, operatorPayment: { address: "provider", paid: price, forfeited: price, sellerNet: price } };
  };
  await run(8_000);
  expect(dom.document.body.textContent).toContain("Total paid to seller");
  await run(21_000);
  expect(whole.asked).toBe(1);
});

it("follows a verified hire and its refund under cover while both the queue and the lists still offer the hire", async () => {
  const pending: JobView = { ...waiting(), status: "needs_approval", statusText: "Review this hire." };
  const { state, shown, answer, reads } = await show(pending);
  expect(shown.data?.approvals.map(item => item.id)).toEqual(["hire"]);
  state.delay = 30_000;
  await advance(60_000);
  Object.assign(dom.document, { hidden: true });
  const hired = { ...waiting(), publicationVerified: true, updatedAt: Date.now() };
  await answer(hired);
  expect(row()).toContain("Waiting for the provider");
  expect(shown.data?.approvals).toHaveLength(0);
  await answer({ ...hired, status: "refunded", statusText: "The price came back.", canRefund: false });
  expect(row()).toContain("The price came back.");
  expect(reads.buying).toBe(2);
  await advance(30_000);
  expect(row()).toContain("The price came back.");
  expect(shown.data?.approvals).toHaveLength(0);
});

it("shows a paid answer under cover and never lets an outstanding delivered list undo it", async () => {
  const { state, emit, answer, reads } = await show(deliveredJob());
  state.delay = 8_000;
  await advance(60_000);
  Object.assign(dom.document, { hidden: true });
  await emit();
  state.job = { ...state.job, status: "paid", statusText: "Paid to the provider.", canApprove: false, updatedAt: Date.now() };
  await answer(state.job);
  expect(row()).toContain("Paid to the provider.");
  await advance(8_000);
  expect(row()).toContain("Paid to the provider.");
  expect(reads.buying).toBe(2);
  expect(held()).toEqual([true]);
  state.delay = 0;
  await advance(2_000);
  expect(held()).toEqual([false]);
  expect(row()).toContain("Paid to the provider.");
});

it("keeps an older payable snapshot disabled from the change until the paid row arrives", async () => {
  const { state, emit } = await show(deliveredJob());
  const actions = () => dom.document.querySelector(".market-job-panel")!;
  const pay = () => dom.document.querySelectorAll("button").find(button => button.textContent.startsWith("Approve and pay"));
  expect(pay()).toBeDefined();
  expect(actions().hasAttribute("disabled")).toBe(false);
  state.delay = 5_000;
  await advance(60_000);
  state.job = { ...state.job, status: "paid", statusText: "Paid to the provider.", canApprove: false, canRefund: false };
  await emit();
  expect(actions().hasAttribute("disabled")).toBe(true);
  state.delay = 0;
  await advance(5_000);
  expect(actions().hasAttribute("disabled")).toBe(true);
  await advance(2_000);
  expect(row()).toContain("Paid to the provider.");
  expect(pay()).toBeUndefined();
  expect(actions().hasAttribute("disabled")).toBe(false);
});

it("applies a paid reply even when the window was covered during the read", async () => {
  const { state, emit, reads } = await show(deliveredJob());
  const disabled = () => dom.document.querySelector(".market-job-panel")!.hasAttribute("disabled");
  state.delay = 1_000;
  state.job = { ...state.job, status: "paid", statusText: "Paid to the provider.", canApprove: false, canRefund: false };
  await emit();
  await advance(2_000);
  Object.assign(dom.document, { hidden: true });
  await advance(60_000);
  expect(reads.buying).toBe(2);
  expect(row()).toContain("Paid to the provider.");
  expect(disabled()).toBe(false);
  state.delay = 0;
  Object.assign(dom.document, { hidden: false });
  await act(async () => { dom.document.dispatchEvent(new MiniEvent("visibilitychange")); });
  expect(row()).toContain("Paid to the provider.");
  expect(disabled()).toBe(false);
});

it("paces a single trailing list read for events during an older read", async () => {
  const { state, reads, emit } = await show(waiting());
  state.delay = 5_000;
  await emit();
  await advance(2_000);
  state.delay = 0;
  state.job = deliveredJob();
  await emit();
  await emit({ type: "overview" });
  await advance(9_999);
  expect(reads.buying).toBe(2);
  await advance(1);
  expect(row()).toContain("Delivered");
  expect(reads.buying).toBe(3);
});

it("keeps the previous receipt and backs off when the list fails", async () => {
  const { reads, state, emit } = await show({ ...deliveredJob(), status: "paid", canApprove: false, statusText: "Paid to the provider." });
  state.fail = true;
  let last = Date.now();
  await emit();
  await advance(2_000);
  expect(reads).toEqual({ buying: 2, working: 2, overview: 1 });
  // The server asks for 15 minutes between reads. A held card tries sooner, then later each time, up to two minutes. Events change nothing.
  const waits: number[] = [];
  for (let second = 0; second < 390; second++) {
    const before = reads.buying;
    if (second % 20 === 0) await emit();
    await advance(1_000);
    if (reads.buying === before) continue;
    waits.push((Date.now() - last) / 1_000);
    last = Date.now();
  }
  expect(waits).toEqual([20, 40, 80, 120, 120]);
  expect(row()).toContain("Paid to the provider.");
  expect(reads).toEqual({ buying: 7, working: 7, overview: 6 });
});

it("keeps to the server's pace after failures while it asks for one", async () => {
  const { reads, state, emit } = await show({ ...deliveredJob(), status: "paid", canApprove: false, statusText: "Paid to the provider." }, { refreshesSlower: true });
  state.fail = true;
  await emit();
  const waits: number[] = [];
  let last = Date.now();
  for (let second = 0; second < 700; second++) {
    const before = reads.buying;
    await advance(1_000);
    if (reads.buying === before) continue;
    waits.push(Math.round((Date.now() - last) / 1_000));
    last = Date.now();
  }
  // The lists once more for the held card, then all of it, later each time.
  expect(waits.slice(2)).toEqual([40, 80, 160, 320]);
});

it("reads at once when the computer's network is back, and at most two minutes later in any case", async () => {
  const { reads, state, shown } = await show(deliveredJob(), { refreshSeconds: { marketPanel: 20, settingsOverview: 20 } });
  expect(shown.trouble).toBeNull();
  state.fail = true;
  state.offline = true;
  await run(10 * 60_000);
  expect(shown.trouble).not.toBeNull();
  expect(held()).toEqual([true]);
  // The network is back, and the computer says so.
  state.fail = false;
  state.offline = false;
  const before = reads.overview;
  await act(async () => { dom.window.dispatchEvent(new MiniEvent("online")); });
  await run(250);
  expect(reads.overview).toBe(before + 1);
  expect(shown.trouble).toBeNull();
  expect(held()).toEqual([false]);
  // Nobody hears of it when only the server was away.
  state.fail = true;
  state.offline = true;
  await run(20 * 60_000);
  state.fail = false;
  state.offline = false;
  await run(121_000);
  expect(shown.trouble).toBeNull();
  // With everything there the event asks for nothing.
  const settled = reads.overview;
  await act(async () => { dom.window.dispatchEvent(new MiniEvent("online")); });
  await run(250);
  expect(reads.overview).toBe(settled);
});

it("backs off a failed covered read, then accepts the next event without a wake", async () => {
  const { reads, state, emit } = await show(waiting(), { refreshSeconds: { marketPanel: 20, settingsOverview: 20 } });
  Object.assign(dom.document, { hidden: true });
  state.fail = true;
  await emit();
  await advance(2_000);
  expect(reads.buying).toBe(2);
  state.fail = false;
  state.job = deliveredJob();
  await emit();
  await advance(19_999);
  expect(reads.buying).toBe(2);
  await advance(1);
  expect(row()).toContain("Delivered");
  expect(held()).toEqual([false]);
  await advance(120_000);
  expect(reads).toEqual({ buying: 3, working: 3, overview: 1 });
});

it.each(["refreshesSlower", "agencLimitReached"])("reads early under %s only to end a hold, once for many events", async flag => {
  const { reads, emit } = await show(deliveredJob(), { [flag]: true });
  await emit({ type: "overview" });
  await run(120_000);
  expect(reads).toEqual({ buying: 1, working: 1, overview: 1 });
  for (let i = 0; i < 10; i++) await emit();
  expect(held()).toEqual([true]);
  await run(1_000);
  expect(held()).toEqual([false]);
  for (let i = 0; i < 10; i++) await emit();
  await run(21_000);
  expect(held()).toEqual([false]);
  await run(120_000);
  expect(reads).toEqual({ buying: 3, working: 3, overview: 1 });
});

/**
 * A hire nobody holds. The wallet looks at the chain before it answers `jobs.get`. For such a job that moves the
 * refund time by a few milliseconds, so the wallet saves the job again and reports a change (`#stepTrack`).
 */
async function showOpenHire(looking = 4_500) {
  const market = await show({ ...waiting(), canRefund: true, autoRefundAt: Date.now() + 3_600_000 });
  market.state.look = async () => {
    await later(looking);
    market.change({ autoRefundAt: market.state.job.autoRefundAt! + 7 });
    await later(500);
  };
  await openRow();
  return market;
}

it("reads an unchanged open hire whole once and keeps its cancel button through list refreshes (0.1.34, seen live)", async () => {
  const { emit, reads, whole } = await showOpenHire();
  await run(15_000);
  expect(cancels()).toBe(1);
  for (let i = 0; i < 6; i++) {
    await emit({ type: "overview" });
    await run(20_000, () => expect(cancels()).toBe(1));
  }
  expect(reads.buying).toBeGreaterThanOrEqual(8);
  expect(whole).toEqual({ asked: 1, answered: 1 });
});

it("settles two open hires, though each look at one moves the refund time of the other", async () => {
  // The wallet keeps one reading of the chain's clock. Every look takes a new one, and once a minute the wallet
  // writes every open job's refund time from the last one.
  let clock = Date.now() + 3_600_000;
  const one = { ...waiting(), canRefund: true, autoRefundAt: clock };
  const others = [{ ...one, id: "job_other", task: "OtherTask" }];
  const { state, change, whole } = await show(one, {}, others);
  const save = (jobId: string) => {
    if ([state.job, ...others].find(row => row.id === jobId)!.autoRefundAt !== clock) change({ autoRefundAt: clock }, jobId);
  };
  state.look = async jobId => {
    await later(1_000);
    clock += 7;
    save(jobId);
    await later(500);
  };
  await openRow(0);
  await openRow(1);
  for (let minute = 0; minute < 5; minute++) {
    await run(60_000);
    expect(cancels()).toBe(2);
    await act(async () => { for (const { id } of [state.job, ...others]) save(id); });
  }
  expect(whole).toEqual({ asked: 2, answered: 2 });
});

it("keeps the cancel button of a changed hire blocked until its new whole job is there", async () => {
  const { change, whole } = await showOpenHire();
  await run(15_000);
  expect(cancels()).toBe(1);
  const { asked, answered } = whole;
  await act(async () => change({ statusText: "The provider took this job and gave it back." }));
  expect(cancels()).toBe(0);
  // The new row comes first. The quote the person saw belongs to the job as it was.
  for (let i = 0; i < 100 && whole.answered === answered; i++) {
    await run(250);
    if (whole.answered === answered) expect(cancels()).toBe(0);
  }
  expect(row()).toContain("gave it back");
  await run(15_000);
  expect(cancels()).toBe(1);
  expect(whole.asked).toBe(asked + 1);
});

it("keeps the cancel button blocked when what a cancel returns changed along with the refund time", async () => {
  const { state, change, whole } = await showOpenHire();
  await run(15_000);
  expect(cancels()).toBe(1);
  const { asked, answered } = whole;
  // Another cancel has just paid for the one-time record. The row says so before the new whole job is there.
  state.quote = "Cancelling refunds the full price. The record is already paid.";
  await act(async () => change({ autoRefundAt: state.job.autoRefundAt! + 7 }));
  for (let i = 0; i < 100 && whole.answered === answered; i++) {
    await run(250);
    if (whole.answered === answered) expect(cancels()).toBe(0);
  }
  await run(15_000);
  expect(cancels()).toBe(1);
  expect(whole.asked).toBe(asked + 1);
  // The mini DOM has no native dialog.
  vi.stubGlobal("HTMLElement", MiniElement);
  const create = dom.document.createElement.bind(dom.document);
  vi.spyOn(dom.document, "createElement").mockImplementation(tag =>
    Object.assign(create(tag), tag === "dialog" && { showModal() {}, close() {} }));
  await act(async () => { buttonNamed(dom, "Cancel and get the price back")!.dispatchEvent(new MiniEvent("click")); });
  expect(dom.document.body.textContent).toContain("The record is already paid.");
});

it.each(["answers without a quote", "fails"])("gets the cancel button back after a busy connection whose read %s", async busy => {
  const { state, change, whole } = await showOpenHire();
  const good = state.look;
  await run(15_000);
  const { asked } = whole;
  // A 429 pauses the wallet's checks. A look that fails takes back that nobody holds the job.
  state.look = async () => {
    await later(1_000);
    if (state.job.canRefund) change({ canRefund: false });
    if (busy === "fails") throw new Error("The Solana connection is busy (429). Background checks are paused.");
  };
  await act(async () => change());
  await run(40_000);
  expect(cancels()).toBe(0);
  expect(whole.asked).toBeLessThanOrEqual(asked + 2);
  // The checks resume: the wallet sees the open job again and says so.
  state.look = good;
  await act(async () => change({ canRefund: true }));
  await run(20_000);
  expect(cancels()).toBe(1);
  const settled = whole.asked;
  await run(120_000, () => expect(cancels()).toBe(1));
  expect(whole.asked).toBe(settled);
  expect(settled).toBeLessThanOrEqual(asked + 3);
});

/** The window goes away and comes back: every card is held until it was read again. */
async function comeBack() {
  Object.assign(dom.document, { hidden: true });
  await act(async () => { dom.document.dispatchEvent(new MiniEvent("visibilitychange")); });
  await run(30_000);
  Object.assign(dom.document, { hidden: false });
  await act(async () => { dom.document.dispatchEvent(new MiniEvent("visibilitychange")); });
}

it("ends the holds with fresh lists when the balances never answer", async () => {
  const { state, emit, reads } = await show(deliveredJob());
  state.parked = true;
  await comeBack();
  expect(reads.overview).toBe(2);
  expect(held()).toEqual([true]);
  await run(21_000);
  expect(held()).toEqual([false]);
  await emit();
  expect(held()).toEqual([true]);
  await run(21_000);
  expect(held()).toEqual([false]);
  expect(reads.overview).toBe(2);
});

it("keeps the cards free when only the activity list fails", async () => {
  const { state, reads } = await show(deliveredJob());
  state.activityFails = true;
  await comeBack();
  await run(1_000);
  expect(reads).toEqual({ buying: 2, working: 2, overview: 2 });
  expect(held()).toEqual([false]);
});

it("is not offline when only the activity list fails, or when the wallet has too many calls at hand", async () => {
  const { state, emit, shown } = await show(deliveredJob(), { refreshSeconds: { marketPanel: 20, settingsOverview: 20 } });
  state.activityFails = true;
  await comeBack();
  await run(1_000);
  expect(shown.trouble).toBeNull();
  state.activityFails = false;
  // The wallet answers, only not this call. The card waits for the next one.
  state.fail = true;
  state.refusal = { ok: false, error: { code: "BUSY", message: "Busy for a moment. Try again." } };
  await emit();
  await run(12_000);
  expect(held()).toEqual([true]);
  expect(shown.trouble).toBeNull();
  // No answer from the network is what it was.
  state.refusal = NETWORK;
  await run(41_000);
  expect(shown.trouble).toEqual(expect.any(String));
  state.fail = false;
  await run(82_000);
  expect(held()).toEqual([false]);
  expect(shown.trouble).toBeNull();
});

it("ends every hold in a visible window without focus, then rests as the server asks", async () => {
  Object.assign(dom.document, { hasFocus: () => false });
  const { emit, reads, fresh } = await show(deliveredJob(), { backgroundPolling: false });
  for (let i = 0; i < 3; i++) {
    await emit();
    expect(held()).toEqual([true]);
    await run(21_000);
    expect(held()).toEqual([false]);
  }
  const after = { ...reads };
  await run(300_000);
  expect(reads).toEqual(after);
  expect(fresh).not.toContain(true);
});

it.each(["refreshesSlower", "agencLimitReached"])("corrects a row that disagrees with its whole job under %s", async flag => {
  const { state } = await show({ ...deliveredJob(), previewTruncated: true, canApprove: false }, { [flag]: true });
  expect(held()).toEqual([false]);
  // Opened again, the job is read whole. The wallet now says it can be approved.
  state.look = async () => { state.job = { ...deliveredJob(), previewTruncated: true }; };
  await openRow();
  await openRow();
  await run(500);
  expect(held()).toEqual([true]);
  await run(21_000);
  expect(held()).toEqual([false]);
});

it("says that it is checking the job again while the card is held, and only then", async () => {
  const { state, emit } = await show(deliveredJob());
  const words = () => dom.document.querySelector(".market-job-panel")!.textContent.includes("checking this job again");
  expect(words()).toBe(false);
  state.delay = 3_000;
  await emit();
  expect(held()).toEqual([true]);
  expect(words()).toBe(true);
  await run(6_000);
  expect(held()).toEqual([false]);
  expect(words()).toBe(false);
});

it("clears the old wallet immediately on a network switch and ignores its late queue and lists", async () => {
  const { useMarketPanel } = await import("../src/renderer/src/market.js");
  const { createMockMarket } = await import("../src/renderer/src/devMockMarket.js");
  const mock = createMockMarket();
  const original = await mock.marketState(true);
  let move!: () => void;
  let change!: () => Promise<void>;
  let refresh!: () => void;
  let late = false;
  dom.window.agenc = {
    ...mock,
    marketSetNetwork: () => new Promise(resolve => {
      move = () => resolve({ ...original, status: "starting", network: "mainnet" });
    }),
    marketCall: async (method: string, params: { role: string }) => {
      if (late && ["jobs.list", "work.pending"].includes(method)) await new Promise(resolve => setTimeout(resolve, 2_000));
      if (method === "jobs.list") return { ok: true, result: { jobs: params.role === "buying" ? [deliveredJob()] : [] } };
      if (method === "work.pending") return { ok: true, result: [{ id: "work_old" }] };
      return mock.marketCall(method, params);
    },
  };
  function Panel() {
    const panel = useMarketPanel();
    change = () => panel.setNetwork("mainnet");
    refresh = panel.refresh;
    return panel.data ? [panel.data.overview.network, panel.data.buying.length, panel.data.workAsks?.length].join(" ") : "closed";
  }
  await act(async () => root.render(createElement(Panel)));
  expect(dom.document.body.textContent).toBe("sandbox 1 1");
  late = true;
  await act(async () => { refresh(); });
  await act(async () => { void change(); });
  expect(dom.document.body.textContent).toBe("closed");
  await act(async () => { move(); });
  await advance(2_000);
  expect(dom.document.body.textContent).toBe("closed");
});

it("shares the wallet's queues, inbox and job lists between a covered panel and chat during a slow refresh", async () => {
  const { useMarketPanel, useMarketApprovals } = await import("../src/renderer/src/market.js");
  const { createMockMarket } = await import("../src/renderer/src/devMockMarket.js");
  const mock = createMockMarket();
  const events = new Set<(event: WalletEvent) => void>();
  let changed = false;
  let slow = false;
  const calls: string[] = [];
  const delivered = deliveredJob();
  const seller = { ...delivered, role: "working", id: "seller", status: "working" };
  dom.window.agenc = {
    ...mock,
    windowVisible: () => !changed,
    onMarketEvent: (listener: (event: WalletEvent) => void) => { events.add(listener); return () => events.delete(listener); },
    marketCall: async (method: string, params: { role: string }) => {
      calls.push(method);
      if (method === "overview" && slow) return new Promise(() => {});
      if (method === "jobs.list") return { ok: true, result: { jobs: changed ? [params.role === "buying" ? delivered : seller] : [] } };
      if (method === "approvals.page") return { ok: true, result: { entries: changed ? [{ id: "ask" }] : [] } };
      if (method === "approvals.get") return { ok: true, result: { status: "pending", approval: { id: "ask" } } };
      if (method === "jobs.inbox") return { ok: true, result: { actions: changed ? [{ id: "reminder" }] : [] } };
      if (method === "work.setupPending") return { ok: true, result: changed ? [{ agentId: "setup" }] : [] };
      return mock.marketCall(method, params);
    },
  };
  let refresh!: () => void;
  function Screens() {
    const panel = useMarketPanel();
    const shell = useMarketApprovals(true);
    refresh = panel.refresh;
    return [panel.data, shell].map(data => [data?.buying.length, data?.working.length, data?.approvals[0]?.id,
      data?.inbox?.length, data?.workerSetup?.length].join(" ")).join(" / ");
  }
  await act(async () => root.render(createElement(Screens)));
  expect(calls.filter(method => method === "jobs.list")).toHaveLength(2);
  slow = true;
  await act(async () => { refresh(); });
  changed = true;
  calls.length = 0;
  await act(async () => {
    for (const listener of events) {
      listener({ type: "approval", approvalId: "ask" });
      listener({ type: "job", jobId: delivered.id });
    }
  });
  await advance(2_500);
  expect(dom.document.body.textContent).toBe("1 1 ask 1 1 / 1 1 ask 1 1");
  expect(calls).not.toContain("overview");
  expect(calls).not.toContain("activity.list");
  expect(calls).not.toContain("business.status");
  expect(calls.filter(method => method === "jobs.list")).toHaveLength(2);
});

async function inspect(problem?: "manifest" | "hash") {
  const { BuyerEvidence } = await import("../src/renderer/src/components/market/JobExchangePanels.js");
  const job = deliveredJob();
  const markdown = "# Result\n<script>bad()</script> https://example.com";
  const contents = new Map([
    ["text", "The message."], ["result.md", markdown], ["note.txt", "Café"], ["blank.txt", "  \n"],
    ["large.txt", "a".repeat(24 * 1024 + 1)], ["chart.pdf", "%PDF"],
  ]);
  const files = [...contents].slice(1).map(([name, text]) => ({
    name, bytes: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex"),
    type: name.endsWith(".md") ? "text/markdown" : name.endsWith(".txt") ? "text/plain" : "application/pdf",
  }));
  const parts: string[] = [];
  dom.window.agenc = {
    marketCall: async (method: string, { part, offset }: { part: string; offset: number }) => {
      expect(method).toBe("jobs.readDeliveryChunk");
      parts.push(part);
      const bytes = Buffer.from(contents.get(part)!);
      if (part === "result.md" && problem === "hash") bytes[0] = 65;
      const manifest = part === "result.md" && problem === "manifest" ? "other" : "current";
      return { ok: true, result: { binding: { task: job.task, deliveryHash: job.result!.hash }, manifest,
        part, offset, totalBytes: bytes.length, base64: bytes.toString("base64") } };
    },
  };
  const refresh = vi.fn();
  await act(async () => root.render(createElement(BuyerEvidence, { job: { ...job, result: { ...job.result!, files } }, refresh })));
  await act(async () => {
    buttonNamed(dom, "Inspect verified delivery")!.dispatchEvent(new MiniEvent("click"));
    if (!problem) await vi.waitFor(() => expect(refresh).toHaveBeenCalled(), { interval: 5 });
  });
  const manifest = dom.document.querySelector('[aria-label="Delivery manifest"]')!;
  return { manifest, markdown, files, parts };
}

it("inspects verified Markdown and plain text as inert text, with no box for other files", async () => {
  const { manifest, markdown, files, parts } = await inspect();
  expect(manifest.textContent).toContain("Delivered work");
  expect(manifest.textContent).toContain("text/markdown");
  expect(buttonNamed(dom, "result.md")).toBeDefined();
  expect(manifest.querySelectorAll("pre").map(pre => pre.textContent)).toEqual(["The message.", markdown, "Café"]);
  expect(manifest.querySelector("script,a")).toBeNull();
  expect(manifest.matches(".market-card")).toBe(false);
  expect(manifest.querySelectorAll("li")).toHaveLength(files.length);
  expect(parts).toEqual(["text", "result.md", "note.txt", "blank.txt"]);
});

it.each(["manifest", "hash"] as const)("keeps the file line but discards a preview with a different %s", async problem => {
  const { manifest, parts } = await inspect(problem);
  await vi.waitFor(async () => {
    await advance(0);
    expect(dom.document.querySelector('[role="alert"]')?.textContent).toContain("changed");
  });
  expect(buttonNamed(dom, "result.md")).toBeDefined();
  expect(manifest.querySelectorAll("pre").map(pre => pre.textContent)).toEqual(["The message."]);
  expect(parts).toEqual(["text", "result.md"]);
});

it.each(["waiting", "working"] as const)("checks for delivery while %s, even without a job event or a fast panel timer", async status => {
  const { state, reads } = await show({ ...waiting(), status }, {}, [], true);
  await advance(1);
  state.job = deliveredJob();
  const delivered = Date.now();
  const ready = () => dom.document.body.textContent.includes("Plain English Summary is ready");
  while (!ready() && Date.now() - delivered < 65_000) await advance(250);
  expect(ready()).toBe(true);
  expect(Date.now() - delivered).toBeLessThanOrEqual(10_000);
  expect(reads).toEqual({ buying: 2, working: 1, overview: 1 });
});

it("waits ten seconds after a slow delivery check and lets the ordinary panel read cover the next one", async () => {
  const { state, reads } = await show({ ...waiting(), status: "working" }, { refreshSeconds: { marketPanel: 20, settingsOverview: 20 } }, [], true);
  state.delay = 1_000;
  await advance(9_999);
  expect(reads.buying).toBe(1);
  await advance(1_001);
  expect(reads).toEqual({ buying: 2, working: 1, overview: 1 });
  await advance(9_999);
  expect(reads.buying).toBe(2);
  await advance(1);
  expect(reads).toEqual({ buying: 3, working: 2, overview: 2 });
});
