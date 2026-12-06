import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { Markdown } from "../src/renderer/src/components/Markdown.js";

// Rendered math, charts and diagrams cap the source they show (math 8,192,
// charts 10,000, diagrams 16,000 characters), and a drawing never shows a
// comment in its source, so an approval preview that rendered them could hide
// part of a plan. The approval sheet shows their whole source instead.
const tail = "DELETE_BACKUPS";
const past = (limit: number): string => "x".repeat(limit + 500) + tail;

function approvalHtml(text: string): string {
  return renderToStaticMarkup(createElement(Markdown, { text, inertLinks: true, literalRich: true }));
}

it.each([
  ["a math fence", "```math\n" + past(8_192) + "\n```"],
  ["a display math block", "$$\n" + past(8_192) + "\n$$"],
  ["a chart fence", "```chart\n" + past(10_000) + "\n```"],
  ["a mermaid fence", "```mermaid\n" + past(16_000) + "\n```"],
  ["a diagram fence", "```diagram\n" + past(16_000) + "\n```"],
  ["inline math", "Plan: $x^2$ then " + tail + "."],
])("shows the whole source of %s in an approval preview", (_name, text) => {
  expect(approvalHtml(text)).toContain(tail);
});

it("keeps ordinary blocks as they were", () => {
  const html = approvalHtml("**bold** and `code`\n\n```ts\nconst a = 1;\n```");
  expect(html).toContain("<strong>bold</strong>");
  expect(html).toContain("const");
  // Outside approval previews math still renders.
  expect(renderToStaticMarkup(createElement(Markdown, { text: "$$\nx^2\n$$" }))).not.toContain("x^2</code>");
});
