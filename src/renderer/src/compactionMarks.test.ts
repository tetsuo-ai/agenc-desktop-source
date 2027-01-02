import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readCompactionMarks, recordCompactionMark } from "./compactionMarks.js";

/** In-memory stand-in for the Web Storage API surface the module uses. */
class FakeStorage {
  private readonly data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
  raw(sessionId: string): string | null {
    return this.getItem(`agenc-desktop:compaction-marks:${sessionId}`);
  }
  seed(sessionId: string, value: string): void {
    this.setItem(`agenc-desktop:compaction-marks:${sessionId}`, value);
  }
}

let storage: FakeStorage;

beforeEach(() => {
  storage = new FakeStorage();
  Object.assign(globalThis, { window: { localStorage: storage } });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "window");
});

describe("compaction marks", () => {
  it("reads an empty list for a session that was never written", () => {
    expect(readCompactionMarks("session-a")).toEqual([]);
  });

  it("records a mark and reads it back unchanged", () => {
    recordCompactionMark("session-a", { sequence: 10, historyEpoch: "epoch-1", eventId: "evt-1", after: 4 });
    expect(readCompactionMarks("session-a")).toEqual([
      { sequence: 10, historyEpoch: "epoch-1", eventId: "evt-1", after: 4 },
    ]);
  });

  it("a repeated save of the same sequence in one epoch replaces, not duplicates", () => {
    // The repeated-save case: the same durable sequence is recorded twice in
    // the same history epoch (e.g. the event is replayed after a reload).
    recordCompactionMark("session-a", { sequence: 10, historyEpoch: "epoch-1" });
    recordCompactionMark("session-a", { sequence: 10, historyEpoch: "epoch-1", after: 7 });
    const marks = readCompactionMarks("session-a");
    expect(marks).toHaveLength(1);
    // The later save wins, including its sort position.
    expect(marks[0]).toEqual({ sequence: 10, historyEpoch: "epoch-1", after: 7 });
  });

  it("an exact repeat of the same mark still yields a single entry", () => {
    const mark = { sequence: 3, historyEpoch: "epoch-1", eventId: "evt-3" } as const;
    recordCompactionMark("session-a", mark);
    recordCompactionMark("session-a", mark);
    expect(readCompactionMarks("session-a")).toEqual([mark]);
  });

  it("keeps distinct sequences in one epoch in save order", () => {
    recordCompactionMark("session-a", { sequence: 5, historyEpoch: "epoch-1" });
    recordCompactionMark("session-a", { sequence: 9, historyEpoch: "epoch-1" });
    recordCompactionMark("session-a", { sequence: 12, historyEpoch: "epoch-1" });
    expect(readCompactionMarks("session-a").map((mark) => mark.sequence)).toEqual([5, 9, 12]);
  });

  it("the same sequence in another epoch is a separate mark (epoch isolation)", () => {
    recordCompactionMark("session-a", { sequence: 10, historyEpoch: "epoch-1" });
    recordCompactionMark("session-a", { sequence: 10, historyEpoch: "epoch-2" });
    const marks = readCompactionMarks("session-a");
    expect(marks).toHaveLength(2);
    expect(marks.map((mark) => mark.historyEpoch)).toEqual(["epoch-1", "epoch-2"]);
    // Re-saving one epoch's mark must not touch the other epoch's entry.
    recordCompactionMark("session-a", { sequence: 10, historyEpoch: "epoch-2", after: 2 });
    const after = readCompactionMarks("session-a");
    expect(after).toHaveLength(2);
    expect(after.find((mark) => mark.historyEpoch === "epoch-1")).toEqual({ sequence: 10, historyEpoch: "epoch-1" });
    expect(after.find((mark) => mark.historyEpoch === "epoch-2")).toEqual({ sequence: 10, historyEpoch: "epoch-2", after: 2 });
  });

  it("marks for another session are invisible and unaffected (session isolation)", () => {
    recordCompactionMark("session-a", { sequence: 10, historyEpoch: "epoch-1" });
    expect(readCompactionMarks("session-b")).toEqual([]);
    recordCompactionMark("session-b", { sequence: 10, historyEpoch: "epoch-1" });
    recordCompactionMark("session-b", { sequence: 11, historyEpoch: "epoch-1" });
    expect(readCompactionMarks("session-a")).toEqual([{ sequence: 10, historyEpoch: "epoch-1" }]);
    expect(readCompactionMarks("session-b")).toHaveLength(2);
    // The two sessions really do live under separate storage keys.
    expect(storage.raw("session-a")).not.toBe(storage.raw("session-b"));
  });

  it("refuses to record a mark that fails validation", () => {
    recordCompactionMark("session-a", { sequence: 0, historyEpoch: "epoch-1" });
    recordCompactionMark("session-a", { sequence: -1, historyEpoch: "epoch-1" });
    recordCompactionMark("session-a", { sequence: 1.5, historyEpoch: "epoch-1" });
    recordCompactionMark("session-a", { sequence: 10, historyEpoch: "" });
    recordCompactionMark("session-a", { sequence: 10, historyEpoch: "epoch-1", after: 10 });
    recordCompactionMark("session-a", { sequence: 10, historyEpoch: "epoch-1", after: 11 });
    expect(readCompactionMarks("session-a")).toEqual([]);
    expect(storage.raw("session-a")).toBeNull();
  });

  it("drops damaged stored entries and keeps the valid ones", () => {
    storage.seed("session-a", JSON.stringify([
      { sequence: 4, historyEpoch: "epoch-1" },
      { sequence: 0, historyEpoch: "epoch-1" },
      { sequence: "5", historyEpoch: "epoch-1" },
      { sequence: 6, historyEpoch: "" },
      { sequence: 7, historyEpoch: "epoch-1", after: 7 },
      null,
      "junk",
      { sequence: 8, historyEpoch: "epoch-2", eventId: "evt-8", after: 0 },
    ]));
    expect(readCompactionMarks("session-a")).toEqual([
      { sequence: 4, historyEpoch: "epoch-1" },
      { sequence: 8, historyEpoch: "epoch-2", eventId: "evt-8", after: 0 },
    ]);
  });

  it("reads an empty list for malformed or non-array stored JSON", () => {
    storage.seed("session-a", "{not json");
    expect(readCompactionMarks("session-a")).toEqual([]);
    storage.seed("session-a", JSON.stringify({ sequence: 4, historyEpoch: "epoch-1" }));
    expect(readCompactionMarks("session-a")).toEqual([]);
  });

  it("keeps at most the newest 100 marks per session", () => {
    for (let sequence = 1; sequence <= 105; sequence += 1) {
      recordCompactionMark("session-a", { sequence, historyEpoch: "epoch-1" });
    }
    const marks = readCompactionMarks("session-a");
    expect(marks).toHaveLength(100);
    expect(marks[0]?.sequence).toBe(6);
    expect(marks.at(-1)?.sequence).toBe(105);
  });
});
