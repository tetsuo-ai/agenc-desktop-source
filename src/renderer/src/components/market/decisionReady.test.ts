// 0.1.23 (mainnet, the owner's money): two posted requests were "delivered" by outside workers who recorded only the
// delivery's fingerprint and uploaded nothing. "Turn it down" opened, a reason was written, and "Yes, turn it down"
// stayed disabled: the panel sent a decision only for a delivery it had read whole and whose fingerprint matched. The
// review deadline would then pay the workers for nothing. The wallet never needed the delivery for a turn-down.
import { describe, expect, it } from "vitest";
import type { ReviewAction } from "../../../../vendor/agenc-wallet/reviews.js";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import { decidedUnread } from "../../../../shared/deliveryUnread.js";
import { decisionReady } from "./decisionReady.js";

const HASH = "ab".repeat(32);
const terms = { id: "quote_1", actions: ["change", "reject"] as ReviewAction[], deliveryHash: HASH };
const base = { short: null as unknown, terms, currentQuoteId: "quote_1", note: "Nothing was uploaded.", complete: true };
const job = (extra: Partial<JobView>): Pick<JobView, "role" | "status" | "result" | "deliveryUnread" | "terms"> =>
  ({ role: "buying", status: "delivered", result: null, ...extra });

describe("a decision on a delivery", () => {
  it("is sent for a delivery nothing can be read for, with a reason, without reading it", () => {
    for (const why of ["unpublished", "mismatch"] as const) {
      const unread = decidedUnread(job({ deliveryUnread: why }));
      expect(unread).toBe(true);
      for (const decision of ["reject", "change"] as const) {
        expect(decisionReady({ ...base, decision, shownHash: null, unread })).toBe(true);
        // Still with a reason, with the costs it opened with, and with the money there.
        expect(decisionReady({ ...base, decision, shownHash: null, unread, note: "  " })).toBe(false);
        expect(decisionReady({ ...base, decision, shownHash: null, unread, currentQuoteId: "quote_2" })).toBe(false);
        expect(decisionReady({ ...base, decision, shownHash: null, unread, short: { add: "$0.01" } })).toBe(false);
      }
    }
  });

  it("waits for a delivery not fetched yet, or not reachable just now, as before", () => {
    for (const why of ["unreachable", undefined] as const) {
      const unread = decidedUnread(job({ deliveryUnread: why }));
      expect(unread).toBe(false);
      expect(decisionReady({ ...base, decision: "reject", shownHash: null, unread })).toBe(false);
      expect(decisionReady({ ...base, decision: "change", shownHash: null, unread })).toBe(false);
    }
  });

  it("keeps every rule for a delivery that can be read: only the one shown, whole", () => {
    const readable = { text: "A couplet", uri: null, hash: HASH, verified: true, files: [] };
    const unread = decidedUnread(job({ result: readable, deliveryUnread: undefined }));
    expect(unread).toBe(false);
    expect(decisionReady({ ...base, decision: "reject", shownHash: HASH, unread })).toBe(true);
    // The fingerprint still guards a readable delivery: one shown that the costs are not for is not decided on.
    expect(decisionReady({ ...base, decision: "reject", shownHash: "cd".repeat(32), unread })).toBe(false);
    expect(decisionReady({ ...base, decision: "change", shownHash: HASH, unread, complete: false })).toBe(false);
    // A wallet that says a read delivery cannot be read is not believed over the delivery shown.
    expect(decidedUnread(job({ result: readable, deliveryUnread: "unpublished" }))).toBe(false);
  });

  it("is never one of a contest, a seller's job, or a job past its delivery", () => {
    expect(decidedUnread(job({ deliveryUnread: "unpublished", terms: { contest: {} } as JobView["terms"] }))).toBe(false);
    expect(decidedUnread(job({ deliveryUnread: "unpublished", role: "working" }))).toBe(false);
    expect(decidedUnread(job({ deliveryUnread: "unpublished", status: "changes_requested" }))).toBe(false);
  });

  it("leaves a dispute as it was", () => {
    const dispute = { ...base, terms: { ...terms, actions: ["dispute"] as ReviewAction[] } };
    expect(decisionReady({ ...dispute, decision: "dispute", shownHash: null, unread: false })).toBe(true);
    expect(decisionReady({ ...dispute, decision: "reject", shownHash: HASH, unread: false })).toBe(false);
  });
});
