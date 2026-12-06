import type { SessionProjection } from "./sessionProjection.js";

export const RESYNC_RETRY_BASE_MS = 250;
export const RESYNC_RETRY_MAX_MS = 8_000;

/** Deterministic bounded backoff; one desktop process does not need jitter. */
export function resyncRetryDelay(failureCount: number): number {
  const exponent = Math.max(0, Math.min(30, Math.floor(failureCount) - 1));
  return Math.min(
    RESYNC_RETRY_MAX_MS,
    RESYNC_RETRY_BASE_MS * 2 ** exponent,
  );
}

export function projectionResyncSignature(
  projection: SessionProjection,
): string | null {
  const reason = projection.needsResync;
  if (reason === undefined) return null;
  return `${reason.code}:${reason.message}:${projection.appliedCursor ?? "none"}:${projection.hydration.buffered.length}:${projection.resyncVersion}`;
}
