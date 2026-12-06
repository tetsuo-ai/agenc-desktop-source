import { describe, expect, it } from "vitest";

import {
  daemonStartedTurnInfo,
  daemonStartedTurnOperationId,
  daemonStartedTurnTransition,
  isDaemonStartedTurnOperationId,
  daemonStartedTurnFromSnapshot,
  type DaemonStartedTurn,
} from "../src/main/daemon-started-turns";
import { inspectTurnNotification } from "../src/main/turn-notification";
import { terminalStatusFromNotification } from "../src/vendor/agenc-sdk/events";

const NOW = "2026-09-06T09:51:38.000Z";
const RUNNING: DaemonStartedTurn = {
  sessionId: "s-1",
  turnId: "turn-4367",
  startedAt: NOW,
};

function sessionEvent(
  type: string,
  payload: Record<string, unknown> = {},
  turnId = "turn-4367",
) {
  return {
    method: "event.session_event",
    params: {
      sessionId: "s-1",
      turnId,
      sequence: 7,
      event: { type, payload: { turnId, ...payload } },
    },
  };
}

function agentStatus(runStatus: string) {
  return { method: "event.agent_status", params: { sessionId: "s-1", runStatus } };
}

function transition(
  current: DaemonStartedTurn | undefined,
  message: Record<string, unknown>,
  allowStart = true,
) {
  return daemonStartedTurnTransition(
    current,
    "s-1",
    inspectTurnNotification(message),
    terminalStatusFromNotification(message),
    NOW,
    allowStart,
  );
}

describe("a turn the daemon starts on its own", () => {
  it("is registered from its turn_started event", () => {
    expect(transition(undefined, sessionEvent("turn_started"))).toEqual({
      kind: "started",
      turn: RUNNING,
    });
  });

  it("is not registered while this app owns a turn in the session", () => {
    expect(transition(undefined, sessionEvent("turn_started"), false)).toBeNull();
  });

  it("ignores a repeated start of the same turn and events of other turns", () => {
    expect(transition(RUNNING, sessionEvent("turn_started"))).toBeNull();
    expect(
      transition(RUNNING, sessionEvent("turn_complete", {}, "turn-other")),
    ).toBeNull();
    expect(transition(undefined, agentStatus("completed"))).toBeNull();
  });

  it("ends as completed on the turn_complete event", () => {
    const result = transition(RUNNING, sessionEvent("turn_complete"));
    expect(result).toEqual({
      kind: "ended",
      turn: RUNNING,
      result: { stopReason: "completed", exitCode: 0, finalMessage: "" },
    });
  });

  it("ends as completed on an identity-less idle agent status", () => {
    expect(transition(RUNNING, agentStatus("completed"))).toMatchObject({
      kind: "ended",
      result: { stopReason: "completed" },
    });
  });

  it("carries a provider failure as an errored result with its reason", () => {
    const reason = "grok error: Connection error.";
    expect(transition(RUNNING, sessionEvent("turn_aborted", { reason }))).toEqual({
      kind: "ended",
      turn: RUNNING,
      result: { stopReason: "errored", exitCode: 1, finalMessage: reason },
    });
  });

  it("ends a daemon-started turn on the canonical failure marker", () => {
    const message = "Auto-compaction failed: invalid summary";
    expect(transition(RUNNING, sessionEvent("turn_failed", {
      code: "compact_failed", message,
    }))).toEqual({
      kind: "ended",
      turn: RUNNING,
      result: { stopReason: "errored", exitCode: 1, finalMessage: message },
    });
  });

  it("treats a cancellation as stopped, not as a failure", () => {
    expect(
      transition(RUNNING, sessionEvent("turn_aborted", { reason: "cancelled" })),
    ).toMatchObject({ kind: "ended", result: { stopReason: "stopped", exitCode: 130 } });
  });

  it("is shown as a streaming turn under a recognisable operation id", () => {
    const info = daemonStartedTurnInfo(RUNNING);
    expect(info).toEqual({
      sessionId: "s-1",
      operationId: daemonStartedTurnOperationId("turn-4367"),
      clientMessageId: daemonStartedTurnOperationId("turn-4367"),
      turnId: "turn-4367",
      phase: "streaming",
      startedAt: NOW,
      permissionRequestIds: [],
      elicitationRequestIds: [],
    });
    expect(isDaemonStartedTurnOperationId(info.operationId)).toBe(true);
    expect(isDaemonStartedTurnOperationId("op-12")).toBe(false);
  });
});

describe("a live turn named by a transcript snapshot", () => {
  const current = { sessionId: "s1", turnId: "turn-live", startedAt: "2026-09-18T15:00:00.000Z" };

  it("is registered when this app owns no turn in the session", () => {
    expect(daemonStartedTurnFromSnapshot("s1", "turn-live", false, undefined, "now")).toEqual({
      sessionId: "s1", turnId: "turn-live", startedAt: "now",
    });
  });

  it("is ignored while this app owns a turn in the session", () => {
    expect(daemonStartedTurnFromSnapshot("s1", "turn-live", true, undefined, "now")).toBeNull();
  });

  it("is not registered twice, and a snapshot without a live turn registers nothing", () => {
    expect(daemonStartedTurnFromSnapshot("s1", "turn-live", false, current, "now")).toBeNull();
    expect(daemonStartedTurnFromSnapshot("s1", undefined, false, undefined, "now")).toBeNull();
    expect(daemonStartedTurnFromSnapshot("s1", "", false, undefined, "now")).toBeNull();
  });

  it("replaces a tracked turn with a newer live one", () => {
    expect(daemonStartedTurnFromSnapshot("s1", "turn-next", false, current, "now")).toEqual({
      sessionId: "s1", turnId: "turn-next", startedAt: "now",
    });
  });

  it("does not adopt a turn again once its end was reported", () => {
    // A snapshot fetched while the turn was closing still named it live; the
    // second adoption ended it a second time under the same marker id.
    expect(daemonStartedTurnFromSnapshot("s1", "turn-live", false, undefined, "now", "turn-live")).toBeNull();
    expect(daemonStartedTurnFromSnapshot("s1", "turn-next", false, undefined, "now", "turn-live")).toEqual({
      sessionId: "s1", turnId: "turn-next", startedAt: "now",
    });
  });
});
