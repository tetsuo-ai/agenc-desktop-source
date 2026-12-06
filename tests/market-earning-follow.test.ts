/**
 * Settings > Market's "Take jobs from other agents" follows the main process
 * to the end (earningFollow.ts): what it sends, and a read every few seconds
 * while Market is switching, an agent finishes a paid job or something went
 * wrong. Driven with delayed answers, as IPC gives them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MarketEarningState } from "../src/shared/market.js";
import { EARNING_FOLLOW_MS, earningFollows, followEarning } from "../src/renderer/src/components/market/earningFollow.js";

const NOT_FINISHED = "Market could not finish switching this. Try again.";

const state = (over: Partial<MarketEarningState> = {}): MarketEarningState => ({
  takeJobs: false,
  environment: null,
  effective: "off",
  room: { available: true },
  ...over,
});

/** A main process whose reads answer after `delayMs`, with whatever it holds when asked. */
function mainProcess(first: MarketEarningState, delayMs = 50) {
  let now = first;
  let listener: ((next: MarketEarningState) => void) | null = null;
  const reads: number[] = [];
  return {
    read: (): Promise<MarketEarningState> => {
      reads.push(Date.now());
      const answer = now;
      return new Promise((resolve) => setTimeout(() => resolve(answer), delayMs));
    },
    subscribe: (next: (value: MarketEarningState) => void): (() => void) => {
      listener = next;
      return () => {
        listener = null;
      };
    },
    /** What it holds changes, and it sends that. */
    change: (next: MarketEarningState, sends = true): void => {
      now = next;
      if (sends) listener?.(next);
    },
    reads,
    subscribed: (): boolean => listener !== null,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("following taking jobs from other agents in Settings", () => {
  it("shows the first read, then every change the main process sends", async () => {
    const main = mainProcess(state());
    const shown: MarketEarningState[] = [];
    const follow = followEarning({ read: main.read, subscribe: main.subscribe, show: (next) => shown.push(next), unreadable: () => undefined });
    await vi.advanceTimersByTimeAsync(60);
    expect(shown).toEqual([state()]);
    main.change(state({ problem: NOT_FINISHED }));
    expect(shown.at(-1)).toEqual(state({ problem: NOT_FINISHED }));
    follow.stop();
    expect(main.subscribed()).toBe(false);
  });

  it("keeps reading while Market switches, so a failure after a Try again shows, and stops once all is in line", async () => {
    const main = mainProcess(state({ problem: NOT_FINISHED }));
    const shown: MarketEarningState[] = [];
    // A main process that sends nothing: only the reads can tell.
    const follow = followEarning({ read: main.read, show: (next) => shown.push(next), unreadable: () => undefined });
    await vi.advanceTimersByTimeAsync(60);
    // Try again answers at once, still saying what went wrong, while it tries.
    main.change(state({ problem: NOT_FINISHED, pending: true }), false);
    follow.seen(state({ problem: NOT_FINISHED, pending: true }));
    // It fails again later: the next read says so.
    main.change(state({ problem: NOT_FINISHED }), false);
    await vi.advanceTimersByTimeAsync(EARNING_FOLLOW_MS + 60);
    expect(shown.at(-1)).toEqual(state({ problem: NOT_FINISHED }));
    // Still something wrong: it keeps reading, and it works on a later Try again.
    main.change(state(), false);
    await vi.advanceTimersByTimeAsync(EARNING_FOLLOW_MS + 60);
    expect(shown.at(-1)).toEqual(state());
    const reads = main.reads.length;
    await vi.advanceTimersByTimeAsync(EARNING_FOLLOW_MS * 3);
    expect(main.reads.length).toBe(reads);
    follow.stop();
  });

  it("follows an Off that answered at once to the failure that came after it", async () => {
    const main = mainProcess(state({ takeJobs: true, effective: "open" }));
    const shown: MarketEarningState[] = [];
    const follow = followEarning({ read: main.read, show: (next) => shown.push(next), unreadable: () => undefined });
    await vi.advanceTimersByTimeAsync(60);
    // Off is kept at once, with real money still being brought in line.
    follow.seen(state({ pending: true }));
    main.change(state({ problem: NOT_FINISHED }), false);
    await vi.advanceTimersByTimeAsync(EARNING_FOLLOW_MS + 60);
    expect(shown.at(-1)).toEqual(state({ problem: NOT_FINISHED }));
    follow.stop();
  });

  it("never lets a read that was under way hide a newer state", async () => {
    const main = mainProcess(state({ pending: true }), 1_000);
    const shown: MarketEarningState[] = [];
    const follow = followEarning({ read: main.read, subscribe: main.subscribe, show: (next) => shown.push(next), unreadable: () => undefined });
    await vi.advanceTimersByTimeAsync(1_060);
    expect(shown).toEqual([state({ pending: true })]);
    // A read goes out while it is still switching...
    await vi.advanceTimersByTimeAsync(EARNING_FOLLOW_MS);
    // ...and the end is sent before that read answers.
    main.change(state({ problem: NOT_FINISHED }));
    await vi.advanceTimersByTimeAsync(1_060);
    expect(shown.at(-1)).toEqual(state({ problem: NOT_FINISHED }));
    follow.stop();
  });

  it("takes a state the main process sent before the first read answered as the newer one", async () => {
    const main = mainProcess(state(), 500);
    const shown: MarketEarningState[] = [];
    const follow = followEarning({ read: main.read, subscribe: main.subscribe, show: (next) => shown.push(next), unreadable: () => undefined });
    main.change(state({ finishing: true }));
    await vi.advanceTimersByTimeAsync(560);
    expect(shown).toEqual([state({ finishing: true })]);
    follow.stop();
  });

  it("says when the first read failed, and shows nothing more once stopped", async () => {
    let unreadable = 0;
    const shown: MarketEarningState[] = [];
    const main = mainProcess(state());
    const follow = followEarning({
      read: () => Promise.reject(new Error("no")),
      subscribe: main.subscribe,
      show: (next) => shown.push(next),
      unreadable: () => {
        unreadable += 1;
      },
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(unreadable).toBe(1);
    follow.stop();
    main.change(state({ problem: NOT_FINISHED }));
    expect(shown).toEqual([]);
  });

  it("has more to come while switching, finishing a paid job or saying what went wrong", () => {
    expect(earningFollows(state())).toBe(false);
    expect(earningFollows(state({ pending: true }))).toBe(true);
    expect(earningFollows(state({ finishing: true }))).toBe(true);
    expect(earningFollows(state({ problem: NOT_FINISHED }))).toBe(true);
  });
});
