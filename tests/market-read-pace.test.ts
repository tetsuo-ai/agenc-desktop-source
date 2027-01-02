import { describe, expect, it } from "vitest";
import {
  BACKOFF_FIRST_MS,
  BACKOFF_MAX_MS,
  READ_GAP_MS,
  backoffMs,
  boundaryRetryMs,
  rereadMs,
} from "../src/renderer/src/components/market/readPace.js";

describe("readPace boundaryRetryMs", () => {
  it("pins the initial read at READ_GAP_MS (10 s) and skips the 5 s first backoff step", () => {
    expect(BACKOFF_FIRST_MS).toBe(5_000);
    expect(READ_GAP_MS).toBe(10_000);
    expect(backoffMs(1)).toBe(5_000);
    expect(boundaryRetryMs(0)).toBe(READ_GAP_MS);
    expect(boundaryRetryMs(-1)).toBe(READ_GAP_MS);
  });

  it("follows the 10 s, 10 s, 20 s, 40 s, 60 s progression for increasing stale counts", () => {
    expect([0, 1, 2, 3, 4, 5].map(boundaryRetryMs)).toEqual([
      10_000,
      10_000,
      20_000,
      40_000,
      60_000,
      60_000,
    ]);
  });

  it("caps large stale counts at 60 s without overflowing", () => {
    for (const staleReads of [10, 50, 100, 1_000_000]) {
      const delay = boundaryRetryMs(staleReads);
      expect(Number.isFinite(delay)).toBe(true);
      expect(delay).toBe(60_000);
    }
  });

  it("diverges from ordinary rereadMs at the 60 s cap while matching below it", () => {
    expect(BACKOFF_MAX_MS).toBe(120_000);
    // Below the 60 s cap, boundaryRetryMs(n) matches rereadMs(0, n + 1)
    for (const n of [0, 1, 2, 3]) {
      expect(boundaryRetryMs(n)).toBe(rereadMs(0, n + 1));
    }
    // At and above staleReads = 4, ordinary rereadMs climbs to 80 s and 120 s while boundaryRetryMs stays capped at 60 s
    expect(rereadMs(0, 5)).toBe(80_000);
    expect(boundaryRetryMs(4)).toBe(60_000);
    expect(rereadMs(0, 10)).toBe(BACKOFF_MAX_MS);
    expect(boundaryRetryMs(9)).toBe(60_000);
    // Ordinary rereadMs also respects a slower normalMs pace above READ_GAP_MS
    expect(rereadMs(30_000, 0)).toBe(30_000);
    expect(rereadMs(3_000, 0)).toBe(READ_GAP_MS);
  });
});
