import { createHash } from "node:crypto";
import type { RunReplayParams, RunReplayResult, RunJournalEvent } from "../vendor/agenc-sdk/index.js";
import type { EffectReview } from "../shared/types.js";

const PAGE_SIZE = 200;
type Payload = Record<string, unknown>;
type Replay = (params: RunReplayParams) => Promise<RunReplayResult>;

/**
 * One recorded attempt of a tool call. A retry reuses the call id, so an
 * attempt is bounded by its own effect intent: it keeps the call's
 * arguments, but never an earlier attempt's result.
 */
interface Attempt {
  call?: RunJournalEvent;
  /** True when `call` was recorded for this attempt, not copied from the one it retries. */
  ownCall: boolean;
  runId?: string;
  stepId?: string;
  /** An effect intent whose outcome has not been recorded yet. */
  intentOpen: boolean;
  result?: RunJournalEvent;
  unknown?: RunJournalEvent;
}

/** Core's journal refused to hand over a complete, contiguous record. */
export class EffectEvidenceGapError extends Error {
  readonly gapKind: string;
  constructor(gapKind: string) {
    super("Core's retained effect evidence is incomplete. Refresh after Core recovery.");
    this.name = "EffectEvidenceGapError";
    this.gapKind = gapKind;
  }
}

function payloadOf(event: RunJournalEvent): Payload | undefined {
  const payload = event.payload;
  return payload !== null && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Payload
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Mirror Core's gate: only a structured review that is no longer pending settles an attempt. */
function isTerminalReview(resolution: unknown): boolean {
  return resolution !== null && typeof resolution === "object" && !Array.isArray(resolution) &&
    typeof (resolution as Payload).workflowStatus === "string" &&
    (resolution as Payload).workflowStatus !== "pending";
}

function attemptKey(runId: string, stepId: string): string {
  return `${runId}\u0000${stepId}`;
}

/**
 * Canonical evidence for pending effect reviews, read from Core's run journal
 * in order. `advance` continues after the last sequence it applied, so a turn
 * end reads only what Core recorded since the previous read. Settled calls are
 * dropped as soon as nothing can still ask for them.
 */
export class EffectReviewJournal {
  readonly runId: string;
  #cursor = 0;
  #partial = false;
  readonly #current = new Map<string, Attempt>();
  readonly #pending = new Map<string, Attempt>();
  #queue: Promise<void> = Promise.resolve();

  constructor(runId: string) {
    this.runId = runId;
  }

  get cursor(): number {
    return this.#cursor;
  }

  /**
   * Core said, on the last page it served, that it read this run from one of
   * the project databases an earlier restart split it into, and left the
   * other's records out (`source.partial`). The replay itself is whole.
   */
  get partial(): boolean {
    return this.#partial;
  }

  /** Read every page Core has after the cursor. Concurrent reads run one after another. */
  advance(replay: Replay): Promise<void> {
    const next = this.#queue.then(() => this.#advance(replay));
    this.#queue = next.catch(() => undefined);
    return next;
  }

  async #advance(replay: Replay): Promise<void> {
    for (;;) {
      const afterSequence = this.#cursor;
      const page = await replay({ runId: this.runId, afterSequence, limit: PAGE_SIZE });
      if (page.source.kind !== "run_journal") throw new EffectEvidenceGapError("unavailable");
      if (page.gap) throw new EffectEvidenceGapError(page.gap.kind);
      // Newer than the vendored SDK's types: read as data.
      const partial = (page.source as { readonly partial?: unknown }).partial;
      this.#partial = partial !== null && typeof partial === "object";
      for (const event of page.events) this.apply(event as RunJournalEvent);
      if (!page.hasMore) return;
      if (this.#cursor <= afterSequence || page.nextAfterSequence <= afterSequence) {
        throw new Error("Core effect evidence cursor did not advance.");
      }
    }
  }

  apply(event: RunJournalEvent): void {
    if (!Number.isSafeInteger(event.sequence) || event.sequence <= this.#cursor) return;
    this.#cursor = event.sequence;
    const payload = payloadOf(event);
    const callId = text(payload?.callId);
    if (payload === undefined || callId === undefined) return;
    const open = this.#current.get(callId);
    switch (event.kind) {
      case "tool_call_started":
        // A call record opens a new attempt. The one exception is an intent
        // already opened for this call, which then receives its own record.
        if (open !== undefined && !open.ownCall && open.result === undefined && open.unknown === undefined) {
          open.call = event;
          open.ownCall = true;
        } else {
          this.#current.set(callId, { call: event, ownCall: true, intentOpen: false });
        }
        return;
      case "effect_intent": {
        const runId = text(payload.runId);
        const stepId = text(payload.stepId);
        if (runId === undefined || stepId === undefined) return;
        if (open !== undefined && open.stepId === undefined && open.result === undefined && open.unknown === undefined) {
          open.runId = runId;
          open.stepId = stepId;
          open.intentOpen = true;
        } else {
          // A retry of the same call: same arguments, no earlier result.
          this.#current.set(callId, { call: open?.call, ownCall: false, runId, stepId, intentOpen: true });
        }
        return;
      }
      case "effect_result":
        if (open !== undefined && open.stepId === text(payload.stepId)) {
          open.intentOpen = false;
          this.#forgetIfSettled(callId, open);
        }
        return;
      case "tool_call_completed":
        if (open === undefined || open.result !== undefined) return;
        open.result = event;
        this.#forgetIfSettled(callId, open);
        return;
      case "effect_unknown_outcome": {
        const runId = text(payload.runId);
        const stepId = text(payload.stepId);
        if (runId === undefined || stepId === undefined || payload.requiresReview !== true) return;
        // The open attempt when it is this step, or one with no step yet.
        // Otherwise the outcome belongs to another attempt of the same call,
        // which keeps the call's arguments and has no recorded result.
        const target: Attempt = open !== undefined && (open.stepId === undefined || open.stepId === stepId)
          ? open
          : { call: open?.call, ownCall: false, intentOpen: false };
        target.runId = runId;
        target.stepId = stepId;
        target.intentOpen = false;
        target.unknown = event;
        this.#pending.set(attemptKey(runId, stepId), target);
        return;
      }
      case "effect_review_resolved": {
        const runId = text(payload.runId);
        const stepId = text(payload.stepId);
        if (runId !== undefined && stepId !== undefined && isTerminalReview(payload.resolution)) {
          this.#pending.delete(attemptKey(runId, stepId));
        }
        return;
      }
      default:
        return;
    }
  }

  #forgetIfSettled(callId: string, attempt: Attempt): void {
    if (attempt.result !== undefined && !attempt.intentOpen && attempt.unknown === undefined &&
      this.#current.get(callId) === attempt) {
      this.#current.delete(callId);
    }
  }

  /** Pending reviews in the order Core recorded them. */
  reviews(): EffectReview[] {
    return [...this.#pending.values()]
      .filter((attempt): attempt is Attempt & { unknown: RunJournalEvent; runId: string; stepId: string } =>
        attempt.unknown !== undefined && attempt.runId !== undefined && attempt.stepId !== undefined)
      .sort((left, right) => left.unknown.sequence - right.unknown.sequence)
      .map(attempt => effectReview(this.runId, attempt));
  }
}

function effectReview(
  runId: string,
  attempt: Attempt & { unknown: RunJournalEvent; runId: string; stepId: string },
): EffectReview {
  const { unknown, call, result } = attempt;
  const unknownPayload = payloadOf(unknown) ?? {};
  const callPayload = call === undefined ? undefined : payloadOf(call);
  const resultPayload = result === undefined ? undefined : payloadOf(result);
  // Hash the exact recorded events, including the raw result, before display formatting.
  const evidence = JSON.stringify({ version: 1, runId, unknown, call: call ?? null, result: result ?? null });
  const evidenceSha256 = createHash("sha256").update(evidence, "utf8").digest("hex");
  const recordedAt = text(unknown.timestamp) ?? text(unknownPayload.recordedAt);
  return {
    ...(recordedAt !== undefined ? { recordedAt } : {}),
    attempt: {
      runId: attempt.runId,
      stepId: attempt.stepId,
      unknownEventId: unknown.eventId,
      unknownSequence: unknown.sequence,
    },
    toolCallId: String(unknownPayload.callId),
    toolName: String(unknownPayload.toolName ?? "Unknown tool"),
    arguments: callPayload === undefined
      ? "No tool call was recorded."
      : typeof callPayload.args === "string" ? callPayload.args : JSON.stringify(callPayload.args ?? null, null, 2),
    output: resultPayload === undefined
      ? "No tool result was recorded."
      : typeof resultPayload.result === "string" ? resultPayload.result : JSON.stringify(resultPayload.result ?? null, null, 2),
    reason: String(unknownPayload.reason ?? "The tool outcome is unknown."),
    evidenceRef: `desktop-effect-review:sha256:${evidenceSha256}`,
    evidenceSha256,
    evidence,
  };
}

/** Protocol 1.20 lets a review name the exact attempt; older Core cannot check it. */
export function supportsExactEffectReview(protocolVersion: string | undefined): boolean {
  const match = /^(\d+)\.(\d+)\./.exec(protocolVersion ?? "");
  if (match === null) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > 1 || (major === 1 && minor >= 20);
}

/** Replay a run's retained canonical evidence from the start. */
export async function readEffectReviews(runId: string, replay: Replay): Promise<EffectReview[]> {
  const journal = new EffectReviewJournal(runId);
  await journal.advance(replay);
  return journal.reviews();
}
