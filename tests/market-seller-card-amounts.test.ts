import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { EarnFundingQuote } from "../src/vendor/agenc-wallet/types.js";
import { DEFAULT_SELLER_TERMS } from "../src/vendor/agenc-wallet/seller-terms.js";
import { FundingFigures, SellerDetails } from "../src/renderer/src/components/market/SellerQuote.js";
import { atPriceRate } from "../src/renderer/src/components/market/sellerAmounts.js";

const money = (lamports: string, usdCents: number | null) => ({ lamports, usdCents });
// $100 a SOL: 3,000,000 lamports is $0.30.
const price = money("3000000", 30);

it("gives a lamport amount in dollars at the card's own rate, rounding to the cent", () => {
  expect(atPriceRate("2500000", price)).toEqual(money("2500000", 25));
  expect(atPriceRate("2549999", price)).toEqual(money("2549999", 25));
  expect(atPriceRate("2550000", price)).toEqual(money("2550000", 26));
  expect(atPriceRate("3000999", { lamports: "3000999", usdCents: 30, quotedUsd: "0.3000999" })).toEqual(money("3000999", 30));
  expect(atPriceRate("1000", money("3000000", null))).toEqual(money("1000", null));
});

it("shows the minimum price and the supplier limit in dollars, with no SOL in the open, and names the capability in words", () => {
  const zero = money("0", 0);
  const quote = {
    quoteId: "fund_1", agentId: "agent", expiresAt: 0, confirmAction: true, offerPrice: price, requiresApproval: false,
    registration: zero, listings: zero, checks: zero, workingReserve: zero, networkReserve: zero, agentBalance: zero,
    requiredBalance: zero, fromMain: zero, transferFee: zero, totalFromMain: zero, dailyRemaining: zero,
    serviceAdmission: { minimumPriceLamports: "2500000", modelBudgetCents: 21, capabilities: "5" },
  } as unknown as EarnFundingQuote;
  const figures = renderToStaticMarkup(createElement(FundingFigures, { quote }));
  // Real test 8: dollars in the open; exact SOL figures only behind Details.
  expect(figures).toContain("<dd>$0.25</dd>");
  expect(figures.split("<details")[0]).not.toMatch(/SOL/);
  expect(figures).toContain("General computation and file storage");
  expect(figures).not.toMatch(/lamports|capability mask/i);

  const terms = { ...DEFAULT_SELLER_TERMS, childPolicy: { allowedListings: ["Supplier"], maxDebitLamports: "1500000", returnBeforeSecs: 600 } };
  const details = renderToStaticMarkup(createElement(SellerDetails, { terms, price, proceeds: undefined } as never));
  expect(details).toContain("Total limit $0.15.");
  expect(details.split("<details")[0]).not.toMatch(/SOL/);
  expect(details).not.toContain("lamports");
});
