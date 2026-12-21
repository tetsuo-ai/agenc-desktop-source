import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  JobRating,
  PUBLIC_REVIEW_LIMIT,
  publicReviewAnnouncement,
  publicReviewSpaceLeft,
  publicReviewSpaceWords,
} from "./JobRating.js";

describe("public review space left", () => {
  it("shows the whole limit for empty text", () => {
    expect(PUBLIC_REVIEW_LIMIT).toBe(2000);
    expect(publicReviewSpaceLeft("")).toBe(2000);
    expect(publicReviewSpaceWords("")).toBe("2000 characters remaining");
  });

  it("counts a pasted multiline review as written, whitespace and all", () => {
    const draft = "  Review:\n\nLine two with\ttab and trailing spaces   ";
    expect(draft).toHaveLength(51);
    expect(publicReviewSpaceWords(draft)).toBe("1949 characters remaining");
    // Counting never rewrites the draft.
    expect(draft).toBe("  Review:\n\nLine two with\ttab and trailing spaces   ");
  });

  it("counts an emoji in the same units as the text area limit", () => {
    const draft = "Ship it 🚀👍🏽";
    // UTF-16 units, as maxLength counts: not 11 code points, not 10 graphemes.
    expect(draft).toHaveLength(14);
    expect(publicReviewSpaceWords(draft)).toBe("1986 characters remaining");
  });

  it("reaches zero at the exact limit", () => {
    const draft = "a".repeat(1999) + "b";
    expect(draft).toHaveLength(2000);
    expect(publicReviewSpaceLeft(draft)).toBe(0);
    expect(publicReviewSpaceWords(draft)).toBe("0 characters remaining");
  });

  it("says how far over the limit a longer draft is, without truncating it", () => {
    const draft = "a".repeat(2000) + "b";
    expect(publicReviewSpaceLeft(draft)).toBe(0);
    expect(publicReviewSpaceWords(draft)).toBe("0 characters remaining (1 character over limit)");
    expect(draft).toHaveLength(2001);
  });

  it("counts back up when editing back below the limit", () => {
    const over = "a".repeat(2000) + "b";
    const atLimit = over.slice(0, -1);
    const below = atLimit.slice(0, -1);
    expect(publicReviewSpaceWords(over)).toBe("0 characters remaining (1 character over limit)");
    expect(publicReviewSpaceWords(atLimit)).toBe("0 characters remaining");
    expect(publicReviewSpaceWords(below)).toBe("1 character remaining");
  });
});

describe("public review space announcements", () => {
  it("stays silent while typing, then speaks on paste, blur or a pause", () => {
    expect(publicReviewAnnouncement("", "x", "typing")).toBeNull();
    expect(publicReviewAnnouncement("x", "xy", "typing")).toBeNull();
    const pasted = "  Review:\n\nLine two with\ttab and trailing spaces   ";
    expect(publicReviewAnnouncement("", pasted, "paste")).toBe("1949 characters remaining");
    expect(publicReviewAnnouncement("x", "x", "blur")).toBe("1999 characters remaining");
    expect(publicReviewAnnouncement("x", "xy", "idle")).toBe("1998 characters remaining");
  });

  it("speaks when the draft crosses the limit in either direction", () => {
    const atLimit = "a".repeat(2000);
    const over = atLimit + "b";
    const below = "a".repeat(1999);
    // Reaching the limit exactly is not a crossing; the pause/blur announcement covers it.
    expect(publicReviewAnnouncement(below, atLimit, "typing")).toBeNull();
    expect(publicReviewAnnouncement(atLimit, over, "typing"))
      .toBe("0 characters remaining (1 character over limit)");
    expect(publicReviewAnnouncement(over, atLimit, "typing")).toBe("0 characters remaining");
    expect(publicReviewAnnouncement(atLimit, below, "typing")).toBeNull();
    expect(publicReviewAnnouncement(atLimit, below, "idle")).toBe("1 character remaining");
  });
});

describe("JobRating review form", () => {
  it("offers the review form without calling the mocked handler", () => {
    const onReview = vi.fn();
    const html = renderToStaticMarkup(createElement(JobRating, { onReview }));
    expect(html).toContain("Leave a review");
    expect(onReview).not.toHaveBeenCalled();
  });

  it("wires the count to the text area and keeps stars, disclosure, cancel and publish", () => {
    const source = readFileSync(join(import.meta.dirname, "JobRating.tsx"), "utf8");
    expect(source).toContain("maxLength={PUBLIC_REVIEW_LIMIT}");
    expect(source).toContain("aria-describedby={spaceId}");
    expect(source).toContain('id={spaceId}>{publicReviewSpaceWords(text)}');
    expect(source).toContain('role="status" aria-live="polite" aria-atomic="true"');
    expect(source).toContain("Review stars");
    expect(source).toContain("PUBLIC_REVIEW_LINE");
    expect(source).toContain("Sign and publish creator review");
    expect(source).toContain(">Cancel</button>");
    expect(source).toContain("onReview(stars, text.trim())");
  });

  it("keeps the stars row compact, the review label strong and the count quiet at the right", () => {
    const source = readFileSync(join(import.meta.dirname, "JobRating.tsx"), "utf8");
    const css = readFileSync(join(import.meta.dirname, "../../../market.css"), "utf8");
    expect(source).toContain('market-field-row market-review-stars"><span>Review stars</span>');
    expect(source).toContain('market-review-text"><span>Public review</span>');
    expect(source).toContain('className="market-muted market-review-count" id={spaceId}');
    // One line, and the one-digit select never takes the narrow full-width rule.
    expect(css).toContain(".market-review-stars > span { flex: none; white-space: nowrap; }");
    expect(css).toContain(".market-inquiry-form .market-review-stars > .market-select");
    expect(css).toContain(".market-inquiry-form .market-review-stars > .select.market-dropdown { flex: 0 0 auto; width: 64px; max-width: 64px; }");
    expect(css).toContain(".market-review-text > span { color: var(--text); font-weight: 600; }");
    expect(css).toContain(".market-review-count { margin-top: -4px; font-size: 12px; text-align: right;");
    // The disclosure stays immediately before the publish actions.
    expect(source.indexOf('<p className="market-muted">{PUBLIC_REVIEW_LINE}</p>'))
      .toBeLessThan(source.lastIndexOf('className="market-actions"'));
  });
});
