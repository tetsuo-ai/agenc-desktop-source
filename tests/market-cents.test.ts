/**
 * Every Market page says dollars in cents (real test 3: "$3.375388 from your
 * balance", "$1.907504" on a hire). The wallet's exact quoted dollars round
 * to the cent; a fraction of a cent reads "less than $0.01".
 */
import { describe, expect, it } from "vitest";
import { marketDollars } from "../src/renderer/src/market.js";

describe("Market's dollars are in cents", () => {
  it("rounds the wallet's exact quoted dollars to the cent", () => {
    expect(marketDollars({ lamports: "1", usdCents: 337.5388, quotedUsd: "3.375388" })).toBe("$3.38");
    expect(marketDollars({ lamports: "1", usdCents: 190.7504, quotedUsd: "1.907504" })).toBe("$1.91");
    expect(marketDollars({ lamports: "1", usdCents: 50, quotedUsd: "0.50" })).toBe("$0.50");
  });
  it("says less than a cent plainly, and keeps a missing estimate blank", () => {
    expect(marketDollars({ lamports: "1", usdCents: 0.0004, quotedUsd: "0.000004" })).toBe("less than $0.01");
    expect(marketDollars({ lamports: "1", usdCents: 0.4 })).toBe("less than $0.01");
    expect(marketDollars({ lamports: "1", usdCents: null })).toBeNull();
  });
});

import { fundingApprovalText } from "../src/shared/market.js";
import { centsOf, centsText } from "../src/renderer/src/components/market/chatCardWords.js";

describe("the offer card says one total (real test 3: $5.78 and $5.79)", () => {
  it.each([
    { lamports: "1", usdCents: 578.4, quotedUsd: "5.784" },
    { lamports: "1", usdCents: 578.4 },
    { lamports: "1", usdCents: 121.08 },
    { lamports: "1", usdCents: 330.5, quotedUsd: "3.305" },
  ])("the approval line and the card's total name the same figure for %o", (money) => {
    const total = centsText(centsOf(money)!);
    expect(fundingApprovalText(money)).toBe(`Needs your approval: moving ${total} from your main balance.`);
    expect(marketDollars(money)).toBe(total);
  });
});

import { releaseNoticeWords } from "../src/renderer/src/components/market/releaseWords.js";
import { whenWords } from "../src/renderer/src/components/market/JobTerms.js";
import { reviewAmount } from "../src/renderer/src/components/market/JobReview.js";

describe("Give job back says its time and parties in plain words (real test 3)", () => {
  const worker = "Wrk1111111111111111111111111111111111111111";
  const buyer = "Buy1111111111111111111111111111111111111111";
  const job = { worker, deposit: { lamports: "5000000", usdCents: 50 }, releaseBy: 1_795_000_000,
    releaseWindow: { phase: "early" as const, pauseAt: 1_795_000_000, resumeAt: 1_795_000_100, lateRecipient: buyer, notice: "x" } };
  it("names the time in local words, never UTC, and keeps addresses behind Details", () => {
    const notice = releaseNoticeWords(job, 1_794_000_000_000)!;
    expect(notice.text).toContain(`by ${whenWords(1_795_000_000_000, 1_794_000_000_000)}`);
    expect(notice.text).not.toMatch(/\d{4}-\d\d-\d\dT|at or before|[1-9A-HJ-NP-Za-km-z]{32,44}/);
    expect(notice.text).toContain("pays the deposit to the buyer");
    expect(notice.details).toEqual([`Your agent: ${worker}`, `Buyer: ${buyer}`]);
  });
  it("says a paused window in local words, with who gets the deposit after it", () => {
    const text = releaseNoticeWords({ ...job, releaseWindow: { ...job.releaseWindow, phase: "paused" } }, 1_794_000_000_000)!.text;
    expect(text).toContain(`Giving it back is paused until ${whenWords(1_795_000_100_000, 1_794_000_000_000)}`);
    expect(text).toContain("After that, the buyer gets the deposit.");
  });
  it("says who gets the deposit after the window", () => {
    expect(releaseNoticeWords({ ...job, releaseWindow: { ...job.releaseWindow, phase: "late", lateRecipient: worker } })!.text)
      .toMatch(/^The return window has ended, so your agent gets the deposit\./);
  });
  it("a job's review amounts are in cents, never lamports", () => {
    expect(reviewAmount({ lamports: "1000000", usdCents: 12.5 })).toBe("$0.13");
    expect(reviewAmount({ lamports: "1000000", usdCents: null })).not.toMatch(/lamport/);
  });
});
