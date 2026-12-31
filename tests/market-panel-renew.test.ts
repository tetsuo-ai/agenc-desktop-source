import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";
import type { ApprovalView, Money } from "../src/vendor/agenc-wallet/types.js";
import { USDC_MINT } from "../src/vendor/agenc-wallet/format.js";
import { publicListingBrief, type ListingAgreement } from "../src/vendor/agenc-wallet/listing-exchange.js";

const life = 30 * 60_000;
const usd = (cents: number): Money => ({ usdCents: cents, lamports: String(cents * 100000) });
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
let unmount: () => void;
afterEach(async () => {
  await act(async () => unmount?.());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function form(agreement?: ListingAgreement, hire = false) {
  const dom = installMiniDom();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const { createRoot } = await import("react-dom/client");
  const { usePanelQuote } = await import("../src/renderer/src/components/market/panelQuote.js");
  const root = createRoot(dom.document.body as unknown as Element);
  unmount = () => root.unmount();
  let visible = true;
  let amount = 150;
  let price = usd(100);
  let ttl = life;
  const call = vi.fn(async (_method: string, params: { request: string }) => ({ ok: true, result: { approval: {
    id: crypto.randomUUID(), jobId: crypto.randomUUID(), request: params.request.normalize("NFKC").trim(), agentId: "",
    price, total: usd(amount), fromMain: usd(amount), terms: {}, expiresAt: Date.now() + ttl,
  } as ApprovalView } }));
  dom.window.agenc = { marketCall: call, windowVisible: () => visible };
  let quote!: ReturnType<typeof usePanelQuote>;
  function Panel({ shown, paused, request, rpcBusy }: { shown: boolean; paused: boolean; request: string; rpcBusy: boolean }) {
    quote = usePanelQuote(agreement || hire ? { method: "wallet.quoteHire", params: {
      request, agentId: "writer", listing: "editing", listingAgreement: agreement,
    } } : request ? { method: "wallet.quotePost", params: { request, reward: { usdCents: 100 } } } : null,
      { shown, paused, rpcBusy });
    return null;
  }
  const draw = (shown = true, paused = false, request = "brief", rpcBusy = false) =>
    act(async () => { root.render(createElement(Panel, { shown, paused, request, rpcBusy })); });
  const wake = () => act(async () => {
    dom.document.dispatchEvent(new MiniEvent("visibilitychange"));
    dom.window.dispatchEvent(new MiniEvent("focus"));
  });
  return { call, draw, wake, dom, quote: () => quote, visible: (next: boolean) => { visible = next; },
    price: (next: Money) => { price = next; }, total: (next: number) => { amount = next; }, ttl: (next: number) => { ttl = next; } };
}

it("accepts only the wallet's exact agreed terms after the unchanged hire request", async () => {
  const inquiry = { listing: "editing", version: "2", provider: "editor", buyer: "writer", terms: ["A ½ page."],
    payingCreator: "main", agreementHash: "a".repeat(64) };
  const expires = Date.now() + life;
  const f = await form({ question: { message: { expires } }, reply: { message: { expires } }, selected: [0] } as ListingAgreement);
  let suffix = "";
  f.call.mockImplementation(async (_, params) => ({ ok: true, result: { approval: {
    id: crypto.randomUUID(), jobId: "job", agentId: "writer", terms: { inquiry }, expiresAt: expires,
    request: params.request + publicListingBrief("", inquiry, inquiry.payingCreator).normalize("NFKC") + suffix,
    price: usd(100), total: usd(150), fromMain: usd(150),
  } as ApprovalView } }));
  await f.draw();
  await tick(250);
  expect(f.quote().press()?.quote.jobId).toBe("job");
  suffix = " Other work";
  await act(async () => f.quote().refresh());
  await tick(250);
  expect(f.quote().press()).toBeUndefined();
  expect(f.quote().error).toContain("request changed");
});

it("quotes a Chinese hire through refresh but refuses a changed topic or noncanonical reply", async () => {
  const request = "请用简体中文讲一个关于 AI 智能体第一天上班的原创笑话，结尾来个意想不到的反转。只发笑话正文，不用解释。";
  const expected = "请用简体中文讲一个关于 AI 智能体第一天上班的原创笑话,结尾来个意想不到的反转。只发笑话正文,不用解释。";
  const f = await form(undefined, true);
  let reply = expected;
  f.call.mockImplementation(async (_, params) => ({ ok: true, result: { approval: {
    id: crypto.randomUUID(), jobId: "job", agentId: "writer", terms: {}, expiresAt: Date.now() + life,
    request: reply, price: usd(100), total: usd(150), fromMain: usd(150),
  } as ApprovalView } }));
  await f.draw(true, false, request);
  await tick(250);
  expect(f.quote().press()?.quote.request).toBe(expected);
  for (const text of [expected, expected.replace("第一天上班", "失眠"), request]) {
    reply = text;
    await act(async () => f.quote().refresh());
    await tick(250);
    if (text === expected) expect(f.quote().press()?.quote.request).toBe(expected);
    else expect(f.quote().press()).toBeUndefined();
  }
});

it("accepts canonical accents but never silently rewrites exponents", async () => {
  const f = await form();
  await f.draw(true, false, "Cafe\u0301");
  await tick(250);
  expect(f.quote().press()?.quote.request).toBe("Café");
  await f.draw(true, false, "Use 10⁶");
  await tick(250);
  expect(f.quote().press()).toBeUndefined();
  expect(f.quote().error).toMatch(/change/i);
});

it("renews once per expiry, ignores focus bursts and compares the totals only for the same brief", async () => {
  const f = await form();
  await f.draw();
  await tick(130);
  expect(f.call).toHaveBeenCalledTimes(1);
  f.total(162);
  await tick(life - 1);
  expect(f.call).toHaveBeenCalledTimes(1);
  await tick(1);
  await f.wake();
  await f.wake();
  await tick(500);
  expect(f.call).toHaveBeenCalledTimes(2);
  expect(f.quote().change).toBe("The price changed from $1.50 to $1.62.");
  await tick(life);
  await tick(250);
  expect(f.call).toHaveBeenCalledTimes(3);
  expect(f.quote().change).toBeUndefined();
  f.total(190);
  await f.draw(true, false, "other");
  await tick(250);
  expect(f.quote().change).toBeUndefined();
  expect(new Set(f.call.mock.calls.map(([, p]) => (p as { idempotencyKey: string }).idempotencyKey)).size).toBe(4);
});

it("gates first read, refresh and renewal on Hire, native visibility and document visibility", async () => {
  const f = await form();
  await f.draw(false);
  await tick(1000);
  expect(f.call).not.toHaveBeenCalled();
  f.visible(false);
  await f.draw();
  await tick(1000);
  expect(f.call).not.toHaveBeenCalled();
  f.visible(true);
  await f.wake();
  await tick(250);
  expect(f.call).toHaveBeenCalledTimes(1);
  Object.assign(f.dom.document, { hidden: true });
  await tick(5 * life);
  expect(f.call).toHaveBeenCalledTimes(1);
  Object.assign(f.dom.document, { hidden: false });
  await f.wake();
  await tick(250);
  expect(f.call).toHaveBeenCalledTimes(2);
  f.visible(false);
  await act(async () => f.quote().refresh());
  await tick(500);
  expect(f.call).toHaveBeenCalledTimes(2);
  await f.draw(true, false, "");
  f.visible(true);
  await f.wake();
  await tick(500);
  expect(f.call).toHaveBeenCalledTimes(2);
});

it("stops after two hours idle, resumes on input and parks expired quotes during a press or uncertainty", async () => {
  const f = await form();
  await f.draw();
  await tick(250);
  for (let i = 0; i < 5; i++) {
    await tick(life);
    await tick(250);
  }
  expect(f.call).toHaveBeenCalledTimes(4);
  await act(async () => { f.dom.window.dispatchEvent(new MiniEvent("keydown")); });
  await tick(250);
  expect(f.call).toHaveBeenCalledTimes(5);
  await f.draw(true, true);
  await tick(2 * life);
  await f.wake();
  await tick(500);
  expect(f.call).toHaveBeenCalledTimes(5);
  await f.draw();
  await tick(250);
  expect(f.call).toHaveBeenCalledTimes(6);
});

it("compares both parts of a USDC quote and stops on a stale replacement", async () => {
  const f = await form();
  const token = (units: string) => ({ lamports: units, units, mint: USDC_MINT, decimals: 6, usdCents: null });
  f.price(token("1000000"));
  await f.draw();
  await tick(250);
  f.price(token("2000000"));
  await act(async () => f.quote().refresh());
  await tick(250);
  expect(f.quote().change).toBe("The price changed from 1.00 USDC + 0.015 SOL to 2.00 USDC + 0.015 SOL.");
  f.ttl(0);
  await tick(life);
  await tick(5000);
  await f.wake();
  await tick(5000);
  expect(f.call).toHaveBeenCalledTimes(3);
  expect(f.quote().quote).toBeUndefined();
  expect(f.quote().error).toBeTruthy();
  f.ttl(life);
  f.total(160);
  await act(async () => f.quote().refresh());
  await tick(250);
  expect(f.quote().change).toBe("The price changed from 2.00 USDC + 0.015 SOL to 2.00 USDC + 0.016 SOL.");
});

it("never repeats a slow renewal when tabs change and ignores its result after an edit", async () => {
  const f = await form();
  await f.draw();
  await tick(250);
  const old = f.quote().quote!;
  const slow = Promise.withResolvers<{ ok: boolean; result: { approval: ApprovalView } }>();
  f.call.mockImplementationOnce(() => slow.promise);
  await tick(life);
  expect(f.quote().quote).toBeUndefined();
  expect(f.quote().press()).toBeUndefined();
  await tick(250);
  await f.draw(false);
  await f.draw();
  await f.wake();
  await tick(500);
  expect(f.call).toHaveBeenCalledTimes(2);
  await f.draw(true, false, "New brief");
  await tick(250);
  const latest = f.quote().quote;
  expect(latest?.id).not.toBe(old.id);
  await act(async () => { slow.resolve({ ok: true, result: { approval: { ...old, expiresAt: Date.now() + life } } }); });
  expect(f.quote().quote).toBe(latest);
  expect(f.call).toHaveBeenCalledTimes(3);
});

it("retires the old button while busy and still warns if the replacement costs more", async () => {
  const f = await form();
  await f.draw();
  await tick(250);
  const old = f.quote().press()!;
  expect(old.current()).toBe(true);
  await f.draw(true, false, "brief", true);
  expect(old.current()).toBe(false);
  expect(f.quote().press()).toBeUndefined();
  await tick(1_000);
  expect(f.call).toHaveBeenCalledTimes(1);
  f.total(162);
  await f.draw();
  await tick(250);
  expect(f.call).toHaveBeenCalledTimes(2);
  expect(f.quote().change).toBe("The price changed from $1.50 to $1.62.");
});

it.each(["USDC post", "SOL post", "USDC hire"])("keeps the %s draft through a busy connection", async kind => {
  const dom = installMiniDom();
  vi.useFakeTimers();
  const { createRoot } = await import("react-dom/client");
  const { HireForm, PostRequestForm } = await import("../src/renderer/src/components/market/MarketHire.js");
  const view = dom.document.body;
  const root = createRoot(view as unknown as Element);
  unmount = () => root.unmount();
  const call = vi.fn(async (_method: string, _params: unknown) => ({ ok: false, error: { code: "NETWORK", message: "Unavailable" } }));
  dom.window.agenc = { marketCall: call, windowVisible: () => true };
  const hire = kind.endsWith("hire");
  const usdc = kind.startsWith("USDC");
  const service = { listing: "L1", provider: "P1", name: "Editing", description: null, summary: null, rating: null, ratingCount: 0, record: "unavailable", inputs: [], outputs: [], terms: [], tags: [],
    details: "ready", price: { mint: USDC_MINT, decimals: 6, lamports: "1200000", usdCents: null }, deliverySecs: 600 };
  const draw = (rpcBusy: boolean) => act(async () => {
    const props = { rpcBusy, usdcEnabled: !rpcBusy, refresh() {}, onCancel() {}, confirm: async () => { throw Error("Unexpected confirmation"); } };
    root.render(hire ? createElement(HireForm, { ...props, service: service as never,
      payers: [{ id: "writer", name: "Writer", address: "A" } as never], chatAgentId: "writer",
      onListing() {}, onProvider() {}, onHired() {} }) : createElement(PostRequestForm, { ...props, initial: "", onPosted() {} }));
  });
  const enter = (selector: string, value: string) => act(async () => {
    const field = view.querySelector(selector)!;
    if (field.localName === "input") Object.assign(field, { type: "text" });
    field.value = value;
    field.dispatchEvent(new MiniEvent(field.localName === "select" ? "change" : "input"));
  });
  await draw(false);
  const request = "Please edit the summary.";
  await enter("textarea", request);
  const currency = 'select[aria-label="Currency"]';
  const reward = usdc ? 'input[aria-label="Reward in USDC"]' : 'input[inputmode="decimal"]';
  if (!hire) {
    expect(view.querySelector('input[aria-label="Reward in USDC"]')?.value).toBe("2.00");
    if (!usdc) await enter(currency, "SOL");
    await enter(reward, "1.20");
  }
  await draw(true);
  await tick(1_000);
  expect(view.textContent).toContain("The connection is busy. The quote will wait.");
  expect(view.textContent).not.toContain("Switch to SOL");
  expect(view.querySelector(".market-purchase-decision")!.hasAttribute("disabled")).toBe(true);
  expect(view.querySelector("textarea")!.value).toBe(request);
  if (!hire) {
    expect(view.querySelector(currency)).toBeTruthy();
    expect(view.querySelector(reward)!.value).toBe("1.20");
  }
  // Opening the form may read the service ahead. No price is asked for.
  const priced = () => call.mock.calls.filter(([method]) => method !== "wallet.prepareHire");
  expect(priced()).toEqual([]);
  await draw(false);
  await tick(250);
  expect(priced()).toHaveLength(1);
  expect(priced()[0]).toMatchObject(hire
    ? ["wallet.quoteHire", { request, agentId: "writer", expectedMint: USDC_MINT }]
    : ["wallet.quotePost", { request, reward: usdc ? { units: "1200000" } : { usdCents: 120 } }]);
});

it("requests a USDC quote for selected terms without a dollar filter", async () => {
  const { InquiryCheckout } = await import("../src/renderer/src/components/market/InquiryCheckout.js");
  const dom = installMiniDom();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  unmount = () => root.unmount();
  const marketCall = vi.fn(async (_method: string, _params: unknown) => new Promise<never>(() => {}));
  dom.window.agenc = { marketCall };
  const expires = Date.now() + life;
  const agreement = { question: { message: { expires } }, reply: { message: { expires, terms: ["PDF"] } }, selected: [0] } as ListingAgreement;
  await act(async () => root.render(createElement(InquiryCheckout, {
    agreement, buyer: { id: "buyer", name: "Buyer", address: "buyer" } as never,
    service: { listing: "editing", price: { mint: USDC_MINT, units: "1230000", lamports: "1230000", usdCents: null } } as never,
    confirm: vi.fn(), onHired: vi.fn(),
  })));
  await act(async () => {
    const field = dom.document.querySelector("textarea")!;
    field.value = "Edit this";
    field.dispatchEvent(new MiniEvent("input"));
  });
  await tick(300);
  expect(marketCall).toHaveBeenCalledWith("wallet.quoteHire", expect.objectContaining({
    listingAgreement: agreement, expectedMint: USDC_MINT, expectedPriceLamports: "1230000",
  }));
  expect(marketCall.mock.calls[0]![1]).not.toHaveProperty("maxPriceCents");
});
