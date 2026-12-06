/**
 * How often Market reads the same thing again by itself (0.1.20 D4).
 *
 * On 2026-11-30 0.1.19, with Market open, sent the marketplace's
 * Solana proxy 76 to 112 accepted and 100 to 281 refused requests a minute
 * (its limit is 2 a second): a delivered job's payment terms were read again
 * every 5 seconds for as long as they could not be read, and Hire's rows every
 * 1.5 seconds while a record was loading. Every read the panel repeats by
 * itself, on a timer, after a failure or while something shows as loading,
 * keeps to these rules:
 *
 *  - no item is read again by itself sooner than `READ_GAP_MS` after its last read;
 *  - a read that failed (or came back still loading) waits 5 s, then 10 s,
 *    doubling up to 2 minutes, and goes back to its normal pace on success;
 *  - one read per item is in flight at a time (each caller keeps its own flag).
 *
 * A read the person asks for (Try again, a press) is not held back.
 */
export const READ_GAP_MS = 10_000;
export const BACKOFF_FIRST_MS = 5_000;
export const BACKOFF_MAX_MS = 120_000;

/** The back-off after `failures` failed reads in a row: 0 for none, then 5 s doubling to 2 minutes. */
export function backoffMs(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** Math.min(failures - 1, 16));
}

/** The wait before an automatic read again: its normal pace, the back-off, never under `READ_GAP_MS`. */
export function rereadMs(normalMs: number, failures: number): number {
  return Math.max(READ_GAP_MS, normalMs, backoffMs(failures));
}
