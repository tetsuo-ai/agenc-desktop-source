/**
 * "The AgenC daemon stopped while this turn was running" is said only for a
 * turn the daemon's own death ended, known from Core's structured
 * turn_aborted{process_killed} event. Text that happens to read
 * process_killed, from the model or from an error, is shown as written.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";
import { normalizeTranscriptV2 } from "../src/main/transcript-snapshot.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import {
  createSessionProjection,
  materializeTranscript,
  reduceSessionProjection,
} from "../src/renderer/src/sessionProjection.js";
import { continueInterruptedTurn } from "../src/renderer/src/sessionRecovery.js";

const NOTICE =
  "The daemon stopped during this turn.";

function reopen(messages: readonly JsonObject[], events: readonly JsonObject[], options: {
  readonly turnResults?: readonly JsonObject[];
  readonly activeTurn?: JsonObject;
} = {}) {
  const snapshot = normalizeTranscriptV2("session-1", {
    schemaVersion: 2, sessionId: "session-1", runId: "run-1", historyEpoch: "epoch-1", asOfSequence: 10,
    messages: [
      { messageId: "user-1", commitEventId: "event-1", committedSequence: 1, turnId: "turn-1", role: "user", text: "Say it" },
      ...messages,
    ],
    events,
    ...(options.turnResults ? { turnResults: options.turnResults } : {}),
    ...(options.activeTurn ? { activeTurn: options.activeTurn } : {}),
  });
  let state = reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId: "reopen" });
  state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "reopen", snapshot, marks: [] });
  const items = materializeTranscript(state);
  const markup = renderToStaticMarkup(createElement(Transcript, { items, streaming: false, sessionKey: "session-1", cwd: "/tmp", onContinue: () => true }));
  return { items, markup };
}

describe("the daemon-stopped notice", () => {
  it("leaves an assistant reply that says process_killed as the assistant wrote it", () => {
    const { markup } = reopen(
      [{ messageId: "assistant-1", commitEventId: "event-2", committedSequence: 2, turnId: "turn-1", role: "assistant", text: "process_killed" }],
      [],
    );
    expect(markup).toContain("process_killed");
    expect(markup).not.toContain(NOTICE);
  });

  it("leaves an error that says process_killed as the error it is", () => {
    const { markup } = reopen([], [{
      type: "turn_failed", eventId: "failed-1", committedSequence: 3,
      payload: { turnId: "turn-1", code: "provider_error", message: "process_killed" },
    }]);
    expect(markup).toContain("⨯ process_killed");
    expect(markup).not.toContain(NOTICE);
  });

  it("keeps raw daemon cancellation text out of a reloaded transcript", () => {
    const { markup } = reopen([], [{
      type: "turn_failed", eventId: "failed-1", committedSequence: 3,
      payload: { turnId: "turn-1", code: "error", message: "daemon request cancelled: 5" },
    }]);
    expect(markup).not.toContain("daemon request cancelled");
    expect(markup).toContain(NOTICE);
  });

  it("comes from the turn_aborted{process_killed} event itself, once", () => {
    const { items, markup } = reopen([], [{
      type: "turn_aborted", eventId: "aborted-1", committedSequence: 3,
      payload: { turnId: "turn-1", reason: "process_killed" },
    }]);
    expect(items.filter(item => item.kind === "error")).toEqual([
      expect.objectContaining({ kind: "error", text: NOTICE, abortReason: "process_killed" }),
    ]);
    expect(markup.split(NOTICE)).toHaveLength(2);
    expect(markup).toContain("Continue");
  });

  it("shows a shutdown interruption under the original turn without an RPC code", () => {
    const { items, markup } = reopen(
      [{ messageId: "assistant-1", commitEventId: "event-2", committedSequence: 2, turnId: "turn-1", role: "assistant", text: "Wrote four files" }],
      [{ type: "turn_aborted", eventId: "shutdown-1", committedSequence: 3,
        payload: { turnId: "turn-1", reason: "daemon_shutdown" } }],
    );
    expect(items.map(item => item.kind)).toEqual(["user", "assistant", "error"]);
    expect(markup).toContain("Wrote four files");
    expect(markup).toContain(NOTICE);
    expect(markup).toContain("Continue");
    expect(markup).not.toMatch(/daemon_shutdown|daemon request cancelled|REQUEST_CANCELLED|⨯/u);
  });

  it("hides Continue when the same turn already resumed after restart", () => {
    const { markup } = reopen([], [{ type: "turn_aborted", eventId: "shutdown-1", committedSequence: 3,
      payload: { turnId: "turn-1", reason: "daemon_shutdown" } }], {
      turnResults: [{ turnId: "turn-1", committedSequence: 3, outcome: "aborted" },
        { turnId: "turn-1", committedSequence: 4, outcome: "completed" }],
    });
    expect(markup).toContain(NOTICE);
    expect(markup).not.toContain(">Continue</button>");
  });

  it("hides Continue when Core resumes the same turn after a live disconnect", () => {
    let state = createSessionProjection();
    state = reduceSessionProjection(state, { type: "turn_error", turnId: "turn-1", operationId: "send-1",
      message: NOTICE, receivedAt: 1 });
    state = reduceSessionProjection(state, { type: "turn_state", activeTurn: {
      sessionId: "session-1", operationId: "daemon-turn:turn-1", clientMessageId: "daemon-turn:turn-1",
      turnId: "turn-1", phase: "streaming", startedAt: new Date(2).toISOString(),
      permissionRequestIds: [], elicitationRequestIds: [],
    } });
    state = reduceSessionProjection(state, { type: "turn_result", turnId: "turn-1", operationId: "daemon-turn:turn-1",
      result: { stopReason: "completed", exitCode: 0, finalMessage: "Done" }, receivedAt: 3 });
    const items = materializeTranscript(state);
    const markup = renderToStaticMarkup(createElement(Transcript, {
      items, streaming: false, sessionKey: "session-1", cwd: "/tmp", onContinue: () => true,
    }));
    expect(items).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "error", continued: true })]));
    expect(markup).not.toContain(">Continue</button>");
  });

  it("ends a turn Core resumed after a restart once, with one copy row in the chat look", () => {
    // Core 0.19.37 records the turn twice: aborted by the shutdown, then completed by the restarted daemon.
    const { items } = reopen([
      { messageId: "assistant-1", commitEventId: "event-5", committedSequence: 5, turnId: "turn-1", role: "assistant",
        text: "The command was cancelled before it finished." },
    ], [{ type: "turn_aborted", eventId: "shutdown-1", committedSequence: 3,
      payload: { turnId: "turn-1", reason: "daemon_shutdown" } }], {
      turnResults: [{ turnId: "turn-1", committedSequence: 3, outcome: "aborted" },
        { turnId: "turn-1", committedSequence: 6, outcome: "completed" }],
    });
    expect(items.filter(item => item.kind === "turn-result")).toEqual([
      expect.objectContaining({ kind: "turn-result", turnId: "turn-1", ok: true, stopReason: "completed" }),
    ]);
    const look = renderToStaticMarkup(createElement(Transcript, {
      items, streaming: false, sessionKey: "session-1", cwd: "/tmp", onContinue: () => true, timeline: true,
    }));
    expect(look.match(/class="msg-done tl-answer-actions[^"]*"/g)).toHaveLength(1);
    expect(look.match(/aria-label="Copy"/g)).toHaveLength(2); // the person's message and the answer
    expect(look).toContain(NOTICE);
    // It finished: no end notice says it was interrupted and cannot be resumed.
    expect(look).not.toContain("Turn interrupted");
  });

  it("keeps Continue when a different turn starts after the interruption", () => {
    const { markup } = reopen([], [{ type: "turn_aborted", eventId: "shutdown-1", committedSequence: 3,
      payload: { turnId: "turn-1", reason: "daemon_shutdown" } }], {
      turnResults: [{ turnId: "turn-2", committedSequence: 4, outcome: "completed" }],
    });
    expect(markup).toContain(">Continue</button>");
  });

  it("Continue submits one recovery message with the existing session context", () => {
    const sent: string[] = [];
    expect(continueInterruptedTurn(text => { sent.push(text); return true; })).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/continue.*previous turn/i);
    expect(sent[0]).toMatch(/do not repeat completed/i);
  });

  it("retains the partial transcript when a reconnect hydrates the interrupted turn", () => {
    const base = {
      schemaVersion: 2, sessionId: "session-1", runId: "run-1", historyEpoch: "epoch-1",
      messages: [
        { messageId: "user-1", commitEventId: "event-1", committedSequence: 1, turnId: "turn-1", role: "user", text: "Write twelve files" },
        { messageId: "assistant-1", commitEventId: "event-2", committedSequence: 2, turnId: "turn-1", role: "assistant", text: "Wrote four files" },
      ],
    };
    let state = reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId: "old" });
    state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "old",
      snapshot: normalizeTranscriptV2("session-1", { ...base, asOfSequence: 2, events: [] }), marks: [] });
    state = reduceSessionProjection(state, { type: "connection_invalidated" });
    state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "new" });
    state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "new",
      snapshot: normalizeTranscriptV2("session-1", { ...base, asOfSequence: 3, events: [
        { type: "turn_aborted", eventId: "shutdown-1", committedSequence: 3,
          payload: { turnId: "turn-1", reason: "daemon_shutdown" } },
      ] }), marks: [] });
    expect(materializeTranscript(state).map(item => item.kind === "user" || item.kind === "assistant" || item.kind === "error" ? item.text : ""))
      .toEqual(["Write twelve files", "Wrote four files", NOTICE]);
  });

  it("shows one actionable notice from live disconnect through reconnect", () => {
    const base = {
      schemaVersion: 2, sessionId: "session-1", runId: "run-1", historyEpoch: "epoch-1",
      messages: [{ messageId: "user-1", commitEventId: "event-1", committedSequence: 1,
        turnId: "turn-1", role: "user", text: "Write twelve files" }],
    };
    let state = reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId: "old" });
    state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "old",
      snapshot: normalizeTranscriptV2("session-1", { ...base, asOfSequence: 1, events: [] }), marks: [] });
    state = reduceSessionProjection(state, { type: "turn_error", turnId: "turn-1", operationId: "send-1",
      message: NOTICE, receivedAt: 1 });
    expect(materializeTranscript(state)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "error", text: NOTICE, transportInterrupted: true }),
    ]));
    state = reduceSessionProjection(state, { type: "connection_invalidated" });
    state = reduceSessionProjection(state, { type: "hydrate_started", requestId: "new" });
    state = reduceSessionProjection(state, { type: "hydrate_succeeded", requestId: "new",
      snapshot: normalizeTranscriptV2("session-1", { ...base, asOfSequence: 2, events: [
        { type: "turn_aborted", eventId: "shutdown-1", committedSequence: 2,
          payload: { turnId: "turn-1", reason: "daemon_shutdown" } },
      ] }), marks: [] });
    expect(materializeTranscript(state).filter(item => item.kind === "error" && item.text === NOTICE)).toHaveLength(1);
  });

  it("suppresses the generic failed-turn line when the live interruption explains it", () => {
    let state = createSessionProjection();
    state = reduceSessionProjection(state, { type: "turn_result", turnId: "turn-1", operationId: "send-1",
      result: { code: 1, finalMessage: "", stopReason: "errored" }, receivedAt: 2 });
    state = reduceSessionProjection(state, { type: "turn_error", turnId: "turn-1", operationId: "send-1",
      message: NOTICE, receivedAt: 3 });
    const items = materializeTranscript(state);
    const markup = renderToStaticMarkup(createElement(Transcript, {
      items, streaming: false, sessionKey: "session-1", cwd: "/tmp", onContinue: () => true,
    }));
    expect(markup).toContain(NOTICE);
    expect(markup).not.toContain("turn errored");
  });
});
