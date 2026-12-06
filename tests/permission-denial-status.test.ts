import { describe, expect, it } from "vitest";

import { daemonStartedTurnTransition } from "../src/main/daemon-started-turns.js";
import { inspectTurnNotification, toUiTurnEventFromNotification } from "../src/main/turn-notification.js";
import { promptEventFromNotification, terminalStatusFromNotification } from "../src/vendor/agenc-sdk/events.js";

/**
 * Core ends a turn the user stopped (a Stop, or a denied permission request)
 * with turn_aborted and projects it to event.agent_status with the terminal
 * embedded. An idle agent is not a completed turn: the Desktop reads the
 * embedded terminal first, for its own turns and for daemon-started ones.
 */

/** event.agent_status exactly as Core's notificationFromDaemonEvent projects a denial. */
function deniedStatus(runStatus: "stopped" | "completed") {
  return {
    jsonrpc: "2.0",
    method: "event.agent_status",
    params: {
      sessionId: "session-1", agentId: "session-1", eventId: "denied-1", turnId: "turn-1",
      status: "idle", runStatus, message: "approval_denied",
      turnEvent: { type: "turn_aborted", payload: { turnId: "turn-1", reason: "approval_denied" } },
    },
  };
}

describe("the denial status projection", () => {
  it.each(["stopped", "completed"] as const)("reads a projected denial (runStatus %s) as a stop", (runStatus) => {
    expect(terminalStatusFromNotification(deniedStatus(runStatus))).toEqual({ code: 130, message: "approval_denied" });
  });

  it("ends a turn the Desktop did not start as stopped", () => {
    const message = deniedStatus("stopped");
    const transition = daemonStartedTurnTransition(
      { sessionId: "session-1", turnId: "turn-1", startedAt: "2026-09-22T00:00:00.000Z" },
      "session-1",
      inspectTurnNotification(message),
      terminalStatusFromNotification(message),
      "2026-09-22T00:00:01.000Z",
    );
    expect(transition).toMatchObject({ kind: "ended", result: { stopReason: "stopped", exitCode: 130 } });
  });

  it("ends a daemon-started turn on the bare turn_aborted approval_denied as stopped", () => {
    const message = {
      method: "event.session_event",
      params: { sessionId: "session-1", turnId: "turn-1", event: { type: "turn_aborted", payload: { turnId: "turn-1", reason: "approval_denied" } } },
    };
    const transition = daemonStartedTurnTransition(
      { sessionId: "session-1", turnId: "turn-1", startedAt: "2026-09-22T00:00:00.000Z" },
      "session-1",
      inspectTurnNotification(message),
      terminalStatusFromNotification(message),
      "2026-09-22T00:00:01.000Z",
    );
    expect(transition).toMatchObject({ kind: "ended", result: { stopReason: "stopped", exitCode: 130 } });
  });
});


describe("the daemon's status notification for a turn the user ended", () => {
  const status = (message: string) => ({
    jsonrpc: "2.0",
    method: "event.agent_status",
    params: { sessionId: "session-1", turnId: "turn-1", sequence: 12, status: "idle", runStatus: "stopped", message },
  });
  const ui = (notification: ReturnType<typeof status>) =>
    toUiTurnEventFromNotification(inspectTurnNotification(notification), promptEventFromNotification(notification));

  it("shows no raw reason line for a denial or a Stop", () => {
    expect(ui(status("approval_denied"))).toBeNull();
    expect(ui(status("interrupted"))).toBeNull();
  });

  it("still shows other status text", () => {
    expect(ui(status("waiting for the provider"))).toMatchObject({ type: "status", text: "waiting for the provider" });
  });
});
