/** A line an outside agent's chat refuses starts no turn there. The chat still shows the words and the reason, where they were written. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../src/renderer/src/components/Composer.js", () => ({ Composer: () => null }));
import { SessionView } from "../src/renderer/src/components/SessionView.js";
import { reduceOutsideTurns, resetOutsideTurnsForTest, withRefusedLines, type OutsideTurnsState } from "../src/renderer/src/outsideTurns.js";
import type { TranscriptItem } from "../src/renderer/src/sessionProjection.js";
import { LOST } from "../src/shared/chatRefusals.js";

afterEach(() => { resetOutsideTurnsForTest(); vi.unstubAllGlobals(); });

const sessionId = "oa-claude-code-1";
const line = (id: string, text: string, failure?: string): TranscriptItem => ({ kind: "user", id: `user-${id}`, clientMessageId: id, text,
  ...(failure === undefined ? { delivery: "committed" } : { delivery: "failed", failure }) });
const turn = (state: OutsideTurnsState, id: string, text: string): OutsideTurnsState => reduceOutsideTurns(state, { kind: "outside-turn", sessionId,
  turn: { id: `turn-${id}`, source: "outside", agent: { kind: "claude-code" }, startedAt: 1, endedAt: 2, end: { state: "done" }, usage: { mark: "missing" } },
  order: [`user-${id}`, `answer-${id}`], parts: [{ type: "message", id: `user-${id}`, role: "user", text, final: true },
    { type: "message", id: `answer-${id}`, role: "agent", text: `answer to ${text}`, final: true }] });

function draw(items: readonly TranscriptItem[]): string {
  vi.stubGlobal("window", { agenc: { timeline: true, platform: "linux", onEvent: () => () => {} },
    location: { search: "" }, matchMedia: () => ({ matches: false }), localStorage: { getItem: () => null } });
  resetOutsideTurnsForTest(turn(turn({}, "one", "first words"), "four", "last words"));
  return renderToStaticMarkup(createElement(SessionView, {
    session: { sessionId, cwd: "/work/project", status: "active", createdAt: "2026-12-30T12:00:00.000Z", outsideAgent: "claude-code" },
    items, running: false, queued: [], onSend: () => true, onRetry: () => false, onStop: () => {},
  } as never));
}

it("keeps the words and says why, between the messages the agent did take", () => {
  const html = draw([line("one", "first words"), line("two", "second words", LOST), line("three", "third words", LOST), line("four", "last words")]);
  const order = ["first words", "answer to first words", "second words", LOST.replace("'", "&#x27;"), "third words", "last words"].map(text => html.indexOf(text));
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(html.split("second words")).toHaveLength(2);
  expect(html.match(/class="msg-user failed"/g)).toHaveLength(2);
});

it("adds nothing when every line was taken, even one whose turn failed later", () => {
  const taken = [line("one", "first words")];
  expect(withRefusedLines(taken, taken)).toBe(taken);
  expect(withRefusedLines(taken, [line("one", "first words", "The agent stopped.")])).toEqual(taken);
});
