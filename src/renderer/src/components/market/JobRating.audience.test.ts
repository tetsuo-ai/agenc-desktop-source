import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import type { RatingQuote } from "../../../../vendor/agenc-wallet/money-operations.js";
import { JobRating, PUBLIC_AUDIENCE_REMINDER_ID, PUBLIC_REVIEW_LINE } from "./JobRating.js";

const money = (units: string) => ({ lamports: units, units, mint: null, decimals: 9, usdCents: null });
const QUOTE: RatingQuote = {
  id: "fictional-quote", jobId: "fictional-job", task: "fictional-task", listing: "FictionalListing111", payer: "FictionalPayer222",
  score: 4, fee: money("5000"), rent: money("2000000"), maximumDebit: money("2005000"), expiresAt: Date.now() + 3_600_000,
};
const NOTE = { stars: 5, text: "Fictional review note: clear delivery.", creator: "FictionalBuyer" };

function count(html: string, text: string): number {
  return html.split(text).length - 1;
}

describe("public audience reminder when rating a job", () => {
  it("keeps the existing disclosure in the editable review view, with and without a review note", async () => {
    const dom = installMiniDom();
    const { createRoot } = await import("react-dom/client");
    const { document } = dom;
    const onReview = vi.fn();
    const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
    await act(async () => { root.render(createElement(JobRating, { onQuote: async () => QUOTE, onRate: () => {}, onReview })); });
    // Folded row: nothing to publish yet.
    expect(document.body.textContent).toContain("Leave a review");
    await act(async () => { buttonNamed(dom, "Leave a review")!.dispatchEvent(new MiniEvent("click")); });
    // Editable view without a review note.
    expect(document.querySelector("textarea")!.value).toBe("");
    expect(document.body.textContent).toContain(PUBLIC_REVIEW_LINE);
    expect(buttonNamed(dom, "Sign and publish creator review")).toBeDefined();
    const area = document.querySelector("textarea")!;
    await act(async () => { area.value = NOTE.text; area.dispatchEvent(new MiniEvent("input")); area.dispatchEvent(new MiniEvent("change")); });
    // Editable view with a review note: the reminder stays, and nothing is published yet.
    expect(document.querySelector("textarea")!.value).toBe(NOTE.text);
    expect(document.body.textContent).toContain(PUBLIC_REVIEW_LINE);
    expect(onReview).not.toHaveBeenCalled();
    // The existing sequence is unchanged: publishing still happens from this button.
    await act(async () => { buttonNamed(dom, "Sign and publish creator review")!.dispatchEvent(new MiniEvent("click")); });
    // form submit may not be synthesized by a click in the mini DOM; the handler wiring is checked in jobReviewRow.test.ts.
    await act(async () => { root.unmount(); });
  });

  it("carries the public audience reminder into the final rating confirmation, tied to Confirm rating, without a review note", () => {
    const html = renderToStaticMarkup(createElement(JobRating, { quote: QUOTE, onQuote: async () => QUOTE, onRate: () => {}, onReview: () => {} }));
    expect(html).toContain(">Confirm rating<");
    expect(count(html, PUBLIC_REVIEW_LINE)).toBe(1);
    expect(html).toContain(`id="${PUBLIC_AUDIENCE_REMINDER_ID}"`);
    expect(html).toMatch(new RegExp(`aria-describedby="${PUBLIC_AUDIENCE_REMINDER_ID}"[^>]*>Confirm rating<`));
    expect(html.indexOf(PUBLIC_REVIEW_LINE)).toBeLessThan(html.indexOf(">Confirm rating<"));
    expect(html).not.toContain("<textarea");
  });

  it("keeps the reminder in the final rating confirmation when a review note is already published", () => {
    const html = renderToStaticMarkup(createElement(JobRating, { quote: QUOTE, onQuote: async () => QUOTE, onRate: () => {}, onReview: () => {}, review: NOTE }));
    expect(html).toContain("Verified creator review by FictionalBuyer: 5 of 5. Fictional review note: clear delivery.");
    expect(html).toContain(">Confirm rating<");
    expect(count(html, PUBLIC_REVIEW_LINE)).toBe(1);
    expect(html).toMatch(new RegExp(`aria-describedby="${PUBLIC_AUDIENCE_REMINDER_ID}"[^>]*>Confirm rating<`));
  });

  it("keeps the reminder in the final rating confirmation while a review note is being written", async () => {
    const dom = installMiniDom();
    const { createRoot } = await import("react-dom/client");
    const { document } = dom;
    const onRate = vi.fn();
    const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
    await act(async () => { root.render(createElement(JobRating, { quote: QUOTE, onQuote: async () => QUOTE, onRate, onReview: () => {} })); });
    await act(async () => { buttonNamed(dom, "Leave a review")!.dispatchEvent(new MiniEvent("click")); });
    const area = document.querySelector("textarea")!;
    await act(async () => { area.value = NOTE.text; area.dispatchEvent(new MiniEvent("input")); area.dispatchEvent(new MiniEvent("change")); });
    const confirm = buttonNamed(dom, "Confirm rating")!;
    expect(confirm.getAttribute("aria-describedby")).toBe(PUBLIC_AUDIENCE_REMINDER_ID);
    // Once in the confirmation and once in the editable review form.
    expect(count(document.body.textContent, PUBLIC_REVIEW_LINE)).toBe(2);
    expect(document.querySelector("textarea")!.value).toBe(NOTE.text);
    await act(async () => { confirm.dispatchEvent(new MiniEvent("click")); });
    expect(onRate).toHaveBeenCalledTimes(1);
    expect(onRate).toHaveBeenCalledWith(QUOTE.id, QUOTE.score);
    await act(async () => { root.unmount(); });
  });

  it("shows no rating confirmation, and no confirmation reminder, before the rating cost is reviewed", () => {
    const html = renderToStaticMarkup(createElement(JobRating, { onQuote: async () => QUOTE, onRate: () => {}, onReview: () => {} }));
    expect(html).toContain(">Review rating cost<");
    expect(html).not.toContain(">Confirm rating<");
    expect(html).not.toContain(PUBLIC_AUDIENCE_REMINDER_ID);
  });
});
