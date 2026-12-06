import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { normalizeTranscriptV2 } from "../src/main/transcript-snapshot.js";
import {
  inspectTurnNotification,
  toUiTurnEventFromNotification,
} from "../src/main/turn-notification.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { deniedActionText } from "../src/renderer/src/deniedAction.js";
import {
  createSessionProjection,
  materializeTranscript,
  reduceSessionProjection,
  type SessionProjection,
  type TranscriptItem,
} from "../src/renderer/src/sessionProjection.js";
import { unansweredUserItem } from "../src/renderer/src/sessionRecovery.js";
import type { UiTurnEvent } from "../src/shared/types.js";
import { promptEventFromNotification } from "../src/vendor/agenc-sdk/events.js";

/**
 * A reopened session must still say what the user denied. Core's
 * session.transcript.v2 carries an approval_denied notice per denied call;
 * the Desktop rebuilds the "You denied" row from it.
 */

const NOW = Date.parse("2026-09-22T00:00:00.000Z");

function hydrate(raw: Record<string, unknown>, state: SessionProjection = createSessionProjection()): SessionProjection {
  const snapshot = normalizeTranscriptV2("session-1", {
    schemaVersion: 2, sessionId: "session-1", runId: "run-1", historyEpoch: "epoch-1", asOfSequence: 20,
    messages: [{ messageId: "user-1", commitEventId: "event-1", committedSequence: 1, turnId: "turn-1", role: "user", text: "write the notes" }],
    ...raw,
  });
  return reduceSessionProjection(
    reduceSessionProjection(state, { type: "hydrate_started", requestId: "reopen" }),
    { type: "hydrate_succeeded", requestId: "reopen", snapshot, marks: [] },
  );
}

function deniedLines(items: readonly TranscriptItem[]): string[] {
  return items.flatMap((item) => item.kind === "tool" && item.approvalDenied === true ? [deniedActionText(item)] : []);
}

function render(items: readonly TranscriptItem[]): string {
  return renderToStaticMarkup(createElement(Transcript, { items, streaming: false, sessionKey: "session-1", onRetry: () => true }));
}

describe("reopening a session after a denial", () => {
  const deniedWrite = {
    type: "approval_denied", eventId: "denied-1", committedSequence: 8,
    payload: { turnId: "turn-1", callId: "call-write", toolName: "Write", input: { file_path: "/work/outside/notes.txt" }, stage: "before_execution" },
  };

  it("names the denied call from the durable transcript", () => {
    const items = materializeTranscript(hydrate({
      turnResults: [{ turnId: "turn-1", committedSequence: 9, outcome: "aborted" }],
      events: [deniedWrite, { type: "turn_aborted", eventId: "aborted-1", committedSequence: 9, payload: { turnId: "turn-1", reason: "approval_denied" } }],
    }));
    expect(deniedLines(items)).toEqual(["You denied: Write to /work/outside/notes.txt"]);
    const html = render(items);
    expect(html).toContain("You denied: Write to /work/outside/notes.txt");
    expect(html).not.toContain("turn errored");
    expect(unansweredUserItem(items)).toBeUndefined();
  });

  it("does not repeat a denial the live turn already showed", () => {
    let state = reduceSessionProjection(createSessionProjection(), {
      type: "submit_requested", operationId: "op-1", clientMessageId: "client-1", itemId: "user-client-1", content: "write the notes", submittedAt: NOW,
    });
    const live = (event: UiTurnEvent) => reduceSessionProjection(state, {
      type: "live_event", envelope: { event, operationId: "op-1", clientMessageId: "client-1", turnId: "turn-1" }, receivedAt: NOW + 10,
    });
    state = live({ type: "tool_call", requestId: "call-write", toolName: "Write", input: { file_path: "/work/outside/notes.txt" } });
    state = live({ type: "tool_result", requestId: "call-write", isError: true, approvalDenied: true });
    const items = materializeTranscript(hydrate({
      turnResults: [{ turnId: "turn-1", committedSequence: 9, outcome: "aborted" }],
      events: [deniedWrite],
    }, state));
    expect(deniedLines(items)).toEqual(["You denied: Write to /work/outside/notes.txt"]);
    // The durable row replaces the live one, so the line survives later reopens.
    expect(items.filter((item) => item.kind === "tool" && item.approvalDenied === true).map((item) => item.id))
      .toEqual(["approval-denied-denied-1"]);
  });

  it("says a denied unsandboxed retry followed a sandboxed attempt", () => {
    const items = materializeTranscript(hydrate({
      events: [{ ...deniedWrite, payload: { turnId: "turn-1", callId: "call-shell", toolName: "exec_command", input: { cmd: "echo w > /outside/x" }, stage: "sandbox_escalation" } }],
    }));
    expect(deniedLines(items)).toEqual(["You denied running exec_command again without the sandbox: echo w > /outside/x"]);
  });

  it("keeps the retry stage from a live tool result", () => {
    const message = {
      method: "event.session_event",
      params: { sessionId: "session-1", turnId: "turn-1", event: { type: "tool_call_completed", payload: {
        callId: "call-shell", result: "{\"error\":\"Permission denied\"}", isError: true,
        metadata: { approvalDenied: true, approvalDeniedStage: "sandbox_escalation" },
      } } },
    };
    expect(toUiTurnEventFromNotification(inspectTurnNotification(message), promptEventFromNotification(message)))
      .toMatchObject({ type: "tool_result", approvalDenied: true, approvalDeniedStage: "sandbox_escalation" });
  });
});
