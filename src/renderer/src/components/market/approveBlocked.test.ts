// "Approve and pay" while parts of a delivery are still loading: what the card says, and whether the terms are read again.
import { describe, expect, it } from "vitest";
import { approveBlocked, CHECKING_FILES } from "./approveBlocked.js";

const HASH = "ab".repeat(32);
const OTHER = "cd".repeat(32);
const record = (quote: { canPay: boolean | null; deliveryHash?: string; paymentBlockedReason?: string }) =>
  ({ termsAvailable: true, quote: { deliveryHash: HASH, ...quote } });

const PARTIAL = { text: "The whole delivery is still being read. Try again once it shows.", reread: false };
const READING_TERMS = { text: "The payment terms are still being read. Try again in a moment.", reread: false };
const TERMS_FAILED = { text: "The payment terms could not be read. Market is reading them again. Try again in a moment.", reread: true };
const CHECKING = { text: "Still checking the files.", reread: true };

describe("approving while a delivery is still loading", () => {
  it.each([
    ["with payable terms for it", record({ canPay: true })],
    ["with its files still being checked", record({ canPay: null })],
    ["before its terms are read", undefined],
    ["after its terms could not be read", null],
  ])("waits for the rest of a partly read delivery and does not read the terms again: %s", (_name, terms) => {
    expect(approveBlocked(false, terms, HASH)).toEqual(PARTIAL);
  });

  it("waits for a first read of the terms, but reads terms that failed again", () => {
    expect(approveBlocked(true, undefined, HASH)).toEqual(READING_TERMS);
    expect(approveBlocked(true, null, HASH)).toEqual(TERMS_FAILED);
    expect(approveBlocked(true, { termsAvailable: false, quote: null }, HASH)).toEqual(TERMS_FAILED);
  });

  it("reads the terms again while the files are checked, whatever else the unfinished quote says", () => {
    expect(CHECKING_FILES).toBe(CHECKING.text);
    expect(approveBlocked(true, record({ canPay: null }), HASH)).toEqual(CHECKING);
    expect(approveBlocked(true, record({ canPay: null, paymentBlockedReason: "Not final." }), HASH)).toEqual(CHECKING);
    expect(approveBlocked(true, record({ canPay: null, deliveryHash: OTHER }), HASH)).toEqual(CHECKING);
  });

  it("lets a complete delivery with matching, payable terms through, and only that one", () => {
    expect(approveBlocked(true, record({ canPay: true }), HASH)).toBeNull();
    expect(approveBlocked(true, record({ canPay: true, deliveryHash: OTHER }), HASH)).toEqual({
      text: "The delivery changed since it was shown. Read it again, then approve.", reread: true,
    });
    expect(approveBlocked(true, record({ canPay: false }), HASH)).toEqual({
      text: "This delivery cannot be paid from here right now. Open the job again to see why.", reread: true,
    });
  });

  it("opens up step by step as the parts arrive", () => {
    const steps = [
      approveBlocked(false, undefined, HASH),
      approveBlocked(true, undefined, HASH),
      approveBlocked(true, record({ canPay: null }), HASH),
      approveBlocked(true, record({ canPay: true }), HASH),
    ];
    expect(steps).toEqual([PARTIAL, READING_TERMS, CHECKING, null]);
  });
});
