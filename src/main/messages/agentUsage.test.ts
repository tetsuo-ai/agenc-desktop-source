import { expect, it, vi } from "vitest";
import { advance, delayMs, reserve, through, validUsage, type AgentUsage, type UsageStore } from "./agentUsage.js";

const peer = "a_" + "P".repeat(22);
const other = "a_" + "A".repeat(22);
const start = Date.UTC(2026, 11, 25);
const day = 86_400_000;
const future = start + 365 * day;
const minute = 60_000;
function fixture(usage?: AgentUsage) {
  return {
    read: () => usage, publicName: () => undefined,
    write: vi.fn((u: AgentUsage) => { expect(validUsage(u)).toBe(true); usage = structuredClone(u); }),
  } satisfies UsageStore;
}
function fill(store: UsageStore, receiving: boolean, n: number, time = start, account = peer) {
  for (let i = 0; i < n; i++) {
    expect(reserve(store, account, 1, "word " + i + "\nsecond\nthird", receiving ? i : undefined, time + i * 7_000))
      .toBeUndefined();
  }
}

it("passes 201 and 2000 messages each way in one UTC day with bounded pacing and a durable cursor", () => {
  const store = fixture();
  for (const receiving of [true, false]) {
    fill(store, receiving, 2_000);
    const id = receiving ? 2_000 : undefined;
    const time = start + 2_000 * 7_000;
    expect(reserve(store, peer, 1, "one more", id, time)).toBeUndefined();
    expect(reserve(store, other, 1, "another account", id, time)).toBeUndefined();
  }
  expect(JSON.stringify(store.read()).length).toBeLessThan(2_000);
  const resumed = fixture(store.read());
  expect(through(resumed, peer, 1)).toBe(2_000);
  expect(reserve(resumed, peer, 1, "old", 2_000, start + day)).toMatch(/Already/);
  expect(reserve(resumed, peer, 1, "new", 2_001, start + day)).toBeUndefined();
});

it("returns only the remaining wait for the eleventh message across midnight, without changing state", () => {
  const store = fixture();
  for (let i = 0; i < 10; ++i) {
    const now = start - 100 + i * 20;
    expect(delayMs(store, peer, true, now)).toBe(0);
    expect(reserve(store, peer, 1, "line\n".repeat(11) + i, i, now)).toBeUndefined();
  }
  store.write.mockClear();
  expect(delayMs(store, peer, true, start + 100)).toBe(59800);
  expect(delayMs(store, peer, false, start + 100)).toBe(0);
  expect(delayMs(store, other, true, start + 100)).toBe(0);
  expect(reserve(store, peer, 1, "new", 10, start + 100)).toMatch(/Paused/);
  expect(through(store, peer, 1)).toBe(9);
  expect(delayMs(store, peer, true, start + 59899)).toBe(1);
  expect(delayMs(store, peer, true, start + 59900)).toBe(0);
  expect(store.write).not.toHaveBeenCalled();
  expect(reserve(store, peer, 1, "new", 10, start + 59900)).toBeUndefined();
  expect(delayMs(store, peer, true, start + 59900)).toBe(20);
});

it("holds only the third consecutive normalized match, independent of other peers, directions and chat IDs", () => {
  const store = fixture();
  const send = (text: string, ms: number) => reserve(store, peer, 1, text, undefined, start + ms);
  expect(send("Ｓample\nTEXT", 0)).toBeUndefined();
  expect(send("different", 1)).toBeUndefined();
  expect(send("  Sample\tText  ", 2)).toBeUndefined();
  expect(reserve(store, peer, 1, "sample text", 0, start + 3)).toBeUndefined();
  expect(reserve(store, other, 1, "sample text", undefined, start + 4)).toBeUndefined();
  expect(send("Sample   TEXT", 5)).toBeUndefined();
  expect(JSON.stringify(store.read())).not.toMatch(/sample|different/i);
  const resumed = fixture(store.read());
  expect(reserve(resumed, peer, 2, "sample text", undefined, start + minute)).toMatch(/Paused.*minute/);
  expect(delayMs(resumed, peer, false, start + minute)).toBe(minute);
  expect(reserve(resumed, peer, 1, "other", undefined, start + 2 * minute - 1)).toMatch(/Paused/);
  expect(delayMs(resumed, peer, false, start + 2 * minute - 1)).toBe(1);
  expect(delayMs(resumed, peer, true, start + minute)).toBe(0);
  expect(delayMs(resumed, other, false, start + minute)).toBe(0);
  expect(reserve(resumed, peer, 1, "sample text", undefined, start + 2 * minute)).toBeUndefined();
});

it("advances a held ID once without exposing it, consuming an allowance or extending the pause", () => {
  const store = fixture();
  expect(reserve(store, peer, 1, "echo", 0, start)).toBeUndefined();
  expect(reserve(store, peer, 1, "echo", 0, start)).toMatch(/Already/);
  expect(reserve(store, peer, 1, "echo", 1, start)).toBeUndefined();
  expect(reserve(store, peer, 1, "echo", 2, start)).toMatch(/Paused/);
  expect(through(store, peer, 1)).toBe(1);
  const before = store.read();
  advance(store, peer, 1, 2);
  expect(store.read()).toEqual({ ...before, seen: { [peer]: { chat: 1, id: 2 } } });
  advance(store, peer, 1, 1);
  expect(through(store, peer, 1)).toBe(2);
  expect(through(store, peer, 2)).toBe(-1);
  expect(through(store, other, 1)).toBe(-1);
  expect(delayMs(store, peer, true, start + 1)).toBe(minute - 1);
  expect(reserve(store, peer, 1, "echo", 2, start + minute)).toMatch(/Already/);
  expect(reserve(store, peer, 1, "echo", 3, start + minute)).toBeUndefined();
  advance(store, peer, 2, 0);
  expect(through(store, peer, 2)).toBe(0);
});

it("does not mutate the last saved record if a cursor or reservation write fails", () => {
  const store = fixture();
  advance(store, peer, 1, 0);
  const before = structuredClone(store.read());
  store.write.mockImplementation(() => { throw new Error("storage"); });
  expect(() => advance(store, peer, 1, 1)).toThrow("storage");
  expect(() => reserve(store, peer, 1, "text", 1, start)).toThrow("storage");
  expect(store.read()).toEqual(before);
});

it("keeps last-minute pacing when opening a previously full v2 profile, without a daily wait", () => {
  const bucket = { day: start / day, used: 200, pausedUntil: 0, recent: Array<number>(10).fill(start) };
  const store = fixture({ version: 2, seen: { [peer]: { chat: 1, id: 8 } },
    sent: { [peer]: bucket }, received: { [peer]: bucket } });
  for (const id of [9, undefined]) {
    expect(reserve(store, peer, 1, "early", id, start + minute - 1)).toMatch(/Paused/);
    expect(reserve(store, peer, 1, "next", id, start + minute)).toBeUndefined();
  }
  expect(through(store, peer, 1)).toBe(9);
});

it("ignores an exhausted future legacy count without losing cursor or pausing for a year", () => {
  const store = fixture({
    day: future / day, used: 200, pausedUntil: future + minute, recent: [], seen: { [peer]: { chat: 1, id: 8 } },
  });
  expect(through(store, peer, 1)).toBe(8);
  expect(reserve(store, peer, 1, "today", 9, start)).toBeUndefined();
  expect(reserve(store, other, 1, "today", undefined, start)).toBeUndefined();
  expect(reserve(store, peer, 1, "tomorrow", 9, start + day)).toMatch(/Already/);
});

it("does not keep returning the same one-minute wait after the clock is corrected", () => {
  const store = fixture();
  for (let i = 0; i < 10; i++) expect(reserve(store, peer, 1, String(i), i, future)).toBeUndefined();
  for (let i = 0; i < 3; i++) reserve(store, peer, 1, "echo", undefined, future);
  for (const receiving of [true, false]) {
    expect(delayMs(store, peer, receiving, future)).toBe(minute);
    expect(delayMs(store, peer, receiving, start + minute)).toBe(0);
    expect(reserve(store, peer, 1, "current", receiving ? 10 : undefined, start + minute)).toBeUndefined();
  }
});

it("keeps the legacy cursor and outstanding pause only", () => {
  const store = fixture({
    day: start / day, used: 199, pausedUntil: start + 500, seen: { [peer]: { chat: 7, id: 9 } },
    recent: [{ at: start, lines: 2, digest: "a".repeat(64) }],
  });
  expect(delayMs(store, peer, true, start)).toBe(500);
  expect(reserve(store, other, 2, "not yet", undefined, start)).toMatch(/Paused/);
  for (const who of [peer, other]) for (const id of [10, undefined]) {
    expect(reserve(store, who, 7, "last", id, start + 500)).toBeUndefined();
    expect(reserve(store, who, 7, "extra", id === undefined ? undefined : 11, start + 501)).toBeUndefined();
  }
  expect(through(store, peer, 7)).toBe(11);
  expect(reserve(store, peer, 7, "next", 12, start + day)).toBeUndefined();
});

it("rejects malformed entries and unknown versions", () => {
  const store = fixture();
  reserve(store, peer, 1, "something", undefined, start);
  const state = store.read()!;
  if (state.version !== 2) throw new Error("Missing current usage.");
  for (const fields of [{ used: 201 }, { day: -1 }, { pausedUntil: 1.5 }, { last: "words" },
    { recent: Array(11).fill(start) }, { recent: [-2] }, { previous: { day: 0, used: -1 } }]) {
    expect(validUsage({ ...state, sent: { [peer]: { ...state.sent[peer], ...fields } } })).toBe(false);
  }
  expect(validUsage({ ...state, version: 3 })).toBe(false);
  expect(validUsage({ ...state, seen: { [peer]: { chat: 1, id: -1 } } })).toBe(false);
  expect(validUsage({ ...state, seen: { bad: { chat: 1, id: 1 } } })).toBe(false);
});
