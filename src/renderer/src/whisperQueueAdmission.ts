/** Report only a completed synchronous enqueue, never an immediate send. */
export interface QueuedPromptAdmissionObserver {
  readonly onQueued: () => void;
}

export const WHISPER_PENDING_MESSAGE_LIMIT = 5;

/**
 * Account for enqueues before React commits the updated queue snapshot.
 * The caller creates and uses this observer in the same synchronous admission.
 * Immediate sends and rejected submissions do not consume pending capacity.
 */
export function whisperQueueAdmission(
  counts: Map<string, number>,
  sessionId: string,
  committedQueueLength: number,
): QueuedPromptAdmissionObserver | null {
  if ((counts.get(sessionId) ?? committedQueueLength) >= WHISPER_PENDING_MESSAGE_LIMIT) return null;
  let queued = false;
  return { onQueued: () => {
    if (queued) return;
    queued = true;
    counts.set(sessionId, (counts.get(sessionId) ?? committedQueueLength) + 1);
  } };
}
