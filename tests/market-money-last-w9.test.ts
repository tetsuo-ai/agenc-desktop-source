/**
 * Real test 8: Market's own approval card and the Hire tab's quote counted the
 * buyer's first cancellation or turn-down record ($0.18, paid only if needed)
 * in "Together" and "From your main balance" ($1.60 shown, $1.42 moved), and
 * the hire form showed SOL figures, the provider's full address and raw
 * seconds in the open.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ApprovalView, ServiceView } from "../src/vendor/agenc-wallet/types.js";
import type { HirePayoutQuote } from "../src/vendor/agenc-wallet/hire-quote.js";
import { JobQuoteDetails } from "../src/renderer/src/components/market/parts.js";
import { HirePayout } from "../src/renderer/src/components/market/HirePayout.js";
import { SellerDetails } from "../src/renderer/src/components/market/SellerQuote.js";
import { ServiceIdentity } from "../src/renderer/src/components/market/ServiceIdentity.js";

const usd = (quotedUsd: string, lamports: string) => ({ lamports, usdCents: Number(quotedUsd) * 100, quotedUsd });
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const open = (html: string) => text(html.split("<details")[0]!);

function post(): ApprovalView {
  // The rt8 post: $0.10 + fees + $0.13 kept + $1.19 back = $1.42 moved; $0.18 only if needed.
  return {
    id: "ap_1", jobId: "j1", agentId: "a1", agentName: "My assistant", kind: "request", request: "One slogan.", service: null,
    price: usd("0.1", "1000000"), deposits: usd("1.5", "15000000"), fees: usd("0.31", "3100000"),
    networkFees: usd("0.004", "40000"), retainedRent: usd("0.13", "1300000"), cancellationRent: usd("0.18", "1800000"),
    refundableDeposit: usd("1.19", "11900000"), total: usd("1.6", "16000000"), fromMain: usd("1.6", "16000000"),
    createdAt: 1, expiresAt: Date.now() + 60_000, terms: { reviewWindowSecs: 86_400 },
  } as unknown as ApprovalView;
}

describe("Market's approval card counts what moves", () => {
  it("leaves the first cancellation or turn-down record out of Together and the main balance, after them", () => {
    const shown = text(renderToStaticMarkup(createElement(JobQuoteDetails, { approval: post() })));
    expect(shown).toMatch(/Together \$1\.42/);
    expect(shown).toMatch(/From your main balance \$1\.42 First cancellation or turn-down, paid only if needed \$0\.18/);
    expect(shown).not.toMatch(/\$1\.60/);
  });
});

describe("the hire form in dollars and words", () => {
  it("shows the hire's exact terms in dollars, with SOL and the operator's address behind Details", () => {
    const quote = { listingVersion: 3, price: usd("0.5", "5000000"), operator: "Op1111111111111111111111111111111111111111",
      operatorFeeBps: 0, operatorFee: usd("0", "0"), marketplaceFeeBps: 500, maximumMarketplaceFee: usd("0.025", "250000"),
      minimumSellerNet: usd("0.475", "4750000"), minimumSellerNetIfOperatorCannotReceive: usd("0.475", "4750000") } as unknown as HirePayoutQuote;
    const html = renderToStaticMarkup(createElement(HirePayout, { quote }));
    expect(open(html)).toContain("Exact price $0.50");
    expect(open(html)).not.toMatch(/SOL|Op1111/);
    expect(text(html)).toContain("0.005 SOL");
    expect(text(html)).toContain("Op1111111111111111111111111111111111111111");
  });

  it("says the delivery time in words and keeps SOL behind Details", () => {
    const html = renderToStaticMarkup(createElement(SellerDetails, { terms: { deliverySecs: 3600, operatorFeeBps: 0 },
      price: usd("0.2", "2000000"), proceeds: { operatorFee: usd("0", "0"), marketFee: usd("0.01", "100000"), sellerNet: usd("0.19", "1900000") } as never }));
    expect(open(html)).toMatch(/Delivery time 1 hour/);
    expect(open(html)).not.toMatch(/SOL|seconds/);
    expect(text(html)).toContain("0.002 SOL");
  });

  it("keeps the provider's ID behind Details", () => {
    const html = renderToStaticMarkup(createElement(ServiceIdentity, { service: { provider: "Prov111111111111111111111111111111111111111" } as ServiceView, onProvider() {} }));
    expect(open(html)).not.toContain("Prov111");
    expect(text(html)).toContain("Provider ID Prov111111111111111111111111111111111111111");
  });
});
