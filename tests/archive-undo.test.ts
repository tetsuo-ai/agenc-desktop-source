/**
 * Archiving hides a chat. Undo has to put that same chat back, so the meta
 * from before the archive (pin, title, folder, order) is copied first and
 * written back whole. The sidebar line uses the same clock: six seconds,
 * unless the pointer or focus is holding it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionInfo } from "../src/shared/types.js";
import {
  ARCHIVE_UNDO_MS,
  archivedSessionRowIsVisible,
  archiveUndoDelay,
  archiveUndoHeld,
  beginArchiveUndo,
  loadSessionMeta,
  restoreArchivedSession,
  sessionRowIsVisible,
  updateSessionMeta,
  type SessionMetaMap,
} from "../src/renderer/src/sessionMeta.js";
import {
  buildSidebarModel,
  sidebarSessionProject,
} from "../src/renderer/src/sidebarModel.js";

const store = new Map<string, string>();
vi.stubGlobal("window", {
  localStorage: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  },
});
beforeEach(() => store.clear());

function session(sessionId: string, createdAt: string): SessionInfo {
  return { sessionId, cwd: "/tmp/scratch", createdAt };
}

const sessions = [
  session("a", "2026-01-01T00:00:00.000Z"),
  session("b", "2026-01-02T00:00:00.000Z"),
  session("c", "2026-01-03T00:00:00.000Z"),
];

const before: SessionMetaMap = {
  a: { title: "A", pinned: true, order: 0, group: "Folder" },
  b: {
    title: "Kept title",
    pinned: true,
    order: 1,
    group: "Folder",
    sourceProjectCwd: "/work/folder",
  },
  c: { title: "C", pinned: true, order: 2, group: "Folder" },
};

function pinnedIds(meta: SessionMetaMap): readonly string[] {
  return buildSidebarModel({ sessions, sessionMeta: meta, knownWorkspaces: [] }).pinned.map(
    (item) => item.sessionId,
  );
}

describe("archive undo", () => {
  it("snapshots the previous meta before archiving and restores pin, title, folder, and place", () => {
    const live = { ...before.b };
    const map: SessionMetaMap = { ...before, b: live };
    const offer = beginArchiveUndo(map, "b", 1_000);
    (live as { title: string }).title = "mutated after the snapshot";

    expect(offer.previous).not.toBe(live);
    expect(offer.previous).toEqual(before.b);
    expect(offer.sessionId).toBe("b");

    const archived = updateSessionMeta(map, "b", { archived: true });
    expect(archived.b?.archived).toBe(true);
    expect(sessionRowIsVisible(archived.b, { showAllSessions: true, isMine: true })).toBe(false);
    expect(archivedSessionRowIsVisible(archived.b)).toBe(true);
    // The copy taken beforehand did not pick up the archive flag.
    expect(offer.previous.archived).toBeUndefined();

    const clobbered = updateSessionMeta(archived, "b", {
      pinned: false,
      title: "Lost",
      group: "Elsewhere",
      order: 99,
      sourceProjectCwd: undefined,
    });
    expect(pinnedIds(clobbered)).toEqual(["a", "c"]);
    expect(sidebarSessionProject(sessions[1]!, clobbered.b)?.name).toBe("Elsewhere");
    // Merging the snapshot would leave the chat archived: that key is not in the copy.
    expect(updateSessionMeta(clobbered, "b", offer.previous).b?.archived).toBe(true);

    const restored = restoreArchivedSession(clobbered, "b", offer.previous);
    expect(restored.b).toEqual(before.b);
    expect(restored.b?.archived).not.toBe(true);
    expect(pinnedIds(restored)).toEqual(["a", "b", "c"]);
    expect(sidebarSessionProject(sessions[1]!, restored.b)).toEqual({
      id: "group:Folder",
      name: "Folder",
      cwd: null,
    });
    expect(sessionRowIsVisible(restored.b, { showAllSessions: false, isMine: true })).toBe(true);
    expect(archivedSessionRowIsVisible(restored.b)).toBe(false);
    expect(loadSessionMeta()).toEqual(restored);
  });

  it("drops a chat that had no meta back to having none", () => {
    const offer = beginArchiveUndo({}, "fresh", 0);
    const archived = updateSessionMeta({}, "fresh", { archived: true });
    expect(restoreArchivedSession(archived, "fresh", offer.previous).fresh).toBeUndefined();
  });

  it("stays up for six seconds, and longer while the pointer or focus is on it", () => {
    const offer = beginArchiveUndo(before, "b", 10_000);
    expect(ARCHIVE_UNDO_MS).toBe(6_000);
    expect(archiveUndoHeld(false, false)).toBe(false);
    expect(archiveUndoHeld(true, false)).toBe(true);
    expect(archiveUndoHeld(false, true)).toBe(true);

    expect(archiveUndoDelay(offer, 10_000, false)).toBe(6_000);
    expect(archiveUndoDelay(offer, 10_000 + ARCHIVE_UNDO_MS - 1, false)).toBe(1);
    expect(archiveUndoDelay(offer, 10_000 + ARCHIVE_UNDO_MS, false)).toBe(0);
    expect(archiveUndoDelay(offer, 10_000 + ARCHIVE_UNDO_MS + 500, false)).toBe(0);

    // Holding does not start a new six seconds. Leaving resumes the same deadline.
    expect(archiveUndoDelay(offer, 12_000, archiveUndoHeld(true, false))).toBeNull();
    expect(archiveUndoDelay(offer, 12_000, archiveUndoHeld(false, true))).toBeNull();
    expect(archiveUndoDelay(offer, 12_000, false)).toBe(4_000);
    expect(archiveUndoDelay(offer, 17_000, archiveUndoHeld(true, true))).toBeNull();
    expect(archiveUndoDelay(offer, 17_000, false)).toBe(0);
  });

  it("replaces the undo line when a second chat is archived", () => {
    const map: SessionMetaMap = {
      a: { title: "First", pinned: true, group: "Folder", order: 0 },
      b: { title: "Second", group: "Notes", order: 3 },
    };
    const first = beginArchiveUndo(map, "a", 2_000);
    const line = beginArchiveUndo(map, "b", 5_000);

    expect(line.sessionId).toBe("b");
    expect(line.previous).toEqual(map.b);
    expect(line.shownAt).toBe(5_000);
    expect(archiveUndoDelay(line, 5_000, false)).toBe(ARCHIVE_UNDO_MS);
    // The replaced line's clock is not the one still showing.
    expect(archiveUndoDelay(first, 5_000, false)).toBe(ARCHIVE_UNDO_MS - 3_000);
    expect(restoreArchivedSession(updateSessionMeta(map, "b", { archived: true, title: "Lost" }), "b", line.previous).b)
      .toEqual(map.b);
  });
});
