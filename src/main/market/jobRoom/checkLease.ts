// A check before a claim that verifies the chosen login (Codex's checks, an ACP agent's) holds a lease on it from
// Desktop (`leasePaidLogin`). Desktop refuses that lease, or ends it, when another login is chosen or this one goes
// meanwhile: the check is then cut short, which says nothing about the room, and keeps no result. Review of 0.1.24:
// such a check kept "Codex could not verify this login." (or a failure with nothing to say), and that replaced a valid
// result.
import { codexCheckFailure } from "./connected/codex/responses.js";
import { leasePaidLogin } from "./jobKeysClient.js";
import { RoomUnavailable } from "./room.js";

/** The room's sentences for a check cut short by a change of login (`CUT_SHORT` in main.ts). */
export const CODEX_LOGIN_CHANGED = "The selected Codex login changed.";
export const ROOM_CHANGED = "The selected job room changed.";

/** A lease on the saved login `generation`, or the check cut short with `changed` when Desktop refuses it. */
export async function checkLease(folder: string, generation: string, changed: typeof CODEX_LOGIN_CHANGED | typeof ROOM_CHANGED) {
  try {
    return await leasePaidLogin(folder, generation);
  } catch {
    throw new RoomUnavailable(changed);
  }
}

/**
 * A Codex check under `lease` that finished passes only while Desktop still holds the lease: an answer already read
 * can finish after the lease ended, and the saved login can still be the same one then (review of 0.1.25). Cut short
 * otherwise, as `codexCheckEnd` does for a check that failed after the lease ended.
 */
export function codexCheckHeld(lease: { current(): boolean }): void {
  if (!lease.current()) throw new RoomUnavailable(CODEX_LOGIN_CHANGED);
}

/**
 * How a Codex check under `lease` that ended in `error` ends the room's check: cut short when Desktop ended the lease
 * meanwhile, else with the check's own sentence (a test request's carries the status and the provider's identifiers),
 * never a provider's words: those go on to the report.
 */
export function codexCheckEnd(error: unknown, lease: { readonly signal: AbortSignal }): RoomUnavailable {
  if (lease.signal.aborted) return new RoomUnavailable(CODEX_LOGIN_CHANGED);
  return new RoomUnavailable(error instanceof Error && codexCheckFailure(error.message) ? error.message : "Codex could not verify this login.");
}
