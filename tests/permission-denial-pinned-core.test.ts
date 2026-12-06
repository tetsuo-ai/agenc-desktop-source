import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { normalizeTranscriptV2 } from "../src/main/transcript-snapshot.js";
import {
  desktopTerminalStatus,
  inspectTurnNotification,
  normalizeApprovalDenialTerminal,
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
import { promptEventFromNotification } from "../src/vendor/agenc-sdk/events.js";

/**
 * The Core the Desktop pins (8ef6fa22c) closes a denied permission request
 * with turn_failed code error. The Desktop must treat that exact shape as
 * the user's decision, live and after a reopen, and nothing else.
 */

const PINNED_CORE_DENIAL =
  "Approval was denied for Write. The turn stopped without running the denied action. denied in AgenC Desktop";

/** The pinned Core closes a denial with turn_failed code error. */
const pinnedCoreFailure = {
  jsonrpc: "2.0",
  method: "event.session_event",
  params: {
    sessionId: "session-1", turnId: "turn-1", sequence: 9,
    event: { type: "turn_failed", payload: { turnId: "turn-1", code: "error", message: PINNED_CORE_DENIAL } },
  },
};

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

describe("the denial terminal of the pinned Core", () => {
  it("is not shown as a stream failure", () => {
    expect(toUiTurnEventFromNotification(
      inspectTurnNotification(pinnedCoreFailure),
      promptEventFromNotification(pinnedCoreFailure),
    )).toBeNull();
  });

  it("ends the turn as stopped from the notification and from the RPC terminal", () => {
    expect(desktopTerminalStatus(pinnedCoreFailure)).toEqual({ code: 130, message: "approval_denied" });
    expect(normalizeApprovalDenialTerminal({ code: 1, message: PINNED_CORE_DENIAL }))
      .toEqual({ code: 130, message: "approval_denied" });
  });

  it("keeps real failures as failures", () => {
    const other = { ...pinnedCoreFailure, params: { ...pinnedCoreFailure.params, event: { type: "turn_failed", payload: { turnId: "turn-1", code: "provider_error", message: "Approval was denied for Write. The turn stopped without running the denied action." } } } };
    expect(desktopTerminalStatus(other)).toMatchObject({ code: 1 });
    expect(normalizeApprovalDenialTerminal({ code: 1, message: "provider failed" })).toEqual({ code: 1, message: "provider failed" });
  });

  it("does not repeat a live denial when the pinned Core's terminal is reopened", () => {
    let state = reduceSessionProjection(createSessionProjection(), {
      type: "submit_requested", operationId: "op-1", clientMessageId: "client-1", itemId: "user-client-1", content: "write the notes", submittedAt: 1,
    });
    const live = (event: Record<string, unknown>) => reduceSessionProjection(state, {
      type: "live_event", envelope: { event, operationId: "op-1", clientMessageId: "client-1", turnId: "turn-1" }, receivedAt: 2,
    } as never);
    state = live({ type: "tool_call", requestId: "call-write", toolName: "Write", input: { file_path: "/work/notes.txt" } });
    state = live({ type: "tool_result", requestId: "call-write", isError: true, approvalDenied: true });
    const items = materializeTranscript(hydrate({
      turnResults: [{ turnId: "turn-1", committedSequence: 9, outcome: "errored" }],
      events: [{ type: "turn_failed", eventId: "failed-1", committedSequence: 9, payload: { turnId: "turn-1", code: "error", message: PINNED_CORE_DENIAL } }],
    }, state));
    expect(deniedLines(items)).toEqual(["You denied: Write"]);
  });

  it("reopens a pinned-Core denial as the user's decision, naming the tool", () => {
    const items = materializeTranscript(hydrate({
      turnResults: [{ turnId: "turn-1", committedSequence: 9, outcome: "errored" }],
      events: [{ type: "turn_failed", eventId: "failed-1", committedSequence: 9, payload: { turnId: "turn-1", code: "error", message: PINNED_CORE_DENIAL } }],
    }));
    expect(deniedLines(items)).toEqual(["You denied: Write"]);
    expect(items.some((item) => item.kind === "error")).toBe(false);
    const html = render(items);
    expect(html).toContain("You denied: Write");
    expect(html).not.toContain("turn errored");
    expect(unansweredUserItem(items)).toBeUndefined();
  });
});

