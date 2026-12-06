/**
 * Test recorder for the timeline's turn model. Off unless the app starts
 * with AGENC_DESKTOP_TURN_RECORD naming a file: then every turn event the
 * renderer gets, and the type of every raw Core notification of a turn, is
 * appended to it as one JSON line. The e2e uses it to record real Core
 * streams that the reducer tests replay. Never on in a normal run.
 */

import { appendFileSync } from "node:fs";

import type { IpcEvent } from "../shared/types.js";

const RECORDED_KINDS = new Set<IpcEvent["kind"]>([
  "turn-event",
  "turn-result",
  "turn-error",
  "turn-state",
  "permission-request",
  "permission-resolved",
]);

function target(): string | null {
  const file = process.env.AGENC_DESKTOP_TURN_RECORD;
  return file !== undefined && file.length > 0 ? file : null;
}

function append(line: unknown): void {
  const file = target();
  if (file === null) return;
  try {
    appendFileSync(file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
  } catch {
    // A test aid: a failed write never touches the turn.
  }
}

export function recordTurnTraffic(event: IpcEvent): void {
  if (target() === null || !RECORDED_KINDS.has(event.kind)) return;
  append({ at: Date.now(), ipc: event });
}

export function recordRawTurnEvent(raw: {
  readonly method?: string;
  readonly eventType?: string;
}): void {
  if (target() === null) return;
  append({ at: Date.now(), raw: { method: raw.method, eventType: raw.eventType } });
}

/**
 * The whole raw notification, only when AGENC_DESKTOP_TURN_RECORD_RAW=1 is
 * set as well: the e2e reads what Core sent on the wire.
 */
export function recordRawTurnMessage(message: unknown): void {
  if (target() === null || process.env.AGENC_DESKTOP_TURN_RECORD_RAW !== "1") return;
  append({ at: Date.now(), wire: message });
}

/** A reopened chat's schema 3 turns, as the main process read them (test record only). */
export function recordTranscriptTurns(sessionId: string, turns: unknown): void {
  if (target() === null || turns === undefined) return;
  append({ at: Date.now(), transcriptTurns: { sessionId, turns } });
}
