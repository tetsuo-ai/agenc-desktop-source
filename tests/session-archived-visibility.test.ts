/**
 * Which sessions belong in the sidebar's Archived list (and the archived
 * tail of search results).
 *
 * Archiving is presentation-only: it should tidy the main list without
 * losing the session. `sessionRowIsVisible` hides an archived row from the
 * main list; `archivedSessionRowIsVisible` is its counterpart, selecting
 * exactly the sessions that belong in the Archived list instead. It shares
 * the same deleted and child rules so neither ever resurfaces there.
 */
import { describe, expect, it } from "vitest";

import {
  archivedSessionRowIsVisible,
  updateSessionMeta,
} from "../src/renderer/src/sessionMeta.js";

describe("archived session row visibility", () => {
  it("selects only archived sessions", () => {
    expect(archivedSessionRowIsVisible({ archived: true })).toBe(true);
    expect(archivedSessionRowIsVisible({ archived: false })).toBe(false);
    expect(archivedSessionRowIsVisible(undefined)).toBe(false);
    expect(archivedSessionRowIsVisible({ title: "Not archived" })).toBe(false);
  });

  it("keeps a deleted session out of the Archived list even though it was archived first", () => {
    expect(
      archivedSessionRowIsVisible({ archived: true, deleted: true }),
    ).toBe(false);
  });

  it("keeps a child (delegated agent) session out of the Archived list, same as the main list", () => {
    expect(
      archivedSessionRowIsVisible({ archived: true }, { isChild: true }),
    ).toBe(false);
    expect(
      archivedSessionRowIsVisible({ archived: true }, { isChild: false }),
    ).toBe(true);
  });

  it("survives a round trip through the persisted meta map", () => {
    const map = updateSessionMeta({}, "s1", { archived: true });
    expect(archivedSessionRowIsVisible(map["s1"])).toBe(true);
    const unarchived = updateSessionMeta(map, "s1", { archived: false });
    expect(archivedSessionRowIsVisible(unarchived["s1"])).toBe(false);
  });
});
