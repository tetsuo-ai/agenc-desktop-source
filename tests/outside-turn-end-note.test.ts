/**
 * An outside agent's turn that ended with no answer (timeline on, the chat
 * look): its own line already says why it ended, so there is no note box over
 * the composer. The chat hands the transcript the unanswered message, and
 * the turn's own end line offers Retry.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ props: undefined as Record<string, unknown> | undefined }));
vi.mock("../src/renderer/src/components/Transcript.js", () => ({
  Transcript: (props: Record<string, unknown>) => { seen.props = props; return null; },
}));
vi.mock("../src/renderer/src/components/Composer.js", () => ({ Composer: () => null }));
import { SessionView } from "../src/renderer/src/components/SessionView.js";
import { reduceOutsideTurns, resetOutsideTurnsForTest } from "../src/renderer/src/outsideTurns.js";

const g = globalThis as { window?: unknown };
afterEach(() => { resetOutsideTurnsForTest(); delete g.window; seen.props = undefined; });

function view(end: { state: "failed"; message: string; retry: "now"; chatUsable: true } | { state: "interrupted"; cause: "process_exit"; resumable: false }): string {
  g.window = { agenc: { timeline: true }, location: { search: "" } };
  const sessionId = "oa-gemini-1";
  resetOutsideTurnsForTest(reduceOutsideTurns({}, { kind: "outside-turn", sessionId,
    turn: { id: "oa-turn-1", source: "outside", agent: { kind: "gemini" }, startedAt: 1, endedAt: 2, end, usage: { mark: "missing" } },
    order: ["user-cm1"], parts: [{ type: "message", id: "user-cm1", role: "user", text: "hi", final: true }] }));
  return renderToStaticMarkup(createElement(SessionView, {
    session: { sessionId, cwd: "/work/project", status: "active", createdAt: "2026-11-18T22:00:00.000Z", outsideAgent: "gemini" },
    items: [], running: false, queued: [],
    onSend: () => true, onRetry: () => false, onStop: () => {}, onQueueSteer: () => {}, onQueueEdit: () => {},
    onQueueRemove: () => {}, onQueueSideChat: () => {}, onQueueDisable: () => {}, onQueueReorder: () => {},
  } as never));
}

it("draws no note over the composer when the turn's own line says why it failed, and hands its Retry to that line", () => {
  const html = view({ state: "failed", message: "Gemini CLI stopped: Unknown argument: acp", retry: "now", chatUsable: true });
  expect(html).not.toContain("empty-turn-note");
  expect(html).not.toContain("gave no reason");
  expect(seen.props?.unanswered).toBe("user-cm1");
});

it("does the same when the turn's own line says the agent exited", () => {
  const html = view({ state: "interrupted", cause: "process_exit", resumable: false });
  expect(html).not.toContain("empty-turn-note");
  expect(seen.props?.unanswered).toBe("user-cm1");
});
