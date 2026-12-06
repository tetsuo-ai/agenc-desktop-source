import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Money } from "../src/vendor/agenc-wallet/types.js";
import type { RatingQuote } from "../src/vendor/agenc-wallet/money-operations.js";
import { JobMargin } from "../src/renderer/src/components/market/JobMargin.js";
import { JobRating } from "../src/renderer/src/components/market/JobRating.js";
import { SellerStars } from "../src/renderer/src/components/market/SellerStars.js";
import type { JobView, JobTerms } from "../src/vendor/agenc-wallet/types.js";
import { jobStartedAt } from "../src/renderer/src/components/market/jobWords.js";
import { TermsSummary } from "../src/renderer/src/components/market/JobTerms.js";

/** rt5 (rel/0.1.16 55d69382), tester A: stars, totals and times that match everywhere. */

const usd = (quotedUsd: string, lamports: string): Money => ({ lamports, usdCents: Number(quotedUsd) * 100, quotedUsd });
/** The text a person reads, with what is behind Details cut out. */
function open(html: string): string {
  return html.replace(/<details[\s\S]*?<\/details>/g, " ").replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ").trim();
}
function all(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

describe("SOL only behind Details (rt5 A 6)", () => {
  it("names the settled seller credit in dollars, with SOL behind Details", () => {
    const html = renderToStaticMarkup(createElement(JobMargin, { credit: usd("0.1", "950000"),
      usage: { costUsd: 0.01, reservedCents: 10, runs: 1 } }));
    expect(open(html)).toContain("Settled seller credit $0.10");
    expect(open(html)).not.toContain("SOL");
    expect(all(html)).toContain("0.00095 SOL");
  });

  it("gives the star quote in dollars, with SOL behind Details", () => {
    const quote: RatingQuote = { id: "r1", jobId: "j1", task: "t", listing: "Sea haiku", payer: "P", score: 5,
      fee: usd("0.0005", "5000"), rent: usd("0.39", "3946320"), maximumDebit: usd("0.40", "3951320"), expiresAt: Date.now() + 60_000 };
    const html = renderToStaticMarkup(createElement(JobRating, { quote, onRate: () => {} }));
    expect(open(html)).toContain("Permanent rating rent $0.39");
    expect(open(html)).toContain("Maximum debit $0.40");
    expect(open(html)).not.toContain("SOL");
    expect(all(html)).toContain("0.00394632 SOL");
  });
});

describe("the seller's job view (rt5 A 1)", () => {
  const job = (rating: number | null) => ({ id: "j1", role: "working", kind: "hire", status: "paid", rating, canRate: false,
    canRefund: false, canDispute: false, canApprove: false, price: usd("0.2", "2000000"), agentId: "a1" }) as unknown as JobView;
  it("shows the stars the buyer gave", () => {
    const html = renderToStaticMarkup(createElement(SellerStars, { job: job(5) }));
    expect(open(html)).toContain("The buyer gave this job 5 stars of 5.");
  });
  it("says nothing about stars before the buyer gives any", () => {
    const html = renderToStaticMarkup(createElement(SellerStars, { job: job(null) }));
    expect(open(html)).not.toMatch(/stars? of 5/);
  });
});

describe("one model spending limit (rt5 A 6)", () => {
  it("names the whole job's limit the claim quote gave, not the first run's share", () => {
    const html = renderToStaticMarkup(createElement(JobMargin, { credit: usd("0.1", "950000"),
      usage: { costUsd: null, reservedCents: 6, unknownReservedCents: 6, budgetCents: 10, runs: 1 } }));
    expect(open(html)).toContain("Model spending limit for this job At most $0.10");
    expect(open(html)).toContain("Credit after model cost At least $0.00");
  });
  it("falls back to what the runs hold when the wallet did not record the job's limit", () => {
    const html = renderToStaticMarkup(createElement(JobMargin, { credit: usd("0.1", "950000"),
      usage: { costUsd: null, reservedCents: 6, unknownReservedCents: 6, runs: 1 } }));
    expect(open(html)).toContain("At most $0.06");
  });
});

describe("hire times (rt5 A 5)", () => {
  const asked = Date.parse("2026-11-25T21:49:55Z"), approved = Date.parse("2026-11-25T21:52:16Z");
  it("counts Hired from when the hire landed after the approval, not from the agent's ask", () => {
    const job = { role: "buying", createdAt: asked, hiredAt: approved + 3000 } as unknown as JobView;
    expect(jobStartedAt(job)).toBe(approved + 3000);
    expect(jobStartedAt({ ...job, hiredAt: undefined } as never)).toBe(asked);
  });
  it("says in plain words why the marketplace deadline is later than the delivery deadline", () => {
    const terms = { deadline: Math.floor(asked / 1000) + 3600, reviewWindowSecs: 86400, eligibility: null, listingDurationSecs: 3600 } as unknown as JobTerms;
    const html = renderToStaticMarkup(createElement(TermsSummary, { terms, marketplaceDeadline: Math.floor(approved / 1000) + 3600 }));
    expect(open(html)).toContain("Its clock started when the hire was approved. The delivery is still due by the delivery deadline.");
    const same = renderToStaticMarkup(createElement(TermsSummary, { terms, marketplaceDeadline: terms.deadline }));
    expect(open(same)).not.toContain("Marketplace deadline");
  });
});
