import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { outputAgreementCriterion } from "../src/vendor/agenc-wallet/job-exchange.js";
import { ApprovalCard } from "../src/renderer/src/components/market/parts.js";
import { ChatApprovalCard } from "../src/renderer/src/components/market/ChatMarketCard.js";
import { approvalCardKey } from "../src/renderer/src/components/market/chatCardLive.js";
import { matchesDisplayedHire } from "../src/renderer/src/components/market/displayedHire.js";
import type { ApprovalView, JobView, ServiceView } from "../src/vendor/agenc-wallet/types.js";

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
  for (const value of ["Listing version 14", "data-lamports=\"3000999\"", operator, "1.23%", "0.000036912 SOL",
    "Marketplace share, at most (5%)", "0.000150049 SOL", "0.002814038 SOL", "0.00285095 SOL", "If the operator cannot be paid, the seller keeps at least"]) expect(html).toContain(value);
  // In the open: the operator's part of the price. The rest stands behind Details.
  const open = html.replace(/<details[\s\S]*?<\/details>/g, "");
  expect(open).toContain("Operator share, 1.23% of the price</dt>");
  expect(open).not.toMatch(/Listing version|Seller keeps|7woYe/i);
});

it("reserves file terms for agreed files and keeps the floating card to one short warning", () => {
  const criterion = outputAgreementCriterion({ requiredFiles: ["notes.txt"], allowTextOnly: false });
  const card = (acceptance: string[], compact: boolean) => renderToStaticMarkup(createElement(ApprovalCard, {
    approval: { ...approval, acceptance }, compact, onDecide: async () => {},
  }));
  for (const compact of [false, true]) {
    expect(card(["Edit this."], compact)).not.toMatch(/Change requests|Keep the app open|automatic requests/i);
  }
  expect(card([criterion], false)).toContain("Change requests");
  const toast = card([criterion], true);
  expect(toast).not.toMatch(/Change requests|Keep the app open/);
  expect(toast).toContain("Up to 2 requests. Auto requests may cost fees.");
});

it("compares the selected catalog row with the quote before confirmation", () => {
  expect(matchesDisplayedHire(service, approval)).toBe(true);
  for (const changed of [{ listingVersion: "15" }, { operator: null }, { operatorFeeBps: 124 }, { price: money("3000998") },
    { proceeds: { operatorFee: money("0"), sellerNet: money("3000000") } }]) {
    expect(matchesDisplayedHire({ ...service, ...changed }, approval)).toBe(false);
  }
});

it("shows the full seller and listing addresses in Details, including a different listing signer", () => {
  const provider = "Seller" + "1".repeat(36), listing = "Listing" + "2".repeat(36), signer = "Signer" + "3".repeat(36);
  const selected = { ...service, listing, provider, availability: { identity: { listing, provider: signer, version: "14" }, heartbeat: null } };
  const order = { ...approval, service: selected };
  const changed = { ...order, service: { ...selected, provider: "Other" + "1".repeat(36) } };
  const cards = (a: ApprovalView) => [
    renderToStaticMarkup(createElement(ChatApprovalCard, { approval: a, waiting: true, onOpenMarket() {}, onDecide: async () => {} })),
    renderToStaticMarkup(createElement(ApprovalCard, { approval: a, compact: true, onDecide: async () => {} })),
  ];
  for (const a of [order, { ...order, networkFees: money("5000"), retainedRent: money("12000") }]) {
    for (const html of cards(a)) {
      const details = html.match(/<details[\s\S]*?<\/details>/g) ?? [];
      expect(details).toHaveLength(1);
      for (const address of [provider, listing, signer]) expect(details[0]).toContain(address);
      expect(html.replace(details[0]!, "")).not.toContain(provider);
    }
  }
  for (const html of cards({ ...approval, service: null, kind: "request" })) expect(html).not.toContain("Seller address");
  const inquiry = { listing, version: "14", buyer: "Buyer", provider: "Agreed" + "4".repeat(36), terms: [], agreementHash: "hash" };
  const pinned = { ...order, terms: { ...order.terms!, inquiry } };
  for (const html of cards(pinned)) expect(html).toContain(inquiry.provider);
  const job = { provider: changed.service.provider } as JobView;
  const chat = renderToStaticMarkup(createElement(ChatApprovalCard, { approval: order, waiting: true, job, onOpenMarket() {}, onDecide: async () => {} }));
  expect(chat).toContain(provider);
  expect(chat).toContain(job.provider);
  expect(approvalCardKey([changed])).not.toBe(approvalCardKey([order]));
  expect(matchesDisplayedHire(selected, changed)).toBe(false);
});

it("checks exact USDC units and decimals even if the old price field did not change", async () => {
  const { USDC_MINT } = await import("../src/vendor/agenc-wallet/format.js");
  const token = { ...price, mint: USDC_MINT, decimals: 6, units: price.lamports };
  const row = { ...service, price: token };
  const order = { ...approval, service: row, price: token };
  expect(matchesDisplayedHire(row, order)).toBe(true);
  for (const changed of [{ ...token, units: "3000998" }, { ...token, decimals: 9 }]) {
    expect(matchesDisplayedHire(row, { ...order, price: changed })).toBe(false);
    expect(matchesDisplayedHire(row, { ...order, service: { ...row, price: changed } })).toBe(false);
  }
});
