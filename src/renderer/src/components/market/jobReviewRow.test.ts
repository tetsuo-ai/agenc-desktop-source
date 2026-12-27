import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import { JobRating, PUBLIC_REVIEW_LINE } from "./JobRating.js";

afterEach(() => { vi.unstubAllGlobals(); });

it("says how much space the public review has left", async () => {
  const dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  const onReview = vi.fn();
  try {
    await act(async () => root.render(createElement(JobRating, { onReview })));
    await act(async () => { buttonNamed(dom, "Leave a review")!.dispatchEvent(new MiniEvent("click")); });
    const field = dom.document.querySelector("textarea")!;
    const max = Number(field.getAttribute("maxlength"));
    // The counter is the text that describes the field.
    const left = () => dom.document.querySelector(`[id="${field.getAttribute("aria-describedby")}"]`)?.textContent;
    const write = (value: string) => act(async () => { field.value = value; field.dispatchEvent(new MiniEvent("input")); });
    expect(max).toBe(2000);
    expect(left()).toBe("2000 characters left");
    await write("Good");
    expect(left()).toBe("1996 characters left");
    // An emoji takes two of the units that maxLength counts.
    await write("Good\u{1f600}");
    expect(left()).toBe("1994 characters left");
    await write("a".repeat(max - 1));
    expect(left()).toBe("1 character left");
    await write("");
    expect(left()).toBe("2000 characters left");
    // Stars and what is sent are as before.
    await write(" Good\u{1f600} ");
    await act(async () => { dom.document.querySelector("form")!.dispatchEvent(new MiniEvent("submit")); });
    expect(onReview.mock.calls).toEqual([[5, "Good\u{1f600}"]]);
  } finally {
    await act(async () => root.unmount());
  }
});

describe("the review row on a paid job", () => {
  const html = renderToStaticMarkup(createElement(JobRating, { onReview: () => {} }));

  it("is one small button until the buyer asks for it", () => {
    expect(html).toContain(">Leave a review<");
    expect(html).toContain('class="market-button"');
    expect(html).not.toMatch(/<form|<textarea|<select|Public review|Review stars|Sign and publish/);
  });

  it("shows nothing to publish once a review exists, or when none can be left", () => {
    const done = renderToStaticMarkup(createElement(JobRating, { onReview: () => {}, review: { stars: 4, text: "Good.", creator: "A" } }));
    expect(done).toContain("Verified creator review by A: 4 of 5.");
    expect(done).not.toContain("Leave a review");
    expect(renderToStaticMarkup(createElement(JobRating, {}))).not.toContain("Leave a review");
  });

  it("says before publishing that the review is public, and signs and publishes with the same request as before", () => {
    const source = readFileSync("src/renderer/src/components/market/JobRating.tsx", "utf8");
    expect(PUBLIC_REVIEW_LINE).toBe("Your review is public. Market signs it with the address that paid and publishes it.");
    expect(source).toContain("{PUBLIC_REVIEW_LINE}");
    expect(source).toContain("Sign and publish creator review");
    expect(source).toContain("onReview(stars, text.trim())");
    // The line comes before the button that publishes.
    expect(source.indexOf("{PUBLIC_REVIEW_LINE}")).toBeLessThan(source.indexOf("Sign and publish creator review"));
    // The call behind it is untouched.
    const panels = readFileSync("src/renderer/src/components/market/ConnectedJobPanels.tsx", "utf8");
    expect(panels).toContain('call("jobs.publishReview", { jobId: job.id, stars, text })');
  });
});
