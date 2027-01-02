// Whether a job's price is still the reward in the saved quote. Anything unreadable counts as "no" and never throws.
import { describe, expect, it } from "vitest";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { Money } from "../../../../vendor/agenc-wallet/types.js";
import { sameReward, type PostCost } from "./postListQuote.js";

const usdc = (units: string, more: Partial<Money> = {}): Money =>
  ({ mint: USDC_MINT, decimals: 6, lamports: units, usdCents: null, ...more });
const sol = (units: string, more: Partial<Money> = {}): Money => ({ lamports: units, usdCents: null, ...more });
const usdcCost = (reward: string): PostCost => ({ sol: "2000000", usdc: reward, reward, back: "1000000" });
const solCost = (reward: string): PostCost =>
  ({ sol: String(BigInt(reward) + 2_000_000n), usdc: "0", reward, back: "1000000" });

/** A thrown error fails the test here instead of passing as "not the same". */
const same = (price: unknown, cost: unknown) => {
  let result: unknown;
  expect(() => { result = sameReward(price as Money, cost as PostCost); }).not.toThrow();
  return result;
};

describe("a reward against the batch quote", () => {
  it("matches equal USDC, with and without the units mirror", () => {
    expect(same(usdc("2500000"), usdcCost("2500000"))).toBe(true);
    expect(same(usdc("2500000", { units: "2500000" }), usdcCost("2500000"))).toBe(true);
  });

  it("sees a difference of one unit either way, also above the exact range of a number", () => {
    expect(same(usdc("2500001"), usdcCost("2500000"))).toBe(false);
    expect(same(usdc("2499999"), usdcCost("2500000"))).toBe(false);
    expect(same(sol("2500001"), solCost("2500000"))).toBe(false);
    expect(same(usdc("9007199254740993"), usdcCost("9007199254740992"))).toBe(false);
    expect(same(usdc("9007199254740993"), usdcCost("9007199254740993"))).toBe(true);
  });

  it("never takes SOL for USDC with the same raw units", () => {
    expect(same(sol("2500000"), solCost("2500000"))).toBe(true);
    expect(same(sol("2500000"), usdcCost("2500000"))).toBe(false);
    expect(same(usdc("2500000"), solCost("2500000"))).toBe(false);
  });

  it("needs the USDC mint and the coin's own decimals", () => {
    expect(same(usdc("2500000", { mint: "a".repeat(44) }), usdcCost("2500000"))).toBe(false);
    expect(same(usdc("2500000", { decimals: 9 }), usdcCost("2500000"))).toBe(false);
    expect(same(sol("2500000", { decimals: 6 }), solCost("2500000"))).toBe(false);
  });

  it.each([
    ["empty", ""], ["negative", "-2500000"], ["a fraction", "2500000.0"], ["a leading zero", "02500000"],
    ["hexadecimal", "0x2625a0"], ["spaces", " 2500000 "], ["words", "free"],
    ["a number", 2500000], ["missing", undefined], ["null", null],
  ])("answers no to an amount that is %s", (_name, amount) => {
    expect(same(usdc(amount as string), usdcCost("2500000"))).toBe(false);
    expect(same(sol(amount as string), solCost("2500000"))).toBe(false);
  });

  it("stops at the largest 64-bit amount", () => {
    expect(same(usdc("18446744073709551615"), usdcCost("18446744073709551615"))).toBe(true);
    expect(same(usdc("18446744073709551616"), usdcCost("18446744073709551616"))).toBe(false);
  });

  it("answers no when the two saved amounts disagree, the price is missing or the quoted reward cannot be read", () => {
    expect(same(usdc("2500000", { units: "2500001" }), usdcCost("2500000"))).toBe(false);
    expect(same(null, usdcCost("2500000"))).toBe(false);
    expect(same(undefined, solCost("2500000"))).toBe(false);
    expect(same(usdc("2500000"), { ...usdcCost("2500000"), reward: "free" })).toBe(false);
    expect(same(usdc("2500000"), { ...usdcCost("2500000"), reward: undefined })).toBe(false);
  });
});
