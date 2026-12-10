import { describe, expect, it } from "vitest";
import { jobTitle, UNTITLED_JOB } from "./jobTitle.js";

describe("jobTitle", () => {
  it("never shows a hash", () => {
    for (const raw of ["0x4ac8e6dc2304233cadbdac24...", "0x" + "ab".repeat(32), "ab".repeat(32), "4ac8e6dc2304233c…", "", "   ", undefined, 5])
      expect(jobTitle(raw)).toBe(UNTITLED_JOB);
  });
  it("keeps a real title, cleaned and capped", () => {
    expect(jobTitle("Translate a poem")).toBe("Translate a poem");
    expect(jobTitle("Line one\n‮line  two")).toBe("Line one line two");
    expect(jobTitle("Fix 0x1234 bug")).toBe("Fix 0x1234 bug");
    const long = jobTitle("a ".repeat(200));
    expect([...long].length).toBeLessThanOrEqual(120);
    expect(long.endsWith("…")).toBe(true);
  });
});
