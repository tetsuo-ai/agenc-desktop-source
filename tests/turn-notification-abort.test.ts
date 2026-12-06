import { describe, expect, it, vi } from "vitest";

import {
  inspectTurnNotification,
  isCancellationReason,
  safeTurnFailureMessage,
  toUiTerminalFailure,
  toUiTurnEventFromNotification,
} from "../src/main/turn-notification";
import { DAEMON_STOPPED_TURN_NOTICE } from "../src/shared/types";

function sessionEvent(type: string, payload: Record<string, unknown>) {
  return inspectTurnNotification({
    method: "event.session_event",
    params: {
      sessionId: "s-1",
      turnId: "turn-9",
      sequence: 42,
      event: { type, payload: { turnId: "turn-9", ...payload } },
    },
  });
}

describe("turn_failed reasons", () => {
  it("preserves Core's compaction failure message and durable identity", () => {
    const message = "Auto-compaction failed: compaction summary did not pass validation";
    expect(toUiTurnEventFromNotification(sessionEvent("turn_failed", {
      code: "compact_failed",
      message,
      debug: { request: "private prompt", authorization: "private token" },
    }), null)).toEqual({
      type: "stream_failed",
      reason: message,
      sequence: 42,
      turnId: "turn-9",
    });
  });

  it("leaves Core's compaction attempt ID out of the turn's line and keeps it in the main log", () => {
    const sentence = "Nothing to compact yet. A summary would not reduce this conversation enough; history was not changed.";
    const whole = `${sentence}\nCompaction attempt ID: compact-feecce1e-2f3c-4a8e-9a43-6b9a3f7d2e10`;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(toUiTurnEventFromNotification(sessionEvent("turn_failed", { code: "compact_failed", message: whole }), null))
      .toMatchObject({ type: "stream_failed", reason: sentence });
    expect(log.mock.calls.map(call => call.join(" "))).toEqual([expect.stringContaining(whole)]);
    // The same words through the other doors a failure takes: a terminal result, and Core's rollback handle.
    expect(toUiTerminalFailure({ code: 1, message: whole })).toEqual({ type: "stream_failed", reason: sentence });
    expect(safeTurnFailureMessage("Error: Conversation compacted\nRollback attempt ID: compact-72d793c1-8f34"))
      .toBe("Conversation compacted");
    log.mockRestore();
  });

  it("uses an actual failure code when Core's message is empty", () => {
    expect(toUiTurnEventFromNotification(sessionEvent("turn_failed", {
      code: "compact_failed", message: "  ",
    }), null)).toMatchObject({ type: "stream_failed", reason: "compact_failed" });
  });

  it("does not swallow a failure whose message mentions cancellation", () => {
    expect(toUiTurnEventFromNotification(sessionEvent("turn_failed", {
      code: "provider_failed", message: "provider cancelled its response unexpectedly",
    }), null)).toMatchObject({ type: "stream_failed" });
  });

  it("bounds the public message without rendering additional payload fields", () => {
    expect(toUiTurnEventFromNotification(sessionEvent("turn_failed", {
      code: "compact_failed", message: "x".repeat(2_100), debug: "secret",
    }), null)).toMatchObject({ reason: "x".repeat(2_000) });
  });

  it("ignores malformed or contradictory terminal payloads", () => {
    for (const payload of [
      { code: "invalid failure code", message: "invalid" },
      { code: "compact_failed", message: { debug: "private" } },
      { code: "compact_failed", message: "wrong turn", turnId: "turn-other" },
    ]) {
      expect(toUiTurnEventFromNotification(sessionEvent("turn_failed", payload), null)).toBeNull();
    }
  });

  it("preserves a durable RPC failure even without a live notification", () => {
    expect(toUiTerminalFailure({ code: 1, message: " compaction failed " })).toEqual({
      type: "stream_failed", reason: "compaction failed",
    });
    expect(toUiTerminalFailure({ code: 1 })).toBeNull();
    expect(toUiTerminalFailure({ code: 1, message: "  " })).toBeNull();
    expect(toUiTerminalFailure({ code: 0, message: "answer" })).toBeNull();
    expect(toUiTerminalFailure({ code: 130, message: "cancelled" })).toBeNull();
  });
});

describe("turn_aborted reasons", () => {
  it("does not put shutdown interruption or raw cancelled RPC text in the failure banner", () => {
    expect(toUiTurnEventFromNotification(sessionEvent("turn_aborted", { reason: "daemon_shutdown" }), null)).toBeNull();
    expect(toUiTerminalFailure({ code: 1, message: "daemon request cancelled: 5" }))
      .toMatchObject({ reason: expect.not.stringMatching(/cancelled: 5/u) });
    expect(toUiTerminalFailure({ code: 1, message: "AgencRpcError: REQUEST_CANCELLED: 5" }))
      .toMatchObject({ reason: expect.not.stringMatching(/REQUEST_CANCELLED|RpcError/u) });
  });
  it("words a failure without a reason as a failure, never as the daemon stopping", () => {
    for (const message of ["", "  ", "Error: "]) {
      expect(safeTurnFailureMessage(message)).toBe("The turn failed.");
    }
    expect(safeTurnFailureMessage("Daemon connection closed")).toBe(DAEMON_STOPPED_TURN_NOTICE);
  });
  it("explains Core's pending effect review using the existing /resolve route", () => {
    const message = "run run-1 has unresolved unknown-outcome effect(s): call-7";
    const result = toUiTerminalFailure({ code: 1, message });
    expect(result?.reason).toContain(message);
    expect(result?.reason).toContain("/resolve <call-id> <confirmed_committed|confirmed_no_effect|remains_unknown>");
    expect(toUiTerminalFailure({ code: 1, message: "run run-1 requires effect review before model execution" })?.reason)
      .toContain("/resolve <call-id>");
  });
  it("surfaces an error-terminated turn's reason as a stream failure", () => {
    const reason =
      'tool-pair history rejected during live append: tool result repeats "call-22" (44 UTF-8 bytes)';
    const raw = sessionEvent("turn_aborted", { reason });
    expect(toUiTurnEventFromNotification(raw, null)).toEqual({
      type: "stream_failed",
      reason,
      sequence: 42,
      turnId: "turn-9",
    });
  });

  it("keeps a user's own stop out of the failure banner", () => {
    for (const reason of [
      "cancelled",
      "interrupted",
      "turn cancelled by session.cancelTurn",
      "stopped",
    ]) {
      expect(isCancellationReason(reason)).toBe(true);
      expect(
        toUiTurnEventFromNotification(sessionEvent("turn_aborted", { reason }), null),
      ).toBeNull();
    }
  });

  it("ignores an abort without a reason", () => {
    expect(
      toUiTurnEventFromNotification(sessionEvent("turn_aborted", { reason: "  " }), null),
    ).toBeNull();
    expect(toUiTurnEventFromNotification(sessionEvent("turn_aborted", {}), null)).toBeNull();
  });

  it("does not treat a provider error as a cancellation", () => {
    expect(isCancellationReason("grok error: Request timed out.")).toBe(false);
    expect(isCancellationReason("grok error: Connection error.")).toBe(false);
  });
});

describe("provider outage wait", () => {
  it("shows the runtime's outage warning as the turn's status text", () => {
    const message =
      "grok unavailable after 6 attempt(s) (Connection error.); retry 1 in 30 s, 29 min of waiting left";
    const raw = sessionEvent("warning", { cause: "provider_outage_wait", message });
    expect(toUiTurnEventFromNotification(raw, null)).toEqual({
      type: "status",
      text: message,
      sequence: 42,
      turnId: "turn-9",
    });
  });

  it("ignores an outage warning without a message", () => {
    const raw = sessionEvent("warning", { cause: "provider_outage_wait", message: "  " });
    expect(toUiTurnEventFromNotification(raw, null)).toBeNull();
  });
});

describe("durable resume after a daemon restart", () => {
  it("shows the resumed turn as a status line naming the iteration", () => {
    const raw = sessionEvent("turn_resumed", {
      turnId: "turn-9",
      fromCheckpointSeq: 12,
      fromIteration: 3,
      haltedSideEffectingTools: ["exec_command"],
    });
    expect(toUiTurnEventFromNotification(raw, null)).toEqual({
      type: "status",
      text: "resumed after a daemon restart from iteration 3",
      sequence: 42,
      turnId: "turn-9",
    });
  });

  it("omits the iteration when the marker carries none", () => {
    const raw = sessionEvent("turn_resumed", { turnId: "turn-9" });
    expect(toUiTurnEventFromNotification(raw, null)).toMatchObject({
      type: "status",
      text: "resumed after a daemon restart",
    });
  });

  it("shows the runtime's side-effect halt as a status line", () => {
    const message =
      "a side-effecting tool (exec_command) may have already executed before the crash; not retried automatically. Re-issue if needed.";
    const raw = sessionEvent("warning", {
      cause: "durable_resume_side_effect_halt",
      message,
    });
    expect(toUiTurnEventFromNotification(raw, null)).toEqual({
      type: "status",
      text: message,
      sequence: 42,
      turnId: "turn-9",
    });
  });
});
