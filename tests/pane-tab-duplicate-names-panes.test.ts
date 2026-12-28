/** Both panes, with the timeline switch off and on: repeated tabs say which one they are when selecting and when closing. */
import { act, createElement, type ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    constructor() {
      const stub: unknown = new Proxy(function () {}, { get: (_, key) => key === "then" ? undefined : stub, apply: () => stub });
      return stub as object;
    }
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));

import { BrowserPane } from "../src/renderer/src/components/BrowserPane.js";
import { TerminalPane } from "../src/renderer/src/components/TerminalPane.js";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => { await unmount?.(); unmount = undefined; vi.unstubAllGlobals(); });

async function mount<P extends object>(kind: "browser" | "terminal", component: ComponentType<P>, props: P, agenc: object) {
  const { document, window } = installMiniDom();
  // The panes look these up; the mini DOM has neither.
  Object.assign(document, { getElementById: () => null });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  const off = () => () => {};
  Object.assign(window, {
    agenc: new Proxy(agenc, { get: (target, key) => Reflect.get(target, key) ?? (String(key).startsWith("on") ? off : async () => ({ ok: true })) }),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
  });
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
  unmount = () => act(async () => root.unmount());
  const draw = (next: P) => act(async () => root.render(createElement(component, next)));
  await draw(props);
  const selectors = () => document.querySelectorAll(`button.${kind}-tab-title`);
  const closers = () => document.querySelectorAll("button.browser-tab-x");
  const click = (node: { dispatchEvent(event: MiniEvent): boolean } | undefined) => act(async () => { node!.dispatchEvent(new MiniEvent("click")); });
  return {
    draw,
    selectTab: (index: number) => click(selectors()[index]),
    closeTab: (index: number) => click(closers()[index]),
    /** Accessible names: aria-label when there is one, else the button's text, else its tooltip. */
    names: () => selectors().map(node => node.getAttribute("aria-label") ?? node.textContent),
    closeNames: () => closers().map(node => node.getAttribute("aria-label") ?? node.getAttribute("title")),
    shown: () => document.querySelectorAll(`.${kind}-tab-title`).map(node => node.textContent),
    active: () => document.querySelectorAll(`.${kind}-tab`).map(node => node.matches(".active")),
  };
}

const pane = { wide: false, onToggleWide: () => {}, onClose: () => {} };

describe.each([["off", false], ["on", true]] as const)("pane tab names with the timeline switch %s", (_, timeline) => {
  // The close button of a unique label keeps the name it had: its tooltip with the switch off, its label with it on.
  const closeUnique = (label: string, off: string) => timeline ? `Close ${label}` : off;

  async function browser(titles: string[]) {
    const browserSelectTab = vi.fn(async () => {});
    const browserCloseTab = vi.fn(async () => {});
    const props = (tabs: string[]) => ({ ...pane, pulse: 0, state: {
      visible: false, activeTabId: "0", url: "https://example.test/0",
      tabs: tabs.map((title, index) => ({ id: String(index), title, url: `https://example.test/${index}`, loading: false })),
    } }) as unknown as Parameters<typeof BrowserPane>[0];
    const view = await mount("browser", BrowserPane, props(titles), { timeline, browserSelectTab, browserCloseTab });
    return { ...view, browserSelectTab, browserCloseTab, retitle: (tabs: string[]) => view.draw(props(tabs)) };
  }

  async function terminal(titles: string[]) {
    type Info = { id: string; title?: string };
    let opened = (_info: Info) => {};
    const info = (title: string, index: number) => ({ id: String(index), windowId: 1, ownerSessionId: "s", cwd: "/project", state: "idle", cursor: 0, title });
    const terminalKill = vi.fn(async () => {});
    const view = await mount("terminal", TerminalPane, { ...pane, cwd: "/project" }, {
      timeline, terminalKill,
      terminalList: async () => titles.map(info),
      onTerminalOpened: (listener: typeof opened) => { opened = listener; return () => {}; },
    });
    // Running a command again in an open terminal is how its tab gets a new title.
    return { ...view, terminalKill, rename: (index: number, title: string) => act(async () => { opened(info(title, index)); }) };
  }

  it("numbers repeated browser tabs on both buttons and leaves a unique one", async () => {
    const view = await browser(["Docs", "Logs", "Docs"]);
    expect(view.names()).toEqual(["Docs (tab 1)", "Logs", "Docs (tab 3)"]);
    expect(view.closeNames()).toEqual(["Close Docs (tab 1)", closeUnique("Logs", "Close tab"), "Close Docs (tab 3)"]);
    expect(view.shown()).toEqual(["Docs", "Logs", "Docs"]);
  });

  it("selects and closes the browser tab that the button names", async () => {
    const view = await browser(["Docs", "Docs"]);
    await view.selectTab(1);
    expect(view.browserSelectTab.mock.calls).toEqual([["1"]]);
    expect(view.browserCloseTab).not.toHaveBeenCalled();
    await view.closeTab(1);
    expect(view.browserCloseTab.mock.calls).toEqual([["1"]]);
    expect(view.browserSelectTab).toHaveBeenCalledTimes(1);
  });

  it("recomputes browser names after a rename and a removal", async () => {
    const view = await browser(["Docs", "Logs", "Docs"]);
    await view.retitle(["Docs", "Logs", "Logs"]);
    expect(view.names()).toEqual(["Docs", "Logs (tab 2)", "Logs (tab 3)"]);
    expect(view.closeNames()).toEqual([closeUnique("Docs", "Close tab"), "Close Logs (tab 2)", "Close Logs (tab 3)"]);
    expect(view.shown()).toEqual(["Docs", "Logs", "Logs"]);
    await view.retitle(["Logs", "Logs"]);
    expect(view.names()).toEqual(["Logs (tab 1)", "Logs (tab 2)"]);
    expect(view.closeNames()).toEqual(["Close Logs (tab 1)", "Close Logs (tab 2)"]);
    await view.retitle(["Logs"]);
    expect(view.names()).toEqual(["Logs"]);
    expect(view.closeNames()).toEqual([closeUnique("Logs", "Close tab")]);
    expect(view.shown()).toEqual(["Logs"]);
  });

  it("does not repeat a browser tab's own label", async () => {
    const view = await browser(["Docs", "Docs", "Docs (tab 1)"]);
    expect(view.names()).toEqual(["Docs (tab 1) (tab 1)", "Docs (tab 2)", "Docs (tab 1)"]);
    expect(view.closeNames()).toEqual(["Close Docs (tab 1) (tab 1)", "Close Docs (tab 2)", closeUnique("Docs (tab 1)", "Close tab")]);
  });

  it("numbers repeated terminals on both buttons and leaves a unique one", async () => {
    const view = await terminal(["npm test", "logs", "npm test"]);
    expect(view.names()).toEqual(["npm test (tab 1)", "logs", "npm test (tab 3)"]);
    expect(view.closeNames()).toEqual(["Close npm test (tab 1)", closeUnique("logs", "Close this terminal"), "Close npm test (tab 3)"]);
    expect(view.shown()).toEqual(["npm test", "logs", "npm test"]);
  });

  it("selects and closes the terminal that the button names", async () => {
    const view = await terminal(["npm test", "npm test"]);
    expect(view.active()).toEqual([true, false]);
    await view.selectTab(1);
    expect(view.active()).toEqual([false, true]);
    expect(view.terminalKill).not.toHaveBeenCalled();
    await view.selectTab(0);
    await view.closeTab(1);
    expect(view.terminalKill.mock.calls).toEqual([["1"]]);
    expect(view.active()).toEqual([true]);
  });

  it("recomputes terminal names after a rename and a removal", async () => {
    const view = await terminal(["npm test", "logs", "npm test"]);
    await view.rename(2, "logs");
    expect(view.names()).toEqual(["npm test", "logs (tab 2)", "logs (tab 3)"]);
    expect(view.closeNames()).toEqual([closeUnique("npm test", "Close this terminal"), "Close logs (tab 2)", "Close logs (tab 3)"]);
    expect(view.shown()).toEqual(["npm test", "logs", "logs"]);
    await view.closeTab(0);
    expect(view.names()).toEqual(["logs (tab 1)", "logs (tab 2)"]);
    expect(view.closeNames()).toEqual(["Close logs (tab 1)", "Close logs (tab 2)"]);
    await view.closeTab(1);
    expect(view.names()).toEqual(["logs"]);
    expect(view.closeNames()).toEqual([closeUnique("logs", "Close this terminal")]);
    expect(view.shown()).toEqual(["logs"]);
  });
});
