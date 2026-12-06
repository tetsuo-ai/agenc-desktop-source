import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { WireChatTurn } from "../src/shared/chatTurn.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { bezierCurve, sendAnchorLayout } from "../src/renderer/src/components/timeline/sendAnchor.js";
import { TURN_TIME_PAUSE, turnTimeLabel, turnTimes } from "../src/renderer/src/components/timeline/TurnTime.js";
import { timelineStepTitle } from "../src/renderer/src/components/TimelineWork.js";
import { outsideTurnView } from "../src/renderer/src/outsideTurns.js";
import type { ChatTurn } from "../src/renderer/src/turnModel.js";

const at = (day: number, hour: number, minute: number): number => new Date(2026, 10, day, hour, minute).getTime();
const time = (when: number): string => new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(when);

describe("the space a sent message gets", () => {
  it("puts the message --look-send-top under the top and makes the content tall enough to stay there", () => {
    // A long chat: the message at 1567 in the content, a 714 px view, 8 px above the content, 30 px below it.
    const layout = sendAnchorLayout({ messageTop: 1567, contentTop: 8, clientHeight: 714, paddingBottom: 30, gap: 24 });
    expect(layout.scrollTop).toBe(1543);
    // The scroller can then reach 1543: 8 + content + 30 - 714 >= 1543.
    expect(layout.minHeight).toBe(1543 + 714 - 8 - 30);
    expect(8 + layout.minHeight + 30 - 714).toBe(layout.scrollTop);
  });

  it("holds the content to the newest message, whatever the answer under it: the answer fills the space, then grows past it", () => {
    const before = sendAnchorLayout({ messageTop: 900, contentTop: 8, clientHeight: 700, paddingBottom: 30, gap: 24 });
    // The answer's growth is under the message: it moves neither the message nor the height asked for.
    const after = sendAnchorLayout({ messageTop: 900, contentTop: 8, clientHeight: 700, paddingBottom: 30, gap: 24 });
    expect(after).toEqual(before);
    // A content taller than the height asked for simply is taller: min-height leaves no blank under it.
    const content = 3000;
    expect(Math.max(content, before.minHeight) - content).toBe(0);
  });

  it("never asks for a negative scroll or height: the first message of a chat stays where it is", () => {
    expect(sendAnchorLayout({ messageTop: 8, contentTop: 8, clientHeight: 714, paddingBottom: 30, gap: 24 }))
      .toEqual({ scrollTop: 0, minHeight: 676 });
    expect(sendAnchorLayout({ messageTop: 0, contentTop: 0, clientHeight: 10, paddingBottom: 30, gap: 24 }))
      .toEqual({ scrollTop: 0, minHeight: 0 });
  });

  it("turns the page on the motion clock's ease-out curve", () => {
    const curve = bezierCurve("cubic-bezier(0.16, 1, 0.3, 1)");
    expect(curve(0)).toBe(0);
    expect(curve(1)).toBe(1);
    // Ease out: most of the way early, settling at the end, never past it.
    expect(curve(0.25)).toBeGreaterThan(0.6);
    let last = 0;
    for (let t = 0.05; t <= 1; t += 0.05) {
      const value = curve(t);
      expect(value).toBeGreaterThanOrEqual(last);
      expect(value).toBeLessThanOrEqual(1);
      last = value;
    }
  });
});

describe("the time over a person's message", () => {
  const now = at(18, 12, 30);

  it("names today, yesterday, a date this year and a date in another year", () => {
    expect(turnTimeLabel(at(18, 12, 17), now)).toBe(`Today ${time(at(18, 12, 17))}`);
    expect(turnTimeLabel(at(17, 9, 5), now)).toBe(`Yesterday ${time(at(17, 9, 5))}`);
    const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(at(16, 21, 31));
    expect(turnTimeLabel(at(16, 21, 31), now)).toBe(`${day}, ${time(at(16, 21, 31))}`);
    const longAgo = new Date(2025, 10, 16, 21, 31).getTime();
    const dayWithYear = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" }).format(longAgo);
    expect(turnTimeLabel(longAgo, now)).toBe(`${dayWithYear}, ${time(longAgo)}`);
    expect(turnTimeLabel(at(18, 12, 17), now)).not.toMatch(/—/);
  });

  const turn = (id: string, startedAt: number | undefined, endedAt: number | undefined, extra: Partial<ChatTurn> = {}): ChatTurn => ({
    id, source: "core", usage: { mark: "missing" }, parts: [], span: [], running: false, lastItemId: id,
    user: { kind: "user", id: `user-${id}`, text: id },
    ...(startedAt !== undefined ? { startedAt } : {}), ...(endedAt !== undefined ? { endedAt } : {}), ...extra,
  });

  it("marks the chat's first message and any message after a pause of 30 minutes or more", () => {
    const turns = [
      turn("a", at(17, 9, 5), at(17, 9, 6)),
      turn("b", at(17, 9, 20), at(17, 9, 21)),           // 14 minutes later: no line
      turn("c", at(18, 12, 17), at(18, 12, 18)),         // the next day: a line
      turn("d", at(18, 12, 18) + TURN_TIME_PAUSE, undefined, { running: true }), // exactly 30 minutes: a line
    ];
    expect([...turnTimes(turns)]).toEqual([
      ["user-a", at(17, 9, 5)],
      ["user-c", at(18, 12, 17)],
      ["user-d", at(18, 12, 18) + TURN_TIME_PAUSE],
    ]);
  });

  it("never guesses: no line without the message's time or the previous turn's end", () => {
    // A reopened chat whose turns carry no times.
    expect(turnTimes([turn("a", undefined, undefined), turn("b", undefined, undefined)]).size).toBe(0);
    // The previous end is unknown: the gap cannot be known either.
    expect([...turnTimes([turn("a", at(17, 9, 5), undefined), turn("b", at(18, 12, 17), at(18, 12, 18))])])
      .toEqual([["user-a", at(17, 9, 5)]]);
    // An earlier segment of the chat sits above: the first message here is not the chat's first.
    expect(turnTimes([turn("a", at(18, 12, 17), at(18, 12, 18))], { continued: true }).size).toBe(0);
  });

  it("dates the message being sent with the moment it was sent, until its turn reports its start", () => {
    const sending = turn("a", undefined, undefined, { running: true });
    expect([...turnTimes([sending], { live: at(18, 12, 29) })]).toEqual([["user-a", at(18, 12, 29)]]);
    // Only the running last turn takes the live time.
    expect(turnTimes([turn("a", undefined, at(18, 12, 0)), sending], { live: at(18, 12, 29) }).has("user-a")).toBe(false);
  });

  it("draws the line centred above the message in the transcript, with the switch on only", () => {
    const wire: WireChatTurn[] = [
      { id: "t1", source: "outside", agent: { kind: "claude-code" }, startedAt: at(17, 9, 5), endedAt: at(17, 9, 6), end: { state: "done" },
        usage: { mark: "missing" }, parts: [
          { id: "user-c1", type: "message", role: "user", text: "Is the fix ready?", final: true },
          { id: "a1", type: "message", role: "agent", text: "Yes.", final: true }] },
      { id: "t2", source: "outside", agent: { kind: "claude-code" }, startedAt: at(17, 9, 10), endedAt: at(17, 9, 11), end: { state: "done" },
        usage: { mark: "missing" }, parts: [
          { id: "user-c2", type: "message", role: "user", text: "Ship it.", final: true },
          { id: "a2", type: "message", role: "agent", text: "Done.", final: true }] },
    ];
    const view = outsideTurnView(wire, false, timelineStepTitle);
    const props = { items: view.items, streaming: false, sessionKey: "s1", cwd: "/w", turnStartedAt: 0 };
    const on = renderToStaticMarkup(createElement(Transcript, { ...props, timeline: true, timelineTurns: view.turns }));
    expect(on.match(/class="tl-turn-time"/g)).toHaveLength(1);
    // Right before the message, outside it: copying the message copies its words, not the time.
    const time = on.indexOf('class="tl-turn-time"');
    const message = on.indexOf('<div class="msg-user-wrap" data-item-id="user-c1"');
    expect(time).toBeGreaterThan(-1);
    expect(on.slice(time, message)).toMatch(/^class="tl-turn-time"[^>]*>[^<]*<\/time>$/);
    expect(on.slice(message, on.indexOf('data-item-id="user-c2"'))).not.toContain("tl-turn-time");
    expect(on).toContain(`dateTime="${new Date(at(17, 9, 5)).toISOString()}"`);
    const off = renderToStaticMarkup(createElement(Transcript, props));
    expect(off).not.toContain("tl-turn-time");
  });

  it("keeps the live line in the turn with the switch on, over the bottom only with it off", () => {
    const items = [{ kind: "user" as const, id: "u1", text: "Check the log." }];
    const on = renderToStaticMarkup(createElement(Transcript, { items, streaming: true, sessionKey: "s1", turnStartedAt: 0, timeline: true }));
    expect(on).toContain('class="ticker-flow"');
    expect(on).not.toContain("ticker-overlay");
  });
});
