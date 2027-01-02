import { describe, expect, it } from "vitest";
import { settledOutcome } from "./chatCardRecords.js";
import type { ChatCardOutcome, ChatCardRecord } from "./chatCardRecords.js";

/** A fixed instant, so the expiry boundary is exercised exactly, never against the wall clock. */
const NOW = 1_799_999_000_000;

function record(outcome: ChatCardOutcome, expiresAt?: number): ChatCardRecord {
  return {
    id: "card-1",
    anchor: "user-1",
    title: "Claude Code wanted to post a request: a short poem ($0.10)",
    outcome,
    at: NOW - 60_000,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  };
}

describe("settledOutcome at the expiry instant", () => {
  it("is not lapsed for a waiting record whose expiry is still ahead", () => {
    expect(settledOutcome(record("waiting", NOW + 60_000), NOW)).toBe("ended");
  });

  it("is not lapsed one millisecond before expiry", () => {
    expect(settledOutcome(record("waiting", NOW + 1), NOW)).toBe("ended");
  });

  it("lapses a waiting record at exactly its expiry", () => {
    expect(settledOutcome(record("waiting", NOW), NOW)).toBe("lapsed");
  });

  it("lapses a waiting record after its expiry", () => {
    expect(settledOutcome(record("waiting", NOW - 1), NOW)).toBe("lapsed");
    expect(settledOutcome(record("waiting", NOW - 60_000), NOW)).toBe("lapsed");
  });

  it("ends a waiting record that has no expiry, whatever the time", () => {
    expect(settledOutcome(record("waiting"), NOW)).toBe("ended");
    expect(settledOutcome(record("waiting"), NOW + 86_400_000)).toBe("ended");
  });

  it("keeps an already resolved record's outcome, even past its expiry", () => {
    expect(settledOutcome(record("answered", NOW - 60_000), NOW)).toBe("answered");
    expect(settledOutcome(record("declined", NOW - 60_000), NOW)).toBe("declined");
    expect(settledOutcome(record("live", NOW), NOW)).toBe("live");
    expect(settledOutcome(record("lapsed", NOW + 60_000), NOW)).toBe("lapsed");
    expect(settledOutcome(record("ended", NOW + 60_000), NOW)).toBe("ended");
  });
});
