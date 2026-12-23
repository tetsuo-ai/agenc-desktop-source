import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMockMarket } from "../src/renderer/src/devMockMarket.js";
import type { ActivityKind, ActivityView, WalletOverview } from "../src/vendor/agenc-wallet/types.js";
import { installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";

const IN: ActivityKind[] = ["added", "earned", "refunded", "returned"];
const OUT: ActivityKind[] = ["hired", "paid", "withdrawn"];
const PLAIN: ActivityKind[] = ["allowance", "tidied", "note"];

const stop: (() => void)[] = [];

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
  vi.useFakeTimers();
});
afterEach(async () => {
  await act(async () => { stop.splice(0).forEach(unmount => unmount()); });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const click = (node: MiniElement) => act(async () => { node.dispatchEvent(new MiniEvent("click")); });
/** One row per kind, in the order given. The text is the row's number and kind. */
const rows = (kinds: ActivityKind[]): ActivityView[] => kinds.map((kind, index) => ({
  id: "act-" + index, ts: Date.now() - index * 60_000, kind, text: `Row ${index} ${kind}.`,
  amount: null, agentId: null, jobId: null, signature: null,
}));
const texts = (entries: ActivityView[], kinds: ActivityKind[]) => entries.filter(entry => kinds.includes(entry.kind)).map(entry => entry.text);

async function setup(activity: ActivityView[], capabilities: string[] = []) {
  const dom = installMiniDom();
  const market = createMockMarket();
  dom.window.agenc = market;
  const answer = await market.marketCall("overview", {});
  if (!answer.ok) throw new Error("no overview");
  const overview = { ...answer.result as WalletOverview, agents: [], capabilities };
  const { MarketHome } = await import("../src/renderer/src/components/market/MarketHome.js");
  const { createRoot } = await import("react-dom/client");
  const box = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(box as unknown as Element);
  stop.push(() => root.unmount());
  const render = (address = overview.main.address) => act(async () => root.render(createElement(MarketHome, {
    data: { overview: { ...overview, main: { ...overview.main, address } }, activity, buying: [], working: [], approvals: [] } as never,
    practice: true, practiceAvailable: true, chatAgentId: null, projects: [], fee: null, onWantFee() {}, onNotice() {}, refresh() {},
  })));
  await render();
  const section = () => box.querySelector('[aria-labelledby="market-activity-title"]')!;
  const group = () => section().querySelector('[aria-label="Filter recent activity"]')!;
  const button = (label: string) => section().querySelectorAll("button").find(node => node.textContent === label);
  const choose = async (label: string) => {
    expect(button(label), "Missing " + label).toBeDefined();
    await click(button(label)!);
  };
  return {
    dom, render, section, button, choose,
    choices: () => group().querySelectorAll("button"),
    pressed: () => group().querySelectorAll('button[aria-pressed="true"]').map(node => node.textContent),
    shown: () => section().querySelectorAll("li").map(row => row.querySelector(".market-activity-text")!.textContent),
    status: () => section().querySelector('[role="status"]')!.textContent,
  };
}

it("offers All, Incoming, Outgoing and Other, starting on All in the original order", async () => {
  const activity = rows(["note", "paid", "added", "allowance", "earned", "hired"]);
  const view = await setup(activity);
  expect(view.choices().map(node => node.textContent)).toEqual(["All", "Incoming", "Outgoing", "Other"]);
  expect(view.choices().map(node => node.localName + ":" + node.getAttribute("type"))).toEqual(Array(4).fill("button:button"));
  expect(view.pressed()).toEqual(["All"]);
  expect(view.shown()).toEqual(activity.map(entry => entry.text));
  expect(view.status()).toBe("");
  expect(view.button("Clear filter")).toBeUndefined();
});

it.each([["Incoming", IN], ["Outgoing", OUT], ["Other", PLAIN]] as const)("shows every %s kind and nothing else, in order", async (label, kinds) => {
  // Each kind once, mixed, so every direction keeps at most four rows.
  const activity = rows(["note", "paid", "added", "allowance", "earned", "hired", "tidied", "refunded", "withdrawn", "returned"]);
  const view = await setup(activity);
  await view.choose(label);
  expect(view.pressed()).toEqual([label]);
  expect(view.shown()).toEqual(texts(activity, [...kinds]));
  expect(view.shown()).toHaveLength(kinds.length);
});

it("filters before the six-row limit and counts only matching rows in Show all and Show less", async () => {
  // Seven incoming rows behind six outgoing ones: a limit applied first would find none of them.
  const activity = rows([...Array<ActivityKind>(6).fill("paid"), ...Array<ActivityKind>(7).fill("earned"), "note"]);
  const view = await setup(activity);
  expect(view.shown()).toHaveLength(6);
  expect(view.button("Show all 14")).toBeDefined();
  await view.choose("Incoming");
  const incoming = texts(activity, ["earned"]);
  expect(view.shown()).toEqual(incoming.slice(0, 6));
  await view.choose("Show all 7");
  expect(view.shown()).toEqual(incoming);
  await view.choose("Show less");
  expect(view.shown()).toEqual(incoming.slice(0, 6));
  // Six matches need no button, though the whole list is longer.
  await view.choose("Outgoing");
  expect(view.shown()).toHaveLength(6);
  expect(view.section().textContent).not.toContain("Show ");
});

it("keeps an expanded list expanded across choices", async () => {
  const activity = rows(Array<ActivityKind>(8).fill("added"));
  const view = await setup(activity);
  await view.choose("Show all 8");
  await view.choose("Incoming");
  expect(view.shown()).toHaveLength(8);
  expect(view.button("Show less")).toBeDefined();
});

it.each([
  ["Incoming", "paid", "Nothing incoming in recent activity."],
  ["Outgoing", "added", "Nothing outgoing in recent activity."],
  ["Other", "added", "No other recent activity."],
] as const)("says when %s has no matches, and clearing the filter brings All back", async (label, kind, message) => {
  const activity = rows(Array<ActivityKind>(7).fill(kind));
  const view = await setup(activity);
  await view.choose(label);
  expect(view.shown()).toEqual([]);
  expect(view.status()).toBe(message);
  expect(view.section().textContent).not.toContain("Show ");
  await view.choose("Clear filter");
  expect(view.pressed()).toEqual(["All"]);
  expect(view.status()).toBe("");
  expect(view.button("Clear filter")).toBeUndefined();
  expect(view.shown()).toEqual(activity.slice(0, 6).map(entry => entry.text));
  expect(view.button("Show all 7")).toBeDefined();
  expect(view.dom.document.activeElement.textContent).toBe("All");
});

it("starts on All again for another wallet", async () => {
  const view = await setup(rows(["paid", "added"]));
  await view.choose("Incoming");
  await view.render("another-wallet.example.test");
  expect(view.pressed()).toEqual(["All"]);
  expect(view.shown()).toHaveLength(2);
});

it("does not share a React key with the USDC credits beside it", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const view = await setup(rows(["paid", "added"]), ["usdc-credits"]);
  await view.choose("Incoming");
  await view.render("another-wallet.example.test");
  expect(errors.mock.calls.filter(call => String(call[0]).includes("same key"))).toEqual([]);
  expect(view.pressed()).toEqual(["All"]);
  errors.mockRestore();
});
