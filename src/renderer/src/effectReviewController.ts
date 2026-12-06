import type { EffectRecordRefusal, EffectReview, EffectReviewRecord } from "../../shared/types.js";
import { effectReviewCommand, effectReviewKey } from "./effectReviewCommand.js";
import type { ResolveToolCallCommand } from "./resolveCommand.js";

/**
 * Dispatched on window after any tool-call resolution outcome, with
 * `detail.sessionId`, so the card reads Core again after a typed /resolve.
 */
export const EFFECT_REVIEWS_CHANGED = "agenc:effect-reviews-changed";

export interface EffectReviewState {
  /** Pending reviews Core reported, oldest first. Empty while a turn runs. */
  readonly reviews: readonly EffectReview[];
  /** The review whose answer is being sent. */
  readonly sendingKey: string | null;
  /** Reading Core's recorded evidence failed; a refresh tries again. */
  readonly readFailed: boolean;
  /**
   * How much of the chat's action record Core read (chat look only; always
   * "whole" with the switch off): "partial" when Core read a record an earlier
   * restart split and said so, "split" when Core refuses such a record.
   */
  readonly record: EffectReviewRecord["record"];
  /** "split" only: why Core refused the record, when it said and this app knows the reason. */
  readonly reason: EffectRecordRefusal | null;
  /** Core did not record the last answer. */
  readonly sendFailed: boolean;
}

export const EMPTY_EFFECT_REVIEW_STATE: EffectReviewState = {
  reviews: [],
  sendingKey: null,
  readFailed: false,
  sendFailed: false,
  record: "whole",
  reason: null,
};

export interface EffectReviewIo {
  /**
   * Null when this Core cannot check an exact attempt: no card is shown. A
   * bare list is a whole record; the chat look's read says how much it is.
   */
  read(sessionId: string): Promise<readonly EffectReview[] | EffectReviewRecord | null>;
  /** True only when Core recorded the answer. */
  resolve(command: ResolveToolCallCommand): Promise<boolean>;
}

/**
 * The effect review card's state for one session. A read or an answer only
 * changes the list it started from: a turn start, a newer read or the view
 * closing makes an older result inert. After every answer, whatever Core
 * said, the list is read again from Core.
 */
export class EffectReviewController {
  readonly #sessionId: string;
  readonly #io: EffectReviewIo;
  readonly #emit: (state: EffectReviewState) => void;
  #state: EffectReviewState = EMPTY_EFFECT_REVIEW_STATE;
  #generation = 0;
  #running: boolean;
  #disposed = false;

  constructor(
    sessionId: string,
    io: EffectReviewIo,
    emit: (state: EffectReviewState) => void,
    running: boolean,
  ) {
    this.#sessionId = sessionId;
    this.#io = io;
    this.#emit = emit;
    this.#running = running;
    if (!running) void this.refresh();
  }

  get state(): EffectReviewState {
    return this.#state;
  }

  setRunning(running: boolean): void {
    if (this.#disposed || running === this.#running) return;
    this.#running = running;
    if (running) {
      // A new turn can settle or replace what was listed; read again at its end.
      this.#generation += 1;
      this.#set({ reviews: [], readFailed: false, sendFailed: false, record: "whole", reason: null });
    } else {
      void this.refresh();
    }
  }

  async refresh(): Promise<void> {
    if (this.#disposed || this.#running) return;
    const generation = ++this.#generation;
    let read: readonly EffectReview[] | EffectReviewRecord | null;
    try {
      read = await this.#io.read(this.#sessionId);
    } catch {
      if (this.#current(generation)) this.#set({ reviews: [], readFailed: true, record: "whole", reason: null });
      return;
    }
    if (!this.#current(generation)) return;
    if (read === null || isReviewList(read)) this.#set({ reviews: read ?? [], readFailed: false, record: "whole", reason: null });
    else this.#set({ reviews: read.reviews, readFailed: false, record: read.record, reason: read.record === "split" ? read.reason ?? null : null });
  }

  async answer(
    review: EffectReview,
    disposition: ResolveToolCallCommand["disposition"],
  ): Promise<void> {
    if (this.#disposed || this.#running || this.#state.sendingKey !== null) return;
    const key = effectReviewKey(review);
    if (!this.#state.reviews.some((item) => effectReviewKey(item) === key)) return;
    this.#set({ sendingKey: key, sendFailed: false });
    let recorded = false;
    try {
      recorded = await this.#io.resolve(effectReviewCommand(review, disposition));
    } catch {
      recorded = false;
    }
    // A view closed while the answer was sent: the next view reads Core.
    if (this.#disposed) return;
    // Remove only the answered record: the key names its exact attempt and
    // evidence, so a newer attempt of the same call stays listed. A read
    // that raced the answer may still list it; Core has recorded it now.
    this.#set({
      sendingKey: null,
      sendFailed: !recorded,
      ...(recorded
        ? { reviews: this.#state.reviews.filter((item) => effectReviewKey(item) !== key) }
        : {}),
    });
    await this.refresh();
  }

  dispose(): void {
    this.#disposed = true;
    this.#generation += 1;
  }

  #current(generation: number): boolean {
    return !this.#disposed && !this.#running && generation === this.#generation;
  }

  #set(patch: Partial<EffectReviewState>): void {
    this.#state = { ...this.#state, ...patch };
    this.#emit(this.#state);
  }
}

function isReviewList(read: readonly EffectReview[] | EffectReviewRecord): read is readonly EffectReview[] {
  return Array.isArray(read);
}
