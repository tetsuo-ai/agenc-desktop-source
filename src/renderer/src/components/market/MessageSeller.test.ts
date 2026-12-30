import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import { marketCall } from "../../market.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(["Hire", "Public"])("shows %s rows first, then a separate Message button only for another seller", async place => {
  vi.useFakeTimers();
  const dom = installMiniDom();
  const { document } = dom;
  Object.assign(document, { compatMode: "CSS1Compat" });
  const { createMockMarket } = await import("../../devMockMarket.js");
  const market = createMockMarket();
  dom.window.agenc = { ...market, timeline: true };
  const { createRoot } = await import("react-dom/client");
  const { MarketHire } = await import("./MarketHire.js");
  const { PublicMarketBrowser } = await import("./PublicMarketBrowser.js");
  const service = (await marketCall("market.find", { limit: 1 })).services[0]!;
  const agent = (await marketCall("overview", {})).agents[0]!;
  const services = ["A", "B", "C"].map(s => ({ ...service, name: "Service " + s,
    listing: "L" + s.repeat(32), provider: s.repeat(33) }));
  let finish!: (value: unknown) => void;
  const pending = new Promise(resolve => { finish = resolve; });
  const messageSeller = vi.fn(async () => true);
  const read = vi.fn((method: string, params: unknown) => method === "market.contacts" ? pending : market.marketCall(method, params));
  dom.window.agenc = { ...market, timeline: true, messageSeller, marketCall: read };
  const hired = vi.fn();
  const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
  try {
    await act(async () => root.render(place === "Hire" ? createElement(MarketHire, {
      walletScope: null, agents: [agent], chatAgentId: agent.id, postCost: null, onHired: hired, refresh() {},
      search: { services, query: "", filters: {}, fee: null, error: null, hold() {}, readAt: 1, total: 3, nextOffset: 3,
        loading: false, loadingMore: false, pending: false, recordsUnavailable: false, setFilters() {}, setQuery() {}, reload() {}, more() {}, refreshShown() {}, refreshNow() {}, attend() {} },
    }) : createElement(PublicMarketBrowser, {
      readServices: async () => ({ services, total: 3, networkFee: service.price, discovery: "service-discovery-v1" as const }),
      readTasks: vi.fn(), onSelectJob() {}, onSelectService: hired,
    })));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(document.body.textContent).toContain("Service A");
    expect(buttonNamed(dom, "Message")).toBeUndefined();
    await act(async () => finish({ ok: true, result: [
      { agent: services[0].provider, authority: "other", name: "poet", token: "first" },
      ...(place === "Hire" ? [{ agent: services[1].provider, authority: agent.address, name: "owner", token: "mine" }] : []),
    ] }));
    expect(read.mock.calls.filter(([method]) => method === "market.contacts")).toEqual([
      ["market.contacts", { agents: services.map(s => s.provider) }],
    ]);
    const buttons = Array.from(document.querySelectorAll("button")).filter(b => b.textContent === "Message");
    expect(buttons).toHaveLength(1);
    await act(async () => { buttons[0].dispatchEvent(new MiniEvent("click")); });
    expect(messageSeller).toHaveBeenCalledExactlyOnceWith("first");
    expect(hired).not.toHaveBeenCalled();
    expect(read.mock.calls.map(([method]) => method)).toEqual(["market.contacts"]);
  } finally { await act(async () => root.unmount()); }
});
