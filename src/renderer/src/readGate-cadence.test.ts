import { expect, it } from "vitest";
import { badgeGapMs } from "./readGate.js";

it.each([
  { serverMs: 1_000, normal: 20_000, fourth: 40_000 },
  { serverMs: 55_000, normal: 55_000, fourth: 55_000 },
])("recovers the open panel pace after failures at $serverMs ms", ({ serverMs, normal, fourth }) => {
  const failures = [0, 1, 2, 3, 4, 5, 6, 7, 0];
  expect(failures.map(n => badgeGapMs(true, serverMs, n))).toEqual([
    normal, normal, normal, normal, fourth, 80_000, 120_000, 120_000, normal,
  ]);
});

it("keeps the away gap through recovery until Market reopens", () => {
  for (const pace of [1_000, 55_000]) {
    for (const failures of [0, 4, 5, 6, 7, 0]) {
      expect(badgeGapMs(false, pace, failures)).toBe(120_000);
    }
  }
  expect(badgeGapMs(true, 55_000, 0)).toBe(55_000);
});
