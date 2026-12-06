import { describe, expect, it } from "vitest";
import { normalizeTranscriptV2 } from "../src/main/transcript-snapshot.js";
import {
  createSessionProjection, materializeTranscript, reduceSessionProjection,
} from "../src/renderer/src/sessionProjection.js";
import {
  sessionNoticeAfterTranscript, sessionNoticeAfterTurnEvent,
} from "../src/renderer/src/sessionNotice.js";
import { DAEMON_STOPPED_TURN_NOTICE } from "../src/shared/types.js";

const cancellation = { kind: "turn-error" as const, sessionId: "session-1", operationId: "send-1",
  turnId: "turn-1", code: "REQUEST_CANCELLED", retryable: true,
  message: "The request was cancelled before the agent answered. Send the message again." };
const interruption = { ...cancellation, code: "DAEMON_DISCONNECTED",
  message: DAEMON_STOPPED_TURN_NOTICE };
const resumed = { kind: "turn-state" as const, turn: {
  sessionId: "session-1", operationId: "daemon-turn:turn-1", clientMessageId: "daemon-turn:turn-1",
  turnId: "turn-1", phase: "streaming" as const, startedAt: new Date(2).toISOString(),
  permissionRequestIds: [], elicitationRequestIds: [],
} };

describe("an outside agent's failed turn", () => {
  const failed = { kind: "turn-error" as const, sessionId: "oa-6f1c2d", operationId: "op-1", turnId: "oa-turn-1",
    code: "OUTSIDE_AGENT_FAILED", retryable: true, message: "Gemini CLI stopped: Unknown argument: acp" };

  it("is said once, on the turn's own line in the chat look, not again under the chat", () => {
    expect(sessionNoticeAfterTurnEvent(null, failed, { turnLines: true })).toBeNull();
    // Without the chat look there is no such line: the notice says it.
    expect(sessionNoticeAfterTurnEvent(null, failed)?.text).toBe("Gemini CLI stopped: Unknown argument: acp");
  });
});

describe("a Core turn's failure in the chat look", () => {
  // As the bridge reports a turn Core ended with an error, after its errored result.
  const failed = { kind: "turn-error" as const, sessionId: "session-1", operationId: "daemon-turn:turn-1", turnId: "turn-1",
    code: "DAEMON_TURN_FAILED", retryable: false, message: "The provider stopped answering." };
  // A send Core refused before it ran: no result, the error is the turn's only word.
  const refusedSend = { kind: "turn-error" as const, sessionId: "session-1", operationId: "send-2", clientMessageId: "m-2",
    code: "PROMPT_FAILED", retryable: true, message: "RpcError: The provider rejected the request: quota exceeded. Run `agenc doctor` for details." };

  it("is said once, on the turn's own Failed line, not again under the chat", () => {
    expect(sessionNoticeAfterTurnEvent(null, failed, { turnLines: true })).toBeNull();
    expect(sessionNoticeAfterTurnEvent(null, refusedSend, { turnLines: true })).toBeNull();
    expect(sessionNoticeAfterTurnEvent(null, cancellation, { turnLines: true })).toBeNull();
    // A notice already up for something else stays.
    const other = { tone: "info" as const, text: "Change permissions in Routines for the next run." };
    expect(sessionNoticeAfterTurnEvent(other, failed, { turnLines: true })).toBe(other);
  });

  it("keeps the words the line does not say: a refused model's reason, an error that names no turn", () => {
    // The line says Model unavailable and the model, not why.
    const refused = { ...failed, code: "MODEL_UNAVAILABLE", message: "The model grok-9 does not exist or you do not have access to it." };
    expect(sessionNoticeAfterTurnEvent(null, refused, { turnLines: true })?.text).toBe(refused.message);
    const { operationId: _operation, turnId: _turn, ...unnamed } = failed;
    expect(sessionNoticeAfterTurnEvent(null, unnamed, { turnLines: true })?.text).toBe("The provider stopped answering.");
    // An interruption keeps what it did before: it retires the cancellation it explains.
    expect(sessionNoticeAfterTurnEvent(sessionNoticeAfterTurnEvent(null, cancellation), interruption, { turnLines: true })).toBeNull();
    const kept = { tone: "error" as const, text: "Daemon offline." };
    expect(sessionNoticeAfterTurnEvent(kept, interruption, { turnLines: true })).toBe(kept);
  });

  it("stays as it was without the switch", () => {
    expect(sessionNoticeAfterTurnEvent(null, failed)?.text).toBe("The provider stopped answering.");
    expect(sessionNoticeAfterTurnEvent(null, refusedSend)?.text).toBe("The provider rejected the request: quota exceeded.");
    expect(sessionNoticeAfterTurnEvent(null, cancellation)).toMatchObject({ kind: "generic-cancellation", sessionId: "session-1" });
  });
});

describe("App session notice recovery", () => {
  it("clears the generic cancellation when the same operation receives the shutdown explanation", () => {
    let notice = sessionNoticeAfterTurnEvent(null, cancellation);
    expect(notice?.text).toBe("The request was cancelled before the agent answered.");
    notice = sessionNoticeAfterTurnEvent(notice, interruption);
    expect(notice).toBeNull();
  });

  it("clears the old cancellation as the same logical turn resumes and completes", () => {
    let notice = sessionNoticeAfterTurnEvent(null, cancellation);
    notice = sessionNoticeAfterTurnEvent(notice, resumed);
    expect(notice).toBeNull();
    notice = sessionNoticeAfterTurnEvent(sessionNoticeAfterTurnEvent(null, cancellation), { kind: "turn-result", sessionId: "session-1",
      operationId: resumed.turn.operationId, turnId: resumed.turn.turnId,
      result: { stopReason: "completed", exitCode: 0, finalMessage: "Done" } });
    expect(notice).toBeNull();
  });

  it("clears a late cancellation when the matching resumed turn is already running", () => {
    const projection = reduceSessionProjection(createSessionProjection(), {
      type: "turn_state", activeTurn: resumed.turn,
    });
    const notice = sessionNoticeAfterTranscript(sessionNoticeAfterTurnEvent(null, cancellation),
      "session-1", materializeTranscript(projection), projection.turn);
    expect(notice).toBeNull();
  });

  it("clears the banner when hydration reveals the matching shutdown abort", () => {
    let projection = reduceSessionProjection(createSessionProjection(), {
      type: "hydrate_started", requestId: "reconnect",
    });
    projection = reduceSessionProjection(projection, { type: "hydrate_succeeded", requestId: "reconnect",
      snapshot: normalizeTranscriptV2("session-1", { schemaVersion: 2, sessionId: "session-1",
        runId: "run-1", historyEpoch: "epoch-1", asOfSequence: 3,
        messages: [{ messageId: "user-1", commitEventId: "event-1", committedSequence: 1,
          turnId: "turn-1", role: "user", text: "Work" }],
        events: [{ type: "turn_aborted", eventId: "abort-1", committedSequence: 3,
          payload: { turnId: "turn-1", reason: "daemon_shutdown" } }],
      }), marks: [] });
    const notice = sessionNoticeAfterTranscript(
      sessionNoticeAfterTurnEvent(null, cancellation), "session-1", materializeTranscript(projection));
    expect(notice).toBeNull();
  });

  it("keeps unexplained cancellations and does not clear another session's notice", () => {
    const notice = sessionNoticeAfterTurnEvent(null, cancellation);
    expect(sessionNoticeAfterTurnEvent(notice, { ...interruption, sessionId: "session-2" })).toBe(notice);
    expect(sessionNoticeAfterTurnEvent(notice, { ...interruption, operationId: "send-2" })).toBe(notice);
    expect(sessionNoticeAfterTurnEvent(notice, { ...resumed, turn: { ...resumed.turn, turnId: "turn-2" } })).toBe(notice);
    expect(sessionNoticeAfterTranscript(notice, "session-1", [])).toBe(notice);
  });
});
