import { act, createElement, useCallback, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { useArchiveUndo } from "../src/renderer/src/components/ArchiveUndo.js";
import { loadSessionMeta, sessionRowIsVisible, updateSessionMeta, type SessionMeta, type SessionMetaMap } from "../src/renderer/src/sessionMeta.js";
import { buildSidebarModel } from "../src/renderer/src/sidebarModel.js";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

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
    setItem: (key: string, value: string) => stored.set(key, value),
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
  return {
    initial, undo, setCollapsed,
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
