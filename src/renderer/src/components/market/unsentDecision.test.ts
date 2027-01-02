import { describe, expect, it } from "vitest";
import { unsentDecision } from "./unsentDecision.js";
import type { ReviewPublication, ReviewRecord } from "../../../../vendor/agenc-wallet/reviews.js";

function record(publication?: ReviewPublication): ReviewRecord {
  return {
    entries: [],
    historyAvailable: true,
    termsAvailable: true,
    resubmitBy: null,
    quote: null,
    draft: null,
    ...(publication !== undefined ? { publication } : {}),
  };
}

describe("unsentDecision", () => {
  it("returns a decision the wallet knows was not sent, with its action and saved note", () => {
    const publication: ReviewPublication = {
      hashes: ["delivery-hash-1"],
      confirmed: false,
      notSent: true,
      action: "dispute",
      review: { note: "The delivery is incomplete.", attachments: [{ uri: "ag://a/evidence", hash: "evidence-hash-1" }] },
    };
    const found = unsentDecision(record(publication));
    expect(found).toBe(publication);
    expect(found?.action).toBe("dispute");
    expect(found?.review?.note).toBe("The delivery is incomplete.");
    expect(found?.review?.attachments).toEqual([{ uri: "ag://a/evidence", hash: "evidence-hash-1" }]);
  });

  it("returns other definitely unsent decisions too, including a payment approval", () => {
    expect(unsentDecision(record({ hashes: [], confirmed: false, notSent: true, action: "reject" }))?.action).toBe("reject");
    expect(unsentDecision(record({ hashes: [], confirmed: false, notSent: true, action: "approve" }))?.action).toBe("approve");
  });

  it("returns nothing for an uncertain send that may still have gone out", () => {
    // No notSent flag: the send was attempted and its outcome is not known, so deciding again could send twice.
    expect(unsentDecision(record({ hashes: ["delivery-hash-1"], confirmed: false, signature: "signature-1", action: "dispute" }))).toBeNull();
  });

  it("returns nothing for a confirmed publication, even one also flagged not sent", () => {
    expect(unsentDecision(record({ hashes: ["delivery-hash-1"], confirmed: true, signature: "signature-1", action: "dispute" }))).toBeNull();
    expect(unsentDecision(record({ hashes: ["delivery-hash-1"], confirmed: true, notSent: true, action: "reject" }))).toBeNull();
  });

  it("returns nothing when the unsent publication names no action", () => {
    expect(unsentDecision(record({ hashes: [], confirmed: false, notSent: true }))).toBeNull();
  });

  it("returns nothing when there is no publication or no record at all", () => {
    expect(unsentDecision(record())).toBeNull();
    expect(unsentDecision(null)).toBeNull();
    expect(unsentDecision(undefined)).toBeNull();
  });
});
