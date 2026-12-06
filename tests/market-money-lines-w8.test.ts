import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { sellerLines } from "../src/renderer/src/components/market/chatCardWords.js";
import { FundingFigures } from "../src/renderer/src/components/market/SellerQuote.js";
import type { EarnFundingQuote, Money } from "../src/vendor/agenc-wallet/types.js";

// Real test 5, tester C: cards whose lines did not add up to "Moves", and a
// Turn on Earns panel with every figure and its SOL in the open.
const usd = (quotedUsd: string, lamports: string): Money => ({ lamports, usdCents: Number(quotedUsd) * 100, quotedUsd });
const zero: Money = { lamports: "0", usdCents: 0, quotedUsd: "0" };

function quote(over: { agentBalance: Money; totalFromMain: Money; fromMain: Money; lockedStake?: Money; reclaimNow?: Money }): EarnFundingQuote {
  return {
    quoteId: "q1", agentId: "a1", expiresAt: Date.now() + 300_000, confirmAction: true, offerPrice: null,
    sellerFunding: {
      alreadyStaked: zero, lockedStake: over.lockedStake ?? zero,
      claimDeposits: usd("1.5", "15000000"), refundableClaimRent: usd("0.5", "5000000"),
      registrationRent: zero, listingRent: usd("0.6", "6000000"), moderationRent: usd("0.3", "3000000"),
      firstClaimRecordRent: usd("0.0995", "995000"), setupFees: usd("0.0003", "3000"),
      feeReserve: usd("1.26", "12600000"), reclaimNow: over.reclaimNow ?? zero,
    },
    registration: zero, listings: zero, checks: zero, workingReserve: zero,
    networkReserve: usd("0.02", "200000"), agentBalance: over.agentBalance, requiredBalance: usd("4.2798", "42798000"),
    fromMain: over.fromMain, transferFee: usd("0.0002", "2000"), totalFromMain: over.totalFromMain,
    dailyRemaining: usd("5", "50000000"), requiresApproval: false,
  } as unknown as EarnFundingQuote;
}

const sumOf = (lines: readonly { amount: string }[]) => lines.reduce((total, line) =>
  total + Math.round(Number(line.amount.replace("−", "-").replace("$", "")) * 100), 0);

describe("money lines that add up to what moves", () => {
  it("takes off what the agent already holds, so the offer card adds up (C 3)", () => {
    const lines = sellerLines(quote({ agentBalance: usd("1.89", "18900000"), fromMain: usd("2.3898", "23898000"),
      totalFromMain: usd("2.39", "23900000"), reclaimNow: usd("1.8", "18000000") }));
    expect(lines).toEqual([
      { label: "Kept as rent and fees", amount: "$1.00" },
      { label: "Reserved for running jobs", amount: "$3.28" },
      { label: "Already with the agent", amount: "−$1.89" },
    ]);
    expect(sumOf(lines)).toBe(239);
    // What can be taken back is not part of what moves: it is in Details.
    expect(lines.map((line) => line.label)).not.toContain("You can take back now");
  });

  it("counts the deposit inside what moves, never beside it (C 2)", () => {
    const lines = sellerLines(quote({ agentBalance: zero, lockedStake: usd("1", "10000000"),
      fromMain: usd("5.2798", "52798000"), totalFromMain: usd("5.28", "52800000") }));
    expect(lines.map((line) => line.label)).toEqual(["Stake held until you retire it", "Kept as rent and fees", "Reserved for running jobs"]);
    expect(sumOf(lines)).toBe(528);
  });

  it("shows Turn on Earns in dollars, with every exact figure behind Details (C 4)", () => {
    const html = renderToStaticMarkup(createElement(FundingFigures, { quote: quote({ agentBalance: zero,
      fromMain: usd("4.2798", "42798000"), totalFromMain: usd("4.28", "42800000") }) }));
    const [open, details] = html.split("<details");
    expect(open).toContain("Moves $4.28 from your main balance");
    expect(open).not.toMatch(/SOL/);
    expect(details).toContain("Total from your main balance");
    expect(details).toContain("$4.28 (0.0428 SOL)");
  });
});
