import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ApprovalCard } from "../src/renderer/src/components/market/parts.js";
import { matchesDisplayedHire } from "../src/renderer/src/components/market/displayedHire.js";
import type { ApprovalView, ServiceView } from "../src/vendor/agenc-wallet/types.js";

const money = (lamports: string) => ({ lamports, usdCents: Number(lamports) / 100000 });
const price = money("3000999");
const operator = "7woYeHixy8SaxgMGWzg7aXkcrQS8VKdEKS6Xy5DwcYYr";
const hire = { listingVersion: "14", price, operator, operatorFeeBps: 123, operatorFee: money("36912"),
  marketplaceFeeBps: 500, maximumMarketplaceFee: money("150049"),
  minimumSellerNet: money("2814038"), minimumSellerNetIfOperatorCannotReceive: money("2850950") };
const service = { listing: "listed", name: "Edit a line", listingVersion: "14", operator, operatorFeeBps: 123,
  price, details: "ready", summary: "A line edit", record: "unavailable", marketFee: null } as ServiceView;
const approval: ApprovalView = { kind: "hire", agentName: "Buyer", id: "quote1", agentId: "a", jobId: "job1",
  createdAt: 1, expiresAt: Date.now() + 300000, request: "One line", service, price,
  terms: { deadline: 1800000000, reviewWindowSecs: 3600, listingDurationSecs: 3600, eligibility: null, hire },
  deposits: money("200000"), fees: money("5000"), fromMain: money("0") };

it.each([false, true])("shows the exact hire and both possible payouts with compact=%s", compact => {
  const html = renderToStaticMarkup(createElement(ApprovalCard, { approval, compact, onDecide: async () => {} }));
  for (const value of ["Listing version", "14", "data-lamports=\"3000999\"", operator, "1.23%", "0.000036912 SOL",
    "Maximum marketplace fee (5%)", "0.000150049 SOL", "0.002814038 SOL", "0.00285095 SOL", "The operator receives zero"]) expect(html).toContain(value);
});

it("compares the selected catalog row with the quote before confirmation", () => {
  expect(matchesDisplayedHire(service, approval)).toBe(true);
  for (const changed of [{ listingVersion: "15" }, { operator: null }, { operatorFeeBps: 124 }, { price: money("3000998") },
    { proceeds: { operatorFee: money("0"), sellerNet: money("3000000") } }]) {
    expect(matchesDisplayedHire({ ...service, ...changed }, approval)).toBe(false);
  }
});
