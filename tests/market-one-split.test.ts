/**
 * rt9 bug 2 and rt10 bug 3: the chat card split $1.86 as "Comes back when the job ends $1.39" and
 * "Fees, not returned $0.27" while Market's card said "Deposit, returned when the job ends $1.40" and
 * "Rent kept by the marketplace $0.26", and $1.40 came back. Both cards now name the same lines with
 * the same cents. The first job also carries the payer's marketplace record, named on both.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ApprovalView } from "../src/vendor/agenc-wallet/types.js";
import { shortApprovalCard } from "../src/renderer/src/components/market/chatCardWords.js";
import { JobQuoteDetails } from "../src/renderer/src/components/market/parts.js";

const usd = (dollars: number) => ({ lamports: String(Math.round(dollars * 1e7)), usdCents: dollars * 100, quotedUsd: String(dollars) });

// rt10's hire: price $0.20, network $0.0038, rent kept $0.2630 (first record $0.1300 of it), deposit back $1.3962,
// first cancellation record $0.18 paid only if needed. Together $1.86.
function approval(first: boolean): ApprovalView {
  const rent = first ? 0.263 : 0.133;
  const kept = 0.0038 + rent;
  const total = 0.2 + kept + 1.3962;
  return {
    id: "ap_1", jobId: "j1", agentId: "a1", agentName: "My assistant", kind: "hire", request: "One haiku.",
    service: { name: "Haiku Writer", deliverySecs: 3600 },
    price: usd(0.2), deposits: usd(kept + 1.3962 + 0.18), fees: usd(kept + 0.18),
    networkFees: usd(0.0038), retainedRent: usd(rent), cancellationRent: usd(0.18), refundableDeposit: usd(1.3962),
    ...(first && { firstRecordRent: usd(0.13) }),
    marketFee: { bps: 500, amount: usd(0.01) },
    total: usd(total + 0.18), fromMain: usd(total + 0.18), createdAt: 1, expiresAt: Date.now() + 60_000,
  } as unknown as ApprovalView;
}

const marketText = (view: ApprovalView) => renderToStaticMarkup(createElement(JobQuoteDetails, { approval: view }))
  .replace(/<\/(dt|dd)>/g, " | ").replace(/<[^>]+>/g, "").replace(/\s+/g, " ");

describe("one split of the same money on the chat card and Market's card", () => {
  it("names the deposit and the rent kept with Market's cents", () => {
    const view = approval(true);
    const card = shortApprovalCard(view);
    const line = (label: string) => card.lines.find((entry) => entry.label === label)?.amount;
    expect(card.total).toBe("Moves $1.86 from your main balance");
    expect(line("Deposit, returned when the job ends")).toBe("$1.40");
    expect(line("Rent kept by the marketplace")).toBe("$0.26");
    expect(card.lines.map((entry) => entry.label)).not.toContain("Comes back when the job ends");
    expect(card.lines.map((entry) => entry.label)).not.toContain("Fees, not returned");
    const market = marketText(view);
    expect(market).toContain("Deposit, returned when the job ends | $1.40");
    expect(market).toContain("Rent kept by the marketplace | $0.26");
    expect(market).toContain("Together | $1.86");
  });

  it("names the first time's marketplace record on both cards, and not on the next job", () => {
    const card = shortApprovalCard(approval(true));
    expect(card.lines.find((entry) => entry.label === "First time only: your marketplace record")?.amount).toBe("$0.13");
    expect(card.lines.some((entry) => entry.label.startsWith("First cancellation"))).toBe(true);
    expect(card.lines.length).toBeLessThanOrEqual(4);
    expect(marketText(approval(true))).toContain("First time only: your marketplace record | $0.13");
    const next = shortApprovalCard(approval(false));
    expect(next.lines.some((entry) => entry.label.startsWith("First time only"))).toBe(false);
    expect(marketText(approval(false))).not.toContain("First time only");
    expect(next.total).toBe("Moves $1.73 from your main balance");
  });
});
