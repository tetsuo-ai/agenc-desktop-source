import { describe, expect, it } from "vitest";
import type { Money } from "../../../../vendor/agenc-wallet/types.js";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import { reviewMoneyText } from "./reviewMoney.js";

const usdc = (units: string, extra: Partial<Money> = {}): Money => ({ mint: USDC_MINT, decimals: 6, lamports: units, usdCents: null, ...extra });
const sol = (lamports: string, usdCents: number | null, extra: Partial<Money> = {}): Money => ({ lamports, usdCents, ...extra });

describe("reviewMoneyText: exact review amounts in SOL and USDC", () => {
  it("writes one micro-USDC exactly, with the USDC label", () => {
    expect(reviewMoneyText(usdc("1"))).toBe("0.000001 USDC");
  });

  it("writes a whole token with two decimals and the USDC label", () => {
    expect(reviewMoneyText(usdc("1000000"))).toBe("1.00 USDC");
    expect(reviewMoneyText(usdc("2500000"))).toBe("2.50 USDC");
    expect(reviewMoneyText(usdc("12000000"))).toBe("12.00 USDC");
  });

  it("keeps every USDC decimal that is not a trailing zero, without rounding", () => {
    expect(reviewMoneyText(usdc("1234567"))).toBe("1.234567 USDC");
    expect(reviewMoneyText(usdc("10000"))).toBe("0.01 USDC");
    expect(reviewMoneyText(usdc("10001"))).toBe("0.010001 USDC");
  });

  it("reads the token units field when it is given", () => {
    expect(reviewMoneyText(usdc("0", { units: "1500000" }))).toBe("1.50 USDC");
  });

  it("writes zero USDC as 0.00 USDC", () => {
    expect(reviewMoneyText(usdc("0"))).toBe("0.00 USDC");
  });

  it("writes a SOL amount as its dollar estimate, rounded to cents", () => {
    expect(reviewMoneyText(sol("10000000", 142))).toBe("$1.42");
    expect(reviewMoneyText(sol("10000000", 142, { quotedUsd: "1.425" }))).toBe("$1.43");
    expect(reviewMoneyText(sol("10000000", 142, { quotedUsd: "1.424" }))).toBe("$1.42");
    expect(reviewMoneyText(sol("1000", 0.4))).toBe("less than $0.01");
  });

  it("writes zero SOL dollars as $0.00", () => {
    expect(reviewMoneyText(sol("0", 0))).toBe("$0.00");
  });

  it("gives null for no amount, and for SOL with no dollar estimate", () => {
    expect(reviewMoneyText(null)).toBeNull();
    expect(reviewMoneyText(sol("1000", null))).toBeNull();
  });

  it("never labels a USDC amount in dollars or SOL", () => {
    for (const units of ["1", "0", "1000000", "1234567"]) {
      const text = reviewMoneyText(usdc(units, { usdCents: 500 }));
      expect(text).toMatch(/ USDC$/);
      expect(text).not.toMatch(/\$|SOL/);
    }
  });
});
