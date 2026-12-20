import { describe, expect, it } from "vitest";

import { buildSidebarModel, groupRecentSessions } from "../src/renderer/src/sidebarModel.js";

// Includes the US spring clock change when run in America/New_York.
const now = new Date(2026, 2, 9, 13);
const midnight = (daysAgo: number) =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo).getTime();
const chat = (sessionId: string, time: number) => ({
  sessionId,
  createdAt: new Date(time).toISOString(),
});

describe("Recents day headings", () => {
  it("uses local midnight inclusive at each boundary", () => {
    const rows = [0, 1, 7, 30].flatMap((day) => [
      chat(String(day), midnight(day)),
      chat(`before ${day}`, midnight(day) - 1),
    ]);
    expect(groupRecentSessions(rows, {}, now).map(({ label, sessions }) =>
      [label, sessions.map(row => row.sessionId)],
    )).toEqual([
      ["Today", ["0"]],
      ["Yesterday", ["before 0", "1"]],
      ["Previous 7 days", ["before 1", "7"]],
      ["Previous 30 days", ["before 7", "30"]],
      ["Older", ["before 30"]],
    ]);
  });

  it("uses Recents activity, omits empty groups and leaves the model intact", () => {
    const sessions = [chat("new", midnight(3)), chat("reopened", midnight(70))];
    const sessionMeta = {
      new: { lastOpenedAt: "invalid" },
      reopened: { lastOpenedAt: String(midnight(0)) },
    };
    const model = buildSidebarModel({ sessions, sessionMeta, knownWorkspaces: [] });
    expect(groupRecentSessions(model.recents, sessionMeta, now)).toEqual([
      { label: "Today", sessions: [sessions[1]] },
      { label: "Previous 7 days", sessions: [sessions[0]] },
    ]);
    expect(model.recents).toEqual([sessions[1], sessions[0]]);
    expect(groupRecentSessions([], {}, now)).toEqual([]);
  });

  it("keeps the first eight chats in manual order and hides later headings until expanded", () => {
    const rows = Array.from({ length: 8 }, (_, i) => chat(String(i), midnight(i % 2)));
    const all = [...rows, chat("last", midnight(31))];
    const groups = groupRecentSessions(all.slice(0, 8), {}, now);
    expect(groups.flatMap(group => group.sessions)).toEqual(rows);
    expect(groups.map(group => group.label)).not.toContain("Older");
    expect(groupRecentSessions(all, {}, now).at(-1)?.label).toBe("Older");
  });
});
