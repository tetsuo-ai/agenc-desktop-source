import { describe, expect, it } from "vitest";
import { earnQuoteParams } from "./marketHost.js";

describe("owner service funding quote", () => {
  const offer = { name: "Line Writer", summary: "One friendly line", price: { usdCents: 40 } };
  it("quotes the same setup ID and verified hires activation that will be confirmed", () => {
    const checked = { ...offer, setupId: "owner-setup_123", enableEarns: true };
    expect(earnQuoteParams({ agentId: "seller", offer: { ...checked, fundingQuoteId: "untrusted" } }))
      .toEqual({ agentId: "seller", offer: checked });
    expect(earnQuoteParams({ agentId: "seller", offer })).toEqual({ agentId: "seller", offer });
  });
  it("rejects an invalid setup identity or activation choice", () => {
    for (const flags of [{ setupId: "__proto__" }, { setupId: "" }, { setupId: 12 }, { enableEarns: false }, { enableEarns: "true" }])
      expect(earnQuoteParams({ agentId: "seller", offer: { ...offer, ...flags } })).toBeNull();
  });
});
