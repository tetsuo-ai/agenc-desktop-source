import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { WorkerSetupCard } from "../src/shared/market.js";
import type { ApprovalView, EarnFundingQuote, JobView, Money } from "../src/vendor/agenc-wallet/types.js";
import type { ReviewRecord } from "../src/vendor/agenc-wallet/reviews.js";
import { centsAddingUp } from "../src/renderer/src/components/market/centsAddUp.js";
import { shortApprovalCard, shortOfferCard } from "../src/renderer/src/components/market/chatCardWords.js";
import { SetupFigures } from "../src/renderer/src/components/market/WorkerSetup.js";
import { JobPartiesView } from "../src/renderer/src/components/market/MarketJobs.js";
import { JobMargin } from "../src/renderer/src/components/market/JobMargin.js";
import { jobStartedAt, modelCostText } from "../src/renderer/src/components/market/jobWords.js";
import { NO_REVIEW_YET, ReviewHistory } from "../src/renderer/src/components/market/JobReview.js";

/** Real test 4 (rel/0.1.16 31c37364): the last raw figures and addresses in Market. */

const usd = (quotedUsd: string, lamports: string): Money => ({ lamports, usdCents: Number(quotedUsd) * 100, quotedUsd });
const zero: Money = { lamports: "0", usdCents: 0 };

/** The text a person reads, with what is behind Details cut out. */
function open(html: string): string {
  return html.replace(/<details[\s\S]*?<\/details>/g, " ").replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ").trim();
}
function text(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ").trim();
}
const dollarsIn = (words: string) => [...words.matchAll(/\$(\d+\.\d\d)/g)].map((m) => Math.round(Number(m[1]) * 100));

describe("lines that add up to their total", () => {
  it("rounds the total once and gives the last line what is left", () => {
    // 0.10 + 1.186 + 0.4459 = 1.7319: each rounded alone reads 1.74 under "$1.73".
    expect(centsAddingUp(173.19, [10, 118.6, 44.59])).toEqual([10, 119, 44]);
    expect(centsAddingUp(204.4, [20, 139.6, 44.8])).toEqual([20, 140, 44]);
  });
  it("leaves figures alone that do not make up the total, or hold less than a cent", () => {
    expect(centsAddingUp(300, [10, 20])).toBeNull();
    expect(centsAddingUp(10.4, [10, 0.4])).toBeNull();
    expect(centsAddingUp(10, [])).toBeNull();
  });

  it("evens out a posted request's card (tester C: 0.10 + 1.19 + 0.45 under $1.73)", () => {
    const approval = {
      id: "ap1", agentId: "a1", agentName: "My assistant", service: null,
      price: usd("0.1", "1000000"), deposits: usd("1.6319", "16319000"), fees: usd("0.4459", "4459000"),
      fromMain: usd("1.7319", "17319000"), total: usd("1.7319", "17319000"), refundableDeposit: usd("1.186", "11860000"),
    } as unknown as ApprovalView;
    const card = shortApprovalCard(approval);
    expect(card.total).toBe("Moves $1.73 from your main balance");
    const parts = [card.price!, ...card.lines.map((line) => line.amount)];
    // rt5 A 4: the fee keeps its own rounding everywhere; what comes back takes the cent left over.
    expect(parts).toEqual(["$0.10", "$1.18", "$0.45"]);
    expect(dollarsIn(parts.join(" ")).reduce((a, b) => a + b, 0)).toBe(173);
  });

  it("evens out a seller's lines when they make up the total", () => {
    const quote = {
      quoteId: "q", agentId: "a", expiresAt: Date.now() + 300_000, confirmAction: true, offerPrice: usd("0.2", "2000000"),
      sellerFunding: {
        price: usd("0.2", "2000000"), lockedStake: usd("1.006", "10060000"), claimDeposits: usd("0.5", "5000000"),
        registrationRent: usd("0.5", "5000000"), listingRent: usd("0.494", "4940000"), moderationRent: usd("0.494", "4940000"),
        firstClaimRecordRent: zero, setupFees: zero, refundableClaimRent: usd("0.506", "5060000"), reclaimNow: zero,
        feeReserve: usd("2.292", "22920000"), alreadyStaked: undefined,
      },
      registration: zero, listings: zero, checks: zero, workingReserve: zero, networkReserve: zero, agentBalance: zero,
      fromMain: usd("5.792", "57920000"), transferFee: zero, totalFromMain: usd("5.792", "57920000"),
      dailyRemaining: zero, requiresApproval: true,
    } as unknown as EarnFundingQuote;
    const card = shortOfferCard({ id: "o", agentId: "a", agentName: "A", kind: "new", name: "Sea haiku", description: "",
      priceCents: 20, charged: false, cost: null, note: null, quote, network: "sandbox", createdAt: 1, expiresAt: Date.now() + 1,
      funding: null, roomSetup: null, chatSessionId: null } as never);
    // Alone: 1.01 + 1.49 + 3.30 = 5.80 under "$5.79"; evened, the lines make the total.
    const lines = card.lines.map((line) => line.amount);
    expect(card.total).toBe("Moves $5.79 from your main balance");
    expect(dollarsIn(lines.join(" ")).reduce((a, b) => a + b, 0)).toBe(579);
  });
});

/** Tester C's setup card: "Refundable claim and submission rent $0.51 (0.00509472 SOL)" among 17 lines. */
function setupCard(): WorkerSetupCard {
  const funding = {
    quoteId: "fund_1", agentId: "a1", expiresAt: Date.now() + 300_000, confirmAction: true,
    sellerFunding: {
      lockedStake: usd("0.5", "5000000"), claimDeposits: usd("0.5", "5000000"),
      registrationRent: usd("0.1", "1000000"), listingRent: zero, moderationRent: zero, firstClaimRecordRent: usd("0.06", "600000"),
      setupFees: usd("0.0005", "5000"), refundableClaimRent: usd("0.509472", "5094720"), reclaimNow: zero,
      feeReserve: usd("0.13", "1300000"),
    },
    registration: zero, listings: zero, checks: zero, workingReserve: zero, networkReserve: usd("0.03", "300000"),
    agentBalance: zero, requiredBalance: zero, fromMain: usd("1.829472", "18294720"), transferFee: usd("0.0005", "5000"),
    totalFromMain: usd("1.8299720", "18299720"), dailyRemaining: zero, requiresApproval: true,
  } as unknown as EarnFundingQuote;
  return { agentId: "a1", name: "My assistant", recipient: "C6g4om4zRecipientAddress111111111111111111", network: "sandbox",
    room: { downloadBytes: 0, switchOn: false }, funding } as unknown as WorkerSetupCard;
}

describe("the worker setup card in Market", () => {
  it("leads with one total and a few lines in cents; SOL, every figure and the address wait behind Details", () => {
    const html = renderToStaticMarkup(createElement(SetupFigures, { card: setupCard() }));
    const shown = open(html);
    expect(shown).toContain("Moves $1.83 from your main balance");
    expect(shown).not.toMatch(/SOL/);
    expect(shown).not.toMatch(/\$\d+\.\d{3}/);
    expect(shown).not.toContain("C6g4om4z");
    expect((shown.match(/\$\d/g) ?? []).length).toBeLessThanOrEqual(5);
    expect(dollarsIn(shown.replace("Moves $1.83 from your main balance", "")).reduce((a, b) => a + b, 0)).toBe(183);
    const all = text(html);
    expect(all).toContain("Details");
    expect(all).toContain("Claim and submission rent, returned");
    expect(all).toContain("C6g4om4zRecipientAddress");
  });
});

describe("a job view's addresses", () => {
  it("names the hired seller from the start and separates a worker's registration from the wallet", () => {
    const details = (kind: JobView["kind"], provider: string | null, worker?: string, role = "buying") => {
      const job = { kind, role, provider, parties: worker === undefined ? undefined : {
        creatorWallet: "buyer", workerRegistration: worker || null, workerWallet: worker ? "wallet" : null,
        workerProfile: worker ? "https://agenc.ag/agents/" + worker : null, claimedAt: null,
      } } as JobView;
      const html = renderToStaticMarkup(createElement(JobPartiesView, { job }));
      expect(open(html)).toBe("");
      return text(html);
    };
    expect(details("hire", "agent")).toBe("Details Seller address agent");
    expect(details("hire", "agent", "")).toContain("Seller address agent");
    const taken = details("hire", "agent", "agent");
    expect(taken).toContain("Seller address agent");
    expect(taken.match(/agent/g)).toHaveLength(1);
    expect(taken).toContain("Payment goes to wallet");
    expect(details("hire", null, "agent", "working")).toContain("Seller address agent");
    expect(details("hire", "agent", "other")).toContain("Seller address agent Worker address other");
    expect(details("request", null, "")).not.toMatch(/Seller|Worker/);
    for (const role of ["buying", "working"]) {
      const post = details("request", null, "other", role);
      expect(post).toContain("Worker address other");
      expect(post).toContain("Payment goes to wallet");
      expect(post).not.toContain("Seller");
    }
  });

  it("are behind Details, and when it was claimed is in the open", () => {
    const job = { id: "j", role: "working", parties: { creatorWallet: "FB8vGUkxBuyerWallet", creatorProfile: null,
      workerRegistration: "BEnK8HKMRegistration", workerProfile: null, workerWallet: "C6g4om4zWorkerWallet", claimedAt: Date.UTC(2026, 10, 25, 20, 12) } } as never;
    const html = renderToStaticMarkup(createElement(JobPartiesView, { job }));
    const shown = open(html);
    expect(shown).toContain("Taken");
    for (const address of ["FB8vGUkx", "BEnK8HKM", "C6g4om4z"]) {
      expect(shown).not.toContain(address);
      expect(text(html)).toContain(address);
    }
  });

  it("keeps a review's delivery fingerprint behind Details", () => {
    const hash = "ab".repeat(32);
    const record = { entries: [{ action: "approve", hash: "h1", signature: "s1", at: 1, deadline: null, note: null, attachments: [],
      intendedDelivery: { submissionCount: 1, deliveryHash: hash }, appliedDelivery: { submissionCount: 1, deliveryHash: hash },
      fee: zero, rent: null, bond: null }], historyAvailable: true, termsAvailable: true, resubmitBy: null, quote: null, draft: null } as unknown as ReviewRecord;
    const html = renderToStaticMarkup(createElement(ReviewHistory, { jobId: "j", record, retry: () => {} }));
    expect(open(html)).not.toContain(hash);
    expect(text(html)).toContain(hash);
  });
});

describe("a seller's job view", () => {
  it("says Taken at the claim, not at the submission (tester A: 13 minutes ago next to Claimed 8:12 PM)", () => {
    const claimedAt = Date.UTC(2026, 10, 25, 19, 12);
    const job = { role: "working", createdAt: claimedAt + 4 * 60_000, parties: { claimedAt } } as unknown as JobView;
    expect(jobStartedAt(job)).toBe(claimedAt);
    expect(jobStartedAt({ ...job, parties: { claimedAt: null } } as never)).toBe(claimedAt + 4 * 60_000);
    expect(jobStartedAt({ ...job, role: "buying" } as never)).toBe(claimedAt + 4 * 60_000);
  });

  it("gives the model spend in cents when known, and plain words when not (tester A: Unknown on both)", () => {
    expect(modelCostText(0.0312, 1)).toBe("$0.03");
    expect(modelCostText(0.001, 1)).toBe("less than $0.01");
    expect(modelCostText(null, 1)).toBe("Not reported by the AI provider");
    const html = renderToStaticMarkup(createElement(JobMargin, { credit: usd("0.19", "1900000"),
      usage: { costUsd: null, reservedCents: 19, unknownReservedCents: 19, runs: 1 } }));
    expect(text(html)).not.toContain("Unknown");
    expect(text(html)).toContain("Not reported by the AI provider");
    expect(text(html)).toContain("At most $0.19");
    expect(text(html)).not.toMatch(/\$\d+\.\d{3}/);
    const known = renderToStaticMarkup(createElement(JobMargin, { credit: usd("0.19", "1900000"),
      usage: { costUsd: 0.0123456, reservedCents: 19, runs: 1 } }));
    expect(text(known)).toContain("What its AI cost $0.01");
    expect(text(known)).toContain("Left after that $0.18");
  });
});

describe("a posted request still waiting for a taker", () => {
  it("reads no review, so it shows no unavailable notes", () => {
    expect(NO_REVIEW_YET.has("waiting")).toBe(true);
    expect(NO_REVIEW_YET.has("delivered")).toBe(false);
  });
  it("keeps a partial read's notes quiet until the quiet reads are done", () => {
    const record = { entries: [], historyAvailable: false, termsAvailable: false, resubmitBy: null, quote: null, draft: null } as unknown as ReviewRecord;
    const quiet = renderToStaticMarkup(createElement(ReviewHistory, { jobId: "j", record, retry: () => {}, showGaps: false }));
    expect(text(quiet)).not.toContain("unavailable");
    const after = renderToStaticMarkup(createElement(ReviewHistory, { jobId: "j", record, retry: () => {}, showGaps: true }));
    expect(text(after)).toContain("Current costs and deadlines are unavailable");
  });
});

describe("a paid job's settlement receipt", () => {
  it("waits behind Details (tester C: Receipt 5X4w9hh7... in the open)", async () => {
    const { JobRating } = await import("../src/renderer/src/components/market/JobRating.js");
    const signature = "35cYM99Gh9tHp1HnugGRh5Ds4KhAGzSfQnWXxdirrYwRNHkyo77t158CZMYB5css1aH4Ck5CQody5F9UnjTAQY6c";
    const html = renderToStaticMarkup(createElement(JobRating as never, { reputation: { before: 3000, after: 3001, signature }, actualStars: null } as never));
    expect(open(html)).not.toContain(signature);
    expect(text(html)).toContain(signature);
  });
});
