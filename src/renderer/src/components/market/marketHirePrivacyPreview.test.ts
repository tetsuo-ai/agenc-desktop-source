import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  buildPublicRequestPrivacyPreview,
  findPublicRequestPrivacyMatches,
  PublicRequestPrivacyPreview,
  splitPrivacySegments,
} from "./MarketHire.js";

describe("MarketHire local public request privacy preview", () => {
  it("marks fictional email addresses and macOS/Linux home-directory paths while leaving ordinary prose unmarked", () => {
    const brief =
      "Summarize the quarterly draft from /Users/alex.rivera/Documents/q4-notes.md and send notes to alex.rivera@example.test.";
    const acceptanceText = [
      "Check /home/samira/work/checklist.txt and ~/exports/summary.csv",
      "Include plain markdown headings and bullet points",
      "Contact backup reviewer jordan+qa@fictional.invalid if unclear",
    ].join("\n");

    const preview = buildPublicRequestPrivacyPreview({ brief, acceptanceText });
    expect(preview.brief).toBe(brief);
    expect(preview.briefMatches.map((m) => ({ kind: m.kind, value: m.value }))).toEqual([
      { kind: "home-path", value: "/Users/alex.rivera/Documents/q4-notes.md" },
      { kind: "email", value: "alex.rivera@example.test" },
    ]);
    expect(preview.acceptanceChecks).toHaveLength(3);
    expect(preview.acceptanceChecks[0]!.matches.map((m) => ({ kind: m.kind, value: m.value }))).toEqual([
      { kind: "home-path", value: "/home/samira/work/checklist.txt" },
      { kind: "home-path", value: "~/exports/summary.csv" },
    ]);
    expect(preview.acceptanceChecks[1]!.matches).toEqual([]);
    expect(preview.acceptanceChecks[2]!.matches.map((m) => ({ kind: m.kind, value: m.value }))).toEqual([
      { kind: "email", value: "jordan+qa@fictional.invalid" },
    ]);
    expect(preview.totalMatches).toBe(5);
  });

  it("does not mark ordinary prose without emails or local home-directory paths", () => {
    const brief = "Write a concise two-page guide comparing two fictional shipping routes in plain English.";
    const acceptanceText = "Use clear section headings\nKeep the tone neutral and factual";
    const preview = buildPublicRequestPrivacyPreview({ brief, acceptanceText });

    expect(preview.totalMatches).toBe(0);
    expect(findPublicRequestPrivacyMatches(brief)).toEqual([]);
    expect(splitPrivacySegments(brief, [])).toEqual([{ text: brief }]);

    const html = renderToStaticMarkup(
      createElement(PublicRequestPrivacyPreview, {
        brief,
        acceptanceText,
        onReturnToEdit: () => {},
      }),
    );
    expect(html).toContain("No likely email addresses or local home-directory paths found");
    expect(html).not.toContain("<mark");
    expect(html).toContain("Private files are excluded from this preview");
  });

  it("renders marked highlights without rewriting text and reflects edits on dismiss and reopen", () => {
    const initialBrief = "Review /Users/casey/Desktop/report.pdf and notify casey@example.org.";
    const initialChecks = "Verify /home/casey/data/input.json";
    const onReturnToEdit = vi.fn();

    // Open preview before edit
    const firstHtml = renderToStaticMarkup(
      createElement(PublicRequestPrivacyPreview, {
        brief: initialBrief,
        acceptanceText: initialChecks,
        onReturnToEdit,
      }),
    );
    expect(firstHtml).toContain('data-privacy-kind="home-path"');
    expect(firstHtml).toContain('data-privacy-kind="email"');
    expect(firstHtml).toContain("/Users/casey/Desktop/report.pdf");
    expect(firstHtml).toContain("casey@example.org");
    expect(firstHtml).toContain("/home/casey/data/input.json");
    expect(firstHtml).toContain("Return to edit");
    expect(firstHtml).toContain("Found 3 items to review");

    // Simulate dismissing (returning to edit) and updating draft text without losing other prose
    const editedBrief = "Review the attached report and include a summary table.";
    const editedChecks = "Verify all totals match the appendix";

    // Reopen preview after edit
    const reopenedHtml = renderToStaticMarkup(
      createElement(PublicRequestPrivacyPreview, {
        brief: editedBrief,
        acceptanceText: editedChecks,
        onReturnToEdit,
      }),
    );
    expect(reopenedHtml).toContain(editedBrief);
    expect(reopenedHtml).toContain(editedChecks);
    expect(reopenedHtml).not.toContain("casey@example.org");
    expect(reopenedHtml).not.toContain("/Users/casey/Desktop/report.pdf");
    expect(reopenedHtml).not.toContain("<mark");
    expect(reopenedHtml).toContain("No likely email addresses or local home-directory paths found");
  });

  it("excludes private files, keeps matches out of persistence, and leaves quote/funding/submit logic untouched", () => {
    const source = readFileSync("src/renderer/src/components/market/MarketHire.tsx", "utf8");
    // Private files are never passed into PublicRequestPrivacyPreview
    const previewInvocation = source.slice(
      source.indexOf("<PublicRequestPrivacyPreview"),
      source.indexOf("<PublicRequestPrivacyPreview") + 260,
    );
    expect(previewInvocation).not.toContain("privateInputs");
    expect(previewInvocation).not.toContain("PurchaseFiles");
    expect(previewInvocation).toContain("brief={request}");
    expect(previewInvocation).toContain("acceptanceText={brief.criteria}");

    // Persistence hook (useKeptFields) does not persist preview state or matches
    const keptFieldsBlock = source.slice(
      source.indexOf("useKeptFields(form, {"),
      source.indexOf("useKeptFields(form, {") + 220,
    );
    expect(keptFieldsBlock).not.toContain("showPrivacyPreview");
    expect(keptFieldsBlock).not.toContain("Privacy");

    // Quote and funding logic remain untouched
    expect(source).toContain('method: "wallet.quotePost"');
    expect(source).toContain("usePurchaseFunds(action, quote, main)");
    expect(source).toContain("onPosted(await confirm(press.quote.id, revision.current, press))");
  });
});
