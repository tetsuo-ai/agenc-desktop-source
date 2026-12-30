/** Pane tabs that show the same label get accessible names that say which one they are. */
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";
import { PaneTabs } from "../src/renderer/src/components/PaneTabs.js";

type Tab = { id: string; label: string };
let unmount: (() => Promise<void>) | undefined;
afterEach(async () => { await unmount?.(); unmount = undefined; vi.unstubAllGlobals(); });

async function mount(kind: "browser" | "terminal", tabs: Tab[], active: string) {
  const { document } = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
  unmount = () => act(async () => root.unmount());
  const select = vi.fn((id: string) => { active = id; });
  const close = vi.fn((id: string) => { tabs = tabs.filter(tab => tab.id !== id); });
  const draw = () => act(async () => root.render(createElement(PaneTabs, { kind, tabs, active, select, close })));
  await draw();
  const titles = () => document.querySelectorAll('[role="tab"]');
  const closers = () => document.querySelectorAll(".browser-tab-x");
  const fire = async (node: MiniElement, type: string, key?: string) => {
    await act(async () => { node.dispatchEvent(new MiniEvent(type, key === undefined ? {} : { key })); });
    await draw();
  };
  return {
    document, select, close, titles, closers, fire,
    /** The accessible name: aria-label when there is one, else the button's text. */
    names: () => titles().map(node => node.getAttribute("aria-label") ?? node.textContent),
    closeNames: () => closers().map(node => node.getAttribute("aria-label")),
    shown: () => titles().map(node => node.textContent),
    selected: () => titles().map(node => node.getAttribute("aria-selected")),
    rename: async (id: string, label: string) => { tabs = tabs.map(tab => tab.id === id ? { ...tab, label } : tab); await draw(); },
  };
}

const three = (): Tab[] => [{ id: "a", label: "Docs" }, { id: "b", label: "Logs" }, { id: "c", label: "Docs" }];

describe.each(["browser", "terminal"] as const)("%s pane tab names", (kind) => {
  it("numbers repeated labels by position and leaves a unique one unchanged", async () => {
    const pane = await mount(kind, three(), "a");
    expect(pane.names()).toEqual(["Docs (tab 1)", "Logs", "Docs (tab 3)"]);
    expect(pane.closeNames()).toEqual(["Close Docs (tab 1)", "Close Logs", "Close Docs (tab 3)"]);
    expect(pane.titles()[1]!.hasAttribute("aria-label")).toBe(false);
    expect(pane.shown()).toEqual(["Docs", "Logs", "Docs"]);
    expect(pane.titles().map(node => node.getAttribute("title"))).toEqual(["Docs", "Logs", "Docs"]);
  });

  it("recomputes after a rename in both directions", async () => {
    const pane = await mount(kind, three(), "a");
    await pane.rename("c", "Build");
    expect(pane.names()).toEqual(["Docs", "Logs", "Build"]);
    expect(pane.closeNames()).toEqual(["Close Docs", "Close Logs", "Close Build"]);
    await pane.rename("b", "Build");
    expect(pane.names()).toEqual(["Docs", "Build (tab 2)", "Build (tab 3)"]);
    expect(pane.closeNames()).toEqual(["Close Docs", "Close Build (tab 2)", "Close Build (tab 3)"]);
  });

  it("recomputes after a removal and keeps focus on the selected tab", async () => {
    const pane = await mount(kind, [{ id: "z", label: "Logs" }, ...three()], "c");
    expect(pane.names()).toEqual(["Logs (tab 1)", "Docs (tab 2)", "Logs (tab 3)", "Docs (tab 4)"]);
    await pane.fire(pane.closers()[0]!, "click");
    expect(pane.close.mock.calls).toEqual([["z"]]);
    expect(pane.names()).toEqual(["Docs (tab 1)", "Logs", "Docs (tab 3)"]);
    expect(pane.closeNames()).toEqual(["Close Docs (tab 1)", "Close Logs", "Close Docs (tab 3)"]);
    expect(pane.selected()).toEqual(["false", "false", "true"]);
  });

  it("closes the tab of the second close button and no other", async () => {
    const pane = await mount(kind, [{ id: "a", label: "Docs" }, { id: "c", label: "Docs" }], "a");
    expect(pane.closeNames()[1]).toBe("Close Docs (tab 2)");
    pane.closers()[1]!.focus();
    await pane.fire(pane.closers()[1]!, "click");
    expect(pane.close.mock.calls).toEqual([["c"]]);
    expect(pane.select).not.toHaveBeenCalled();
    expect(pane.names()).toEqual(["Docs"]);
    expect(pane.closeNames()).toEqual(["Close Docs"]);
  });

  it("keeps selection, arrow keys and Delete on the right tab", async () => {
    const pane = await mount(kind, three(), "a");
    // The mini DOM has no :not(); no tab here is disabled.
    const list = pane.document.querySelector('[role="tablist"]')!;
    const find = list.querySelectorAll.bind(list);
    list.querySelectorAll = (selector: string) => find(selector.replace(":not(:disabled)", ""));
    // Nor does it have click(); the arrow keys click the tab they move to.
    for (const node of pane.titles()) Object.assign(node, { click: () => { node.dispatchEvent(new MiniEvent("click")); } });
    pane.titles()[0]!.focus();
    await pane.fire(pane.titles()[0]!, "keydown", "ArrowLeft");
    expect(pane.document.activeElement).toBe(pane.titles()[2]);
    expect(pane.select.mock.calls).toEqual([["c"]]);
    expect(pane.selected()).toEqual(["false", "false", "true"]);
    expect(pane.titles().map(node => node.getAttribute("tabindex"))).toEqual(["-1", "-1", "0"]);
    await pane.fire(pane.titles()[2]!, "keydown", "Delete");
    expect(pane.close.mock.calls).toEqual([["c"]]);
  });

  it("treats labels that differ only in white space as the same", async () => {
    const pane = await mount(kind, [{ id: "a", label: "npm test" }, { id: "b", label: "npm  test " }], "a");
    expect(pane.names()).toEqual(["npm test (tab 1)", "npm  test  (tab 2)"]);
  });

  it("does not repeat a name that another tab already shows as its label", async () => {
    const labels = ["Docs", "Docs", "Docs (tab 1)", "Docs (tab 1) (tab 1)"];
    const pane = await mount(kind, labels.map((label, index) => ({ id: String(index), label })), "0");
    const names = ["Docs (tab 1) (tab 1) (tab 1)", "Docs (tab 2)", "Docs (tab 1)", "Docs (tab 1) (tab 1)"];
    expect(pane.names()).toEqual(names);
    expect(pane.closeNames()).toEqual(names.map(name => `Close ${name}`));
  });

  it("does not collapse non-breaking spaces", async () => {
    const pane = await mount(kind, [{ id: "a", label: "npm test" }, { id: "b", label: "npm\u00a0\u00a0test" }], "a");
    expect(pane.names()).toEqual(["npm test", "npm\u00a0\u00a0test"]);
    await pane.rename("b", "npm\u00a0test");
    expect(pane.names()).toEqual(["npm test (tab 1)", "npm\u00a0test (tab 2)"]);
  });
});
