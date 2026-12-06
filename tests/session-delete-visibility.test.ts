/**
 * Delete removes the row.
 *
 * The daemon has no method that deletes a session: `session.terminate` sets
 * its status to "closed", and the desktop bridge deliberately keeps closed
 * rows so a cold-resumable session is not lost from the sidebar. So Delete
 * closed the session and left the row sitting there, which is what the user
 * saw. The `deleted` mark is what separates the two cases.
 */
import { describe, expect, it } from "vitest";

import {
  sessionRowIsVisible,
  updateSessionMeta,
  type SessionMeta,
} from "../src/renderer/src/sessionMeta.js";

const mine = { showAllSessions: false, isMine: true };

describe("session row visibility", () => {
  it("keeps delegated agents out of all-session history, including persisted or opened children", () => {
    const all = { ...mine, showAllSessions: true, isChild: true };
    expect(sessionRowIsVisible(undefined, all)).toBe(false);
    expect(sessionRowIsVisible({ title: "Opened child", lastOpenedAt: "2026-09-12" }, all)).toBe(false);
    expect(sessionRowIsVisible({ title: "Independent conversation" }, { ...all, isChild: false })).toBe(true);
  });

  it("does not promote discovered agents into conversations through model metadata", () => {
    const discovered = { showAllSessions: false, isMine: false };
    const stored = JSON.parse(JSON.stringify({
      child: { model: "deepseek-flash", provider: "deepseek" },
      parent: { model: "deepseek-flash", provider: "deepseek", title: "Research" },
    }));
    expect(sessionRowIsVisible(stored.child, discovered)).toBe(false);
    expect(sessionRowIsVisible(stored.parent, discovered)).toBe(true);
    expect(sessionRowIsVisible(stored.child, mine)).toBe(true);
    expect(sessionRowIsVisible({ model: "deepseek-flash" }, discovered)).toBe(false);
    expect(sessionRowIsVisible({}, discovered)).toBe(false);
    expect(sessionRowIsVisible({ lastOpenedAt: "2026-09-12T12:00:00Z" }, discovered)).toBe(true);
    expect(sessionRowIsVisible(stored.child, { ...discovered, showAllSessions: true })).toBe(true);
  });

  it("hides a session the user deleted", () => {
    expect(sessionRowIsVisible({ deleted: true }, mine)).toBe(false);
  });

  it("keeps showing a session that merely ended", () => {
    // A closed daemon session carries no local mark; only Delete sets one.
    expect(sessionRowIsVisible(undefined, mine)).toBe(true);
  });

  it("keeps a deleted session hidden when every session shows", () => {
    expect(
      sessionRowIsVisible(
        { deleted: true },
        { showAllSessions: true, isMine: false },
      ),
    ).toBe(false);
  });

  it("keeps archived hidden and unrelated sessions out, as before", () => {
    expect(sessionRowIsVisible({ archived: true }, mine)).toBe(false);
    expect(
      sessionRowIsVisible(undefined, {
        showAllSessions: false,
        isMine: false,
      }),
    ).toBe(false);
    expect(
      sessionRowIsVisible(undefined, {
        showAllSessions: true,
        isMine: false,
      }),
    ).toBe(true);
  });

  it("survives a round trip through the persisted meta map", () => {
    const map = updateSessionMeta({}, "s1", { deleted: true });
    const meta: SessionMeta | undefined = map["s1"];
    expect(meta?.deleted).toBe(true);
    expect(sessionRowIsVisible(meta, mine)).toBe(false);
  });
});
