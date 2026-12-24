import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installDraftDB } from "./helpers/market-draft-db.js";
import { buttonNamed, installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";

const stop: (() => void)[] = [];
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(300); });
const click = (node: MiniElement) => act(async () => { node.dispatchEvent(new MiniEvent("click")); });
const enter = (node: MiniElement, value: string) => act(async () => {
  if (node.localName === "input" && !("type" in node)) Object.assign(node, { type: "text" });
  node.value = value;
  node.dispatchEvent(new MiniEvent("input"));
});

beforeEach(() => {
  vi.resetModules();
  installDraftDB();
  vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});
afterEach(async () => {
  await act(async () => { stop.splice(0).forEach(unmount => unmount()); });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function browser() {
  const dom = installMiniDom();
  Object.assign(dom.document, { compatMode: "CSS1Compat" });
  // Minimal DOM has no browser reflection of option.value or textarea.defaultValue.
  const create = dom.document.createElement.bind(dom.document);
  dom.document.createElement = tag => {
    const el = create(tag);
    if (tag === "option") Object.defineProperty(el, "value", { get: () => el.getAttribute("value") });
    if (tag === "select") {
      let picked: string | undefined;
      Object.defineProperty(el, "value", {
        get: () => picked ?? el.options.find(o => (o as unknown as HTMLOptionElement).selected)?.value,
        set: value => { picked = value; },
      });
    }
    if (tag === "textarea") Object.defineProperty(el, "defaultValue", { set: value => { el.value = value; } });
    return el;
  };
  const { createMockMarket } = await import("../src/renderer/src/devMockMarket.js");
  const mock = createMockMarket();
  const call = vi.fn(mock.marketCall);
  dom.window.agenc = { ...mock, marketCall: call, timeline: false };
  const { marketCall } = await import("../src/renderer/src/market.js");
  const { MarketHire, PostRequestForm } = await import("../src/renderer/src/components/market/MarketHire.js");
  const { createRoot } = await import("react-dom/client");
  const buyer = (await marketCall("overview", {})).agents[0]!;
  const root = createRoot(dom.document.body as unknown as Element);
  stop.push(() => root.unmount());
  const open = () => act(async () => root.render(createElement(MarketHire, {
    walletScope: "sandbox:buyer", shown: true, usdcEnabled: true, onHired() {}, refresh() {}, postCost: null,
    main: { address: "buyer", balanceKnown: true, balance: { lamports: "1", usdCents: 0 }, spent: buyer.balance },
    agents: [buyer], chatAgentId: buyer.id,
    search: { services: [], query: "", filters: {}, fee: null, error: null, hold() {}, readAt: null, total: 0, nextOffset: 0,
      loading: false, loadingMore: false, pending: false, recordsUnavailable: false, setFilters() {}, setQuery() {}, reload() {}, more() {}, refreshShown() {}, refreshNow() {}, attend() {} },
  })));
  const prefill = (initial: string) => act(async () => root.render(createElement(PostRequestForm, {
    initial, confirm: async () => { throw new Error("Nothing is posted in this test."); },
    onPosted() {}, onCancel() {}, refresh() {},
  })));
  const leave = () => act(async () => root.render(null));
  const post = () => dom.document.querySelector(".market-post")!;
  const openPost = async () => {
    if (!post()) await click(buttonNamed(dom, "Post a request")!);
    return post().querySelector("textarea")!;
  };
  /** The text a screen reader reads as the field's description. */
  const hint = () => {
    const field = post().querySelector("textarea")!;
    return dom.document.querySelector(`[id="${field.getAttribute("aria-describedby")}"]`)!.textContent;
  };
  await open();
  return { dom, open, prefill, leave, openPost, post, hint, call };
}

it("describes the request field with the room left for empty, pasted, full and deleted text", async () => {
  const f = await browser();
  const field = await f.openPost();
  expect(f.hint()).toBe("4,000 characters left");
  expect(field.getAttribute("maxlength")).toBe("4000");
  const label = f.post().querySelector("label")!;
  expect(label.textContent).toBe("What do you need?");
  expect(label.getAttribute("for")).toBe(field.getAttribute("id"));

  // 8 + 1 + 1 + 1 + 8 + a two-unit emoji: a line break counts once, as maxLength counts it.
  await enter(field, "Line one\n\nLine two 😀");
  expect(f.hint()).toBe("3,979 characters left");
  await enter(field, "a".repeat(3999));
  expect(f.hint()).toBe("1 character left");
  await enter(field, "a".repeat(3998) + "😀");
  expect(f.hint()).toBe("0 characters left");
  await enter(field, "short");
  expect(f.hint()).toBe("3,995 characters left");
  await enter(field, "");
  expect(f.hint()).toBe("4,000 characters left");
});

it("counts a restored request and quotes the same text as before", async () => {
  const f = await browser();
  await enter(await f.openPost(), "  Write a report\nwith two lines  ");
  await f.leave();
  await f.open();
  const restored = await f.openPost();
  expect(restored.value).toBe("  Write a report\nwith two lines  ");
  expect(f.hint()).toBe("3,967 characters left");
  await enter(f.post().querySelector(".market-dollar")!.querySelector("input")!, "4.00");
  await tick();
  const quotes = f.call.mock.calls.filter(([name]) => name === "wallet.quotePost");
  expect(quotes.at(-1)![1]).toMatchObject({ request: "Write a report\nwith two lines" });
});

it("counts Windows line breaks once and says when prefilled text is too long", async () => {
  const f = await browser();
  await f.prefill("a\r\nb");
  expect(f.hint()).toBe("3,997 characters left");
  await f.leave();
  await f.prefill("a".repeat(4001));
  expect(f.hint()).toBe("1 character over the limit");
});
