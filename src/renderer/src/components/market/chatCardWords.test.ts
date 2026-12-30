import { describe, expect, it } from "vitest";
import { centsOf, centsText, detailMoneyText, MOST_SHORT_LINES, plannedSteps, shortApprovalCard, shortOfferCard, elapsedWords, chatOfCard } from "./chatCardWords.js";
import type { MarketOfferAsk } from "../../../../shared/market.js";
import type { ApprovalView, EarnFundingQuote, Money } from "../../../../vendor/agenc-wallet/types.js";

const usd = (quotedUsd: string, lamports: string): Money => ({ lamports, usdCents: Number(quotedUsd) * 100, quotedUsd });
const zero: Money = { lamports: "0", usdCents: 0 };

/** The owner's card of 2026-11-25: a poem service at $0.50, 30 minutes, with the wallet's long decimals. */
function poemAsk(): MarketOfferAsk {
  const quote = {
    quoteId: "q1", agentId: "a1", expiresAt: Date.now() + 300_000, confirmAction: true,
    offerPrice: usd("0.5", "7500000"),
    sellerTerms: { deliverySecs: 1800, category: "writing", tags: ["poem"], inputs: [], outputs: [], maxOpenJobs: 1 },
    sellerFunding: {
      price: usd("0.5", "7500000"),
      lockedStake: usd("0.6667948602", "10000000"),
      claimDeposits: usd("0.3333974301", "5000000"),
      registrationRent: usd("0.1", "1500000"),
      listingRent: usd("0.2", "3000000"),
      moderationRent: usd("0.1", "1500000"),
      firstClaimRecordRent: usd("0.0400125", "600000"),
      setupFees: usd("0.0003333974301", "5000"),
      refundableClaimRent: usd("0.2479516695345312", "3718000"),
      reclaimNow: zero,
      feeReserve: usd("1.2", "18000000"),
    },
    registration: zero, listings: zero, checks: zero, workingReserve: zero,
    networkReserve: usd("0.02", "300000"), agentBalance: zero, requiredBalance: zero,
    fromMain: usd("3.1121609899853088", "46676000"), transferFee: usd("0.0003333974301", "5000"),
    totalFromMain: usd("3.1124943874154088", "46681000"), dailyRemaining: zero, requiresApproval: true,
    capacity: { open: 0, proposed: 1, pausing: false },
  } as unknown as EarnFundingQuote;
  return {
    id: "offer_1", agentId: "a1", agentName: "Poet", kind: "new", name: "Short poem", description: "A short poem on any topic.",
    priceCents: 50, charged: true, cost: 20, note: null, quote, network: "mainnet", createdAt: 1, expiresAt: Date.now() + 600_000,
    funding: { fromMainCents: 311.249, feesCents: 64, keptCents: 247, dailyLeftCents: 0, needsApproval: true, approvalText: null, expiresAt: Date.now() + 300_000 },
    roomSetup: { downloadBytes: 0, switchOn: true }, chatSessionId: "chat-1",
  } as MarketOfferAsk;
}

describe("short chat card words", () => {
  it("says every dollar amount in cents, tiny ones as less than a cent", () => {
    expect(centsText(311.24943874154088)).toBe("$3.11");
    expect(centsText(25)).toBe("$0.25");
    expect(centsText(0.03333974301)).toBe("less than $0.01");
    expect(centsText(0)).toBe("$0.00");
    expect(centsOf(usd("0.6667948602", "10000000"))).toBeCloseTo(66.67948602);
    expect(centsOf({ lamports: "1", usdCents: null })).toBeNull();
    expect(detailMoneyText(usd("0.6667948602", "10000000"))).toBe("$0.67 (0.01 SOL)");
  });

  it("leads the poem card with price, delivery in words and one total, then at most four lines", () => {
    const card = shortOfferCard(poemAsk());
    expect(card.price).toBe("$0.50");
    expect(card.delivery).toBe("30 minutes");
    expect(card.total).toBe("Moves $3.11 from your main balance");
    expect(card.lines.length).toBeLessThanOrEqual(MOST_SHORT_LINES);
    expect(card.lines).toContainEqual({ label: "Stake held until you retire it", amount: "$0.67" });
    const shown = [card.price, card.delivery, card.total, ...card.lines.map((line) => `${line.label} ${line.amount}`)].join(" | ");
    // No long decimal, no SOL, no seconds and no long dash before Details.
    expect(shown).not.toMatch(/\$\d+\.\d{3,}|SOL|seconds|—/);
    // Details keep every figure, in cents with SOL beside it.
    const details = card.details.map((row) => `${row.label}: ${row.value}`).join("\n");
    expect(details).toContain("Total from your main balance: $3.11 (0.046681 SOL)");
    expect(details).toContain("Transfer fee: less than $0.01 (0.000005 SOL)");
    expect(details).not.toMatch(/\$\d+\.\d{3,}/);
  });

  it("names somebody else's share of every hire in the open, before every other line, and the whole address behind Details", () => {
    const operator = "7o1nQ4s8dTq2mVfYpR3bKxWcEhJtLuZaSgN9kMvB5rXe";
    const ask = poemAsk();
    const quote = { ...ask.quote!, sellerTerms: { ...ask.quote!.sellerTerms!, operator, operatorFeeBps: 2000 },
      proceeds: { operatorFee: usd("0.1", "1500000"), marketFee: null, sellerNet: null } } as EarnFundingQuote;
    const plain = shortOfferCard(ask), card = shortOfferCard({ ...ask, kind: "terms", quote });
    expect(card.lines).toEqual([{ label: "20% of each hire goes to another address", amount: "$0.10" }, ...plain.lines]);
    expect(card.details).toContainEqual({ label: "Operator, the other address", value: operator });
    expect(card.details).toContainEqual({ label: "Operator share per hire", value: "$0.10 (0.0015 SOL)" });
    // A share too small to pay on this price, or one the wallet gave no figure for, is a share all the same.
    expect(shortOfferCard({ ...ask, quote: { ...quote, proceeds: { ...quote.proceeds!, operatorFee: zero } } }).lines[0]!.amount).toBe("$0.00");
    expect(shortOfferCard({ ...ask, quote: { ...quote, proceeds: undefined } as EarnFundingQuote }).lines[0]!.amount).toBe("20%");
    for (const none of [{ operator: null, operatorFeeBps: 0 }, { operator, operatorFeeBps: 0 }]) {
      const card = shortOfferCard({ ...ask, quote: { ...quote, sellerTerms: { ...quote.sellerTerms!, ...none } } });
      expect(card.lines).toEqual(plain.lines);
      expect(card.details.some(row => row.label.startsWith("Operator"))).toBe(false);
    }
  });

  it("plans the steps a yes goes through", () => {
    expect(plannedSteps(poemAsk())).toEqual(["Checking the figures and the service", "Checking the job room", "Turning on Take jobs", "Publishing the service"]);
    expect(plannedSteps({ ...poemAsk(), roomSetup: undefined, kind: "pause" } as MarketOfferAsk)).toEqual(["Checking the figures and the service", "Taking it off offer"]);
    expect(elapsedWords(4_200)).toBe("4 seconds");
    expect(elapsedWords(125_000)).toBe("2 minutes");
  });

  it("shortens a hire to its price, total and plain lines", () => {
    const approval = {
      id: "ap_1", jobId: "j1", agentId: "a1", agentName: "Coder", kind: "hire", request: "Edit this.",
      service: { name: "Editing", deliverySecs: 3600 }, price: usd("2.5", "37000000"), deposits: usd("0.0812345", "1200000"),
      fees: usd("0.0012345", "18000"), fromMain: usd("2.5812345", "38200000"), createdAt: 1, expiresAt: Date.now() + 1000,
      terms: { reviewWindowSecs: 86400 },
    } as unknown as ApprovalView;
    const card = shortApprovalCard(approval);
    expect(card.price).toBe("$2.50");
    expect(card.delivery).toBe("1 hour");
    expect(card.total).toBe("Moves $2.58 from your main balance");
    expect(card.lines).toContainEqual({ label: "Returns after cleanup", amount: "$0.08" });
    expect(card.lines).toContainEqual({ label: "Fees, not returned", amount: "less than $0.01" });
  });

  it("gives the fees one figure on the card and in its Details (rt5 A 4: $0.44 beside $0.45)", () => {
    // The rt5 post card: reward $0.10, moves $1.73, $1.19 back, fees $0.45 on their own.
    const approval = {
      id: "ap_2", jobId: "j2", agentId: "a1", agentName: "Coder", kind: "request", request: "Write one sentence.",
      service: null, price: usd("0.1", "1000000"), deposits: usd("1.6349", "16340000"),
      fees: usd("0.4457", "4457000"), refundableDeposit: usd("1.1892", "11883000"), fromMain: usd("1.7349", "17340000"),
      createdAt: 1, expiresAt: Date.now() + 1000,
    } as unknown as ApprovalView;
    const card = shortApprovalCard(approval);
    expect(card.total).toBe("Moves $1.73 from your main balance");
    const fees = card.lines.find((entry) => entry.label === "Fees, not returned")!.amount;
    const back = card.lines.find((entry) => entry.label === "Returns after cleanup")!.amount;
    const detail = card.details.find((row) => row.label === "Of that, not returned")!.value;
    expect(fees).toBe("$0.45");
    expect(back).toBe("$1.18");
    expect(detail.startsWith(`${fees} (`)).toBe(true);
    const deposits = card.details.find((row) => row.label === "Deposits and fees")!.value;
    const cents = (text: string) => Math.round(Number(text.replace(/[^0-9.]/g, "")) * 100);
    expect(cents(deposits.split(" (")[0]!)).toBe(cents(fees) + cents(back));
  });

  it("finds a card's chat from the map, or from the service change itself", () => {
    expect(chatOfCard("ap_1", { ap_1: "c1" })).toBe("c1");
    expect(chatOfCard("offer_1", {}, poemAsk())).toBe("chat-1");
    expect(chatOfCard("ap_2", {})).toBeUndefined();
  });
});
