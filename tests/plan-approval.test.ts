import { describe, expect, it } from "vitest";

import {
  PLAN_FORMATTED_LIMIT,
  PLAN_SHOWN_LIMIT,
  planApprovalOf,
  planFileName,
  planPreview,
} from "../src/renderer/src/components/planApproval.js";

const plan = "# Plan: search endpoint\n\n## Context\n\nAdd `GET /tasks/search`.\n";
const path = "/home/user/.agenc/plans/harbor-engine-c43c1bf4.md";

describe("the plan an ExitPlanMode request asks the user to approve", () => {
  it("takes the plan Core executes, the tool input's plan, as the one source of truth", () => {
    // The shape Core b698690ae sent: the plan in the tool input, and a copy beside it.
    expect(planApprovalOf({ planContent: plan, planFilePath: path, input: { plan, planFilePath: path } }))
      .toEqual({ text: plan, filePath: path, conflict: false, approvable: true });
    // A Core that sends no copy.
    expect(planApprovalOf({ input: { plan, planFilePath: path } }))
      .toEqual({ text: plan, filePath: path, conflict: false, approvable: true });
  });

  it("refuses approval of a plan too long for the sheet to show in full", () => {
    const longest = "x".repeat(PLAN_SHOWN_LIMIT);
    expect(planApprovalOf({ input: { plan: longest } }).approvable).toBe(true);
    // One character past what the sheet shows could hide a step nobody saw.
    expect(planApprovalOf({ input: { plan: longest + "y" } }))
      .toEqual({ text: longest + "y", filePath: null, conflict: false, approvable: false });
  });

  it("never chooses between two different plans, and refuses approval instead", () => {
    // Core executes the tool input's plan, so a copy that says something else
    // must not be shown in its place, and neither can be approved.
    expect(planApprovalOf({ planContent: "a different plan", input: { plan: "the executed plan" } }))
      .toEqual({ text: "the executed plan", filePath: null, conflict: true, approvable: false });
    // A copy of a plan the tool input does not carry is not a plan to approve.
    expect(planApprovalOf({ planContent: plan, planFilePath: path, input: {} }))
      .toEqual({ text: null, filePath: path, conflict: true, approvable: false });
    // A blank copy says nothing, so there is nothing to disagree with.
    expect(planApprovalOf({ planContent: "   ", input: { plan: "the executed plan" } }))
      .toEqual({ text: "the executed plan", filePath: null, conflict: false, approvable: true });
  });

  it("reports no plan, and nothing to approve, for missing, empty, blank or malformed plan fields", () => {
    for (const permission of [
      {},
      { input: undefined },
      { input: null },
      { input: "plan as a bare string is not the tool's shape" },
      { input: [plan] },
      { input: {} },
      { input: { plan: "" } },
      { input: { plan: " \n\t " } },
      { input: { plan: 42 } },
      { input: { plan: { text: plan } } },
      { planContent: "", input: { plan: "" } },
    ]) {
      expect(planApprovalOf(permission as Parameters<typeof planApprovalOf>[0]), JSON.stringify(permission))
        .toEqual({ text: null, filePath: null, conflict: false, approvable: false });
    }
  });

  it("keeps the plan text exactly as written", () => {
    const indented = "\n  - keep my indentation\n\n```js\nconst a = 1;\n```\n";
    expect(planApprovalOf({ input: { plan: indented } }).text).toBe(indented);
  });

  it("names the plan file without its directories", () => {
    expect(planApprovalOf({ input: { plan, planFilePath: `  ${path}  ` } }).filePath).toBe(path);
    expect(planApprovalOf({ input: { plan }, planFilePath: path }).filePath).toBe(path);
    expect(planFileName(path)).toBe("harbor-engine-c43c1bf4.md");
    expect(planFileName("C:\\Users\\me\\.agenc\\plans\\plan.md")).toBe("plan.md");
    expect(planFileName("plan.md")).toBe("plan.md");
  });
});

describe("how much of a long plan the sheet renders", () => {
  it("formats an ordinary plan in full", () => {
    const text = "# Plan\n\n" + "A step of the plan.\n\n".repeat(300);
    expect(planPreview(text)).toEqual({ formatted: text, plain: "", hidden: 0 });
  });

  it("formats the head of a long plan, shows the rest as plain text, and cuts at a paragraph", () => {
    const paragraph = "A long paragraph of the plan that keeps going for a while.\n\n";
    const text = paragraph.repeat(Math.ceil((PLAN_FORMATTED_LIMIT * 3) / paragraph.length));
    const preview = planPreview(text);
    expect(preview.formatted.length).toBeLessThanOrEqual(PLAN_FORMATTED_LIMIT + 2);
    expect(preview.formatted.length).toBeGreaterThan(PLAN_FORMATTED_LIMIT * 0.8);
    expect(preview.formatted.endsWith("\n\n")).toBe(true);
    expect(preview.formatted + preview.plain).toBe(text);
    expect(preview.hidden).toBe(0);
  });

  it("bounds what it shows at all and counts the rest", () => {
    const line = "x".repeat(99) + "\n";
    const text = line.repeat(Math.ceil((PLAN_SHOWN_LIMIT * 4) / line.length));
    const preview = planPreview(text);
    const shown = preview.formatted.length + preview.plain.length;
    expect(shown).toBeLessThanOrEqual(PLAN_SHOWN_LIMIT + 1);
    expect(shown).toBeGreaterThan(PLAN_SHOWN_LIMIT * 0.5);
    expect(preview.formatted.endsWith("\n")).toBe(true);
    expect(preview.plain.endsWith("\n")).toBe(true);
    expect(preview.formatted + preview.plain + text.slice(shown)).toBe(text);
    expect(preview.hidden).toBe(text.length - shown);
  });

  it("never splits a character when a plan has no line breaks", () => {
    // The leading letter puts every limit in the middle of a surrogate pair.
    const text = "a" + "\u{1F600}".repeat(PLAN_SHOWN_LIMIT);
    const preview = planPreview(text);
    // With the u flag a well-formed pair is one code point; only a lone half matches.
    const loneSurrogate = /[\uD800-\uDFFF]/u;
    expect(preview.formatted.length).toBeGreaterThan(0);
    expect(preview.plain.length).toBeGreaterThan(0);
    for (const part of [preview.formatted, preview.plain]) {
      expect(loneSurrogate.test(part)).toBe(false);
    }
    expect(preview.formatted.length + preview.plain.length + preview.hidden).toBe(text.length);
  });
});
