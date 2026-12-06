import { expect, test } from "vitest";
import { whenWords } from "../src/renderer/src/components/market/JobTerms.js";

// Approval cards say times in the person's own time and plain words: no seconds, milliseconds or "UTC".
test("a time this year reads as month, day and clock time", () => {
  const at = Date.UTC(2026, 11, 2, 12, 0, 20, 965);
  const text = whenWords(at, Date.UTC(2026, 10, 25));
  expect(text).toMatch(/^Dec 2, \d{1,2}:\d{2} (AM|PM)$/);
  expect(text).not.toMatch(/UTC|:20|965|2026/);
});

test("a time in another year names the year", () => {
  expect(whenWords(Date.UTC(2027, 0, 15, 12), Date.UTC(2026, 10, 25))).toMatch(/^Jan 15, 2027, \d{1,2}:\d{2} (AM|PM)$/);
});
