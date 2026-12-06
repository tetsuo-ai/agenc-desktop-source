interface IdentifiedQueuedPrompt {
  readonly id: string;
}

export interface QueuedPromptDrain<T extends IdentifiedQueuedPrompt> {
  readonly sessionId: string;
  readonly prompt: T;
}

export interface QueuedPromptBlocklist {
  has(sessionId: string): boolean;
}

/**
 * Release latches for completed turns and choose the next prompt to drain.
 *
 * Both operations deliberately happen in one synchronous call. A latch is
 * stored in a ref, so deleting it does not cause React to render again. If
 * cleanup and selection are split across effects, a prompt queued for an
 * idle session can be skipped once and remain stranded indefinitely.
 */
export function nextQueuedPrompt<T extends IdentifiedQueuedPrompt>(
  queues: Readonly<Record<string, readonly T[]>>,
  submissionLatches: Set<string>,
  isSessionBusy: (sessionId: string) => boolean,
  blockedSessions?: QueuedPromptBlocklist,
): QueuedPromptDrain<T> | null {
  for (const sessionId of submissionLatches) {
    if (!isSessionBusy(sessionId)) submissionLatches.delete(sessionId);
  }

  for (const [sessionId, prompts] of Object.entries(queues)) {
    const prompt = prompts[0];
    if (prompt === undefined) continue;
    if (
      submissionLatches.has(sessionId) ||
      isSessionBusy(sessionId) ||
      blockedSessions?.has(sessionId) === true
    ) {
      continue;
    }
    return { sessionId, prompt };
  }

  return null;
}
