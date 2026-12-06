import type { ActiveTurnInfo, TurnResultInfo } from "../shared/types.js";
import {
  APPROVAL_DENIED_ABORT_REASON,
  isCancellationReason,
  type InspectedTurnNotification,
} from "./turn-notification.js";

/**
 * A turn the daemon started on its own in a session this app did not prompt:
 * a child agent's report waking its parent, a queued mailbox message, a
 * resume. Without tracking it the app shows the session idle while the daemon
 * refuses every new prompt with TURN_IN_PROGRESS.
 */
export interface DaemonStartedTurn {
  readonly sessionId: string;
  readonly turnId: string;
  readonly startedAt: string;
}

export type DaemonStartedTurnTransition =
  | { readonly kind: "started"; readonly turn: DaemonStartedTurn }
  | {
      readonly kind: "ended";
      readonly turn: DaemonStartedTurn;
      readonly result: TurnResultInfo;
    }
  | null;

interface TerminalStatus {
  readonly code: number;
  readonly message?: string;
}

const OPERATION_PREFIX = "daemon-turn:";

export function daemonStartedTurnOperationId(turnId: string): string {
  return `${OPERATION_PREFIX}${turnId}`;
}

export function isDaemonStartedTurnOperationId(operationId: string): boolean {
  return operationId.startsWith(OPERATION_PREFIX);
}

/**
 * A transcript snapshot that names a live turn this app did not start is the
 * first the app hears of it when the turn began before the app (re)attached:
 * a turn the daemon continued after its own restart, a routine, a child
 * agent's wake-up. No turn_started notification follows, so the session
 * showed idle while the daemon refused every prompt as busy. Returns the
 * daemon-started turn to register, or null when this app owns a turn in the
 * session or already tracks this one.
 */
export function daemonStartedTurnFromSnapshot(
  sessionId: string,
  liveTurnId: string | undefined,
  ownsTurn: boolean,
  current: DaemonStartedTurn | undefined,
  now: string,
  endedTurnId?: string,
): DaemonStartedTurn | null {
  if (liveTurnId === undefined || liveTurnId.length === 0 || ownsTurn) return null;
  if (current?.turnId === liveTurnId) return null;
  // A snapshot taken while the turn was closing can still name it live. Its
  // terminal marker is already in the transcript; adopting it again would
  // end it a second time and stack a duplicate marker under the same id.
  if (endedTurnId !== undefined && endedTurnId === liveTurnId) return null;
  return { sessionId, turnId: liveTurnId, startedAt: now };
}

/** The active-turn shape the renderer already knows how to display. */
export function daemonStartedTurnInfo(turn: DaemonStartedTurn): ActiveTurnInfo {
  const operationId = daemonStartedTurnOperationId(turn.turnId);
  return {
    sessionId: turn.sessionId,
    operationId,
    clientMessageId: operationId,
    turnId: turn.turnId,
    phase: "streaming",
    startedAt: turn.startedAt,
    permissionRequestIds: [],
    elicitationRequestIds: [],
  };
}

function ended(
  turn: DaemonStartedTurn,
  stopReason: TurnResultInfo["stopReason"],
  exitCode: number,
  finalMessage: string,
): DaemonStartedTurnTransition {
  return { kind: "ended", turn, result: { stopReason, exitCode, finalMessage } };
}

/**
 * Decide what an unowned notification means for the session's daemon-started
 * turn. `allowStart` is false while this app owns a turn in the session: an
 * identity-less event of our own turn must not register as a foreign one.
 */
export function daemonStartedTurnTransition(
  current: DaemonStartedTurn | undefined,
  sessionId: string,
  raw: InspectedTurnNotification,
  terminal: TerminalStatus | null,
  now: string,
  allowStart = true,
): DaemonStartedTurnTransition {
  if (raw.turnStarted && raw.turnId !== undefined) {
    if (current?.turnId === raw.turnId || !allowStart) return null;
    return {
      kind: "started",
      turn: { sessionId, turnId: raw.turnId, startedAt: now },
    };
  }
  if (current === undefined) return null;
  if (raw.turnId !== undefined && raw.turnId !== current.turnId) return null;
  if (raw.eventType === "turn_aborted") {
    const reason =
      typeof raw.payload?.reason === "string" ? raw.payload.reason : "";
    // A denied permission request is the user's stop, like a cancellation.
    return isCancellationReason(reason) || reason === APPROVAL_DENIED_ABORT_REASON ||
      reason === "daemon_shutdown" || reason === "process_killed"
      ? ended(current, "stopped", 130, reason)
      : ended(current, "errored", 1, reason);
  }
  if (terminal === null) return null;
  if (terminal.code === 0) return ended(current, "completed", 0, "");
  if (terminal.code === 130) {
    return ended(current, "stopped", 130, terminal.message ?? "");
  }
  return ended(current, "errored", terminal.code, terminal.message ?? "");
}
