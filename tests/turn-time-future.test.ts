import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { WireChatTurn } from "../src/shared/chatTurn.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { TURN_TIME_PAUSE, TurnTime, turnTimeLabel, turnTimes } from "../src/renderer/src/components/timeline/TurnTime.js";
import { timelineStepTitle } from "../src/renderer/src/components/TimelineWork.js";
import { outsideTurnView } from "../src/renderer/src/outsideTurns.js";
import type { ChatTurn } from "../src/renderer/src/turnModel.js";

// Dates are built in local time and the words come from the machine's own locale,
// so the expectations hold in any time zone and any language.
const on = (year: number, month: number, day: number, hour = 12, minute = 0): number =>
  new Date(year, month - 1, day, hour, minute).getTime();
const time = (at: number): string => new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(at);
const dated = (at: number): string => `${new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(at)}, ${time(at)}`;
const datedWithYear = (at: number): string =>
  `${new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" }).format(at)}, ${time(at)}`;

afterEach(() => { vi.useRealTimers(); });

describe("the time over a message dated after today", () => {
  const now = on(2026, 11, 18, 12, 30);

  it("gives tomorrow and later days their date and time, never Today", () => {
    for (const at of [on(2026, 11, 19, 0, 0), on(2026, 11, 19, 12, 30), on(2026, 11, 25, 9, 5), on(2026, 12, 31, 23, 59)]) {
      expect(turnTimeLabel(at, now)).toBe(dated(at));
      expect(turnTimeLabel(at, now)).not.toContain("Today");
    }
    // Two minutes ahead of the clock, but already the next day.
    const justAfterMidnight = on(2026, 11, 19, 0, 1);
    expect(turnTimeLabel(justAfterMidnight, on(2026, 11, 18, 23, 59))).toBe(dated(justAfterMidnight));
  });

  it("includes the year of a day in a future year, also when that day is tomorrow", () => {
    const nextYear = on(2027, 3, 2, 8, 15);
    expect(turnTimeLabel(nextYear, now)).toBe(datedWithYear(nextYear));
    const newYear = on(2027, 1, 1, 0, 5);
    expect(turnTimeLabel(newYear, on(2026, 12, 31, 23, 50))).toBe(datedWithYear(newYear));
  });

  it("still says Today for a time later on the same day (clock skew)", () => {
    for (const at of [now + 1, on(2026, 11, 18, 12, 35), on(2026, 11, 18, 23, 59)]) {
      expect(turnTimeLabel(at, now)).toBe(`Today ${time(at)}`);
    }
  });

  it("still says Yesterday, across a year boundary too", () => {
    const yesterday = on(2026, 11, 17, 23, 59);
    expect(turnTimeLabel(yesterday, on(2026, 11, 18, 0, 0))).toBe(`Yesterday ${time(yesterday)}`);
    const lastYear = on(2026, 12, 31, 21, 0);
    expect(turnTimeLabel(lastYear, on(2027, 1, 1, 9, 0))).toBe(`Yesterday ${time(lastYear)}`);
  });

  it("draws the date in the time element and keeps the ISO dateTime", () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 10, 18, 12, 0));
    const at = Date.UTC(2026, 10, 19, 12, 0);
    const html = renderToStaticMarkup(createElement(TurnTime, { at }));
    expect(html).toBe(renderToStaticMarkup(createElement("time",
      { className: "tl-turn-time", dateTime: "2026-11-19T12:00:00.000Z" }, dated(at))));
  });

  it("leaves which messages get a time line as it was, for future times too", () => {
    const first = on(2026, 11, 19, 9, 0);
    const turn = (id: string, startedAt: number): ChatTurn => ({
      id, source: "core", usage: { mark: "missing" }, parts: [], span: [], running: false, lastItemId: id,
      user: { kind: "user", id: `user-${id}`, text: id }, startedAt, endedAt: startedAt,
    });
    expect([...turnTimes([turn("a", first), turn("b", first + TURN_TIME_PAUSE - 1), turn("c", first + 2 * TURN_TIME_PAUSE)])])
      .toEqual([["user-a", first], ["user-c", first + 2 * TURN_TIME_PAUSE]]);
  });

  it("shows the date over a future-dated message in the transcript", () => {
    vi.useFakeTimers();
    vi.setSystemTime(on(2026, 11, 18, 12, 30));
    const at = on(2026, 11, 19, 9, 5);
    const wire: WireChatTurn[] = [
      { id: "t1", source: "outside", agent: { kind: "claude-code" }, startedAt: at, endedAt: at + 60_000, end: { state: "done" },
        usage: { mark: "missing" }, parts: [
          { id: "user-c1", type: "message", role: "user", text: "Is the fix ready?", final: true },
          { id: "a1", type: "message", role: "agent", text: "Yes.", final: true }] },
    ];
    const view = outsideTurnView(wire, false, timelineStepTitle);
    const html = renderToStaticMarkup(createElement(Transcript,
      { items: view.items, streaming: false, sessionKey: "s1", cwd: "/w", turnStartedAt: 0, timeline: true, timelineTurns: view.turns }));
    const label = renderToStaticMarkup(createElement(TurnTime, { at }));
    expect(label).toContain(`>${dated(at)}</time>`);
    expect(html).toContain(label);
  });
});

// The zone is fixed here so the boundary exists on a UTC machine too. The module is
// loaded again under it, because its formatters keep the zone they were made in.
describe("calendar days across a daylight-saving boundary", () => {
  let label: typeof turnTimeLabel;
  beforeAll(async () => {
    vi.stubEnv("TZ", "America/Los_Angeles");
    vi.resetModules();
    ({ turnTimeLabel: label } = await import("../src/renderer/src/components/timeline/TurnTime.js"));
  });
  afterAll(() => { vi.unstubAllEnvs(); });

  // 8 March and 1 November 2026 are 23 and 25 hours long there.
  it.each([["spring", 3, 7, 8, 9, 23], ["autumn", 10, 31, 32, 33, 25]])(
    "counts calendar days over the %s change", (_name, month, before, change, after, hours) => {
      expect(on(2026, month, after, 0, 0) - on(2026, month, change, 0, 0)).toBe(hours * 3_600_000);
      for (const [today, tomorrow] of [[before, change], [change, after]] as const) {
        const next = on(2026, month, tomorrow, 0, 0);
        expect(label(next, on(2026, month, today, 0, 0))).toBe(dated(next));
        expect(label(next, on(2026, month, today, 23, 59))).toBe(dated(next));
        const previous = on(2026, month, today, 0, 0);
        expect(label(previous, on(2026, month, tomorrow, 23, 59))).toBe(`Yesterday ${time(previous)}`);
      }
      const late = on(2026, month, change, 23, 59);
      expect(label(late, on(2026, month, change, 0, 0))).toBe(`Today ${time(late)}`);
    });
});
