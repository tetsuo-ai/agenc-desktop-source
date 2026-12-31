// 0.1.23 (mainnet test of 0.1.22), on a tester's Mac, deliveries from workers outside the owner's
// computers (T2's cat limerick, T5's moon couplet) showed no text in the job, only a fingerprint, while their review
// time ran out. Those workers recorded only the delivery's fingerprint (its hex as the result data) and published it
// nowhere Market reads deliveries from. The buyer reads why, what they can do, and when it is paid by itself.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { decidedUnread, deliveryReadWarning, unreadChatWords } from "../../../../shared/deliveryUnread.js";
import { DELIVERY_UNREAD_WORDS, type JobView } from "../../../../vendor/agenc-wallet/types.js";
import { approveBlocked } from "./approveBlocked.js";
import { DeliveryReadWarning, DeliveryUnread, deliveryUnreadLines, unreadWaitLines } from "./DeliveryUnread.js";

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
      "The copy at the worker’s address did not match. You can turn it down without reading it.",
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

// Seven deliveries on one person's requests only said "I'm sorry, but I can't assist with that request.", and the card
// offered "Approve and pay" beside them like for any other.
describe("a delivery that was read and does not hold what was asked for", () => {
  const read = { role: "buying", status: "delivered", terms: undefined, autoApproveAt: NOW + 6 * 86_400_000,
    deliveryRead: { state: "readable", checkedAt: NOW, autoTurnDown: true, asksChanges: true } } as unknown as JobView;
  const shown = (job: JobView) => renderToStaticMarkup(createElement(DeliveryReadWarning, { job }));

  it("says so on its card, with when it is paid by itself, and promises nothing that Market does not do", () => {
    expect(shown({ ...read, deliveryLack: "declined" })).toMatch(
      /^<p class="market-warn" role="alert">This delivery only says that the work was not done\. Turn it down before Dec 9, 2026, [^<]+ or it is paid automatically\.<\/p>$/);
    expect(shown({ ...read, deliveryLack: "no_pull_request" })).toMatch(
      /^<p class="market-warn" role="alert">You asked for a GitHub pull request\. This delivery has no link to one\. Decide before Dec 9, 2026, [^<]+ or it is paid automatically\.<\/p>$/);
    expect(shown({ ...read, deliveryLack: "declined", autoApproveAt: null })).toBe('<p class="market-warn" role="alert">This delivery only says that the work was not done.</p>');
    // One that cannot be read keeps its words, with what Market does by itself.
    expect(shown({ ...read, deliveryRead: { state: "unreadable", checkedAt: NOW, autoTurnDown: true } })).toContain("Market turns it down for you.");
    expect(shown(read)).toBe("");
  });
  it("says nothing where nobody waits for the buyer", () => {
    for (const other of [{ role: "working" }, { status: "paid" }, { terms: { contest: {} } }, { finalMissingFile: true }] as unknown as Partial<JobView>[])
      expect(deliveryReadWarning({ ...read, deliveryLack: "declined", ...other })).toBeNull();
  });
});

it("explains why a provider file is too large and still allows a decision", () => {
  const large = { ...job, role: "buying", status: "delivered", result: null, deliveryUnread: "too_large" } as unknown as JobView;
  expect(deliveryUnreadLines(large, NOW)).toEqual([
    "The file at the worker's address is larger than 16 MB, so Desktop can't check it. You can turn it down or ask for changes without reading it.",
    "If nobody reviews it, it is paid in 15 hours.",
  ]);
  expect(decidedUnread(large)).toBe(true);
});

it("offers one press for an outside file, keeps the clock and gives a chat the same warning", () => {
  const outside = { ...job, role: "buying", status: "delivered", result: null,
    deliveryUnread: "external", externalDelivery: "a".repeat(64) } as unknown as JobView;
  const html = renderToStaticMarkup(createElement(DeliveryUnread, { job: outside, onTryAgain: () => { throw Error("automatic read"); } }));
  expect(html).toContain("will see your internet address");
  expect(html.match(/<button/g)).toHaveLength(1);
  expect(html).toContain("Open from");
  expect(html).not.toContain("href=");
  expect(html).toContain("If nobody reviews it");
  expect(html).not.toMatch(/missing|Nothing can be read/);
  expect(decidedUnread(outside)).toBe(true);
  expect(unreadChatWords(["draft_rejection"], "external")).toContain("will see your internet address");
});
