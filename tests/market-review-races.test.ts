import { createHash } from "node:crypto";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { JobView } from "../src/vendor/agenc-wallet/types.js";
import { deliveredJob } from "./helpers/market-read-counter.js";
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
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** Wait for work outside this thread, such as a digest. By time, not by turns: a busy computer needs more of them. */
const until = async (done: () => boolean) => {
  const end = performance.now() + 4_000;
  while (!done() && performance.now() < end) await act(async () => { await new Promise(resolve => setImmediate(resolve)); });
};

/** `more`: what a newer wallet says besides its words, such as the figures of a cancel. */
async function cancellable(kind: JobView["kind"], status: "starting" | "waiting" = "waiting", more: Partial<JobView> = {}) {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const { USDC_MINT } = await import("../src/vendor/agenc-wallet/format.js");
  const job: JobView = {
    ...deliveredJob(), kind, status, statusText: "Waiting.", result: null, canApprove: false, autoApproveAt: null,
    price: kind === "request"
      ? { mint: USDC_MINT, decimals: 6, units: "1000000", lamports: "1000000", usdCents: 100 }
      : { lamports: "5000001", usdCents: null },
    firstRecordCost: { lamports: "1300000", usdCents: 13 },
  };
  const amount = kind === "request" ? "reward of 1.000000 USDC" : "price of 0.005000001 SOL";
  const refundQuote = `Cancelling refunds the full ${amount} to the payer. Cleanup returns the refundable SOL rent actually paid. ` +
    "Cancellation and cleanup each cost up to 0.000005 SOL in network fees. The one-time marketplace record costs 0.0013 SOL. Fees and permanent rent stay paid.";
  const whole: JobView & { refundQuote?: string } = { ...job, refundQuote, ...more };
  // The mini DOM has no native dialog. Chromium sends 'cancel' on Escape.
  vi.stubGlobal("HTMLElement", MiniElement);
  const create = dom.document.createElement.bind(dom.document);
  vi.spyOn(dom.document, "createElement").mockImplementation(tag => {
    const node = create(tag);
    if (tag === "dialog") Object.assign(node, {
      showModal() { node.setAttribute("open", ""); }, close() { node.removeAttribute("open"); },
    });
    return node;
  });
  const marketCall = vi.fn(async (method: string) => method === "jobs.reviewRecord"
    ? { ok: true, result: { entries: [], historyAvailable: true, termsAvailable: true, quote: null } }
    : { ok: true, result: { job: whole } });
  const refresh = vi.fn();
  dom.window.agenc = { timeline: true, marketCall };
  const draw = (row = job, jobsStale = false) => act(async () => {
    root.render(createElement(MarketJobs, {
      data: { overview: { agents: [] }, buying: [row], working: [], jobsStale } as never,
      role: "buying", onRole() {}, focusJobId: job.id, onFocused() {}, onFindSomeone() {}, refresh,
    }));
  });
  await draw();
  expect(marketCall).toHaveBeenCalledExactlyOnceWith("jobs.get", { jobId: job.id });
  marketCall.mockClear();
  const ask = () => act(async () => {
    buttonNamed(dom, kind === "request" ? "Cancel and get the reward back" : "Cancel and get the price back")!.dispatchEvent(new MiniEvent("click"));
  });
  return { job, marketCall, refresh, ask, draw, refundQuote };
}

it.each(["starting", "waiting"] as const)("keeps a %s job on Escape or Keep and sends exactly one refund after confirmation", async status => {
  const { job, marketCall, refresh, ask, refundQuote } = await cancellable("request", status);
  expect(dom.document.body.textContent).not.toContain(refundQuote);
  await ask();
  expect(marketCall).not.toHaveBeenCalled();
  const dialog = dom.document.querySelector("dialog[open]")!;
  expect(dialog.textContent).toContain(refundQuote);
  expect(dialog.textContent).toContain("1.000000 USDC");
  expect(dialog.textContent).toContain("Collect any credits on Home.");
  expect(dialog.textContent).toMatch(/job closes/i);
  expect(dialog.textContent).toContain("$0.13");
  expect(dom.document.activeElement).toBe(buttonNamed(dom, "Keep job"));
  await act(async () => { dialog.dispatchEvent(new MiniEvent("cancel", { bubbles: false })); });
  expect(dom.document.querySelector("dialog")).toBeNull();
  await ask();
  await act(async () => { buttonNamed(dom, "Keep job")!.dispatchEvent(new MiniEvent("click")); });
  expect(dom.document.querySelector("dialog")).toBeNull();
  expect(marketCall).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
  await ask();
  await act(async () => {
    const confirm = buttonNamed(dom, "Cancel job")!;
    confirm.dispatchEvent(new MiniEvent("click"));
    confirm.dispatchEvent(new MiniEvent("click"));
  });
  expect(marketCall).toHaveBeenCalledExactlyOnceWith("jobs.refund", { jobId: job.id });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(dom.document.querySelector("dialog")).toBeNull();
  expect(buttonNamed(dom, "Cancel and get the reward back")!.hasAttribute("disabled")).toBe(true);
});

it("says what comes back and what does not in figures, with the wallet's own words behind Details", async () => {
  const { USDC_MINT } = await import("../src/vendor/agenc-wallet/format.js");
  const usdc = (units: string) => ({ mint: USDC_MINT, decimals: 6, units, lamports: units, usdCents: null });
  const refund = { back: usdc("5000000"), to: "agent" as const, deposits: { lamports: "4899625", usdCents: 49 }, fees: { lamports: "10000", usdCents: 0.1 }, record: { lamports: "1300000", usdCents: 13 } };
  const { ask, refundQuote } = await cancellable("request", "waiting", { refund });
  await ask();
  const dialog = dom.document.querySelector("dialog[open]")!;
  const rows = dialog.querySelector("dl")!.querySelectorAll("div").map(row => row.textContent);
  expect(rows).toEqual(["Comes back to the agent's own money5.00 USDC", "Comes back when the job is closed, at most$0.49",
    "Does not come back: network feesless than $0.01", "Does not come back: your marketplace record, once$0.13"]);
  // The record is named once, and the wallet's words stand behind Details.
  expect(dialog.textContent.split("$0.13")).toHaveLength(2);
  const details = dialog.querySelector("details")!.textContent;
  expect(details).toContain(refundQuote);
  expect(dialog.textContent.replace(details, "")).not.toContain(refundQuote);
  expect(dialog.textContent).toContain("If the USDC cannot be sent there, it waits for you on Home.");
  expect(dom.document.activeElement).toBe(buttonNamed(dom, "Keep job"));
});

it("drops a starting hire's confirmation if the refreshed job has no quote, even when the list still has one", async () => {
  const { job, marketCall, ask, draw, refundQuote } = await cancellable("hire", "starting");
  await ask();
  expect(dom.document.querySelector("dialog")!.textContent).toContain(refundQuote);
  marketCall.mockResolvedValueOnce({ ok: true, result: { job } });
  const listed = { ...job, updatedAt: job.updatedAt + 1, refundQuote };
  await draw(listed);
  expect(dom.document.querySelector("dialog")).toBeNull();
  expect(buttonNamed(dom, "Cancel and get the price back")).toBeUndefined();
  expect(marketCall).toHaveBeenCalledExactlyOnceWith("jobs.get", { jobId: job.id });
});

it("shows a refusal and asks again before another cancel attempt", async () => {
  const { marketCall, refresh, ask } = await cancellable("request");
  marketCall.mockRejectedValueOnce(new Error("Not enough money to cancel."));
  await ask();
  expect(marketCall).not.toHaveBeenCalled();
  await act(async () => { buttonNamed(dom, "Cancel job")!.dispatchEvent(new MiniEvent("click")); });
  expect(dom.document.body.textContent).toContain("Not enough money to cancel.");
  expect(refresh).not.toHaveBeenCalled();
  expect(buttonNamed(dom, "Cancel and get the reward back")!.hasAttribute("disabled")).toBe(false);
  await ask();
  expect(dom.document.activeElement).toBe(buttonNamed(dom, "Keep job"));
  expect(marketCall).toHaveBeenCalledTimes(1);
});

it("shows the exact SOL price and drops the open confirmation if the job is stale or no longer cancellable", async () => {
  const { job, marketCall, ask, draw } = await cancellable("hire");
  await ask();
  expect(dom.document.querySelector("dialog")).not.toBeNull();
  expect(dom.document.querySelector("dialog")!.textContent).toContain("0.005000001 SOL");
  await draw(job, true);
  expect(buttonNamed(dom, "Cancel job")).toBeUndefined();
  await draw();
  expect(dom.document.querySelector("dialog")).toBeNull();
  await ask();
  await draw({ ...job, price: { ...job.price, lamports: "9000000" } });
  expect(dom.document.querySelector("dialog")).toBeNull();
  await ask();
  await draw({ ...job, status: "working", canRefund: false });
  expect(dom.document.querySelector("dialog")).toBeNull();
  expect(marketCall.mock.calls.map(([method]) => method)).not.toContain("jobs.refund");
});

it.each([true, false])("holds Approve while the file read is pending, then respects the check (passed %s)", async passed => {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const job = { ...deliveredJob(), id: "files-" + passed };
  const approvals: unknown[] = [];
  let terms = 0;
  dom.window.agenc = {
    timeline: true,
    marketCall: async (method: string, params: Record<string, unknown>) => {
      if (method === "jobs.approve") {
        approvals.push(params);
        return { ok: true, result: null };
      }
      if (method !== "jobs.reviewRecord") throw Error(method);
      // The short history read must never authorize the pending terms quote.
      const pending = params.termsOnly && ++terms === 1;
      const verified = !params.termsOnly || passed;
      const quote = { id: "checked", submissionCount: 1, deliveryHash: job.result!.hash, actions: ["reject"], fee: job.price,
        canPay: pending ? null : verified, ...(!pending && { missingRequiredFiles: verified ? [] : ["report.txt"] }) };
      return { ok: true, result: { quote, termsAvailable: true, entries: [], historyAvailable: true, draft: null } };
    },
  };
  await act(async () => root.render(createElement(MarketJobs, {
    data: { overview: { agents: [] }, buying: [job], working: [] } as never,
    role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
  })));
  const pay = () => dom.document.querySelectorAll("button").find(b => b.textContent.startsWith("Approve and pay"));
  expect(dom.document.body.textContent).toContain("Still checking the files.");
  expect(dom.document.body.textContent).not.toContain("Payment is unavailable");
  expect(pay()?.hasAttribute("disabled")).toBe(true);
  await act(async () => { pay()!.dispatchEvent(new MiniEvent("click")); });
  expect(approvals).toEqual([]);
  await advance(9_999);
  expect(terms).toBe(1);
  await advance(1);
  expect(terms).toBe(2);
  expect(dom.document.body.textContent).not.toContain("Still checking");
  if (passed) {
    expect(pay()?.hasAttribute("disabled")).toBe(false);
    await act(async () => { pay()!.dispatchEvent(new MiniEvent("click")); });
    expect(approvals).toEqual([{ jobId: job.id, quoteId: "checked" }]);
  } else {
    expect(dom.document.body.textContent).toContain("Missing: report.txt");
    expect(pay()).toBeUndefined();
    expect(approvals).toEqual([]);
  }
});

// Every delivery that waits stands open. When one is paid, the next one moves up to where the pointer still rests.
it("takes no yes for the next delivery in the moment the list moves", async () => {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const first = { ...deliveredJob(), id: "first" }, second = { ...deliveredJob(), id: "second" }, paid: string[] = [];
  dom.window.agenc = { timeline: true, marketCall: async (method: string, params: { jobId: string }) => {
    if (method === "jobs.approve") { paid.push(params.jobId); return { ok: true, result: null }; }
    if (method !== "jobs.reviewRecord") return { ok: true, result: null };
    const quote = { id: "quote", submissionCount: 1, deliveryHash: first.result!.hash, actions: ["reject"], fee: first.price, canPay: true };
    return { ok: true, result: { quote, termsAvailable: true, entries: [], historyAvailable: true, draft: null } };
  } };
  const clock = vi.spyOn(performance, "now");
  const draw = (at: number, ...buying: JobView[]) => {
    clock.mockReturnValue(at);
    return act(async () => root.render(createElement(MarketJobs, {
      data: { overview: { agents: [] }, buying, working: [] } as never,
      role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
    })));
  };
  const pay = async (at: number) => {
    clock.mockReturnValue(at);
    const button = dom.document.querySelectorAll("button").find(b => b.textContent.startsWith("Approve and pay"))!;
    await act(async () => { button.dispatchEvent(new MiniEvent("click")); });
    return [...paid];
  };
  await draw(10_000, first, second);
  expect(await pay(10_001)).toEqual(["first"]);
  await draw(12_000, { ...first, status: "paid", canApprove: false, canRefund: false }, second);
  expect(await pay(12_699)).toEqual(["first"]);
  expect(dom.document.body.textContent).toContain("Ready in a moment");
  expect(await pay(12_700)).toEqual(["first", "second"]);
});

it("keeps Change request through every review page and refuses a press only when the pay button moves", async () => {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const job = deliveredJob();
  const quote = { id: "second", submissionCount: 2, deliveryHash: job.result!.hash, actions: ["reject"], fee: job.price, canPay: true };
  const change = { action: "change", signature: "sent", at: Date.now(), hash: "h", note: "Fix the title.",
    attachments: [], deadline: null, fee: job.price };
  const history = Promise.withResolvers<void>(), last = Promise.withResolvers<void>();
  const paid: string[] = [];
  let reads = 0;
  dom.window.agenc = { timeline: true, marketCall: async (method: string, params: { termsOnly?: boolean; before?: string; quoteId: string }) => {
    if (method === "jobs.approve") { paid.push(params.quoteId); return { ok: true, result: null }; }
    if (method !== "jobs.reviewRecord") throw Error(method);
    if (params.termsOnly) reads++;
    else if (reads === 2) await (params.before ? last : history).promise;
    const more = reads === 2 && !params.termsOnly && !params.before;
    return { ok: true, result: { quote: { ...quote, id: "terms-" + reads }, termsAvailable: true, historyAvailable: !params.termsOnly,
      entries: params.termsOnly || more ? [] : [change], ...(more && { continuation: "older" }), resubmitBy: null } };
  } };
  const clock = vi.spyOn(performance, "now").mockReturnValue(10_000);
  const changedDeadline = Date.now() + 60_000;
  const draw = (n: number) => act(async () => root.render(createElement(MarketJobs, {
    data: { overview: { agents: [] }, buying: [{ ...job, updatedAt: job.updatedAt + n,
      ...(n >= 2 && { autoApproveAt: changedDeadline }) }], working: [] } as never,
    role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
  })));
  const details = () => dom.document.querySelectorAll("details").find(el => el.hasAttribute("data-market-review-details"));
  const press = () => act(async () => {
    dom.document.querySelectorAll("button").find(b => b.textContent.startsWith("Approve and pay"))!.dispatchEvent(new MiniEvent("click"));
  });
  // The mini DOM has no layout. Model a reflow above the button, then an unchanged refresh.
  let top = 300;
  const rect = MiniElement.prototype.getBoundingClientRect;
  vi.spyOn(MiniElement.prototype, "getBoundingClientRect").mockImplementation(function (this: MiniElement) {
    return { ...rect.call(this), top: this.textContent.startsWith("Approve and pay") ? top : 0 };
  });
  await draw(0);
  const opened = details()!;
  opened.open = true;
  clock.mockReturnValue(12_000);
  await draw(1);
  expect(reads).toBe(2);
  expect.soft(details() === opened).toBe(true);
  await act(async () => history.resolve());
  expect.soft(details() === opened).toBe(true);
  await act(async () => last.resolve());
  expect.soft(details()?.open).toBe(true);
  top = 180;
  await draw(2);
  // A new deadline retires the costs but is still the same delivery.
  expect(details() === opened).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(reads).toBe(3);
  clock.mockReturnValue(12_699);
  await press();
  expect(paid).toEqual([]);
  expect(dom.document.body.textContent).toContain("Ready in a moment");
  clock.mockReturnValue(12_700);
  await draw(3);
  await press();
  expect(paid).toEqual(["terms-4"]);
});

async function reviewCosts() {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const job = { ...deliveredJob(), id: "costs" };
  const refresh = Promise.withResolvers<void>();
  const paid: string[] = [], pressed: string[] = [];
  let visible = true, reads = 0, pages = 0;
  dom.window.agenc = {
    windowVisible: () => visible, timeline: true,
    marketCall: async (method: string, params: { termsOnly?: boolean; quoteId: string }) => {
      if (method === "jobs.approve") {
        pressed.push(params.quoteId);
        // The wallet rechecks the ID under its job lock before payment.
        if (params.quoteId !== "next") return { ok: false, error: {
          code: "NOT_ALLOWED", message: "The delivery or payment terms changed. Open the job and review it again.",
        } };
        paid.push(params.quoteId);
        return { ok: true, result: {} };
      }
      if (method !== "jobs.reviewRecord") throw Error(method);
      if (params.termsOnly) {
        if (++reads === 2) await refresh.promise;
      } else pages++;
      const quote = { id: reads === 1 ? "shown" : "next", deliveryHash: job.result!.hash,
        submissionCount: 1, actions: ["reject"], fee: job.price, canPay: true };
      return { ok: true, result: { quote, termsAvailable: true, entries: [], historyAvailable: true, draft: null } };
    },
  };
  const draw = (row: JobView) => act(async () => root.render(createElement(MarketJobs, {
    data: { overview: { agents: [] }, buying: [row], working: [] } as never,
    role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
  })));
  const pay = () => dom.document.querySelectorAll("button").find(b => b.textContent.startsWith("Approve and pay"))!;
  const show = (value: boolean) => act(async () => {
    visible = value;
    dom.document.dispatchEvent(new MiniEvent("visibilitychange"));
    if (value) dom.window.dispatchEvent(new MiniEvent("focus"));
  });
  await draw(job);
  expect(pay()?.hasAttribute("disabled")).toBe(false);
  return { job, draw, pay, paid, pressed, show, counts: () => [reads, pages], finish: () => act(async () => refresh.resolve()) };
}

async function longDeliveries(count = 1, shortened = false) {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  (await import("../src/renderer/src/components/market/JobReview.js")).forgetQuietTries();
  // Keep the display proof and plain text verification on the fake clock.
  vi.spyOn(crypto.subtle, "digest").mockImplementation(async (_, bytes) =>
    Uint8Array.from(createHash("sha256").update(bytes as Uint8Array).digest()).buffer);
  const end = Date.now() + 3_600_000;
  const rows = Array.from({ length: count }, (_, i) => {
    const text = "a".repeat(20_001) + " Last line " + i;
    const hash = createHash("sha256").update(text).digest("hex");
    const base = deliveredJob();
    const full = { ...base.result!, hash, text, textTruncated: false };
    const job = { ...base, id: "long-" + i, task: "task-" + i, autoApproveAt: end,
      result: { ...full, text: text.slice(0, 20_000), textTruncated: true } };
    const quote = { id: "first", submissionCount: 1, claim: "claim", claimGeneration: "4", reviewEndsAt: end,
      deliveryHash: hash, actions: ["reject"], fee: base.price, canPay: true, textAsFile: false };
    return { job, full, quote };
  });
  const calls = { terms: 0, pages: 0, delivery: 0, details: 0 };
  const approvals: unknown[] = [];
  const wallet = { error: "", absent: false, waiting: Promise.resolve(),
    page: {} as Partial<typeof rows[number]["quote"]> & { paymentBlockedReason?: string } };
  const started = Date.now();
  const perSecond = new Map<number, number>();
  dom.window.agenc = { timeline: true, marketCall: async (method: string, params: { jobId: string; termsOnly?: boolean }) => {
    const second = Math.floor((Date.now() - started) / 1000);
    perSecond.set(second, (perSecond.get(second) ?? 0) + 1);
    const row = rows.find(r => r.job.id === params.jobId)!;
    if (method === "jobs.approve") { approvals.push(params); return { ok: true, result: null }; }
    if (method === "jobs.get") { calls.details++; return { ok: true, result: { job: { ...row.job } } }; }
    if (method === "jobs.delivery") { calls.delivery++; return { ok: true, result: { result: row.full } }; }
    if (method !== "jobs.reviewRecord") throw Error(method);
    if (params.termsOnly) {
      calls.terms++;
      await wallet.waiting;
      if (wallet.error) return { ok: false, error: { code: wallet.error, message: "Could not read the costs." } };
    } else calls.pages++;
    return { ok: true, result: { quote: wallet.absent ? null : { ...row.quote, ...(!params.termsOnly && wallet.page) }, termsAvailable: true,
      entries: [], historyAvailable: true, draft: null, resubmitBy: null } };
  } };
  const draw = (update = false) => act(async () => {
    if (update) for (const row of rows) row.job.updatedAt++;
    root.render(createElement(MarketJobs, {
      data: { overview: { agents: [] }, buying: rows.map(r => ({ ...r.job, previewTruncated: shortened })), working: [] } as never,
      role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
    }));
  });
  const buttons = (label: string) => dom.document.querySelectorAll("button").filter(b => b.textContent.startsWith(label));
  const show = () => act(async () => {
    expect(buttons("Show all of it")).toHaveLength(count);
    for (const b of buttons("Show all of it")) b.dispatchEvent(new MiniEvent("click"));
  });
  const pay = () => act(async () => { buttons("Approve and pay")[0]?.dispatchEvent(new MiniEvent("click")); });
  const ready = () => buttons("Approve and pay").filter(b => {
    const panel = b.closest(".market-job-panel")!;
    return !b.hasAttribute("disabled") && !panel.hasAttribute("disabled") && panel.textContent.includes("Put aside already");
  }).length;
  const opened = () => rows.filter(({ full }) => dom.document.body.textContent.includes(full.text)).length;
  return { ...rows[0]!, calls, wallet, approvals, perSecond, draw, show, pay, ready, opened };
}

it.each(["first", "new-rent"])("withdraws payment when a later check blocks the same fee (quote %s)", async id => {
  const f = await longDeliveries();
  await f.draw();
  await f.show();
  expect(f.ready()).toBe(1);
  // Rent on a different review action can change the ID without changing the fee for Pay.
  const reason = "Market cannot check a required file without a name.";
  f.wallet.page = { id, canPay: false, paymentBlockedReason: reason };
  await f.draw(true);
  expect(f.ready()).toBe(0);
  if (id === "first") expect(dom.document.body.textContent).toContain(reason);
  await f.pay();
  expect(f.approvals).toEqual([]);
  expect(dom.document.body.textContent).toContain("Check the delivery again");
  f.wallet.page = {};
  await f.draw(true);
  await advance(10_000);
  expect(f.ready()).toBe(1);
});

it.each(["round", "fee", "deadline"])("withdraws the earlier price when history shows a different %s", async change => {
  const f = await longDeliveries();
  await f.draw();
  await f.show();
  expect(f.ready()).toBe(1);
  f.wallet.page = { id: "later", ...(change === "round" ? { submissionCount: 2 }
    : change === "deadline" ? { reviewEndsAt: f.quote.reviewEndsAt + 1 }
    : { fee: { ...f.quote.fee, lamports: "9000000" } }) };
  await f.draw(true);
  expect(f.ready()).toBe(0);
  expect(f.opened()).toBe(change === "fee" ? 1 : 0);
  expect(dom.document.body.textContent).toContain("Check the delivery again");
  await f.pay();
  expect(f.approvals).toEqual([]);
  Object.assign(f.quote, f.wallet.page);
  await advance(10_000);
  if (change !== "fee") await f.show();
  expect(f.ready()).toBe(1);
});

it("offers a fresh check when the wallet has no payable terms for a delivered row", async () => {
  const f = await longDeliveries();
  f.wallet.absent = true;
  await f.draw();
  await f.show();
  expect(f.ready()).toBe(0);
  const check = dom.document.querySelectorAll("button").find(b => b.textContent === "Check the delivery again");
  expect(check).toBeDefined();
  f.wallet.absent = false;
  await act(async () => { check!.dispatchEvent(new MiniEvent("click")); });
  expect(f.ready()).toBe(1);
  expect(f.approvals).toEqual([]);
});

it.each([false, true])("keeps a long text opened before the first costs arrive (replacement %s)", async replacement => {
  const f = await longDeliveries();
  const first = Promise.withResolvers<void>();
  f.quote.textAsFile = replacement;
  f.wallet.waiting = first.promise;
  await f.draw();
  await f.show();
  expect(f.opened()).toBe(1);
  expect(f.ready()).toBe(0);
  await act(async () => first.resolve());
  expect(f.opened()).toBe(1);
  expect(f.ready()).toBe(1);
  expect(f.calls.delivery).toBe(1);
});

it.each(["BUSY", "NETWORK"])("keeps the shown terms across one %s failure and uses the refreshed ID only on a fresh press", async code => {
  const f = await longDeliveries();
  await f.draw();
  await f.show();
  f.wallet.error = code;
  await f.draw(true);
  expect(f.opened()).toBe(1);
  expect(f.ready()).toBe(1);
  expect(dom.document.body.textContent).toContain("Put aside already");
  await f.pay();
  const displayHash = createHash("sha256").update(JSON.stringify([f.full.text, []])).digest("hex");
  const shown = { jobId: f.job.id, claim: "claim", generation: "4", round: 1, hash: f.full.hash, displayHash };
  expect(f.approvals).toEqual([{ jobId: f.job.id, quoteId: "first", shown }]);
  f.wallet.error = "";
  f.quote.id = "renewed";
  await advance(10_000);
  expect(f.calls.terms).toBe(3);
  expect(f.approvals).toHaveLength(1);
  expect(f.opened()).toBe(1);
  expect(f.ready()).toBe(1);
  await f.pay();
  expect(f.approvals[1]).toEqual({ jobId: f.job.id, quoteId: "renewed", shown });
});

it.each(["same", "claim", "generation", "round", "review end", "hash", "quote hash"])("remembers the last round across a no-quote reply, then checks the returning delivery (%s)", async change => {
  const f = await longDeliveries();
  await f.draw();
  await f.show();
  f.wallet.absent = true;
  await f.draw(true);
  expect(dom.document.body.textContent).not.toContain("Put aside already");
  expect(f.opened()).toBe(1);
  await f.pay();
  expect(f.approvals).toEqual([]);
  f.wallet.absent = false;
  f.quote.id = "next";
  if (change === "round") f.quote.submissionCount++;
  if (change === "claim") f.quote.claim = "other";
  if (change === "generation") f.quote.claimGeneration = "5";
  if (change === "review end") f.quote.reviewEndsAt++;
  if (change === "hash" || change === "quote hash") f.quote.deliveryHash = "b".repeat(64);
  if (change === "hash") f.job.result = { ...f.job.result, hash: f.quote.deliveryHash };
  await f.draw(true);
  expect(f.calls.terms).toBe(3);
  expect(f.opened()).toBe(change === "same" ? 1 : 0);
  expect(f.ready()).toBe(change === "same" ? 1 : 0);
  expect(f.approvals).toEqual([]);
});

it.each(["deadline", "outage", "price", "refusal"])("drops unusable costs without losing the open text (%s)", async reason => {
  const f = await longDeliveries();
  if (reason === "deadline") f.quote.reviewEndsAt = Date.now() + 5_000;
  await f.draw();
  await f.show();
  expect(f.ready()).toBe(1);
  f.wallet.error = reason === "refusal" ? "NOT_ALLOWED" : "NETWORK";
  if (reason === "price") f.job.price = { ...f.job.price, lamports: "9000000" };
  if (reason !== "deadline") await f.draw(true);
  if (reason === "price") await advance(10_000);
  if (reason === "deadline") {
    await advance(4_999);
    expect(f.ready()).toBe(1);
    await advance(1);
  }
  if (reason === "outage") {
    for (let i = 0; i < 11; i++) { await advance(10_000); await f.draw(true); }
    expect(f.calls.terms).toBe(5);
    expect(f.ready()).toBe(1);
    expect(dom.document.body.textContent).toContain("Put aside already");
    await advance(10_000);
  }
  expect(dom.document.body.textContent).not.toContain("Put aside already");
  expect(f.opened()).toBe(1);
  await f.pay();
  expect(f.approvals).toEqual([]);
});

it("keeps all four texts and costs through simultaneous busy replies, then closes only the new round", async () => {
  const f = await longDeliveries(4);
  await f.draw();
  await f.show();
  f.wallet.error = "BUSY";
  await f.draw(true);
  expect(f.ready()).toBe(4);
  expect(f.opened()).toBe(4);
  f.wallet.error = "";
  f.quote.submissionCount++;
  await advance(10_000);
  expect(f.ready()).toBe(3);
  expect(f.opened()).toBe(3);
  expect(dom.document.body.textContent).not.toContain(f.full.text);
  await f.pay();
  expect(f.approvals).toEqual([]);
});

it("cannot revive earlier payment terms when a price changes back before the next read", async () => {
  const f = await longDeliveries();
  await f.draw();
  await f.show();
  const price = f.job.price;
  f.job.price = { ...price, lamports: "9000000" };
  await f.draw();
  expect(f.ready()).toBe(0);
  f.job.price = price;
  await f.draw();
  expect(f.ready()).toBe(0);
  expect(f.opened()).toBe(1);
  await advance(10_000);
  expect(f.ready()).toBe(1);
});

it("never sends if the quote lapses while the displayed text is being hashed", async () => {
  const f = await longDeliveries();
  f.quote.reviewEndsAt = Date.now() + 1_000;
  await f.draw();
  await f.show();
  const proof = Promise.withResolvers<ArrayBuffer>();
  vi.mocked(crypto.subtle.digest).mockImplementationOnce(() => proof.promise);
  await f.pay();
  // A sleeping window may not have had its timer tick before the proof finishes.
  vi.setSystemTime(f.quote.reviewEndsAt);
  await act(async () => proof.resolve(new ArrayBuffer(32)));
  expect(f.approvals).toEqual([]);
  expect(f.opened()).toBe(1);
});

it.each([
  { churn: false, shortened: false }, { churn: true, shortened: false },
  { churn: false, shortened: true }, { churn: true, shortened: true },
])("keeps four long deliveries ready for ten minutes (timestamp churn $churn, shortened rows $shortened)", async ({ churn, shortened }) => {
  const f = await longDeliveries(4, shortened);
  const first = Promise.withResolvers<void>();
  f.wallet.waiting = first.promise;
  await f.draw();
  await f.show();
  await act(async () => first.resolve());
  let leastReady = f.ready();
  // Count [0, 600s), including opening each text once.
  for (let second = 3; second < 600; second += 3) {
    await advance(3_000);
    if (churn) await f.draw(true);
    leastReady = Math.min(leastReady, f.ready());
  }
  await advance(2_999);
  const reads = churn ? 800 : 4;
  expect(f.calls).toEqual({ terms: reads, pages: reads, delivery: 4, details: shortened ? 4 : 0 });
  expect(f.perSecond.get(0)).toBe(shortened ? 16 : 12);
  f.perSecond.delete(0);
  expect(Math.max(0, ...f.perSecond.values())).toBe(churn ? 8 : 0);
  expect(leastReady).toBe(4);
  expect(f.opened()).toBe(4);
  expect(f.approvals).toEqual([]);
}, 30_000);

it("keeps unchanged costs through a timestamp refresh and never retries a refused payment with the new ID", async () => {
  const f = await reviewCosts();
  await f.show(false);
  await f.draw({ ...f.job, updatedAt: f.job.updatedAt + 1 });
  await advance(15_000);
  expect(f.counts()).toEqual([2, 1]);
  expect(f.pay()?.hasAttribute("disabled")).toBe(false);
  await f.show(true);
  expect(f.counts()).toEqual([2, 1]);
  expect(f.pay()?.hasAttribute("disabled")).toBe(false);
  await act(async () => { f.pay().dispatchEvent(new MiniEvent("click")); });
  expect(f.pressed).toEqual(["shown"]);
  expect(dom.document.body.textContent).toContain("payment terms changed");
  await f.finish();
  expect(f.paid).toEqual([]);
  expect(f.pressed).toEqual(["shown"]);
  await act(async () => { f.pay().dispatchEvent(new MiniEvent("click")); });
  expect(f.paid).toEqual(["next"]);
});

it.each(["price", "deadline", "text"])("explains missing costs between reads and checks a changed %s on uncover", async change => {
  const f = await reviewCosts();
  // Rows from the same clock tick can already disagree about the delivery.
  const row = { ...f.job };
  if (change === "price") row.price = { ...row.price, lamports: "5000001" };
  if (change === "deadline") row.autoApproveAt! += 30_000;
  if (change === "text") row.result = { ...row.result!, text: "Other contents." };
  await f.show(false);
  await f.draw(row);
  await advance(500);
  expect(f.counts()).toEqual([1, 1]);
  expect(f.pay()?.hasAttribute("disabled")).toBe(true);
  expect(dom.document.body.textContent).toContain("reading the costs");
  await f.show(true);
  expect(f.counts()).toEqual([2, 1]);
  expect(f.pay()?.hasAttribute("disabled")).toBe(true);
  await f.finish();
  await advance(30_000);
  expect(f.counts()).toEqual([2, 2]);
  expect(dom.document.body.textContent).not.toContain("reading the costs");
  expect(f.pressed).toEqual([]);
});

it("refreshes stale costs immediately when covered partway through the wait", async () => {
  const f = await reviewCosts();
  await f.draw({ ...f.job, autoApproveAt: f.job.autoApproveAt! + 1 });
  await advance(500);
  expect(dom.document.body.textContent).toContain("reading the costs");
  await f.show(false);
  expect(f.counts()).toEqual([1, 1]);
  await f.show(true);
  expect(f.counts()).toEqual([2, 1]);
  await f.show(false);
  await f.finish();
  expect(f.counts()).toEqual([2, 1]);
  await f.show(true);
  await advance(30_000);
  expect(f.counts()).toEqual([2, 2]);
});

it.each(["approval", "deadline"])("replaces the quote when the buyer's %s changes during history", async change => {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const job = { ...deliveredJob(), canApprove: change !== "approval" };
  let release!: () => void;
  const history = new Promise<void>(resolve => { release = resolve; });
  const approvals: unknown[] = [];
  let terms = 0, pages = 0;
  dom.window.agenc = {
    timeline: true,
    marketCall: async (method: string, params: Record<string, unknown>) => {
      if (method === "jobs.approve") {
        approvals.push(params);
        return { ok: true, result: null };
      }
      if (method !== "jobs.reviewRecord") throw Error(method);
      const first = params.termsOnly && ++terms === 1;
      if (!params.termsOnly && ++pages === 1) await history;
      // The first history page already knows about the update. Only the terms read can supply the quote.
      const quote = first && !job.canApprove ? null : {
        id: first ? "previous" : "current", submissionCount: first ? 1 : 2, deliveryHash: job.result!.hash,
        canPay: true, actions: ["reject"], fee: job.price,
      };
      return { ok: true, result: { quote, termsAvailable: true, entries: [], historyAvailable: true, draft: null } };
    },
  };
  const draw = (row: JobView) => act(async () => {
    root.render(createElement(MarketJobs, {
      data: { overview: { agents: [] }, buying: [row], working: [] } as never,
      role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
    }));
  });
  const pay = () => dom.document.querySelectorAll("button").find(b => b.textContent.startsWith("Approve and pay"));
  await draw(job);
  expect([terms, pages]).toEqual([1, 1]);
  if (job.canApprove) expect(pay()?.hasAttribute("disabled")).toBe(false);
  const next = { ...job, updatedAt: job.updatedAt + 1, canApprove: true,
    autoApproveAt: change === "deadline" ? job.autoApproveAt! + 60_000 : job.autoApproveAt };
  await draw(next);
  expect.soft(pay()?.hasAttribute("disabled")).not.toBe(false);
  await act(async () => release());
  await draw({ ...next });
  await advance(9_999);
  expect(terms).toBe(1);
  await advance(1);
  expect(pay()?.hasAttribute("disabled")).toBe(false);
  await act(async () => { pay()!.dispatchEvent(new MiniEvent("click")); });
  expect(approvals).toEqual([{ jobId: job.id, quoteId: "current" }]);
  await advance(60_000);
  expect([terms, pages]).toEqual([2, 2]);
}, 60_000);

/** Mount the panel's own read loop with a shortened row. Details consistently allow approval. */
async function shortened(snapshots: ("changes_requested" | "delivered" | "agrees")[]) {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const { useMarketPanel } = await import("../src/renderer/src/market.js");
  const { createMockMarket } = await import("../src/renderer/src/devMockMarket.js");
  const mock = createMockMarket();
  const job = deliveredJob();
  const reads = { fresh: 0, overview: 0, buying: 0, working: 0, details: 0 };
  let event!: Parameters<typeof mock.onMarketEvent>[0];
  dom.window.agenc = {
    ...mock,
    onMarketEvent: (listener: typeof event) => { event = listener; return mock.onMarketEvent(listener); },
    marketCall: async (method: string, params: Record<string, unknown>) => {
      if (method === "overview") {
        reads.overview++;
        if (params.fresh) reads.fresh++;
      }
      if (method === "jobs.list") {
        if (params.role === "working") {
          reads.working++;
          return { ok: true, result: { jobs: [] } };
        }
        // Hold the final snapshot so a regression always stops.
        const status = snapshots[Math.min(reads.buying++, snapshots.length - 1)];
        const row = { ...job, previewTruncated: true, canApprove: status === "agrees",
          status: status === "agrees" ? "delivered" : status, updatedAt: job.updatedAt + reads.buying };
        return { ok: true, result: { jobs: [row] } };
      }
      if (method === "jobs.get") {
        reads.details++;
        return { ok: true, result: { job: { ...job } } };
      }
      if (method === "jobs.reviewRecord") return { ok: true, result: {
        quote: null, termsAvailable: true, entries: [], historyAvailable: true, draft: null,
      } };
      return mock.marketCall(method, params);
    },
  };
  let refresh!: () => void;
  function Panel() {
    const panel = useMarketPanel();
    refresh = panel.refresh;
    return panel.data && createElement(MarketJobs, {
      data: panel.data, role: "buying", onRole() {}, focusJobId: job.id, onFocused() {}, onFindSomeone() {}, refresh,
    });
  }
  await act(async () => root.render(createElement(Panel)));
  expect(reads.details).toBeGreaterThan(0);
  return { job, reads, event, refresh: () => act(async () => refresh()) };
}

it("coalesces alternating stale rows into one paced list correction without fresh balances", async () => {
  const { reads } = await shortened(["changes_requested", "delivered", "changes_requested", "delivered", "changes_requested", "delivered"]);
  await advance(9_999);
  expect(reads).toEqual({ fresh: 1, overview: 1, buying: 1, working: 1, details: 1 });
  await advance(1);
  expect(reads).toEqual({ fresh: 1, overview: 1, buying: 2, working: 1, details: 2 });
  for (let i = 0; i < 6; i++) await advance(10_000);
  expect(reads.fresh).toBe(1);
  expect(reads.working).toBe(reads.overview);
  expect(reads.buying).toBe(reads.overview + 1);
}, 60_000);

it("corrects the same disagreement again after the shortened row and details agree", async () => {
  const { reads, refresh } = await shortened(["changes_requested", "agrees", "changes_requested", "agrees"]);
  await advance(10_000);
  expect(reads.buying).toBe(2);
  await refresh();
  expect(reads.buying).toBe(3);
  await advance(10_000);
  expect(reads.buying).toBe(4);
  expect(reads.fresh).toBe(2);
}, 60_000);

it("includes an approval arriving just before the list correction without forcing balances", async () => {
  const { reads, event } = await shortened(["delivered", "agrees"]);
  await advance(9_900);
  await act(async () => event({ type: "approval", approvalId: "work_1" }));
  await advance(150);
  expect(reads.overview).toBe(2);
  expect(reads.working).toBe(2);
  expect(reads.buying).toBe(2);
  expect(reads.fresh).toBe(1);
}, 60_000);

it("rechecks a new delivery once and lets a hidden correction wait for the panel", async () => {
  const { job, reads, refresh } = await shortened(["delivered"]);
  await advance(10_000);
  expect(reads.buying).toBe(2);
  job.result = { ...job.result!, hash: "revised" };
  await refresh();
  await advance(10_000);
  expect(reads.buying).toBe(4);
  job.result = { ...job.result, hash: "third" };
  await refresh();
  Object.assign(dom.document, { hidden: true });
  await advance(60_000);
  expect(reads.buying).toBe(5);
  Object.assign(dom.document, { hidden: false });
  await act(async () => { dom.document.dispatchEvent(new MiniEvent("visibilitychange")); });
  await advance(10_000);
  expect(reads.buying).toBe(6);
  expect(reads.fresh).toBe(4);
}, 60_000);

it("stops after three quiet retries for each of 501 mounted deliveries with partial history", async () => {
  const { useReviewRecord, forgetQuietTries } = await import("../src/renderer/src/components/market/JobReview.js");
  const { useNow } = await import("../src/renderer/src/market.js");
  const jobs = Array.from({ length: 501 }, (_, i) => ({ ...deliveredJob(), id: `job_${i}`, task: `task_${i}` }));
  const reads = new Map<string, number>();
  dom.window.agenc = {
    marketCall: async (method: string, { jobId }: { jobId: string }) => {
      if (method !== "jobs.reviewRecord") throw Error(method);
      reads.set(jobId, (reads.get(jobId) ?? 0) + 1);
      return { ok: true, result: { quote: null, termsAvailable: true, entries: [], historyAvailable: false } };
    },
  };
  function Delivery({ job }: { job: JobView }) {
    useNow(); // The mounted row clock still ticks after the last retry.
    useReviewRecord(job, true);
    return null;
  }
  forgetQuietTries();
  await act(async () => root.render(jobs.map(job => createElement(Delivery, { key: job.id, job }))));
  const total = () => [...reads.values()].reduce((sum, n) => sum + n, 0);
  expect(total()).toBe(501 * 2);
  for (let i = 0; i < 7; i++) await advance(10_000);
  expect(total()).toBe(501 * 8);
  for (let i = 0; i < 11; i++) await advance(10_000);
  expect(total()).toBe(501 * 8);
  expect([...new Set(reads.values())]).toEqual([8]);
  // Once all rows leave, only the most recent 500 budgets survive a remount.
  await act(async () => root.render(null));
  reads.clear();
  await act(async () => root.render([jobs[0]!, jobs[500]!].map(job => createElement(Delivery, { key: job.id, job }))));
  await advance(10_000);
  expect(reads.get("job_0")).toBe(4);
  expect(reads.get("job_500")).toBe(2);
}, 90_000);

it.each([true, false])("requires the verified whole replacement on screen without blocking changes or rejection (cut %s)", async cut => {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const prefix = "    > 100 USD\n```Correction: price excludes materials.```\n" + "x".repeat(20_000);
  const text = prefix + "\n  Last condition.\n";
  const hash = createHash("sha256").update(text).digest("hex");
  const result = { ...deliveredJob().result!, text: prefix, textTruncated: cut, hash };
  const job = { ...deliveredJob(), result, canAskChanges: true };
  const full = { ...result, text, textTruncated: false };
  let reply = full;
  let round = 1;
  const paid: unknown[] = [];
  dom.window.agenc = { timeline: true, marketCall: async (method: string, params: unknown) => {
    if (method === "jobs.approve") { paid.push(params); return { ok: true, result: null }; }
    if (method === "jobs.delivery") return { ok: true, result: { result: reply } };
    if (method !== "jobs.reviewRecord") throw Error(method);
    const quote = { id: "review" + round, submissionCount: round, deliveryHash: hash, actions: ["change", "reject"],
      fee: job.price, canPay: true, textAsFile: true, missingRequiredFiles: ["report.txt"], reviewWindowSeconds: 3600 };
    return { ok: true, result: { quote, termsAvailable: true, entries: [], historyAvailable: true, draft: null } };
  } };
  const draw = () => act(async () => root.render(createElement(MarketJobs, {
    data: { overview: { agents: [] }, buying: [{ ...job, autoApproveAt: job.autoApproveAt! + round * 1000 }], working: [] } as never,
    role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
  })));
  const pay = () => dom.document.querySelectorAll("button").find(b => b.textContent.startsWith("Approve and pay"))!;
  const show = async () => {
    await act(async () => { buttonNamed(dom, "Show all of it")!.dispatchEvent(new MiniEvent("click")); });
    await settle();
  };
  const settle = async () => {
    // Web Crypto verifies the newly read bytes off the main thread.
    await until(() => !!buttonNamed(dom, "Show all of it") || !pay().hasAttribute("disabled"));
  };
  await draw();
  await settle();
  expect(pay().hasAttribute("disabled")).toBe(true);
  expect(dom.document.body.textContent).toContain("immediately");
  expect(dom.document.body.textContent).toContain("Show all of it");
  expect(dom.document.body.textContent).not.toContain("Last condition");
  for (const bad of [{ ...full, hash: "b".repeat(64) }, { ...full, text: "Wrong bytes" },
    { ...full, verified: false }, { ...full, textTruncated: true }]) {
    reply = bad;
    await show();
    expect(pay().hasAttribute("disabled")).toBe(true);
    expect(dom.document.body.textContent).not.toContain("Last condition");
    for (const name of ["Ask for changes", "Turn it down"]) expect(buttonNamed(dom, name)?.hasAttribute("disabled")).toBe(false);
  }
  reply = full;
  await show();
  expect(dom.document.body.textContent).toContain(text);
  expect(pay().hasAttribute("disabled")).toBe(false);
  // A new round can repeat exactly the same bytes.
  round++;
  await draw();
  await advance(10_000);
  await settle();
  expect(pay().hasAttribute("disabled")).toBe(true);
  expect(paid).toEqual([]);
  await show();
  await act(async () => { pay().dispatchEvent(new MiniEvent("click")); });
  expect(paid).toEqual([{ jobId: job.id, quoteId: "review2" }]);
});

it.each([true, false])("a short replacement needs a checked owner quote and all its text on screen (owner choice %s)", async choice => {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const text = "  > 100 USD\n```No refunds.```\n";
  const hash = createHash("sha256").update(text).digest("hex");
  const job = { ...deliveredJob(), statusText: "Delivered. It is paid in 24 hours.",
    acceptance: ["Agreed outputs v1: at least one file; no required files"],
    result: { ...deliveredJob().result!, text, hash } };
  const quote = { id: "q", canPay: true, actions: ["change", "reject"], fee: job.price,
    submissionCount: 1, deliveryHash: hash, ...(choice && { textAsFile: true, fileChangeAt: Date.now() + 8 * 3_600_000 }) };
  const marketCall = vi.fn(async (method: string) => {
    if (method !== "jobs.reviewRecord") throw Error(method);
    return { ok: true, result: { quote, termsAvailable: true, entries: [], historyAvailable: true, draft: null } };
  });
  dom.window.agenc = { timeline: true, marketCall };
  await act(async () => root.render(createElement(MarketJobs, {
    data: { overview: { agents: [] }, buying: [job], working: [] } as never,
    role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
  })));
  const pay = () => dom.document.querySelectorAll("button").find(b => b.textContent.startsWith("Approve and pay"))!;
  if (choice) await until(() => !pay().hasAttribute("disabled"));
  expect(pay().hasAttribute("disabled")).toBe(!choice);
  if (choice) {
    expect(dom.document.body.textContent).not.toContain("It is paid in 24 hours.");
    expect(dom.document.body.textContent).toContain("Without an answer");
  }
  expect(dom.document.body.textContent).toContain(text);
  expect(marketCall.mock.calls.every(([method]) => method === "jobs.reviewRecord")).toBe(true);
});

it.each(["job", "contest", "private"])("sends the displayed caption and file list only after a full read (%s)", async kind => {
  const contest = kind === "contest", privateJob = kind === "private";
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const { ContestEntries } = await import("../src/renderer/src/components/market/ContestEntries.js");
  const base = deliveredJob();
  const text = "a".repeat(22000) + "\nCorrection. Values are in thousands.";
  const hash = "a".repeat(64);
  const file = { name: "result.md", type: "text/markdown", bytes: text.length, sha256: "b".repeat(64) };
  const full = { ...base.result!, hash, text, files: [file], textTruncated: false, verified: true };
  const result = { ...full, text: text.slice(0, 512), textTruncated: true };
  const quote = { id: "review", claim: "claim", claimGeneration: "4", submissionCount: 2, deliveryHash: hash,
    actions: ["change", "reject"], fee: base.price, canPay: true };
  const job = { ...base, result, canAskChanges: true, ...(privateJob && {
    result: { ...base.result!, hash, text: "agenc.private-output.v2:" + hash },
    terms: { deadline: 2000000000, reviewWindowSecs: 86400, listingDurationSecs: null, admission: { privateInputs: { required: true } } },
  }) };
  const calls: unknown[] = [];
  let reply = { ...full, hash: "c".repeat(64) };
  dom.window.agenc = { timeline: true, marketCall: async (method: string, params: unknown) => {
    if (method === "jobs.approve" || method === "jobs.decideContest") { calls.push(params); return { ok: true, result: { job } }; }
    if (method === "jobs.delivery") return { ok: true, result: { result: reply } };
    if (method === "jobs.exchange") return { ok: true, result: reply };
    if (method === "jobs.reviewRecord") return { ok: true, result: { quote, termsAvailable: true, entries: [], historyAvailable: true } };
    throw Error(method);
  } };
  const entry = { ...result, files: [], id: "entry", status: "submitted", submittedAt: 1800000000, worker: "w", recipient: "r" };
  const contestQuote = { ...quote, entryId: entry.id, proof: hash, action: "winner", expiresAt: Date.now() + 60000,
    recordCost: base.price, prize: base.price, networkFee: base.price, recipient: "r", payer: "p", treasury: "t" };
  await act(async () => root.render(contest ? createElement(ContestEntries, {
    job: { ...base, terms: { contest: { releaseAt: 2000000000 } }, contestEntries: [entry], contestQuote } as never, refresh() {},
  }) : createElement(MarketJobs, {
    data: { overview: { agents: [], capabilities: privateJob ? ["private-job-inputs"] : [] }, buying: [job], working: [] } as never, role: "buying",
    onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
  })));
  const pay = () => dom.document.querySelectorAll("button").find(b => b.textContent.startsWith(contest ? "Confirm and pay winner" : "Approve and pay"))!;
  const read = () => act(async () => { buttonNamed(dom, contest ? "Read full entry" : privateJob ? "Collect private delivery" : "Show all of it")!.dispatchEvent(new MiniEvent("click")); });
  expect(pay().hasAttribute("disabled")).toBe(true);
  await read();
  expect(pay().hasAttribute("disabled")).toBe(true);
  expect(dom.document.body.textContent).not.toContain("Values are in thousands");
  reply = full;
  await read();
  expect(dom.document.body.textContent).toContain(text);
  expect(pay().hasAttribute("disabled")).toBe(false);
  await act(async () => { pay().dispatchEvent(new MiniEvent("click")); });
  await until(() => calls.length > 0);
  const displayHash = createHash("sha256").update(JSON.stringify([text, [[file.name, file.type, file.bytes, file.sha256]]])).digest("hex");
  expect(calls).toEqual([{ jobId: job.id, quoteId: quote.id, ...(contest && { approve: true }),
    shown: { jobId: job.id, ...(contest && { entryId: entry.id }), claim: "claim", generation: "4", round: 2, hash, displayHash } }]);
});

it("does not pay if the delivery changes while the display proof is being prepared", async () => {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const job = deliveredJob();
  const proof = Promise.withResolvers<ArrayBuffer>();
  const digest = vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(() => proof.promise);
  const paid: unknown[] = [];
  let round = 1;
  dom.window.agenc = { timeline: true, marketCall: async (method: string, params: unknown) => {
    if (method === "jobs.approve") { paid.push(params); return { ok: true, result: null }; }
    if (method !== "jobs.reviewRecord") throw Error(method);
    const quote = { id: "terms-" + round, submissionCount: round, deliveryHash: job.result!.hash,
      claim: "claim", claimGeneration: "4", actions: ["change"], fee: job.price, canPay: true };
    return { ok: true, result: { quote, termsAvailable: true, historyAvailable: true, entries: [] } };
  } };
  const draw = () => act(async () => root.render(createElement(MarketJobs, {
    data: { overview: { agents: [] }, buying: [{ ...job, autoApproveAt: job.autoApproveAt! + round * 1000 }], working: [] } as never,
    role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
  })));
  await draw();
  const pay = dom.document.querySelectorAll("button").find(b => b.textContent.startsWith("Approve and pay"))!;
  await act(async () => { pay.dispatchEvent(new MiniEvent("click")); });
  expect(digest).toHaveBeenCalledOnce();
  round++;
  await draw();
  await advance(10_000);
  await act(async () => { proof.resolve(new ArrayBuffer(32)); });
  expect(paid).toEqual([]);
});

it.each(["unsent", "unknown", "signed", "unread", "refused"])("uses only the current wallet record for a lost approval reply (%s)", async outcome => {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const job = { ...deliveredJob(), id: "payment-" + outcome };
  const lost = "Market did not answer. Check Jobs or USDC credits on Home before trying again.";
  const notSent = "The payment was not sent. Try again.";
  const refused = "The balance is too low.";
  const check = Promise.withResolvers<void>();
  let asked = false;
  dom.window.agenc = {
    timeline: true,
    marketCall: async (method: string) => {
      if (method === "jobs.approve") {
        asked = true;
        return { ok: false, error: outcome === "refused" ? { code: "NOT_ENOUGH_MONEY", message: refused } : { code: "NETWORK", message: lost } };
      }
      if (method !== "jobs.reviewRecord") throw Error(method);
      if (asked) await check.promise;
      if (asked && outcome === "unread") return { ok: false, error: { code: "NETWORK", message: lost } };
      const quote = { id: "pay", deliveryHash: job.result!.hash, submissionCount: 1, actions: ["reject"], fee: job.price, canPay: true };
      // The previous attempt never left. Its answer cannot describe a second press.
      const publication = { action: "approve", confirmed: false, hashes: [],
        ...(!asked || outcome === "unsent" || outcome === "refused" ? { notSent: true } : outcome === "signed" ? { signature: "Sig123" } : {}) };
      return { ok: true, result: { quote, termsAvailable: true, entries: [], historyAvailable: true, publication } };
    },
  };
  await act(async () => root.render(createElement(MarketJobs, {
    data: { overview: { agents: [] }, buying: [job], working: [] } as never,
    role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
  })));
  const body = dom.document.body;
  expect(body.textContent).toContain(notSent);
  await advance(1000);
  await act(async () => { dom.document.querySelectorAll("button").find(b => b.textContent.startsWith("Approve and pay"))!.dispatchEvent(new MiniEvent("click")); });
  expect(asked).toBe(true);
  expect.soft(body.textContent).not.toContain(notSent);
  expect.soft(body.textContent).not.toContain(lost);
  await act(async () => check.resolve());
  if (outcome === "refused") expect(body.textContent).toContain(refused);
  else if (outcome === "unsent") {
    expect(body.textContent).toContain(notSent);
    expect(body.textContent).not.toContain(lost);
  } else {
    expect(body.textContent).not.toContain(notSent);
    if (outcome === "signed") {
      expect(body.textContent).toContain("Waiting for the network to confirm · Sig123");
      expect(body.textContent).not.toContain(lost);
    } else expect(body.textContent).toContain(lost);
  }
});
