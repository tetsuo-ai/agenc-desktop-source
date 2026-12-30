import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../tests/helpers/mini-dom.js";
import type { SessionInfo } from "../../../shared/types.js";

const alpha = { sessionId: "a", cwd: "/work/ledger" };
const beta = { sessionId: "b", cwd: "/work/budget" };
const gamma = { sessionId: "c", cwd: "/work/plans" };
const sessions = [gamma, alpha, beta];
const sessionMeta = {
  a: { title: "Payroll" },
  b: { title: "Review costs" },
  c: { title: "Review schedule", archived: true },
};
const models = [{ id: "review", label: "Review model" }];

let unmount: () => void;
afterEach(async () => {
  await act(async () => unmount());
  vi.unstubAllGlobals();
});

async function mount() {
  const dom = installMiniDom();
  const { document } = dom;
  const { createRoot } = await import("react-dom/client");
  const { SearchPalette } = await import("./SearchPalette.js");
  const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
  unmount = () => root.unmount();
  const onPick = vi.fn();
  const onPickModel = vi.fn();
  const onClose = vi.fn(() => root.render(null));
  const render = (next: readonly SessionInfo[] = sessions) => act(async () => {
    root.render(createElement(SearchPalette, { sessions: next, sessionMeta, models, onPick, onPickModel, onClose }));
  });
  const input = () => document.querySelector("input")!;
  const type = (value: string) => act(async () => {
    input().value = value;
    input().dispatchEvent(new MiniEvent("input"));
  });
  const key = (key: string) => act(async () => {
    document.activeElement.dispatchEvent(new MiniEvent("keydown", { key }));
  });
  const toggle = async (label: string) => {
    const button = buttonNamed(dom, label);
    if (!button) throw Error(`Missing button: ${label}`);
    button.focus();
    await act(async () => { button.dispatchEvent(new MiniEvent("click")); });
    expect(document.activeElement).toBe(input());
  };
  const titles = () => document.querySelectorAll(".search-title").map(row => row.textContent);
  const hot = () => document.querySelector(".search-row.hot")?.querySelector(".search-title")?.textContent;
  await render();
  return { document, render, input, type, key, toggle, titles, hot, onPick, onPickModel, onClose };
}

it("keeps the highlighted chat through filtering, hiding, reordering and Enter", async () => {
  const app = await mount();
  expect(app.titles()).toEqual(["Payroll", "Review costs", "Review schedule"]);
  await app.key("ArrowDown");
  await app.key("ArrowDown");
  expect(app.hot()).toBe("Review schedule");
  await app.toggle("Hide chat names");
  expect(app.titles()).toEqual(["Chat 1", "Chat 2", "Chat 3"]);
  expect(app.document.body.textContent).not.toMatch(/Payroll|Review|ledger|budget|plans|Archived/);
  expect(app.document.querySelector('[aria-pressed="true"]')?.textContent).toBe("Show chat names");
  await app.type("review");
  expect(app.titles()).toEqual(["Chat 1", "Chat 2", "Review model"]);
  expect(app.hot()).toBe("Chat 2");
  await app.toggle("Show chat names");
  expect(app.hot()).toBe("Review schedule");
  expect(app.document.body.textContent).toContain("plans");
  expect(app.document.body.textContent).toContain("Archived");
  await app.toggle("Hide chat names");
  await app.render([gamma]);
  expect(app.hot()).toBe("Chat 1");
  await app.key("Enter");
  expect(app.onPick).toHaveBeenCalledExactlyOnceWith(gamma);
  expect(app.onPickModel).not.toHaveBeenCalled();
  expect(app.onClose).toHaveBeenCalledTimes(1);
});

it("crosses the model boundary and clamps to a surviving model after live removal", async () => {
  const app = await mount();
  await app.toggle("Hide chat names");
  await app.type("review");
  await app.key("ArrowDown");
  await app.key("ArrowDown");
  expect(app.hot()).toBe("Review model");
  await app.key("ArrowUp");
  expect(app.hot()).toBe("Chat 2");
  await app.render([beta]);
  expect(app.hot()).toBe("Review model");
  await app.key("Enter");
  expect(app.onPickModel).toHaveBeenCalledExactlyOnceWith("review");
  expect(app.onPick).not.toHaveBeenCalled();
  expect(app.onClose).toHaveBeenCalledTimes(1);
});

it("matches hidden folder names and forgets the query and privacy choice on Escape", async () => {
  const app = await mount();
  await app.toggle("Hide chat names");
  await app.type("BUDGET");
  expect(app.titles()).toEqual(["Chat 1"]);
  expect(app.document.body.textContent).not.toMatch(/Review costs|budget/);
  await app.key("Escape");
  expect(app.document.querySelector(".search-box")).toBeNull();
  expect(app.onPick).not.toHaveBeenCalled();
  await app.render();
  expect(app.input().value).toBe("");
  expect(app.document.querySelector('[aria-pressed="false"]')?.textContent).toBe("Hide chat names");
  expect(app.titles()).toEqual(["Payroll", "Review costs", "Review schedule"]);
});
