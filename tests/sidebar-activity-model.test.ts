import { describe, expect, it } from "vitest";

import type { SessionInfo } from "../src/shared/types.js";
import { buildSidebarActivityGroups } from "../src/renderer/src/sidebarActivity.js";

function localIso(
  year: number,
  month: number,
  day: number,
  hour = 12,
): string {
  return new Date(year, month - 1, day, hour).toISOString();
}

function session(
  sessionId: string,
  activity?: string,
): SessionInfo {
  return {
    sessionId,
    ...(activity === undefined ? {} : { lastActiveAt: activity }),
  };
}

function groupIds(
  groups: ReturnType<typeof buildSidebarActivityGroups>,
): readonly (readonly string[])[] {
  return groups.map(({ entries }) =>
    entries.map(({ session: entry }) => entry.sessionId),
  );
}

describe("sidebar activity timeline", () => {
  it("shows Priority first, then local Today, Yesterday and older date groups", () => {
    const now = new Date(2026, 7, 27, 16).getTime();
    const sessions = Object.freeze([
      session("older", localIso(2026, 8, 12)),
      session("today-new", localIso(2026, 8, 27, 15)),
      session("input", localIso(2026, 8, 20)),
      session("previous-year", localIso(2025, 12, 31)),
      session("yesterday", localIso(2026, 8, 26)),
      session("running", localIso(2026, 8, 27, 14)),
      session("today-old", localIso(2026, 8, 27, 9)),
      session("tuesday", localIso(2026, 8, 25)),
      session("done", localIso(2026, 8, 27, 13)),
      session("unknown"),
    ] satisfies readonly SessionInfo[]);
    const sourceOrder = sessions.map(({ sessionId }) => sessionId);

    const groups = buildSidebarActivityGroups({
      sessions,
      runningSessions: { running: true },
      attentionSessions: { input: "input", done: "done" },
      now,
    });

    expect(groups.map(({ label }) => label)).toEqual([
      "Priority",
      "Today",
      "Yesterday",
      "Tuesday",
      "August 12",
      "December 31, 2025",
      "Earlier",
    ]);
    expect(groupIds(groups)).toEqual([
      ["input", "running", "done"],
      ["today-new", "today-old"],
      ["yesterday"],
      ["tuesday"],
      ["older"],
      ["previous-year"],
      ["unknown"],
    ]);
    expect(groups.flatMap(({ entries }) => entries).map(({ session: entry }) => entry.sessionId))
      .toHaveLength(sessions.length);
    expect(sessions.map(({ sessionId }) => sessionId)).toEqual(sourceOrder);
  });

  it("uses real session activity before creation time", () => {
    const now = new Date(2026, 7, 27, 16).getTime();
    const groups = buildSidebarActivityGroups({
      sessions: [
        {
          sessionId: "daemon-wins",
          lastActiveAt: localIso(2026, 8, 25),
          createdAt: localIso(2026, 8, 27),
        },
        {
          sessionId: "created-fallback",
          createdAt: localIso(2026, 8, 26),
        },
      ],
      runningSessions: {},
      attentionSessions: {},
      now,
    });

    expect(groups.map(({ label }) => label)).toEqual([
      "Yesterday",
      "Tuesday",
    ]);
    expect(groupIds(groups)).toEqual([
      ["created-fallback"],
      ["daemon-wins"],
    ]);
  });

  it("breaks equal timestamps by identity without duplicating priority work", () => {
    const sameTime = localIso(2026, 8, 27);
    const groups = buildSidebarActivityGroups({
      sessions: [
        session("zeta", sameTime),
        session("beta", sameTime),
        session("alpha", sameTime),
      ],
      runningSessions: { beta: true },
      attentionSessions: {},
      now: new Date(2026, 7, 27, 16).getTime(),
    });

    expect(groupIds(groups)).toEqual([["beta"], ["alpha", "zeta"]]);
    expect(groups.flatMap(({ entries }) => entries)).toHaveLength(3);
  });

  it("uses calendar boundaries instead of elapsed 24-hour windows", () => {
    const groups = buildSidebarActivityGroups({
      sessions: [
        session("today", localIso(2026, 8, 27, 0)),
        session("yesterday", new Date(2026, 7, 26, 23, 59).toISOString()),
      ],
      runningSessions: {},
      attentionSessions: {},
      now: new Date(2026, 7, 27, 0, 5).getTime(),
    });

    expect(groups.map(({ label }) => label)).toEqual(["Today", "Yesterday"]);
  });

  it("returns no empty sections when no sessions are visible", () => {
    expect(
      buildSidebarActivityGroups({
        sessions: [],
        runningSessions: {},
        attentionSessions: {},
      }),
    ).toEqual([]);
  });
});
