import { backoffMs } from "./components/market/readPace.js";

/** Reads that only feed the sidebar badge and Waiting for you: at most this often while Market is on screen. */
export const BADGE_READ_MIN_MS = 20_000;
/** The same reads while Market is not on screen. */
export const BADGE_READ_AWAY_MS = 120_000;

/**
 * The gap between two wallet-event reads for the badge (0.1.29): the server's panel pace but never under 20 s
 * while Market is on screen, 120 s while it is not, and longer while reads fail (`backoffMs`).
 */
export function badgeGapMs(looking: boolean, serverMs: number, failures: number): number {
  const base = looking ? Math.max(BADGE_READ_MIN_MS, serverMs) : BADGE_READ_AWAY_MS;
  return Math.max(base, backoffMs(failures));
}

/** The gap for what the person must see or act on (approval requests, a take or submit that did not go through). */
export const PERSON_READ_GAP_MS = 2_000;
/** How long after a yes on a work card its overview events count as person-facing. */
export const DECISION_WATCH_MS = 3 * 60_000;

let decisionsOpen = 0;
let decisionEndedAt = Number.NEGATIVE_INFINITY;
/** A yes or no on a work card went to the wallet: what comes back for it is read at once until `end`, then for a while. */
export function beginDecisionWatch(): () => void {
  decisionsOpen++;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    decisionsOpen--;
    decisionEndedAt = Date.now();
  };
}
/** True while a work decision is out or ended less than `DECISION_WATCH_MS` ago. */
export function decisionWatched(now: number = Date.now()): boolean {
  return decisionsOpen > 0 || now - decisionEndedAt < DECISION_WATCH_MS;
}

export interface ReadGate {
  /**
   * A wallet event: reads now when the gap has passed, else once when it has (many calls give one read).
   * `soon` is for what the person must see: the gap is `PERSON_READ_GAP_MS`, and it moves a later waiting read up.
   */
  request(soon?: boolean): void;
  /** The gap may have become shorter (Market came on screen): a waiting timer moves up, never back. */
  rearm(): void;
  /** A person's action: reads at once, whatever the gap. */
  now(): void;
  /** The window came back: one read when an event came in while it was hidden. */
  shown(): void;
  stop(): void;
}

/**
 * Holds event-started reads to a gap measured from the start of the last read, none while the window is hidden.
 * `run` does the read; the gate only decides when.
 */
export function createReadGate(options: {
  readonly run: () => void;
  readonly gapMs: () => number;
  readonly visible: () => boolean;
  readonly now?: () => number;
}): ReadGate {
  const clock = options.now ?? Date.now;
  let last = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let dueAt = 0;
  let missed = false;
  let stopped = false;
  const go = (): void => {
    if (stopped) return;
    missed = false;
    last = clock();
    options.run();
  };
  const request = (soon = false): void => {
    if (stopped) return;
    if (timer !== null && !soon) return;
    if (!options.visible()) {
      missed = true;
      return;
    }
    const wait = last + (soon ? Math.min(PERSON_READ_GAP_MS, options.gapMs()) : options.gapMs()) - clock();
    if (timer !== null) {
      if (clock() + wait >= dueAt) return;
      clearTimeout(timer);
      timer = null;
    }
    if (wait <= 0) {
      go();
      return;
    }
    dueAt = clock() + wait;
    timer = setTimeout(() => {
      timer = null;
      request(soon);
    }, wait);
  };
  return {
    request,
    rearm() {
      if (stopped || timer === null) return;
      const due = last + options.gapMs();
      if (due >= dueAt) return;
      clearTimeout(timer);
      timer = null;
      request();
    },
    now() {
      if (stopped) return;
      if (timer !== null) { clearTimeout(timer); timer = null; }
      go();
    },
    shown() {
      if (stopped || !missed || !options.visible()) return;
      if (timer !== null) { clearTimeout(timer); timer = null; }
      go();
    },
    stop() {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}

/**
 * Whether a window that came back (or got focus) reads the panel now: when the timer slept, or the last read began
 * more than the panel's pace ago (the server's 20 s or more, longer while reads fail). Focus flicker, such as
 * switching between windows every few seconds, was a fresh read each time at a 5 s gap (0.1.29 mktvis).
 */
export function shownReadDue(now: number, lastReadAt: number, sleeping: boolean, paceMs: number): boolean {
  return sleeping || now - lastReadAt >= paceMs;
}
