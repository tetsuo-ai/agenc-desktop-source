import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import {
  canOpenDraftCommentEditor,
  clearReviewDraftsForTest,
  CONCEALED_COMMENT_PLACEHOLDER,
  DiffReviewProvider,
  formatCoveredCommentMeta,
  ReviewDraft,
  reviewMessage,
  seedReviewDraftsForTest,
  type ReviewComment,
} from "./DiffReview.js";

const sessionId = "session-fictional-diff-01";

const multiFileComments: ReviewComment[] = [
  {
    reference: "src/billing/invoice.ts:42",
    label: "src/billing/invoice.ts:42",
    scope: "staged",
    excerpt: "const subtotal = line.amount;",
    text: "Check rounding for fictional tax exemption case.",
  },
  {
    reference: "src/ui/summary.tsx:108-114",
    label: "src/ui/summary.tsx:108-114",
    scope: "unstaged",
    excerpt: "return <span>{total}</span>;",
    text: "Keep the label concise when totals are zero.",
  },
];

afterEach(() => {
  clearReviewDraftsForTest();
});

function renderDraft(initialConcealed: boolean): string {
  return renderToStaticMarkup(
    createElement(
      DiffReviewProvider,
      { sessionId, onSend: () => true, onReview: () => {}, children: createElement(ReviewDraft, { initialConcealed }) },
    ),
  );
}

describe("DiffReview draft comment privacy toggle", () => {
  it("conceals comment text across multiple files while showing comment numbers and line positions", () => {
    seedReviewDraftsForTest(sessionId, multiFileComments);
    const html = renderDraft(true);

    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("Reveal comments");
    expect(html).toContain("Comment #1");
    expect(html).toContain("Comment #2");
    expect(html).toContain("src/billing/invoice.ts:42");
    expect(html).toContain("src/ui/summary.tsx:108-114");
    expect(html).toContain(CONCEALED_COMMENT_PLACEHOLDER);

    // Draft comment bodies are hidden
    expect(html).not.toContain("Check rounding for fictional tax exemption case.");
    expect(html).not.toContain("Keep the label concise when totals are zero.");

    // Explicit reveal is required before opening the editor
    expect(canOpenDraftCommentEditor(true)).toBe(false);
    expect(canOpenDraftCommentEditor(false)).toBe(true);
    expect(html).toContain('aria-label="Reveal comments to edit comment 1"');
    expect(html).toContain('disabled=""');
  });

  it("handles updates while covered and reveals the exact unchanged draft text", () => {
    seedReviewDraftsForTest(sessionId, multiFileComments);
    const added: ReviewComment = {
      reference: "src/shared/format.ts:19",
      label: "src/shared/format.ts:19",
      scope: "staged",
      excerpt: "export function formatLabel() {}",
      text: "Third comment added while covered.",
    };

    // Update draft list while covered
    seedReviewDraftsForTest(sessionId, [...multiFileComments, added]);
    const coveredUpdatedHtml = renderDraft(true);
    expect(coveredUpdatedHtml).toContain("Comment #3");
    expect(coveredUpdatedHtml).toContain("src/shared/format.ts:19");
    expect(coveredUpdatedHtml).not.toContain("Third comment added while covered.");
    expect(coveredUpdatedHtml).not.toContain("Check rounding for fictional tax exemption case.");

    // Reveal shows every draft comment completely unchanged
    const revealedHtml = renderDraft(false);
    expect(revealedHtml).toContain('aria-pressed="false"');
    expect(revealedHtml).toContain("Hide comments");
    expect(revealedHtml).toContain("Check rounding for fictional tax exemption case.");
    expect(revealedHtml).toContain("Keep the label concise when totals are zero.");
    expect(revealedHtml).toContain("Third comment added while covered.");
    expect(revealedHtml).toContain('aria-label="Edit comment 1"');
    expect(revealedHtml).not.toContain(CONCEALED_COMMENT_PLACEHOLDER);
  });

  it("keeps reviewMessage formatting, sending, and Git operations untouched", () => {
    expect(formatCoveredCommentMeta(multiFileComments[0]!, 0)).toEqual({
      numberLabel: "Comment #1",
      position: "src/billing/invoice.ts:42",
    });

    const formatted = reviewMessage(multiFileComments);
    expect(formatted).toContain("Diff review");
    expect(formatted).toContain("src/billing/invoice.ts:42 (staged)");
    expect(formatted).toContain("> const subtotal = line.amount;");
    expect(formatted).toContain("Check rounding for fictional tax exemption case.");
    expect(formatted).toContain("src/ui/summary.tsx:108-114 (unstaged)");

    const source = readFileSync("src/renderer/src/components/DiffReview.tsx", "utf8");
    expect(source).toContain("onSend(reviewMessage(active))");
    expect(source).not.toContain("localStorage");
    expect(source).not.toContain("sessionStorage");
  });
});
