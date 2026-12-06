/** 0.1.19 D3: the hire form's default price limit is never below the listing's exact price. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hireLimit, hirePriceLimitCents } from "./hirePriceLimit.js";

// Mainnet 2026-11-30: a listing at 14,016,924 lamports, $1.0045 at the quote's rate, shown as $1.00.
const LAMPORTS = "14016924";
const EXACT_CENTS = 100.45;

describe("the default price limit of a hire", () => {
  it("is above the exact price when the shown price was rounded down", () => {
    const shown = { price: { lamports: LAMPORTS, usdCents: 100 } };
    expect(hirePriceLimitCents(shown)).toBe(101);
    expect(hirePriceLimitCents(shown)!).toBeGreaterThanOrEqual(EXACT_CENTS);
  });

  it("rounds the wallet's exact figure up to the cent", () => {
    expect(hirePriceLimitCents({ maxPriceCents: EXACT_CENTS, price: { lamports: LAMPORTS, usdCents: 100.45 } })).toBe(101);
    expect(hirePriceLimitCents({ maxPriceCents: 100.0001, price: { lamports: LAMPORTS, usdCents: 100 } })).toBe(101);
    expect(hirePriceLimitCents({ price: { lamports: "1", usdCents: 0 } })).toBe(1);
  });

  it("keeps a limit the person chose, and is null with no dollar figure", () => {
    expect(hireLimit(500, { price: { lamports: LAMPORTS, usdCents: 100 } })).toBe(500);
    expect(hireLimit(undefined, { price: { lamports: LAMPORTS, usdCents: null } })).toBeNull();
  });

  it("is what both hire forms send: neither defaults to the shown price", () => {
    for (const file of ["MarketHire.tsx", "InquiryCheckout.tsx"]) {
      const source = readFileSync(join(__dirname, file), "utf8");
      expect(source).not.toMatch(/\?\?\s*service\.price\.usdCents/u);
      expect(source).toContain("hireLimit(maxPriceCents, service)");
    }
  });
});
