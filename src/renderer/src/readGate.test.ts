import { afterEach, describe, expect, it, vi } from "vitest";
import { badgeGapMs, createReadGate, shownReadDue } from "./readGate.js";
import { forgetQuietTries, noteQuietTry, QUIET_REVIEW_RESTART_MS, quietTriesUsed } from "./components/market/JobReview.js";

afterEach(() => { vi.useRealTimers(); forgetQuietTries(); });

function setup(over: { looking?: boolean; server?: number } = {}) {
  const state = { looking: over.looking ?? true, visible: true, server: over.server ?? 20_000 };
  const reads: number[] = [];
  const gate = createReadGate({
    run: () => { reads.push(Date.now()); },
    gapMs: () => badgeGapMs(state.looking, state.server, 0),
    visible: () => state.visible,
  });
  return { state, reads, gate };
}

describe("badgeGapMs", () => {
  it("follows the server, never under 20 s, and 120 s away from Market", () => {
    expect(badgeGapMs(true, 5_000, 0)).toBe(20_000);
    expect(badgeGapMs(true, 45_000, 0)).toBe(45_000);
    expect(badgeGapMs(false, 20_000, 0)).toBe(120_000);
    expect(badgeGapMs(true, 20_000, 4)).toBe(40_000);
  });
});

describe("event reads for the badge (0.1.29)", () => {
  it("gives one read for 5 events in 12 s and the next not before 20 s with Market open", async () => {
    vi.useFakeTimers();
    const { reads, gate } = setup();
    for (let i = 0; i < 5; i++) { gate.request(); await vi.advanceTimersByTimeAsync(2_400); }
    expect(reads.length).toBe(1);
    await vi.advanceTimersByTimeAsync(7_000);
    expect(reads.length).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reads.length).toBe(2);
    expect(reads[1]! - reads[0]!).toBeGreaterThanOrEqual(20_000);
  });

  it("waits 120 s with Market closed and gives one trailing read", async () => {
    vi.useFakeTimers();
    const { reads, gate } = setup({ looking: false });
    for (let i = 0; i < 5; i++) { gate.request(); await vi.advanceTimersByTimeAsync(2_400); }
    await vi.advanceTimersByTimeAsync(100_000);
    expect(reads.length).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads.length).toBe(2);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(reads.length).toBe(2);
  });

  it("reads nothing while hidden and once when shown", async () => {
    vi.useFakeTimers();
    const { state, reads, gate } = setup();
    state.visible = false;
    gate.request(); gate.request();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(reads.length).toBe(0);
    state.visible = true;
    gate.shown();
    expect(reads.length).toBe(1);
    gate.shown();
    expect(reads.length).toBe(1);
  });

  it("a timer that fires while hidden reads nothing and waits for shown", async () => {
    vi.useFakeTimers();
    const { state, reads, gate } = setup();
    gate.request();
    gate.request();
    state.visible = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads.length).toBe(1);
    state.visible = true;
    gate.shown();
    expect(reads.length).toBe(2);
  });

  it("re-arms a 120 s timer at 20 s from the last read when Market opens", async () => {
    vi.useFakeTimers();
    const { state, reads, gate } = setup({ looking: false });
    gate.request();
    expect(reads.length).toBe(1);
    await vi.advanceTimersByTimeAsync(5_000);
    gate.request();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(reads.length).toBe(1);
    state.looking = true;
    gate.rearm();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(reads.length).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reads.length).toBe(2);
    expect(reads[1]! - reads[0]!).toBe(20_000);
  });

  it("reads at once when the 20 s gap from the last read has already passed", async () => {
    vi.useFakeTimers();
    const { state, reads, gate } = setup({ looking: false });
    gate.request();
    await vi.advanceTimersByTimeAsync(5_000);
    gate.request();
    await vi.advanceTimersByTimeAsync(40_000);
    state.looking = true;
    gate.rearm();
    expect(reads.length).toBe(2);
  });

  it("leaving Market does not move a timer back", async () => {
    vi.useFakeTimers();
    const { state, reads, gate } = setup({ looking: true });
    gate.request();
    await vi.advanceTimersByTimeAsync(5_000);
    gate.request();
    state.looking = false;
    gate.rearm();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(reads.length).toBe(1);
    await vi.advanceTimersByTimeAsync(100_000);
    expect(reads.length).toBe(2);
  });

  it("rearm with no timer waiting reads nothing", () => {
    const { reads, gate } = setup();
    gate.rearm();
    expect(reads.length).toBe(0);
  });

  it("a person's action reads at once", async () => {
    vi.useFakeTimers();
    const { reads, gate } = setup({ looking: false });
    gate.request();
    await vi.advanceTimersByTimeAsync(1_000);
    gate.now();
    expect(reads.length).toBe(2);
  });
});

describe("quiet review retries", () => {
  it("are not restarted by updatedAt changes within 10 minutes", () => {
    const key = "job1:quote1";
    const t0 = 1_000_000;
    for (let i = 0; i < 3; i++) noteQuietTry(key, t0 + i * 10_000);
    expect(quietTriesUsed(key, t0 + 60_000)).toBe(3);
    expect(quietTriesUsed(key, t0 + QUIET_REVIEW_RESTART_MS - 1)).toBe(3);
    expect(quietTriesUsed(key, t0 + QUIET_REVIEW_RESTART_MS + 1)).toBe(0);
  });
  it("are kept apart by job and quote", () => {
    noteQuietTry("a:q1"); noteQuietTry("a:q1"); noteQuietTry("a:q1");
    expect(quietTriesUsed("a:q2")).toBe(0);
    expect(quietTriesUsed("b:q1")).toBe(0);
  });
});

describe("what the person must see (0.1.29)", () => {
  it("holds 20 overview events to the gap, reads an approval event in the middle within 2 s, once", async () => {
    vi.useFakeTimers();
    const { reads, gate } = setup();
    gate.request();
    expect(reads.length).toBe(1);
    for (let i = 0; i < 20; i++) {
      gate.request();
      await vi.advanceTimersByTimeAsync(500);
      if (i === 9) {
        gate.request(true);
        expect(reads.length).toBe(2);
      }
    }
    // 10 s of events in all: no further read until the gap from the second read has passed, then one.
    expect(reads.length).toBe(2);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(reads.length).toBe(3);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(reads.length).toBe(3);
  });

  it("reads at once when the person event comes after a long quiet, and never twice in 2 s", async () => {
    vi.useFakeTimers();
    const { reads, gate } = setup();
    gate.request(true);
    gate.request(true);
    expect(reads.length).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    gate.request(true);
    expect(reads.length).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reads.length).toBe(2);
  });

  it("counts overview events as person-facing while a work yes is out and for 3 minutes after", async () => {
    vi.useFakeTimers({ now: 1_000_000_000_000 });
    const { beginDecisionWatch, decisionWatched, DECISION_WATCH_MS } = await import("./readGate.js");
    const end = beginDecisionWatch();
    expect(decisionWatched()).toBe(true);
    end();
    await vi.advanceTimersByTimeAsync(DECISION_WATCH_MS - 1_000);
    expect(decisionWatched()).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(decisionWatched()).toBe(false);
  });
});

describe("a window that comes back (0.1.29 mktvis)", () => {
  it("reads when the timer slept, or when the last read is as old as the panel's pace", () => {
    expect(shownReadDue(100_000, 99_000, true, 20_000)).toBe(true);
    expect(shownReadDue(100_000, 99_000, false, 20_000)).toBe(false);
    expect(shownReadDue(100_000, 85_000, false, 20_000)).toBe(false);
    expect(shownReadDue(100_000, 80_000, false, 20_000)).toBe(true);
  });
  it("is not a read every 5 s for a person who switches windows", () => {
    let last = 0;
    let reads = 0;
    for (let now = 5_000; now <= 60_000; now += 5_000) if (shownReadDue(now, last, false, 20_000)) { reads++; last = now; }
    expect(reads).toBe(3);
  });
});
