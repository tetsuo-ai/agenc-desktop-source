import { describe, expect, it } from "vitest";
import { recordOnce, type PostCost } from "./postListQuote.js";

const row = (record?: string) => ({
  cost: { sol: "5000000", usdCents: 80, usdc: "0", reward: "1000000", back: "2000000", ...(record === undefined ? {} : { record }) } as PostCost,
});

describe("recordOnce: first-record rent in a multi-job quote", () => {
  it("is zero for no rows", () => {
    expect(recordOnce([])).toBe(0n);
  });

  it("is zero when no row has a first-record cost", () => {
    expect(recordOnce([row(), row(), row()])).toBe(0n);
  });

  it("counts the record of the rows that have one when other rows are missing it", () => {
    expect(recordOnce([row(), row("1500000"), row()])).toBe(1500000n);
  });

  it("counts the largest of mixed first-record estimates", () => {
    expect(recordOnce([row("1000000"), row("2500000"), row("1500000")])).toBe(2500000n);
  });

  it("counts repeated equal estimates once", () => {
    expect(recordOnce([row("1500000"), row("1500000"), row("1500000")])).toBe(1500000n);
  });

  it("gives the same maximum whatever the order of the rows", () => {
    const rows = [row("1000000"), row("2500000"), row(), row("1500000"), row("2500000")];
    const expected = 2500000n;
    expect(recordOnce(rows)).toBe(expected);
    expect(recordOnce([...rows].reverse())).toBe(expected);
    expect(recordOnce([rows[1]!, rows[4]!, rows[0]!, rows[3]!, rows[2]!])).toBe(expected);
    expect(recordOnce([rows[2]!, rows[3]!, rows[4]!, rows[1]!, rows[0]!])).toBe(expected);
  });

  it("counts a single row's record once", () => {
    expect(recordOnce([row("900000")])).toBe(900000n);
  });

  it("treats an explicit zero record as zero", () => {
    expect(recordOnce([row("0"), row("0")])).toBe(0n);
  });
});
