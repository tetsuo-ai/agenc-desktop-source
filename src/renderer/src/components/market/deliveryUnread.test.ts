// 0.1.23 (mainnet test of 0.1.22), on a tester's Mac, deliveries from workers outside the owner's
// computers (T2's cat limerick, T5's moon couplet) showed no text in the job, only a fingerprint, while their review
// time ran out. Those workers recorded only the delivery's fingerprint (its hex as the result data) and published it
// nowhere Market reads deliveries from. The buyer reads why, what they can do, and when it is paid by itself.
import { describe, expect, it } from "vitest";
import { DELIVERY_UNREAD_WORDS } from "../../../../vendor/agenc-wallet/types.js";
import { approveBlocked } from "./approveBlocked.js";
import { deliveryUnreadLines, unreadWaitLines } from "./DeliveryUnread.js";

const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
const job = { canAskChanges: true, canRefund: true, autoApproveAt: NOW + 15 * 3_600_000 } as const;

describe("a delivery that cannot be read here", () => {
  it("says why, what the buyer can do with the job's own buttons, and when it is paid by itself", () => {
    // What the person decides on, in a tester's words (0.1.23 brief): without reading it.
    expect(deliveryUnreadLines({ ...job, deliveryUnread: "unpublished" }, NOW)).toEqual([
      "The provider did not publish this delivery where Market can read it, so it cannot be shown here.",
      "Nothing can be read for this delivery: only its fingerprint was recorded. You can turn it down or ask for changes without reading it.",
      "If nobody reviews it, it is paid in 15 hours.",
    ]);
    expect(deliveryUnreadLines({ ...job, deliveryUnread: "mismatch", canAskChanges: false, autoApproveAt: null }, NOW)).toEqual([
      DELIVERY_UNREAD_WORDS.mismatch,
      "Nothing can be read for this delivery: only its fingerprint was recorded. You can turn it down without reading it.",
    ]);
    expect(deliveryUnreadLines({ ...job, deliveryUnread: "unpublished", canRefund: false }, NOW)[1])
      .toBe("Nothing can be read for this delivery: only its fingerprint was recorded. You can ask for changes without reading it.");
    expect(deliveryUnreadLines({ ...job, deliveryUnread: "unpublished", canRefund: false, canAskChanges: false }, NOW)[1])
      .toBe("Nothing can be read for this delivery: only its fingerprint was recorded.");
    // Maybe later: no way to act on it is suggested, Market looks again by itself.
    expect(deliveryUnreadLines({ ...job, deliveryUnread: "unreachable" }, NOW)).toEqual([
      "The delivery could not be fetched right now. Market tries again by itself.",
      "If nobody reviews it, it is paid in 15 hours.",
    ]);
    // A Market that does not say why yet (just delivered, or a wallet from before 0.1.23).
    expect(deliveryUnreadLines({ ...job, deliveryUnread: undefined, autoApproveAt: null }, NOW)).toEqual([
      "This delivery has not been read here yet. Market looks for it again by itself.",
    ]);
    // A private delivery is read with its own buttons on the job, never from the delivery store.
    expect(deliveryUnreadLines({ ...job, deliveryUnread: undefined }, NOW, true)).toEqual([
      "This delivery is private, so it is not shown here. Read it with Inspect verified delivery, or Collect private delivery.",
      "If nobody reviews it, it is paid in 15 hours.",
    ]);
  });

  it("is said in plain words, with no long dash and never the fingerprint itself", () => {
    for (const [why, privateDelivery] of [["unpublished", false], ["unreachable", false], ["mismatch", false], [undefined, false], [undefined, true]] as const) {
      const words = [...deliveryUnreadLines({ ...job, deliveryUnread: why }, NOW, privateDelivery), ...unreadWaitLines(job, NOW)].join(" ");
      expect(words).not.toMatch(/[–—]|\b[0-9a-f]{64}\b|wallet\b|\breal\b/);
    }
    // Only where nothing but the fingerprint was recorded is the fingerprint named (a tester's words for it).
    expect(deliveryUnreadLines({ ...job, deliveryUnread: "unreachable" }, NOW).join(" ")).not.toMatch(/fingerprint/);
  });

  it("says why a decision on a delivery not read yet waits, to try again, and when it is paid by itself", () => {
    expect(unreadWaitLines(job, NOW)).toEqual([
      "The delivery could not be read yet, so this cannot be sent. Try again in a moment.",
      "If nobody reviews it, it is paid in 15 hours.",
    ]);
    expect(unreadWaitLines({ autoApproveAt: null }, NOW)).toEqual(["The delivery could not be read yet, so this cannot be sent. Try again in a moment."]);
  });

  it("is never approved from here, and never said to have changed since it was shown", () => {
    const record = { termsAvailable: true, quote: { canPay: true, deliveryHash: "ab".repeat(32) } };
    expect(approveBlocked(true, record, null)).toEqual({ text: "This delivery is not shown here, so it cannot be paid from here.", reread: false });
    expect(approveBlocked(true, undefined, null)?.text).toBe("This delivery is not shown here, so it cannot be paid from here.");
    expect(approveBlocked(true, record, "ab".repeat(32))).toBeNull();
    expect(approveBlocked(true, record, "cd".repeat(32))?.text).toBe("The delivery changed since it was shown. Read it again, then approve.");
  });
});
