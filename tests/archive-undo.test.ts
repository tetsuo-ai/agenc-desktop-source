import { act, createElement, useCallback, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { useArchiveUndo } from "../src/renderer/src/components/ArchiveUndo.js";
import { loadSessionMeta, sessionRowIsVisible, updateSessionMeta, type SessionMeta, type SessionMetaMap } from "../src/renderer/src/sessionMeta.js";
import { buildSidebarModel } from "../src/renderer/src/sidebarModel.js";
import { buttonNamed, installMiniDom, MiniEvent, MiniNode } from "./helpers/mini-dom.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const advance = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });

async function mount() {
  const dom = installMiniDom();
  const stored = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => { stored.set(key, value); }),
  };
  Object.assign(dom.window, { localStorage });
  const { createRoot } = await import("react-dom/client");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  const initial = {
    a: { pinned: true, title: "Release", group: "Planning", sourceProjectCwd: "/project", order: 2 },
    b: { pinned: true, title: "Earlier", order: 1 },
    c: { title: "Other", group: "Planning", order: 1 },
    d: { title: "Draft", group: "Planning", order: 2 },
  };
  let fromMenu: (id: string, patch: SessionMeta) => void;
  let direct: typeof fromMenu;
  function Harness({ collapsed }: { collapsed: boolean }) {
    const [meta, setMeta] = useState<SessionMetaMap>(initial);
    direct = useCallback((id, patch) => setMeta(previous => updateSessionMeta(previous, id, patch)), []);
    const { changeFromMenu, notice } = useArchiveUndo(meta, direct);
    fromMenu = changeFromMenu;
    return collapsed ? notice : createElement("footer", null, notice);
  }
  const setCollapsed = (collapsed: boolean) => act(async () => root.render(createElement(Harness, { collapsed })));
  await setCollapsed(false);
  const undo = () => buttonNamed(dom, "Undo");
  const dismiss = () => buttonNamed(dom, "Dismiss");
  return {
    initial, undo, dismiss, setCollapsed,
    writes: localStorage.setItem,
    pressDismiss: () => act(async () => { dismiss()!.dispatchEvent(new MiniEvent("click")); }),
    region: dom.document.querySelector('[role="status"]')!,
    menu: (id: string, archived = true) => act(async () => fromMenu(id, { archived })),
    update: (id: string, patch: SessionMeta) => act(async () => direct(id, patch)),
    event: (type: string) => act(async () => { undo()!.dispatchEvent(new MiniEvent(type)); }),
    close: () => act(async () => root.unmount()),
  };
}

it("announces the archive and restores the row without overwriting other metadata", async () => {
  const h = await mount();
  const rows = (sessionMeta: SessionMetaMap) => buildSidebarModel({
    sessions: Object.keys(h.initial).filter(id =>
      sessionRowIsVisible(sessionMeta[id], { showAllSessions: true, isMine: true }),
    ).map(sessionId => ({ sessionId })),
    sessionMeta, knownWorkspaces: ["/project"],
  });
  try {
    expect(h.region.textContent).toBe("");
    for (const id of ["a", "d"] as const) {
      await h.menu(id);
      expect(h.region.textContent).toContain("Chat archived");
      expect(rows(loadSessionMeta())).not.toEqual(rows(h.initial));
      await h.update(id, { model: "new-model" });
      await h.event("click");
      expect(h.undo()).toBeUndefined();
      expect(loadSessionMeta()[id]).toEqual({ ...h.initial[id], archived: false, model: "new-model" });
      expect(rows(loadSessionMeta())).toEqual(rows(h.initial));
    }
  } finally { await h.close(); }
});

it("takes a keyboard archive to Undo, holds the countdown there and returns to the row", async () => {
  const dom = installMiniDom();
  Object.assign(dom.window, { localStorage: { getItem: () => null, setItem() {} } });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("Node", MiniNode);
  const { createRoot } = await import("react-dom/client");
  const { SessionMenu } = await import("../src/renderer/src/components/SessionMenu.js");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  function Sidebar() {
    const [meta, setMeta] = useState<SessionMetaMap>({});
    const [open, setOpen] = useState(true);
    const { changeFromMenu, notice } = useArchiveUndo(meta, useCallback((id: string, patch: SessionMeta) => setMeta(previous => updateSessionMeta(previous, id, patch)), []));
    return createElement("aside", null, !meta.a?.archived && createElement("div", { "data-session-id": "a" }, createElement("button", { className: "session-item-main" }, "Notes")),
      open && createElement(SessionMenu, { session: { sessionId: "a" }, running: false, meta: meta.a, anchor: { top: 0, left: 0 },
        trigger: dom.document.body as unknown as HTMLElement, onMetaChange: changeFromMenu, onForkSession() {}, onTerminateSession() {}, onClose: () => setOpen(false) }),
      notice);
  }
  const press = (label: string) => act(async () => { buttonNamed(dom, label)!.dispatchEvent(new MiniEvent("click")); });
  try {
    await act(async () => root.render(createElement(Sidebar)));
    await press("Archive");
    await advance(20);
    expect(dom.document.activeElement).toBe(buttonNamed(dom, "Undo"));
    await act(async () => { buttonNamed(dom, "Undo")!.dispatchEvent(new MiniEvent("focusin")); });
    await advance(20_000);
    await press("Undo");
    await advance(20);
    expect(buttonNamed(dom, "Undo")).toBeUndefined();
    expect(dom.document.activeElement).toBe(buttonNamed(dom, "Notes"));
  } finally { await act(async () => root.unmount()); }
});

it("runs the six-second countdown only while neither hovered nor focused", async () => {
  const h = await mount();
  try {
    await h.menu("a");
    await advance(2000);
    await h.event("pointerover");
    await advance(7000);
    await h.event("focusin");
    await h.event("pointerout");
    await advance(7000);
    await h.event("focusout");
    await advance(3999);
    expect(h.undo()).toBeDefined();
    await advance(1);
    expect(h.undo()).toBeUndefined();
    expect(loadSessionMeta().a?.archived).toBe(true);
  } finally { await h.close(); }
});

it("keeps the remaining time when the notice moves out of and back into the sidebar", async () => {
  const h = await mount();
  try {
    await h.menu("a");
    await advance(2000);
    await h.setCollapsed(true);
    await advance(1000);
    await h.event("focusin");
    await advance(7000);
    await h.setCollapsed(false);
    await advance(2999);
    expect(h.undo()).toBeDefined();
    await advance(1);
    expect(h.undo()).toBeUndefined();
  } finally { await h.close(); }
});

it("replaces the previous undo, dismisses on manual unarchive and skips internal transfers", async () => {
  const h = await mount();
  try {
    await h.update("c", { archived: true });
    expect(h.undo()).toBeUndefined();
    await h.menu("a");
    await advance(5900);
    await h.menu("b");
    await advance(100);
    await h.event("click");
    expect(loadSessionMeta().a?.archived).toBe(true);
    expect(loadSessionMeta().b?.archived).toBe(false);
    await h.menu("d");
    await h.menu("d", false);
    expect(h.undo()).toBeUndefined();
    await h.menu("d");
    await h.update("d", { deleted: true });
    expect(h.undo()).toBeUndefined();
  } finally { await h.close(); }
});

it("dismisses the notice without undoing or writing metadata, and cancels its timer", async () => {
  const h = await mount();
  try {
    await h.menu("a");
    await advance(2000);
    expect(h.dismiss()!.getAttribute("type")).toBe("button");
    expect(h.dismiss()!.getAttribute("aria-label")).toBe("Dismiss archive notice");
    const written = h.writes.mock.calls.length;
    await h.pressDismiss();
    expect(h.region.textContent).toBe("");
    await advance(20);
    expect(vi.getTimerCount()).toBe(0);
    expect(h.writes).toHaveBeenCalledTimes(written);
    expect(loadSessionMeta().a).toEqual({ ...h.initial.a, archived: true });
  } finally { await h.close(); }
});

it("gives a later archive its own six seconds, also for the same chat, and keeps its Undo", async () => {
  const h = await mount();
  try {
    for (const id of ["a", "b"] as const) {
      await h.menu("a");
      await advance(2000);
      await h.pressDismiss();
      if (id === "a") await h.update("a", { archived: false });
      await h.menu(id);
      await advance(5999);
      expect(h.undo()).toBeDefined();
      await advance(1);
      expect(h.undo()).toBeUndefined();
    }
    await h.menu("d");
    await h.pressDismiss();
    await h.menu("c");
    await h.event("click");
    expect(loadSessionMeta().c?.archived).toBe(false);
    expect(loadSessionMeta().d?.archived).toBe(true);
  } finally { await h.close(); }
});

it("does not carry a hover or focus pause from a dismissed notice to the next one", async () => {
  const h = await mount();
  try {
    for (const [type, id] of [["pointerover", "a"], ["focusin", "b"]] as const) {
      await h.menu(id);
      await h.event(type);
      await h.pressDismiss();
      await h.update(id, { archived: false });
      await h.menu(id);
      await advance(6000);
      expect(h.undo()).toBeUndefined();
    }
  } finally { await h.close(); }
});

it("holds the countdown while Dismiss has the focus or the pointer", async () => {
  const h = await mount();
  try {
    await h.menu("a");
    for (const type of ["focusin", "pointerover"]) {
      await act(async () => { h.dismiss()!.dispatchEvent(new MiniEvent(type)); });
    }
    await advance(20_000);
    expect(h.dismiss()).toBeDefined();
  } finally { await h.close(); }
});

it.each([
  ["Activity, which replaces the Archived list", { inert: false, archived: false }, "Activity"],
  ["the Show the sidebar button when the sidebar is hidden", { inert: true, archived: true }, "Show"],
])("moves focus from Dismiss to %s", async (_name, layout, expected) => {
  const dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  let fromMenu: (id: string, patch: SessionMeta) => void;
  function Harness() {
    const [meta, setMeta] = useState<SessionMetaMap>({});
    const { changeFromMenu, notice } = useArchiveUndo(meta, useCallback((id: string, patch: SessionMeta) => setMeta(previous => ({ ...previous, [id]: patch })), []));
    fromMenu = changeFromMenu;
    return createElement("div", null,
      createElement("aside", { inert: layout.inert },
        createElement("button", { className: "activity-button" }, "Activity"),
        layout.archived && createElement("button", { className: "archived-toggle" }, "Archived")),
      createElement("button", { className: "sidebar-reveal" }, "Show"),
      notice);
  }
  try {
    await act(async () => root.render(createElement(Harness)));
    await act(async () => fromMenu("a", { archived: true }));
    const button = buttonNamed(dom, "Dismiss")!;
    button.focus();
    await act(async () => { button.dispatchEvent(new MiniEvent("click")); });
    await advance(20);
    expect(dom.document.activeElement).toBe(buttonNamed(dom, expected));
  } finally { await act(async () => root.unmount()); }
});

it.each([
  [false, "key", 0], [false, "mouse", 1], [true, "key", 0], [true, "mouse", 1],
] as const)("keeps focus in the real sidebar after Dismiss, timeline %s, by %s", async (timeline, _by, detail) => {
  const dom = installMiniDom();
  Object.assign(dom.window, {
    agenc: { platform: "darwin", timeline },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  });
  // The mini page has no dataset; the sidebar reads each row's chat from it.
  const create = dom.document.createElement.bind(dom.document);
  dom.document.createElement = tag => {
    const element = create(tag);
    return Object.defineProperty(element, "dataset", { get: () => ({ sessionId: element.getAttribute("data-session-id") ?? undefined }) });
  };
  const { createRoot } = await import("react-dom/client");
  const { Sidebar } = await import("../src/renderer/src/components/Sidebar.js");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  const session = { sessionId: "a", createdAt: "2026-03-09T09:00:00.000Z" };
  const noop = () => {};
  let fromMenu: (id: string, patch: SessionMeta) => void;
  function Harness() {
    const [meta, setMeta] = useState<SessionMetaMap>({});
    const { changeFromMenu, notice } = useArchiveUndo(meta, useCallback((id: string, patch: SessionMeta) => setMeta(previous => ({ ...previous, [id]: patch })), []));
    fromMenu = changeFromMenu;
    const archived = meta.a?.archived === true;
    return createElement(Sidebar, {
      status: "connected", activeSessionId: null, avatarImage: "data:image/svg+xml,%3Csvg%2F%3E", sessionMeta: meta, runningSessions: {},
      attentionSessions: {}, knownWorkspaces: [], onProjectFocused: noop, onSelectSession: noop,
      sessions: archived ? [] : [session], archivedSessions: archived ? [session] : [], archiveNotice: notice,
    } as never);
  }
  try {
    await act(async () => root.render(createElement(Harness)));
    await act(async () => fromMenu("a", { archived: true }));
    const button = buttonNamed(dom, "Dismiss")!;
    button.focus();
    const toggle = dom.document.querySelector(".archived-toggle")!;
    const focus = vi.spyOn(toggle, "focus");
    await act(async () => { button.dispatchEvent(Object.assign(new MiniEvent("click"), { detail })); });
    await advance(20);
    expect(buttonNamed(dom, "Dismiss")).toBeUndefined();
    expect(dom.document.activeElement).toBe(toggle);
    // A mouse click must not scroll a long list to its Archived section; a key press shows where focus went.
    expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: detail > 0 });
  } finally { await act(async () => root.unmount()); }
});
