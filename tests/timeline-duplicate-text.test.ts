/**
 * The outside-agent chat showed the same reply twice when streamed deltas and
 * the whole message both reached the transcript. These pin that Core chats do
 * not: each mix of deltas and a whole message Core can send ends as one
 * assistant item with the text once, live and after the transcript reloads.
 */

import { describe, expect, it } from "vitest";

import type { UiTurnEvent } from "../src/shared/types.js";
import {
  createSessionProjection,
  materializeTranscript,
  reduceSessionProjection,
  type SessionProjection,
} from "../src/renderer/src/sessionProjection.js";

const REPLY = "The math test passes now. I changed one line in src/math.ts.";

function live(state: SessionProjection, event: UiTurnEvent): SessionProjection {
  return reduceSessionProjection(state, {
    type: "live_event",
    envelope: { event, operationId: "op-1", clientMessageId: "client-1", turnId: "turn-1" },
    receivedAt: 100,
  });
}

function started(): SessionProjection {
  const submitted = reduceSessionProjection(createSessionProjection({ runId: "run-1", historyEpoch: "epoch-1" }), {
    type: "submit_requested",
    operationId: "op-1",
    clientMessageId: "client-1",
    itemId: "user-client-1",
    content: "fix it",
    submittedAt: 1,
  });
  return live(submitted, {
    type: "user_message_committed",
    text: "fix it",
    messageId: "user-1",
    eventId: "user-commit",
    clientMessageId: "client-1",
    sequence: 3,
  });
}

function deltas(state: SessionProjection, identity: Partial<UiTurnEvent>, from = 10): SessionProjection {
  const chunks = [REPLY.slice(0, 20), REPLY.slice(20, 41), REPLY.slice(41)];
  return chunks.reduce(
    (next, delta, index) =>
      live(next, { type: "text_delta", delta, eventId: `delta-${index}`, sequence: from + index, ...identity } as UiTurnEvent),
    state,
  );
}

function assistantTexts(state: SessionProjection): string[] {
  return materializeTranscript(state).flatMap((item) => (item.kind === "assistant" ? [item.text] : []));
}

function finish(state: SessionProjection): SessionProjection {
  return reduceSessionProjection(state, {
    type: "turn_result",
    result: { stopReason: "completed", exitCode: 0, finalMessage: REPLY },
    operationId: "op-1",
    turnId: "turn-1",
    receivedAt: 200,
  });
}

function reload(state: SessionProjection): SessionProjection {
  const loading = reduceSessionProjection(state, { type: "hydrate_started", requestId: "reload" });
  return reduceSessionProjection(loading, {
    type: "hydrate_succeeded",
    requestId: "reload",
    snapshot: {
      schemaVersion: 2,
      sessionId: "session-1",
      runId: "run-1",
      historyEpoch: "epoch-1",
      asOfSequence: 30,
      entries: [
        { id: "user-1", role: "user", text: "fix it", sequence: 3, clientMessageId: "client-1", turnId: "turn-1" },
        { id: "msg-1", role: "assistant", text: REPLY, sequence: 20, turnId: "turn-1", commitEventId: "commit-1" },
      ],
      turnResults: [{ turnId: "turn-1", committedSequence: 21, outcome: "completed", durationMs: 4000 }],
    } as never,
  });
}

describe("Core chats show a reply once", () => {
  it("deltas and the whole message with the same message id", () => {
    let state = deltas(started(), { messageId: "msg-1" });
    state = live(state, { type: "message_committed", text: REPLY, messageId: "msg-1", eventId: "commit-1", sequence: 20 });
    expect(assistantTexts(state)).toEqual([REPLY]);
    expect(assistantTexts(reload(finish(state)))).toEqual([REPLY]);
  });

  it("deltas with only the turn id, then the whole message with a message id", () => {
    let state = deltas(started(), {});
    state = live(state, { type: "message_committed", text: REPLY, messageId: "msg-1", eventId: "commit-1", sequence: 20 });
    expect(assistantTexts(state)).toEqual([REPLY]);
    expect(assistantTexts(reload(finish(state)))).toEqual([REPLY]);
  });

  it("the whole message first, then late deltas of the same message", () => {
    let state = live(started(), { type: "message_committed", text: REPLY, messageId: "msg-1", eventId: "commit-1", sequence: 20 });
    state = deltas(state, { messageId: "msg-1" }, 12);
    expect(assistantTexts(state)).toEqual([REPLY]);
  });

  it("the same whole message delivered twice", () => {
    let state = deltas(started(), { messageId: "msg-1" });
    const commit: UiTurnEvent = { type: "message_committed", text: REPLY, messageId: "msg-1", eventId: "commit-1", sequence: 20 };
    state = live(live(state, commit), commit);
    expect(assistantTexts(state)).toEqual([REPLY]);
  });

  it("old daemons: cumulative text events and then the whole message", () => {
    let state = started();
    state = live(state, { type: "text", delta: REPLY.slice(0, 30) });
    state = live(state, { type: "text", delta: REPLY });
    state = live(state, { type: "message_committed", text: REPLY, messageId: "msg-1", eventId: "commit-1", sequence: 20 });
    expect(assistantTexts(state)).toEqual([REPLY]);
  });

  it("text before and after a tool call stays two messages, each once", () => {
    let state = live(started(), { type: "text_delta", delta: "Let me look.", messageId: "msg-0", eventId: "d0", sequence: 5 });
    state = live(state, { type: "message_committed", text: "Let me look.", messageId: "msg-0", eventId: "c0", sequence: 6 });
    state = live(state, { type: "tool_call", requestId: "call-1", toolName: "system.bash", input: { command: "ls" }, eventId: "t1", sequence: 7 });
    state = live(state, { type: "tool_result", requestId: "call-1", output: "a b", eventId: "t1r", sequence: 8 });
    state = deltas(state, { messageId: "msg-1" });
    state = live(state, { type: "message_committed", text: REPLY, messageId: "msg-1", eventId: "commit-1", sequence: 20 });
    expect(assistantTexts(state)).toEqual(["Let me look.", REPLY]);
  });
});
