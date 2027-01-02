import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";

const stop: (() => void)[] = [];
afterEach(async () => {
  await act(async () => { stop.splice(0).forEach(unmount => unmount()); });
  vi.unstubAllGlobals();
});

const row = (provider: string, model: string, totalTokens: number) =>
  ({ provider, model, inputTokens: totalTokens, outputTokens: 0, totalTokens, turns: 1 });
/** Not in token order or name order, with two equal counts and one model name from two providers. */
const recorded = [
  row("beta-host", "model-10", 900),
  row("zeta-host", "model-2", 10_000),
  row("acme-host", "model-2", 900),
  row("beta-host", "model-1", 9_000),
];
const spendOf = (modelUsage: readonly ReturnType<typeof row>[], totalsKnown = true) => ({
  inputTokens: 25_000, outputTokens: 0, totalTokens: 25_000, costUsd: 0, costKnown: false,
  turns: 4, turnsKnown: true, totalsKnown, modelUsage, unattributedTokens: 4_200,
});

async function panel({ timeline = false, pinned = true } = {}) {
  const dom = installMiniDom();
  // No layout here: give the dropdown's menu a position to be placed from.
  const create = dom.document.createElement.bind(dom.document);
  dom.document.createElement = tag => Object.assign(create(tag), { offsetLeft: 0, offsetTop: 0 });
  const usage = vi.fn(async () => null);
  dom.window.agenc = { usage, timeline };
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => setTimeout(callback, 0));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  vi.stubGlobal("HTMLElement", dom.document.body.constructor);
  vi.stubGlobal("getComputedStyle", () => ({ width: "180px", height: "90px", zoom: "1" }));
  const { TokenCorePanel } = await import("../src/renderer/src/components/SessionContextPanel.js");
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  stop.push(() => root.unmount());
  const onClose = vi.fn();
  const render = (spend: ReturnType<typeof spendOf>) => act(async () => root.render(createElement(TokenCorePanel, {
    sessionId: "session-a", connectionGeneration: 0, model: "model-1", provider: "beta-host",
    modelLabel: "Model 1", providerLabel: "Beta", reportedContextTokens: null, lastUsage: null, lastTurnModels: [],
    spend, running: false, liveOutputTokens: 0, pinned,
    onTogglePinned() {}, onOpenActivity() {}, onClose, onUsageSnapshot() {},
  })));
  const click = (node: MiniElement) => act(async () => {
    node.focus();
    node.dispatchEvent(new MiniEvent("click"));
  });
  const press = (node: MiniElement, key: string) => act(async () => { node.dispatchEvent(new MiniEvent("keydown", { key })); });
  const trigger = () => dom.document.querySelector('button[aria-label="Model order"]');
  const options = () => dom.document.querySelectorAll('[role="option"]');
  const option = (label: string) => options().find(node => node.getAttribute("aria-label") === label)!;
  const choose = async (label: string) => { await click(trigger()!); await click(option(label)); };
  /** Each row as "provider / model = tokens shown". */
  const rows = () => dom.document.querySelectorAll(".tcore-model-usage-row").map(node => {
    const [name, count] = node.querySelectorAll("span");
    return `${name!.getAttribute("title") ?? name!.textContent} = ${count?.textContent ?? ""}`;
  });
  return { dom, usage, render, click, press, trigger, options, option, choose, rows, onClose };
}

const original = [
  "beta-host / model-10 = 900 tokens",
  "zeta-host / model-2 = 10.0k tokens",
  "acme-host / model-2 = 900 tokens",
  "beta-host / model-1 = 9.0k tokens",
  "Model not recorded = 4.2k tokens",
];
const [ten, zeta, acme, one, unrecorded] = original;

it.each([false, true])("orders a copy of the model rows by count or name (chat look %s)", async timeline => {
  const f = await panel({ timeline });
  const spend = spendOf(structuredClone(recorded), false);
  await f.render(spend);
  const totals = () => f.dom.document.querySelector(".tcore-metrics")!.textContent;
  const before = totals();
  expect(f.rows()).toEqual(original);
  expect(f.trigger()!.textContent).toContain("Original order");
  await f.click(f.trigger()!);
  expect(f.options().map(node => node.getAttribute("aria-label"))).toEqual(["Original order", "Most tokens first", "Model name"]);
  await f.click(f.option("Most tokens first"));
  // Numbers, not their text: 10,000 before 9,000 before 900. The two 900s keep their recorded order.
  expect(f.rows()).toEqual([zeta, one, ten, acme, unrecorded]);
  await f.choose("Model name");
  // model-2 before model-10, and the two providers of model-2 stay apart in their recorded order.
  expect(f.rows()).toEqual([one, zeta, acme, ten, unrecorded]);
  expect(spend.modelUsage).toEqual(recorded);
  expect(totals()).toBe(before);
  expect(before).toContain("≥ 25.0k");
  await f.choose("Original order");
  expect(f.rows()).toEqual(original);
});

it("keeps the chosen order through a refresh and returns to the newly recorded order", async () => {
  const f = await panel();
  await f.render(spendOf(recorded));
  await f.choose("Most tokens first");
  const calls = f.usage.mock.calls.length;
  await f.click(f.dom.document.querySelector('button[aria-label="Refresh session context"]')!);
  expect(f.usage.mock.calls.length).toBe(calls + 1);
  const refreshed = [recorded[2]!, recorded[0]!, row("beta-host", "model-1", 20_000), recorded[1]!];
  await f.render(spendOf(refreshed));
  expect(f.trigger()!.textContent).toContain("Most tokens first");
  expect(f.rows()[0]).toBe("beta-host / model-1 = 20.0k tokens");
  await f.choose("Original order");
  expect(f.rows()).toEqual([acme, ten, "beta-host / model-1 = 20.0k tokens", zeta, unrecorded]);
});

it("leaves the order control out for zero or one model row", async () => {
  const f = await panel();
  for (const models of [[], [recorded[0]!]]) {
    await f.render(spendOf(models));
    expect(f.trigger()).toBeNull();
  }
  await f.render(spendOf(recorded.slice(0, 2)));
  expect(f.trigger()).not.toBeNull();
});

it("works from the keyboard and Escape closes the menu before the panel", async () => {
  const f = await panel({ pinned: false });
  await f.render(spendOf(recorded));
  const trigger = f.trigger()!;
  expect([trigger.localName, trigger.getAttribute("role"), trigger.getAttribute("tabindex")]).toEqual(["button", "combobox", null]);
  trigger.focus();
  await f.press(trigger, "ArrowDown");
  expect(f.dom.document.activeElement).toBe(f.option("Original order"));
  await f.press(f.dom.document.activeElement, "Escape");
  expect(f.options()).toEqual([]);
  expect(f.onClose).not.toHaveBeenCalled();
  expect(f.dom.document.activeElement).toBe(trigger);
  await f.press(trigger, "ArrowDown");
  await f.press(f.dom.document.activeElement, "ArrowDown");
  await f.press(f.dom.document.activeElement, "Enter");
  expect(f.rows()[0]).toBe(zeta);
  expect(f.dom.document.activeElement).toBe(trigger);
  await f.press(trigger, "Escape");
  expect(f.onClose).toHaveBeenCalledTimes(1);
});
