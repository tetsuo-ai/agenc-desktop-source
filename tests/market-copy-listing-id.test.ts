/** Each service's listing ID can be copied beside its short form without opening, filtering or hiring anything. */
import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";
import { ServiceBrowser } from "../src/renderer/src/components/market/ServiceBrowser.js";
import type { ServiceView } from "../src/vendor/agenc-wallet/types.js";

/** Two IDs that differ only in the middle, so their short forms are the same. */
const FIRST = "FakeLstAAAAAAAAAAAAAAAA1AAAAAAAAAAAAAAAzzzzz";
const SECOND = "FakeLstAAAAAAAAAAAAAAAA2AAAAAAAAAAAAAAAzzzzz";

const service = (listing: string, name: string) => ({
  listing, name, summary: "Made up.", description: null, category: null, tags: [], inputs: [], outputs: [], terms: [],
  details: "ready", record: "ready", rating: null, ratingCount: 0, jobsDone: 0, buyers: 0, deliverySecs: 3600,
  price: { lamports: "1", usdCents: 100 }, provider: "FakeProvider", marketFee: null,
}) as unknown as ServiceView;

let dom: MiniDom;
let unmount: (() => void) | undefined;

beforeEach(() => {
  dom = installMiniDom();
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  });
});
afterEach(async () => {
  await act(async () => { unmount?.(); });
  unmount = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mount(clipboardWrite: (text: string) => Promise<void>) {
  const marketCall = vi.fn(async () => ({ ok: false, error: { code: "NOT_AVAILABLE", message: "Not in this test." } }));
  const open = vi.fn();
  dom.window.agenc = { clipboardWrite, marketCall };
  dom.window.open = open;
  const setQuery = vi.fn();
  const setFilters = vi.fn();
  const reload = vi.fn();
  const hold = vi.fn();
  const hire = vi.fn(() => null);
  const refresh = vi.fn();
  const onHired = vi.fn();
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  unmount = () => root.unmount();
  const show = (services: ServiceView[]) => act(async () => root.render(createElement(ServiceBrowser, {
    walletScope: "test", postCost: null, agents: [], chatAgentId: null, onHired, refresh, Hire: hire, Post: () => null,
    search: {
      filters: {}, setFilters, pending: false, recordsUnavailable: false, nextOffset: services.length, total: services.length,
      query: "made up", setQuery, services, fee: null, loading: false, loadingMore: false, error: null,
      reload, more: vi.fn(), refreshShown: vi.fn(), readAt: null, refreshNow: reload, hold, attend: vi.fn(),
    },
  })));
  const all = (selector: string) => Array.from(dom.document.querySelectorAll(selector)) as unknown as MiniElement[];
  const button = (label: string) => all("button").find((node) => node.getAttribute("aria-label") === label)!;
  const copy = (listing: string, name: string) => button(`Copy listing ID ${listing} for ${name}`);
  const click = (node: MiniElement) => act(async () => { node.dispatchEvent(new MiniEvent("click")); });
  const statuses = () => all("span.market-copy-result").map((node) => {
    expect(node.getAttribute("role")).toBe("status");
    return node.textContent;
  });
  const untouched = () => {
    for (const spy of [setQuery, setFilters, reload, marketCall, open, hire, refresh, onHired]) expect(spy).not.toHaveBeenCalled();
    for (const call of hold.mock.calls) expect(call).toEqual([null]);
  };
  return { show, all, button, copy, click, statuses, untouched, setQuery, setFilters, hire };
}

const SHORT = "FakeLst…zzzzz";

it("puts a small button beside each short ID, not inside a link or another button", async () => {
  const f = await mount(async () => {});
  await f.show([service(FIRST, "Haiku"), service(SECOND, "Limerick")]);
  for (const [listing, name] of [[FIRST, "Haiku"], [SECOND, "Limerick"]] as const) {
    const node = f.copy(listing, name);
    expect(node.textContent).toBe("Copy listing ID");
    expect(node.getAttribute("type")).toBe("button");
    expect(node.getAttribute("class")).toBe("market-link");
    expect(node.parentNode).toBe(f.button(`Open ${name} on the marketplace`).parentNode);
    for (let up = node.parentNode; up; up = up.parentNode) expect(["a", "button"]).not.toContain((up as MiniElement).localName);
  }
});

it("copies the full listing value alone, row by row for two similar IDs", async () => {
  const write = vi.fn(async (_text: string) => {});
  const f = await mount(write);
  await f.show([service(FIRST, "Haiku"), service(SECOND, "Limerick")]);
  expect(f.statuses()).toEqual(["", ""]);
  await f.click(f.copy(SECOND, "Limerick"));
  expect(write.mock.calls).toEqual([[SECOND]]);
  expect(f.statuses()).toEqual(["", `Copied: listing ID ${SHORT} for Limerick`]);
  await f.click(f.copy(FIRST, "Haiku"));
  expect(write.mock.calls).toEqual([[SECOND], [FIRST]]);
  expect(f.statuses()[0]).toBe(`Copied: listing ID ${SHORT} for Haiku`);
  f.untouched();
});

it("says copied only once the clipboard has taken it, and only for a moment", async () => {
  vi.useFakeTimers();
  let done!: () => void;
  const f = await mount(() => new Promise<void>((resolve) => { done = resolve; }));
  await f.show([service(FIRST, "Haiku")]);
  await f.click(f.copy(FIRST, "Haiku"));
  expect(f.statuses()).toEqual([""]);
  await act(async () => done());
  expect(f.statuses()).toEqual([`Copied: listing ID ${SHORT} for Haiku`]);
  await act(async () => { vi.advanceTimersByTime(1_600); });
  expect(f.statuses()).toEqual([""]);
});

it("says which row's copy failed, and keeps saying it", async () => {
  vi.useFakeTimers();
  const f = await mount(async () => { throw new Error("refused"); });
  await f.show([service(FIRST, "Haiku"), service(SECOND, "Limerick")]);
  await f.click(f.copy(SECOND, "Limerick"));
  await act(async () => { vi.advanceTimersByTime(10_000); });
  expect(f.statuses()).toEqual(["", `Copy failed: listing ID ${SHORT} for Limerick`]);
  f.untouched();
});

it("lets only the latest press answer when an earlier write settles late", async () => {
  vi.useFakeTimers();
  const writes: { resolve: () => void; reject: (error: Error) => void }[] = [];
  const f = await mount(() => new Promise<void>((resolve, reject) => { writes.push({ resolve, reject }); }));
  await f.show([service(FIRST, "Haiku")]);
  await f.click(f.copy(FIRST, "Haiku"));
  await f.click(f.copy(FIRST, "Haiku"));
  await act(async () => writes[0]!.resolve());
  expect(f.statuses()).toEqual([""]);
  await act(async () => writes[1]!.reject(new Error("refused")));
  await act(async () => { vi.advanceTimersByTime(10_000); });
  expect(f.statuses()).toEqual([`Copy failed: listing ID ${SHORT} for Haiku`]);
});

it("keeps each answer and each copied value with its row through a refresh and a reorder", async () => {
  const write = vi.fn(async (_text: string) => {});
  const f = await mount(write);
  await f.show([service(FIRST, "Haiku"), service(SECOND, "Limerick")]);
  await f.click(f.copy(FIRST, "Haiku"));
  await f.show([service(SECOND, "Limerick"), service(FIRST, "Haiku")]);
  expect(f.statuses()).toEqual(["", `Copied: listing ID ${SHORT} for Haiku`]);
  await f.click(f.copy(SECOND, "Limerick"));
  expect(write).toHaveBeenLastCalledWith(SECOND);
});

it("leaves the marketplace link, the opened service and the search as they were", async () => {
  const f = await mount(async () => {});
  await f.show([service(FIRST, "Haiku"), service(SECOND, "Limerick")]);
  const toggles = () => f.all("button").filter((node) => node.getAttribute("aria-expanded") !== null && /^(Hire|Close)$/.test(node.textContent));
  await f.click(f.copy(FIRST, "Haiku"));
  expect(toggles().map((node) => node.getAttribute("aria-expanded"))).toEqual(["false", "false"]);
  f.untouched();
  await f.click(toggles()[0]!);
  await f.click(f.copy(SECOND, "Limerick"));
  expect(toggles().map((node) => node.getAttribute("aria-expanded"))).toEqual(["true", "false"]);
  expect(f.setQuery).not.toHaveBeenCalled();
  expect(f.setFilters).not.toHaveBeenCalled();
  await f.click(f.button("Open Limerick on the marketplace"));
  expect(f.setQuery).toHaveBeenCalledExactlyOnceWith(SECOND);
});
