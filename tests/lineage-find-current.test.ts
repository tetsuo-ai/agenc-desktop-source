/**
 * The lineage panel's "Find current": it focuses the row marked aria-current
 * and scrolls the list to it, without opening anything.
 */

import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LineageNode, LineageRow } from "../src/renderer/src/lineage.js";
import type { ChatTurn } from "../src/renderer/src/turnModel.js";
import { buttonNamed, installMiniDom, MiniElement, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";

const row = (id: string, depth: number, kind: LineageNode["kind"] = "chat"): LineageRow => ({
  depth,
  node: {
    id, kind, parentId: null, rootId: "chat:root", title: id, agent: { kind: "claude" }, state: "idle",
    usage: { mark: "missing" }, open: { kind: "chat", sessionId: id },
  },
});

const rows = [row("chat:root", 0), row("child-1", 1, "child"), row("child-2", 2, "child"), row("chat:fork", 1, "fork")];

let dom: MiniDom;
let root: Root;
const onOpen = vi.fn();

beforeEach(async () => {
  dom = installMiniDom();
  onOpen.mockClear();
  const { createRoot } = await import("react-dom/client");
  const host = dom.document.body.appendChild(dom.document.createElement("div"));
  root = createRoot(host as unknown as Element);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const render = (element: ReactElement): Promise<void> => act(async () => root.render(element));

async function panel(focusId: string, openChildId: string | null = null): Promise<void> {
  const { LineagePanel } = await import("../src/renderer/src/components/LineagePanel.js");
  await render(createElement(LineagePanel, { rows, focusId, openChildId, onOpen, onClose: () => {} }));
}

const find = (): MiniElement => buttonNamed(dom, "Find current")!;
const rowNamed = (title: string): MiniElement => dom.document.querySelector(`button.lineage-row[title="${title}"]`)!;
const list = (): MiniElement => dom.document.querySelector("ul.lineage-list")!;
const press = (): Promise<void> => act(async () => { find().dispatchEvent(new MiniEvent("click")); });

const rect = (top: number, bottom: number) => () => ({ x: 0, y: top, top, bottom, left: 0, right: 0, width: 0, height: bottom - top });

/** A list showing 100 to 300 on screen, and the row at the given place. */
function place(title: string, top: number, bottom: number): void {
  list().getBoundingClientRect = rect(100, 300);
  rowNamed(title).getBoundingClientRect = rect(top, bottom);
}

describe("Find current in the lineage panel", () => {
  it("is a native button and leaves focus alone until it is used", async () => {
    await panel("root");
    expect(find().getAttribute("type")).toBe("button");
    expect(find().getAttribute("aria-disabled")).toBeNull();
    expect(dom.document.activeElement).toBe(dom.document.body);
    await panel("fork");
    expect(dom.document.activeElement).toBe(dom.document.body);
  });

  it("focuses the current chat's row without opening it", async () => {
    await panel("root");
    const focus = vi.spyOn(rowNamed("chat:root"), "focus");
    await press();
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(dom.document.activeElement).toBe(rowNamed("chat:root"));
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("goes to an open nested sub-agent instead of its chat", async () => {
    await panel("root", "child-2");
    await press();
    expect(dom.document.activeElement).toBe(rowNamed("child-2"));
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("follows the current row when it changes", async () => {
    await panel("root");
    await press();
    expect(dom.document.activeElement).toBe(rowNamed("chat:root"));
    await panel("fork");
    expect(dom.document.activeElement).toBe(rowNamed("chat:root"));
    await press();
    expect(dom.document.activeElement).toBe(rowNamed("chat:fork"));
    await panel("fork", "child-1");
    await press();
    expect(dom.document.activeElement).toBe(rowNamed("child-1"));
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("scrolls the list, and only the list, far enough to show the row", async () => {
    await panel("root", "child-2");
    const body = dom.document.body;
    const scrolled = vi.spyOn(rowNamed("child-2"), "scrollIntoView");

    list().scrollTop = 0;
    place("child-2", 340, 374);
    await press();
    expect(list().scrollTop).toBe(74);

    list().scrollTop = 200;
    place("child-2", 60, 94);
    await press();
    expect(list().scrollTop).toBe(160);

    list().scrollTop = 50;
    place("child-2", 150, 184);
    await press();
    expect(list().scrollTop).toBe(50);

    expect(scrolled).not.toHaveBeenCalled();
    expect(body.scrollTop).toBe(0);
  });

  it("scrolls sideways to a nested title and clears the scrollbars", async () => {
    await panel("root", "child-2");
    const box = list();
    const title = rowNamed("child-2").querySelector("span.lineage-title")!;
    const across = (left: number, right: number) => () => ({ x: left, y: 0, top: 0, bottom: 0, left, right, width: right - left, height: 0 });
    // The list shows 0 to 300 across and 100 to 300 down, less a 15px scrollbar on two sides.
    box.getBoundingClientRect = () => ({ x: 0, y: 100, top: 100, bottom: 300, left: 0, right: 300, width: 300, height: 200 });
    Object.assign(box, { offsetWidth: 300, clientWidth: 285, offsetHeight: 200, clientHeight: 185 });
    const to = async (rowTop: number, left: number, right: number): Promise<number[]> => {
      Object.assign(box, { scrollLeft: 200, scrollTop: 0 });
      rowNamed("child-2").getBoundingClientRect = rect(rowTop, rowTop + 34);
      title.getBoundingClientRect = across(left, right);
      await press();
      return [box.scrollLeft, box.scrollTop];
    };

    expect(await to(266, 368, 468)).toEqual([383, 15]);
    expect(await to(150, -180, -80)).toEqual([20, 0]);
    expect(await to(150, 100, 200)).toEqual([200, 0]);
    // A title wider than the list shows from its start.
    expect(await to(150, 40, 400)).toEqual([240, 0]);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("ignores an auto-repeated Enter on a row, but not a new press", async () => {
    await panel("root");
    await press();
    const enter = async (repeat: boolean): Promise<boolean> => {
      const event = Object.assign(new MiniEvent("keydown", { key: "Enter" }), { repeat });
      await act(async () => { rowNamed("chat:root").dispatchEvent(event); });
      return event.defaultPrevented;
    };
    expect(await enter(true)).toBe(true);
    expect(await enter(false)).toBe(false);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it.each([
    ["chat", "gone", null],
    ["sub-agent", "root", "gone"],
  ])("does nothing when the current %s has no row", async (_name, focusId, childId) => {
    await panel(focusId, childId);
    expect(find().getAttribute("aria-disabled")).toBe("true");
    expect(find().getAttribute("title")).toBe("The current item is not in this list");
    find().focus();
    list().scrollTop = 25;
    await press();
    expect(dom.document.activeElement).toBe(find());
    expect(list().scrollTop).toBe(25);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("uses the sub-agent that is open beside the docked chat", async () => {
    const { LineageDock } = await import("../src/renderer/src/components/LineagePanel.js");
    const { openChild, publishChatTurns, resetOpenChildForTest } = await import("../src/renderer/src/childView.js");
    const child = (id: string, parts: unknown[]) => ({
      type: "child", id, task: id, agent: { kind: "claude" }, state: "done", usage: { mark: "missing" }, turn: { parts },
    });
    const turns = [{ id: "turn-1", usage: { mark: "missing" }, parts: [child("outer", [child("inner", [])])] }] as unknown as readonly ChatTurn[];
    const source = { focus: "docked", chats: [{ sessionId: "docked", title: "Docked chat", agentKind: "claude", running: false }], edges: {} };
    publishChatTurns("docked", turns);
    openChild("docked", "inner");
    try {
      await render(createElement(LineageDock, { source, onOpen, onClose: () => {} }));
      await press();
      expect(dom.document.activeElement).toBe(rowNamed("inner"));
      await act(async () => openChild("another-chat", "inner"));
      await press();
      expect(dom.document.activeElement).toBe(rowNamed("Docked chat"));
      expect(onOpen).not.toHaveBeenCalled();
    } finally {
      await act(async () => resetOpenChildForTest());
    }
  });
});
