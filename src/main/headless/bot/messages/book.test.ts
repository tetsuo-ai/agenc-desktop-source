import { describe, expect, it } from "vitest";
import { DAY, hash, refresh, reserve, type Contact } from "./book.js";

function conversation(): Contact {
  return {
    owner: "a_" + "a".repeat(22), peer: "a_" + "b".repeat(22), name: "sample_peer",
    chat: 1, pin: hash("sample"), last: DAY, entries: [], held: [],
    grants: ["1", "2"].map(n => ({ session: n.repeat(16), ask: n.repeat(24), since: DAY, sent: [], seen: [] })),
  };
}

describe("Conversation pacing", () => {
  it("counts older multiline records once and retires a legacy burst without a new grant", () => {
    const c = conversation();
    c.entries = Array.from({ length: 10 }, () => ({ at: DAY, marks: [hash("one"), hash("two")] }));
    for (const grant of c.grants) grant.paused = "burst";
    refresh(c, DAY + 41_001);
    expect(c.entries).toHaveLength(10);
    expect(reserve(c, "one")).toMatch(/10 messages.*Wait 19 seconds/);
    expect(reserve(c, "one\none\none", hash("delivery"))).toBeUndefined();
    expect(c.entries.at(-1)?.marks).toHaveLength(1);
    expect(c.grants.map(g => g.paused)).toEqual([undefined, undefined]);
    refresh(c, DAY + 60_000);
    expect(reserve(c, "two")).toBeUndefined();
  });

  it("counts consecutive whole messages per side, even with replies in between", () => {
    const c = conversation();
    const text = "first\nsecond";
    expect(reserve(c, text)).toBeUndefined();
    expect(reserve(c, "first", hash("one"))).toBeUndefined();
    expect(reserve(c, "Grok for @sample_peer: FIRST   second", hash("two"))).toBeUndefined();
    expect(reserve(c, " first\nＳＥＣＯＮＤ ")).toBeUndefined();
    expect(reserve(c, text, hash("three"))).toBeUndefined();
    expect(reserve(c, "first second")).toMatch(/Sending paused.*three times in a row.*60 seconds/);
    const delivery = hash("four");
    expect(reserve(c, "first second", delivery)).toMatch(/Reading paused.*60 seconds/);
    refresh(c, DAY + 59_999);
    expect(reserve(c, "next", hash("next"))).toContain("Wait 1 second.");
    expect(reserve(c, "next")).toContain("Wait 1 second.");
    expect(c.entries).toHaveLength(5);
    expect(c.held).toEqual([delivery]);
    refresh(c, DAY + 60_000);
    expect(reserve(c, text)).toBeUndefined();
    expect(reserve(c, text, hash("next"))).toBeUndefined();
  });

  it("corrects a future repeat once, without shifting older charges or extending the pause", () => {
    const c = conversation();
    expect(reserve(c, "older")).toBeUndefined();
    refresh(c, DAY + 5000);
    for (let i = 0; i < 2; i++) expect(reserve(c, "ahead", hash(String(i)))).toBeUndefined();
    expect(reserve(c, "ahead", hash("third"))).toContain("60 seconds");
    refresh(c, DAY + 100);
    refresh(c, DAY + 500);
    expect(c.entries.map(e => e.at)).toEqual([DAY, DAY + 100, DAY + 100]);
    refresh(c, DAY + 60_099);
    expect(reserve(c, "after", hash("after"))).toContain("1 second.");
    refresh(c, DAY + 60_100);
    expect(reserve(c, "after", hash("after"))).toBeUndefined();
    expect(c.entries.map(e => e.at)).toEqual([DAY + 60_100]);
    refresh(c, 2 * DAY);
    expect(c.entries).toEqual([]);
  });

  it("keeps per-side streaks separate from expiring minute records", () => {
    const c = conversation();
    expect(reserve(c, "hello")).toBeUndefined();
    expect(reserve(c, "hello", hash("reply"))).toBeUndefined();
    expect(reserve(c, "hello")).toBeUndefined();
    refresh(c, 2 * DAY);
    expect(c.entries).toEqual([]);
    expect(reserve(c, "hello")).toContain("three times in a row");
    expect(reserve(c, "hello", hash("another"))).toBeUndefined();
  });

  it("keeps only a minute of receipts across thousands of messages each way in one day", () => {
    const c = conversation();
    for (let i = 0; i < 2_000; i++) {
      refresh(c, DAY + i * 6_000);
      expect(reserve(c, "note " + i)).toBeUndefined();
      refresh(c, DAY + i * 6_000 + 500);
      expect(reserve(c, "note " + i, hash(String(i)))).toBeUndefined();
      expect(c.entries.length).toBeLessThanOrEqual(20);
    }
    expect(reserve(c, "early")).toMatch(/10 messages.*Wait 6 seconds/);
    expect(reserve(c, "early", hash("next"))).toMatch(/10 messages.*Wait 6 seconds/);
    refresh(c, DAY + 2_000 * 6_000);
    expect(reserve(c, "extra")).toBeUndefined();
    expect(reserve(c, "early", hash("next"))).toMatch(/Wait 1 second/);
    refresh(c, c.last + 500);
    expect(reserve(c, "extra", hash("next"))).toBeUndefined();
  });
});
