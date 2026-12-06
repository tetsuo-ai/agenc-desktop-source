import { expect, it } from "vitest";
import type { WorkerQuote } from "../src/vendor/agenc-wallet/types.js";
import { workQuoteForChat } from "../src/main/market/marketWork.js";

const money = (lamports: string, usdCents: number) => ({ lamports, usdCents });
const small = money("5000", 0.05);
const quote = (charge: ReturnType<typeof money>, left: ReturnType<typeof money>): WorkerQuote => ({
  id: "work_1", agentId: "worker", action: "claim", charge, dailyRemaining: left, expiresAt: 1800000000000, flows: [], balances: [],
  job: { task: "task", title: "House job", brief: null, direct: false, buyer: "buyer-address", worker: "worker-address", treasury: "treasury-address",
    futureRent: small, contest: false, modelBudgetCents: null, request: "Write one line.", criteria: [], deadline: 1800000000, reward: money("50000000", 500),
    payout: money("49000000", 490), deposit: small, rent: small, recordRent: small, feeReserve: small, networkFee: small, depositReturns: null,
    reviewSeconds: 3600, releaseBy: null, releaseWindow: null, expiresAt: null, resultHash: null, resultBytes: null, preview: null,
    canSubmit: false, canRelease: false } as unknown as WorkerQuote["job"],
});

// Found on a tester's Mac: the card's button stayed off with no reason, and
// the chat could not tell the person why.
it("tells the chat when a quote is more than the agent may spend today", () => {
  const over = workQuoteForChat(quote(money("9041800", 90.42), money("0", 0)));
  expect(over.fits_daily_amount).toBe(false);
  expect(over.daily_amount_note).toMatch(/\$0\.90/);
  // The person's yes to the exact quote covers it (owner, 0.1.16 real test 2).
  expect(over.daily_amount_note).toMatch(/yes covers it for this job only/);
  expect(over.daily_amount_note).not.toMatch(/raise|cannot approve/i);
  const fits = workQuoteForChat(quote(money("9041800", 90.42), money("50000000", 500)));
  expect(fits.fits_daily_amount).toBe(true);
  expect(fits).not.toHaveProperty("daily_amount_note");
});
