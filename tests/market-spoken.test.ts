import { act, createElement as h, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Root } from "react-dom/client";
import { buttonNamed, installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";
import type { ApprovalView, JobView } from "../src/vendor/agenc-wallet/types.js";

let dom: ReturnType<typeof installMiniDom>;
let root: Root;
const draw = (child: ReactNode) => act(async () => root.render(child));
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const find = (selector: string) => dom.document.querySelector(selector)!;
const button = (text: string) => buttonNamed(dom, text)!;
const press = async (node: MiniElement) => {
  node.focus();
  await act(async () => { node.dispatchEvent(new MiniEvent("click")); });
  if (node.hasAttribute("disabled")) node.blur();
};
const usd = (n: number) => ({ lamports: String(n * 100000), usdCents: n });
function request(id: string): ApprovalView {
  return { id, jobId: "job" + id, agentId: "a", agentName: "Ada", kind: "request", service: null,
    request: "Edit " + id, price: usd(500), fees: usd(1), deposits: usd(2), fromMain: usd(502),
    createdAt: Date.now(), expiresAt: Date.now() + 60000,
    terms: { deadline: Math.floor(Date.now()/1000) + 600, reviewWindowSecs: 60, listingDurationSecs: null } };
}

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  dom = installMiniDom();
  Object.assign(dom.document, { compatMode: "CSS1Compat" });
  Object.assign(dom.window, { setInterval, clearInterval, agenc: { timeline: true } });
  // Chromium blurs a button on disable or removal. The small DOM leaves it focused.
  const create = dom.document.createElement.bind(dom.document);
  dom.document.createElement = tag => {
    const node = create(tag);
    const focus = node.focus.bind(node);
    node.focus = () => { if (!node.hasAttribute("disabled")) focus(); };
    const set = node.setAttribute.bind(node);
    node.setAttribute = (name, value) => {
      set(name, value);
      if (name === "disabled") node.blur();
    };
    const remove = node.removeChild.bind(node);
    node.removeChild = child => {
      if (child.contains(dom.document.activeElement)) dom.document.activeElement.blur();
      return remove(child);
    };
    Object.defineProperty(node, "isConnected", { get: () => dom.document.contains(node) });
    return node;
  };
  const { createRoot } = await import("react-dom/client");
  root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("announces one request per toast, including a replacement, without colliding with the card key", async () => {
  const { MarketApprovalToast } = await import("../src/renderer/src/components/market/MarketApprovalToast.js");
  const errors = vi.spyOn(console, "error");
  const field = dom.document.body.appendChild(dom.document.createElement("input"));
  field.focus();
  const toast = (id: string, chat = false) => draw(h(MarketApprovalToast, {
    approvals: [request(id)], onDecide: async () => {}, onOpenMarket() {},
    ...(chat && { chats: { [id]: "elsewhere" }, onOpenChat() {} }),
  }));
  for (const chat of [false, true]) {
    await toast("first", chat);
    const first = find('[role="alert"]');
    expect(first.textContent).toMatch(chat ? /chat/i : /request/i);
    await toast("first", chat);
    expect(find('[role="alert"]') === first).toBe(true);
    await toast("second", chat);
    expect(find('[role="alert"]') !== first).toBe(true);
    expect(dom.document.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(dom.document.activeElement === field).toBe(true);
  }
  expect(errors.mock.calls.filter(call => String(call[0]).includes("same key"))).toEqual([]);
});

it("moves off Approve at expiry and only interrupts for a quote that expired on screen", async () => {
  const { ApprovalCard } = await import("../src/renderer/src/components/market/parts.js");
  const quote = { ...request("a"), expiresAt: Date.now() + 1500 };
  const card = (approval: ApprovalView) => draw(h(ApprovalCard, { approval, onDecide: async () => {} }));
  await card(quote);
  await tick(800);
  find(".market-purchase-decision").focus();
  await tick(1200);
  expect(find('[role="alert"]').textContent).toContain("expired");
  expect(dom.document.activeElement.getAttribute("class")).toBe("market-approval-ask");
  await draw(null);
  await card(quote);
  expect(find('[role="alert"]')).toBeNull();
  expect(dom.document.body.textContent).toContain("expired");
});

it("keeps the guard, never rearms a changed approval on failure, and refreshes without approving", async () => {
  const { ApprovalCard } = await import("../src/renderer/src/components/market/parts.js");
  const answer = Promise.withResolvers<void>();
  const onDecide = vi.fn(() => answer.promise);
  const read = Promise.withResolvers<unknown>();
  dom.window.agenc = { marketCall: () => read.promise };
  const original = request("a");
  const card = (approval: ApprovalView) => draw(h(ApprovalCard, { approval, onDecide }));
  await card(original);
  const pay = find(".market-purchase-decision");
  await tick(699);
  expect(pay.hasAttribute("disabled")).toBe(true);
  await tick(1);
  await press(pay);
  await card({ ...original, deposits: usd(20) });
  await act(async () => answer.reject(new Error("Please check the price.")));
  expect(dom.document.activeElement === find(".market-approval-ask")).toBe(true);
  expect(find('[role="alert"]').textContent).toContain("check the price");
  const refresh = button("Refresh quote");
  await press(refresh);
  expect(dom.document.body.textContent).not.toContain("Approving…");
  await act(async () => read.resolve({ ok: true, result: {} }));
  expect(dom.document.activeElement === refresh).toBe(true);
  expect(onDecide.mock.calls).toEqual([[true]]);
});

it("returns to Restart when it works again and leaves a new focus alone", async () => {
  const { RestartMarket } = await import("../src/renderer/src/components/market/parts.js");
  const field = dom.document.body.appendChild(dom.document.createElement("input"));
  await draw(h(RestartMarket));
  for (const move of [false, true]) {
    const wait = Promise.withResolvers<unknown>();
    dom.window.agenc = { marketRestartWallet: () => wait.promise };
    const line = find('[role="status"]');
    const restart = button("Restart Market");
    await press(restart);
    if (move) field.focus();
    await act(async () => wait.resolve({ ok: true }));
    expect(dom.document.activeElement === (move ? field : restart)).toBe(true);
    expect(find('[role="status"]') === line).toBe(true);
    expect(line.textContent).toContain("Market restarted");
  }
});

it("does not mistake typing in Market for the press that opened a sheet", async () => {
  const { Sheet } = await import("../src/renderer/src/components/market/parts.js");
  const render = (open: boolean) => draw(h("div", { className: "market-workspace" }, h("input"),
    open && h(Sheet, { title: "Test", onClose() {}, children: "Details" })));
  await render(false);
  const field = find("input");
  field.focus();
  await render(true);
  expect(dom.document.activeElement === field).toBe(true);
});

async function pane(status = "ready", statusText?: string) {
  const memory = await import("../src/renderer/src/components/market/openJobsMemory.js");
  memory.keepMarketPlace({ place: "notifications", role: "buying" });
  const reply = Promise.withResolvers<JobView["status"]>();
  const approvals = [request("1"), request("2")];
  const refresh = Promise.withResolvers<void>();
  const overview = { network: "sandbox", capabilities: [], agents: [], held: usd(0), solUsd: 100, offline: false,
    main: { address: "buyer", balance: usd(5000), balanceKnown: true, spent: usd(0) }, backup: { at: 1, upToDate: true } };
  dom.window.agenc = {
    timeline: true, marketState: async () => ({ status, network: "sandbox", message: null, practiceAvailable: true }),
    onMarketState: () => () => {}, onMarketEvent: () => () => {}, marketOfferAsks: async () => [], marketChatCards: async () => ({}),
    marketCall: async (method: string, params: { approvalId?: string }) => {
      if (method === "approvals.decide") {
        const status = await reply.promise;
        const a = approvals.shift()!;
        return { ok: true, result: { job: { ...a, id: a.jobId, status, statusText, publicationVerified: status === "waiting" } } };
      }
      if (method === "approvals.page" && approvals.length < 2) await refresh.promise;
      const result: Record<string, unknown> = { overview, "approvals.page": { entries: approvals.map(({ id }) => ({ id })) },
        "approvals.get": { status: "pending", approval: approvals.find(a => a.id === params.approvalId) },
        "jobs.list": { jobs: [] }, "activity.list": { activity: [] }, "market.find": { services: [], total: 0, fee: null } };
      return { ok: true, result: result[method] ?? null };
    },
  };
  const { MarketPane } = await import("../src/renderer/src/components/market/MarketPane.js");
  await draw(h(MarketPane));
  await tick(1000);
  return { memory, reply, refresh };
}

it("keeps a polite line for unavailability", async () => {
  await pane("unavailable");
  expect(find('[role="alert"]')).toBeNull();
  expect(find(".market-notice").querySelector('[role="status"]')?.textContent).toBe("Market is not available here");
});

it("announces startup failure without making the recovery buttons part of the alert", async () => {
  await pane("error");
  expect(find('[role="alert"]').textContent).toBe("Market could not start");
  expect(button("Try again")).toBeTruthy();
});

it("enters an opened sheet, handles Escape, and returns only from inside", async () => {
  await pane();
  const home = button("Home");
  await press(home);
  const add = button("Add money");
  await press(add);
  const sheet = find(".market-sheet");
  expect(dom.document.activeElement === sheet).toBe(true);
  expect(sheet.getAttribute("aria-label")).toBe("Add money");
  expect(add.getAttribute("aria-controls")).toBe(sheet.getAttribute("id") ?? "missing");
  await act(async () => { sheet.dispatchEvent(new MiniEvent("keydown", { key: "Escape" })); });
  expect(dom.document.activeElement === add).toBe(true);
  await press(add);
  home.focus();
  await act(async () => { find(".market-close").dispatchEvent(new MiniEvent("click")); });
  expect(dom.document.activeElement === home).toBe(true);

});

it.each(["stay", "move", "failed"] as const)("tracks removal of the answered row, not just the reply (%s)", async mode => {
  const { reply, refresh } = await pane();
  const tab = find('[id="market-tab-notifications"]');
  const reviews = dom.document.querySelectorAll(".market-wait-more");
  const count = find(".market-nav").nextSibling!;
  expect(count.textContent).toBe("2 waiting in Notifications");
  await press(reviews[0]!);
  await press(find(".market-purchase-decision"));
  if (mode === "move") reviews[1]!.focus();
  await act(async () => reply.resolve(mode === "failed" ? "failed" : "waiting"));
  expect(dom.document.activeElement !== tab).toBe(true);
  await act(async () => refresh.resolve());
  await tick(1500);
  expect(dom.document.querySelectorAll(".market-wait-row")).toHaveLength(1);
  expect(dom.document.activeElement === (mode === "move" ? reviews[1] : tab)).toBe(true);
  const banner = find(".market-banner");
  expect(banner.getAttribute("role")).toBeNull();
  expect(banner.textContent).toContain(mode === "failed" ? "did not start" : "Approved.");
  expect(dom.document.querySelectorAll('[role="status"]').filter(el => el.textContent === banner.textContent)).toHaveLength(1);
  expect(count.textContent).toBe("1 waiting in Notifications");
  await tick(8000);
  expect(find(".market-banner")).toBeNull();
});

it("speaks identical consecutive outcomes in one lasting status without repeating on refresh", async () => {
  const { memory } = await pane();
  const line = find(".market-header").nextSibling!;
  const say = () => act(async () => memory.keepMarketNotice("Done.", "submitted"));
  await say();
  const first = line.firstChild;
  await tick(500);
  expect(line.firstChild === first).toBe(true);
  await say();
  expect(line.firstChild !== first).toBe(true);
  expect(find(".market-header").nextSibling === line).toBe(true);
  expect(find(".market-banner").firstChild && find(".market-banner").querySelector("span")!.getAttribute("aria-hidden")).toBe("true");
});

it("leaves a replaced offer on its heading even when the quote keeps the same ask ID", async () => {
  const { OfferAskCard } = await import("../src/renderer/src/components/market/parts.js");
  const answer = Promise.withResolvers<void>();
  const card = (name: string) => draw(h(OfferAskCard, {
    ask: { id: "offer", agentName: "Ada", kind: "pause", name, description: "Editing", priceCents: 50, funding: null, note: null } as never,
    onDecide: () => answer.promise,
  }));
  await card("First");
  await tick(701);
  await press(button("Take it off offer"));
  await card("Second");
  await act(async () => answer.resolve());
  expect(dom.document.activeElement === find(".market-approval-ask")).toBe(true);
});

it("keeps a file save result in a lasting status and numbers the attachments", async () => {
  const { ReviewHistory } = await import("../src/renderer/src/components/market/JobReview.js");
  const hash = "b".repeat(64);
  dom.window.agenc = { marketSaveFile: async () => ({ ok: true, path: "report.csv" }) };
  const entry = { action: "change", at: Date.now(), fee: usd(1), note: "Fix", deadline: null,
    attachments: [{ uri: "https://example.test/" + hash + "#1", hash }] };
  await draw(h(ReviewHistory, { jobId: "job", retry() {}, record: {
    termsAvailable: true, historyAvailable: true, entries: [entry], resubmitBy: null,
  } as never }));
  const line = find('[role="status"]');
  const save = button("Save file");
  await press(save);
  expect(find('[role="status"]') === line).toBe(true);
  expect(line.textContent).toBe("Saved to report.csv");
  expect(save.getAttribute("aria-label")).toContain("Save file 1");
});

it("does not arm a refreshed contest decision after confirmation fails", async () => {
  const { ContestEntries } = await import("../src/renderer/src/components/market/ContestEntries.js");
  const wait = Promise.withResolvers<unknown>();
  dom.window.agenc = { marketCall: () => wait.promise };
  const show = (id: string) => draw(h(ContestEntries, { refresh() {}, job: { role: "buying", id: "job",
    contestEntries: [], contestQuote: { id, action: "cancel", expiresAt: Date.now() + 60000,
      recipient: "buyer", payer: "buyer", prize: usd(100), networkFee: usd(1), recordCost: usd(0) },
  } as never }));
  await show("one");
  await press(button("Confirm cancel contest"));
  await show("two");
  await act(async () => wait.resolve({ ok: false, error: { code: "PRICE_CHANGED", message: "Check again." } }));
  expect(dom.document.activeElement === find("h4")).toBe(true);
  expect(button("Confirm cancel contest").hasAttribute("disabled")).toBe(false);
});

it("returns to the network switch only if the keyboard is still lost", async () => {
  await pane();
  const wait = Promise.withResolvers<unknown>();
  Object.assign(dom.window.agenc as object, { marketSetNetwork: () => wait.promise });
  const switcher = find(".market-mode").querySelector("button")!;
  await press(switcher);
  expect(switcher.hasAttribute("disabled")).toBe(true);
  await act(async () => wait.resolve({ status: "unavailable", network: "mainnet", practiceAvailable: true }));
  expect(dom.document.activeElement === switcher).toBe(true);
});

it("keeps a chat decision on its heading and says the result without the follow button", async () => {
  const { ChatApprovalCard } = await import("../src/renderer/src/components/market/ChatMarketCard.js");
  const reply = Promise.withResolvers<void>();
  await draw(h(ChatApprovalCard, { waiting: true, approval: request("chat"), onOpenMarket() {}, onDecide: () => reply.promise }));
  await tick(701);
  const title = find(".market-approval-ask");
  const status = find('span[role="status"]');
  await press(find(".market-purchase-decision"));
  await act(async () => reply.resolve());
  expect(dom.document.activeElement === title).toBe(true);
  expect(status !== null && dom.document.contains(status)).toBe(true);
  expect(status.textContent).toContain("Check Market");
  expect(status.querySelector("button")).toBeNull();
});

it("keeps the worker setup title focused if the card changes during a decision", async () => {
  const { WorkerSetup } = await import("../src/renderer/src/components/market/WorkerSetup.js");
  const wait = Promise.withResolvers<unknown>();
  dom.window.agenc = { marketCall: () => wait.promise };
  const show = (name: string) => draw(h(WorkerSetup, { card: { id: "setup", name, funding: null, room: { downloadBytes: 0 } } as never, refresh() {} }));
  await show("Ada");
  await press(button("Approve worker setup"));
  await show("Lin");
  await act(async () => wait.resolve({ ok: false, error: { code: "NETWORK", message: "No reply." } }));
  expect(dom.document.activeElement === find("strong")).toBe(true);
  expect(dom.document.activeElement.textContent).toContain("Lin");
});

it.each([
  ["paid", "already paid"], ["refunded", "refunded"], ["starting", "not confirmed"],
  ["declined", "Not approved. Nothing was spent."], ["waiting", "It was approved before."],
] as const)("reports the returned %s state even for an old answer", async (status, words) => {
  const { reply } = await pane();
  await press(find(".market-wait-more"));
  await press(status === "waiting" ? button("No thanks") : find(".market-purchase-decision"));
  await act(async () => reply.resolve(status));
  expect(find(".market-banner").textContent).toContain(words);
  expect(dom.document.activeElement === find(".market-approval-ask")).toBe(true);
});

it("reads the word check refusal when the owner approves an agent request", async () => {
  const words = "Market can't accept this request because it mentions fake trades, reviews or followers. Change the wording and try again. Nothing was spent.";
  const { reply } = await pane("ready", words);
  await press(find(".market-wait-more"));
  await press(find(".market-purchase-decision"));
  await act(async () => reply.resolve("failed"));
  expect(find(".market-banner").textContent).toContain(words);
});

it("leaves typing alone when a seller quote arrives and keeps a changing confirmation off the payment button", async () => {
  const { SellerReviewCard } = await import("../src/renderer/src/components/market/SellerQuote.js");
  const field = dom.document.body.appendChild(dom.document.createElement("input"));
  field.focus();
  const seller = (id: string, disabled: boolean) => {
    const quote = { quoteId: id, expiresAt: Date.now() + 50000, registration: usd(0), listings: usd(0), checks: usd(0),
      workingReserve: usd(0), agentBalance: usd(0), networkReserve: usd(0), fromMain: usd(100), transferFee: usd(1),
      totalFromMain: usd(101), dailyRemaining: usd(200) };
    const flow = { review: { action: { minPayCents: 500 }, quote }, confirm() {}, cancel() {}, message: "" };
    return draw(h(SellerReviewCard, { agentName: "Ada", disabled, flow: flow as unknown as Parameters<typeof SellerReviewCard>[0]["flow"] }));
  };
  await seller("first", false);
  expect(dom.document.activeElement === field).toBe(true);
  button("Approve and continue").focus();
  await seller("first", true);
  await seller("next", false);
  expect(dom.document.activeElement === find(".market-seller-review")).toBe(true);
});

it("returns to the selected star after a delayed cost check and makes the cost live", async () => {
  const { BundledRating } = await import("../src/renderer/src/components/market/ConnectedJobPanels.js");
  const check = Promise.withResolvers<void>();
  dom.window.agenc = { marketCall: async () => {
    await check.promise;
    return { ok: true, result: { jobId: "job", score: 3, expiresAt: Date.now() + 50000 } };
  }};
  await draw(h(BundledRating, { jobId: "job", onChange() {}, value: null }));
  const star = find('[aria-label="3 stars"]');
  await press(star);
  expect(star.hasAttribute("disabled")).toBe(true);
  await act(async () => check.resolve());
  expect(dom.document.activeElement === star).toBe(true);
  expect(find(".market-rating-cost").querySelector('[role="status"]')!.textContent).toContain("review its cost");
});

it("keeps the transfer heading when the confirmation expires", async () => {
  const { TransferQuote } = await import("../src/renderer/src/components/market/TransferQuote.js");
  const quote = { kind: "fund" as const, network: "sandbox" as const, id: "original", payer: "payer", recipient: "recipient",
    credit: usd(1), maximumDebit: usd(1), retained: usd(1), fee: usd(1), expiresAt: 1000 };
  const show = (now: number) => draw(h(TransferQuote, { quote, now, onConfirm() {} }));
  await show(900);
  button("Confirm transfer").focus();
  await show(1001);
  expect(dom.document.activeElement === find("h3")).toBe(true);
  expect(find('[role="alert"]').textContent).toContain("ran out");
});

it("follows the restore sheet when it replaces its opener", async () => {
  const { LockedMoney } = await import("../src/renderer/src/components/market/LockedMoney.js");
  await draw(h(LockedMoney, { locked: { earlierKey: false } as never, retry() {}, onNotice() {}, refresh() {} }));
  await press(button("Restore a backup"));
  const sheet = find(".market-sheet");
  expect(dom.document.activeElement === sheet).toBe(true);
  await press(button("Cancel"));
  expect(dom.document.activeElement === button("Restore a backup")).toBe(true);
});

it("returns to save a verified file and says where the file went", async () => {
  const { SaveReadFile } = await import("../src/renderer/src/components/market/SaveReadFile.js");
  const save = Promise.withResolvers<unknown>();
  dom.window.agenc = { marketSaveReadFile: () => save.promise };
  await draw(h(SaveReadFile, { file: { name: "notes.txt", bytes: new Uint8Array() } }));
  const control = button("Save verified notes.txt");
  const line = find('[role="status"]');
  await press(control);
  await act(async () => save.resolve({ ok: true, path: "notes.txt" }));
  expect(dom.document.activeElement === control).toBe(true);
  expect(line === find('[role="status"]')).toBe(true);
  expect(line.textContent).toContain("Saved to notes.txt");
});

it("returns to review rating cost without landing on Confirm rating", async () => {
  const { JobRating } = await import("../src/renderer/src/components/market/JobRating.js");
  const wait = Promise.withResolvers<void>();
  const onRate = vi.fn();
  await draw(h(JobRating, { onRate, onQuote: async score => {
    await wait.promise;
    return { score, expiresAt: Date.now() + 50000, rent: usd(5), fee: usd(1), maximumDebit: usd(6) } as never;
  } }));
  const review = button("Review rating cost");
  await press(review);
  await act(async () => wait.resolve());
  expect(dom.document.activeElement === review).toBe(true);
  expect(dom.document.querySelectorAll('[role="status"]').some(el => el.textContent.includes("In all, at most"))).toBe(true);
  expect(button("Confirm rating")).toBeTruthy();
  expect(onRate).not.toHaveBeenCalled();
});

it("puts the confirmation after the notification rows and still announces it once", async () => {
  const { memory } = await pane();
  const { SENT } = await import("../src/renderer/src/marketSubmissions.js");
  await act(async () => memory.keepMarketNotice(SENT, "submitted"));
  expect(find(".market-waiting").nextSibling === find(".market-banner")).toBe(true);
  expect(find(".market-header").nextSibling!.textContent).toBe(SENT);
  await tick(8000);
  expect(find(".market-banner")).toBeNull();
});
