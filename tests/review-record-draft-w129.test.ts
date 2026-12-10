import { expect, it } from "vitest";
import { recordWithHistory } from "../src/renderer/src/components/market/JobReview.js";
import type { ReviewDraft, ReviewQuote, ReviewRecord } from "../src/vendor/agenc-wallet/reviews.js";

/**
 * 0.1.29 E2E (job C, Linux candidate 787a4ebb): the chat saved a turn-down draft and the wallet returned it, but
 * the job never offered "Review chat draft". The terms read waits up to 40 s for the costs; the history read
 * bounds them to 3 s, came back without them, and its empty draft replaced the terms read's draft.
 */
const usd = (lamports: string) => ({ lamports, usdCents: 1 });
const quote: ReviewQuote = {
  id: "f1176e1bdea3d85e094850e36ee47cb648262fe91948aff56d67c2be69bde33b", actions: ["reject", "change"], canPay: false,
  fee: usd("5000"), rejectionTotal: usd("5000"), disputeTotal: usd("5000"), rejectionRent: usd("0"), disputeRent: usd("0"),
  bond: usd("0"), submissionCount: 1, deliveryHash: "a".repeat(64), reviewEndsAt: Date.UTC(2026, 11, 10, 14, 59),
  reviewWindowSeconds: 86_400, estimatedResubmitBy: null,
} as ReviewQuote;
const draft: ReviewDraft = {
  action: "reject", note: "The delivery does not match the brief.", attachments: [], quoteId: quote.id,
} as ReviewDraft;
const termsRead: ReviewRecord = {
  entries: [], historyAvailable: false, termsAvailable: true, resubmitBy: 1_799_000_000_000, quote, draft,
};
/** What the history read returns when its 3 s cost read runs out: no quote, so no draft either. */
const historyWithoutCosts: ReviewRecord = {
  entries: [], historyAvailable: true, termsAvailable: false, resubmitBy: null, quote: null, draft: null,
};

it("keeps the chat's draft and the costs when the history read comes back without costs", () => {
  const record = recordWithHistory(termsRead, historyWithoutCosts, [], false);
  expect(record.draft).toEqual(draft);
  expect(record.quote?.id).toBe(quote.id);
  expect(record.termsAvailable).toBe(true);
  expect(record.resubmitBy).toBe(termsRead.resubmitBy);
  expect(record.historyAvailable).toBe(true);
});

it("shows no draft when the terms read has none, even if a history read carries one", () => {
  const record = recordWithHistory({ ...termsRead, draft: null }, { ...historyWithoutCosts, quote, termsAvailable: true, draft }, [], false);
  expect(record.draft).toBeNull();
});

it("takes the history read's entries and says when a page of them was missing", () => {
  const entry = { action: "change", at: 1, signature: "s", note: "Fix the title.", attachments: [], hash: "b".repeat(64),
    fee: null, rent: null, bond: null, deadline: null } as unknown as ReviewRecord["entries"][number];
  const whole = recordWithHistory(termsRead, historyWithoutCosts, [entry], false);
  expect(whole.entries).toEqual([entry]);
  const partial = recordWithHistory(termsRead, historyWithoutCosts, [entry], true);
  expect(partial.historyAvailable).toBe(false);
  expect(partial.draft).toEqual(draft);
});
