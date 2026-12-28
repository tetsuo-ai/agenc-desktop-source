import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import { marketCall } from "../../market.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("names each row's button by its action, service and place, so two services with one name can be told apart", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const dom = installMiniDom();
  const { document } = dom;
  const { createMockMarket } = await import("../../devMockMarket.js");
  const mock = createMockMarket();
  const asked: string[] = [];
  dom.window.agenc = { ...mock, timeline: true, marketCall: (...call: Parameters<typeof mock.marketCall>) => {
    asked.push(call[0]);
    return mock.marketCall(...call);
  } };
  const { createRoot } = await import("react-dom/client");
  const { MarketHire } = await import("./MarketHire.js");
  const sample = { ...(await marketCall("market.find", { limit: 1 })).services[0]!, name: "Sea haiku", state: "active" as const, deliverySecs: 600 };
  const services = [
    { ...sample, listing: "first" },
    { ...sample, listing: "second" },
    { ...sample, listing: "third", name: "Tide table", state: "paused" as const },
  ];
  const agents = [(await marketCall("overview", {})).agents[0]!];
  const onHired = vi.fn();
  const view = (walletScope: string | null) => createElement(MarketHire, {
    walletScope, agents, chatAgentId: agents[0]!.id, postCost: null, onHired, refresh() {},
    search: { services, query: "", filters: {}, fee: null, error: null, hold() {}, readAt: null, total: 3, nextOffset: 3,
      loading: false, loadingMore: false, pending: false, recordsUnavailable: false, setFilters() {}, setQuery() {}, reload() {}, more() {}, refreshShown() {}, refreshNow() {}, attend() {} },
  });
  const buttons = () => document.querySelectorAll(".market-service-side").flatMap(side => side.querySelectorAll("button"));
  /** What a person sees on each button, what a screen reader says, and whether its row is open. */
  const rows = () => buttons().map(button => [button.textContent, button.getAttribute("aria-label"), button.getAttribute("aria-expanded")]);
  const press = async (row: number) => {
    await act(async () => { buttons()[row]!.dispatchEvent(new MiniEvent("click")); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  };
  const closed = [
    ["Hire", "Hire Sea haiku, row 1", "false"],
    ["Hire", "Hire Sea haiku, row 2", "false"],
    ["View details", "View details Tide table, row 3", "false"],
  ];
  const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
  try {
    // Without a wallet nothing can be hired, and the names stay.
    await act(async () => root.render(view(null)));
    expect(rows()).toEqual(closed);
    expect(buttons().map(button => button.getAttribute("disabled") !== null)).toEqual([true, true, false]);

    await act(async () => root.render(view("sandbox:buyer")));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(rows()).toEqual(closed);
    expect(buttons().map(button => button.getAttribute("disabled") !== null)).toEqual([false, false, false]);

    await press(1);
    expect(rows()).toEqual([closed[0], ["Close", "Close Sea haiku, row 2", "true"], closed[2]]);
    const items = document.querySelectorAll(".market-service");
    expect(items.map(item => item.querySelector(".market-hire-form") !== null)).toEqual([false, true, false]);

    await press(1);
    expect(rows()).toEqual(closed);
    await press(2);
    expect(rows()).toEqual([closed[0], closed[1], ["Close", "Close Tide table, row 3", "true"]]);

    expect(onHired).not.toHaveBeenCalled();
    expect(asked.filter(method => ["market.hire", "market.post", "wallet.post", "approvals.decide"].includes(method))).toEqual([]);
  } finally {
    await act(async () => root.unmount());
  }
});
