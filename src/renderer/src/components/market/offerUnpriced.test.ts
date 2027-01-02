import { describe, expect, it } from "vitest";
import type { MarketOfferFunding } from "../../../../shared/market.js";
import { offerUnpriced } from "./offerUnpriced.js";

const funding = (over: Partial<MarketOfferFunding> = {}): MarketOfferFunding => ({
  fromMainCents: 120,
  feesCents: 20,
  keptCents: 100,
  dailyLeftCents: 500,
  needsApproval: false,
  approvalText: null,
  expiresAt: 1_800_000_000_000,
  ...over,
});

describe("offerUnpriced: the cost warning on service edits", () => {
  it("is false for a free edit", () => {
    expect(offerUnpriced({ funding: null, charged: false, cost: null })).toBe(false);
    expect(offerUnpriced({ funding: null, charged: false, cost: 25 })).toBe(false);
  });

  it("is true for a charged edit without a price", () => {
    expect(offerUnpriced({ funding: null, charged: true, cost: null })).toBe(true);
  });

  it("is false for a priced edit", () => {
    expect(offerUnpriced({ funding: null, charged: true, cost: 25 })).toBe(false);
    expect(offerUnpriced({ funding: null, charged: true, cost: 0 })).toBe(false);
  });

  it("is false for complete funding details", () => {
    expect(offerUnpriced({ funding: funding(), charged: true, cost: null })).toBe(false);
    expect(offerUnpriced({ funding: funding({ fromMainCents: 0, feesCents: 0, keptCents: 0, dailyLeftCents: 0 }), charged: false, cost: null })).toBe(false);
  });

  it("is true for incomplete funding details, whichever figure is missing", () => {
    for (const key of ["fromMainCents", "feesCents", "keptCents", "dailyLeftCents"] as const) {
      expect(offerUnpriced({ funding: funding({ [key]: null }), charged: true, cost: 25 })).toBe(true);
      expect(offerUnpriced({ funding: funding({ [key]: Number.NaN }), charged: false, cost: 25 })).toBe(true);
    }
  });

  it("lets the funding details take precedence over charged and cost", () => {
    // Complete funding: priced by the funding, even when the edit is charged and has no cost.
    expect(offerUnpriced({ funding: funding(), charged: true, cost: null })).toBe(false);
    // Incomplete funding: unpriced, even when the edit has a cost or is free.
    expect(offerUnpriced({ funding: funding({ feesCents: null }), charged: true, cost: 25 })).toBe(true);
    expect(offerUnpriced({ funding: funding({ keptCents: null }), charged: false, cost: null })).toBe(true);
  });
});
