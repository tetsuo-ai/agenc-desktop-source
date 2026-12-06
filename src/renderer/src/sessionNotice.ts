import { DAEMON_STOPPED_TURN_NOTICE, type IpcEvent } from "../../shared/types.js";
import { isOutsideChatId } from "../../shared/outsideAgents.js";
import { modelRefused } from "../../shared/providerWait.js";
import { isTurnBusy, isTurnInterruption, type SessionTurnState, type TranscriptItem } from "./sessionProjection.js";

export interface SessionNotice {
  readonly tone: "info" | "error" | "pending";
  readonly text: string;
  readonly sessionId?: string;
  readonly operationId?: string;
  readonly turnId?: string;
  readonly kind?: "generic-cancellation";
}

const GENERIC_CANCELLATION =
  "The request was cancelled before the agent answered. Send the message again.";

function sameInterruptedTurn(
  notice: SessionNotice,
  sessionId: string,
  operationId?: string,
  turnId?: string,
): boolean {
  if (notice.sessionId !== sessionId) return false;
  if (notice.operationId !== undefined && operationId !== undefined) {
    return notice.operationId === operationId;
  }
  return notice.turnId !== undefined && notice.turnId === turnId;
}

function resumedTurn(
  notice: SessionNotice,
  sessionId: string,
  operationId?: string,
  turnId?: string,
): boolean {
  return notice.sessionId === sessionId && notice.turnId !== undefined &&
    notice.turnId === turnId && operationId !== undefined &&
    operationId !== notice.operationId;
}

/** Turn errors arrive wrapped in transport prose; keep the first useful sentence. */
export function cleanTurnError(message: string): string {
  const body = message.replace(/^[A-Za-z]*(Rpc)?Error:\s*/, "").trim();
  const sentence = body.split(/(?<=\.)\s+(?=[A-Z])/)[0] ?? body;
  const short = sentence.replace(/\s*Run `[^`]*`.*$/i, "").trim();
  return short.length > 180 ? `${short.slice(0, 178)}…` : short;
}

/**
 * Whether a turn's own end line in the chat look says this error's words (TurnEndNotice). An outside
 * agent's turn always ends on such a line. A Core turn the error names ends on its Failed line with them,
 * except an interruption (that line says Interrupted) and a refused model (that line says Model unavailable
 * and the model): their words are not on the line.
 */
function saidOnTurnLine(event: Extract<IpcEvent, { kind: "turn-error" }>): boolean {
  if (isOutsideChatId(event.sessionId)) return true;
  if (event.turnId === undefined && event.operationId === undefined) return false;
  if (event.code === "DAEMON_DISCONNECTED" || event.message === DAEMON_STOPPED_TURN_NOTICE) return false;
  return !modelRefused(`${event.code ?? ""} ${event.message}`);
}

/** The same callback used by App's IPC listener, kept independent of React. */
export function sessionNoticeAfterTurnEvent(
  current: SessionNotice | null,
  event: IpcEvent,
  /** The chat look draws each turn ending on a line that says why it failed (timeline switch on). */
  options: { readonly turnLines?: boolean } = {},
): SessionNotice | null {
  if (event.kind === "turn-error") {
    // That line already says it: the same words again under the chat would be a second line.
    if (options.turnLines === true && saidOnTurnLine(event)) return current;
    if (event.message === DAEMON_STOPPED_TURN_NOTICE) {
      return current?.kind === "generic-cancellation" &&
        sameInterruptedTurn(current, event.sessionId, event.operationId, event.turnId)
        ? null : current;
    }
    if (event.code === "REQUEST_CANCELLED" && event.message === GENERIC_CANCELLATION) {
      return { tone: "error", text: cleanTurnError(event.message),
        kind: "generic-cancellation", sessionId: event.sessionId,
        ...(event.operationId !== undefined ? { operationId: event.operationId } : {}),
        ...(event.turnId !== undefined ? { turnId: event.turnId } : {}) };
    }
    return { tone: "error", text: cleanTurnError(event.message) };
  }
  if (current?.kind === "generic-cancellation") {
    if (event.kind === "turn-state" && resumedTurn(current, event.turn.sessionId,
      event.turn.operationId, event.turn.turnId)) return null;
    if (event.kind === "turn-result" && event.result.stopReason === "completed" &&
      resumedTurn(current, event.sessionId, event.operationId, event.turnId)) return null;
  }
  return current;
}

export function sessionNoticeAfterTranscript(
  current: SessionNotice | null,
  sessionId: string,
  items: readonly TranscriptItem[],
  turn?: SessionTurnState,
): SessionNotice | null {
  if (current?.kind !== "generic-cancellation" || current.sessionId !== sessionId) return current;
  if (turn !== undefined && (
    (isTurnBusy(turn) && resumedTurn(current, sessionId, turn.operationId, turn.turnId)) ||
    (turn.lastOutcome?.outcome === "completed" && resumedTurn(current, sessionId,
      turn.lastOutcome.operationId, turn.lastOutcome.turnId))
  )) return null;
  if (items.some(item => item.kind === "error" && isTurnInterruption(item) &&
    sameInterruptedTurn(current, sessionId, item.operationId, item.turnId))) return null;
  if (items.some(item => item.kind === "turn-result" && item.stopReason === "completed" &&
    resumedTurn(current, sessionId, item.operationId, item.turnId))) return null;
  return current;
}
