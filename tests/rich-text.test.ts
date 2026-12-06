import { describe, expect, it, vi } from "vitest";
import katex from "katex";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { inlineMathAt, safeMarkdownHref, splitRichTextBlocks } from "../src/renderer/src/richText.js";
import { MathEquation, renderEquation } from "../src/renderer/src/components/MathEquation.js";
import { Markdown } from "../src/renderer/src/components/Markdown.js";

const render = (text: string, live = false): string => renderToStaticMarkup(createElement(Markdown, { text, live }));

describe("rich text boundaries", () => {
  it("separates display equations, including the screenshot matrix", () => {
    const source = String.raw`$$A = \begin{pmatrix} 1 & 2 \\ 2 & 1 \end{pmatrix}$$`;
    expect(splitRichTextBlocks(source)).toEqual([{ type: "math", text: source.slice(2, -2), complete: true }]);
    expect(splitRichTextBlocks("Before\n\\[a^2\n+b^2\\]\nAfter").map(block => block.type)).toEqual(["text", "math", "text"]);
  });
  it("keeps TeX code examples literal in backticks and longer or tilde fences", () => {
    for (const source of ["```text\n$$a$$\n```", "~~~text\n$$a$$\n~~~", "````text\n```math\n$$a$$\n```\n````"]) {
      expect(splitRichTextBlocks(source)).toHaveLength(1);
      expect(splitRichTextBlocks(source)[0].type).toBe("code");
      expect(render(source)).not.toContain("<math");
    }
    expect(render("`$$x$$` and ``\\(x\\)``")).not.toContain("<math");
  });
  it("only completes fences with a matching marker and sufficient length", () => {
    expect(splitRichTextBlocks("````chart\n{}\n```\n~~~")[0].complete).toBe(false);
    expect(splitRichTextBlocks("~~~chart\n{}\n```")[0].complete).toBe(false);
    expect(splitRichTextBlocks("```chart\n{}\n```javascript")[0].complete).toBe(false);
  });
  it("keeps display delimiters inside link targets, labels and exact code runs intact", () => {
    for (const text of ["[link](https://example.com/a$$x$$)", "[example $$x$$](https://example.com)", "https://example.com/a$$x$$"]) {
      expect(splitRichTextBlocks(text)).toEqual([{ type: "text", text, complete: true }]);
      expect(render(text)).not.toContain("<math");
    }
    const code = "`code with `` double ticks and $$no math$$ inside`";
    expect(render(code)).toContain("code with `` double ticks and $$no math$$ inside</code>");
    expect(render(code)).not.toContain("<math");
  });
  it("keeps currencies and escaped delimiters as prose", () => {
    for (const text of ["Costs $5 and $10.", "From $20 to $30 per month", String.raw`Pay \$5.`, "$ unfinished", "\\(unfinished"]) expect(render(text)).not.toContain("<math");
    expect(inlineMathAt("$x^2$", 0)).toEqual({ text: "x^2", end: 5 });
    expect(inlineMathAt(String.raw`\(a+b\)`, 0)).toEqual({ text: "a+b", end: 7 });
  });
  it("does not reparse escaped emphasis or backticks", () => {
    expect(render(String.raw`\*literal* and \$5 and \~\~literal~~`)).not.toMatch(/<(?:em|del|math)\b/);
    expect(render(String.raw`\*literal*`)).toContain("*literal*");
  });
  it("keeps inline math inside emphasis, links, headings, lists and table cells", () => {
    const html = render("### **$x^2$**\n\n- \\(a+b\\)\n\n| Variable | Value |\n|---|---|\n| $x$ | $1$ |\n\n[formula $x$](https://example.com)");
    expect(html.match(/<math/g)).toHaveLength(5);
    expect(html).toContain("<h3><strong><span class=\"rich-math-inline\"");
    expect(html).toContain("<a href=\"https://example.com\"");
  });
  it("waits for complete visual fences during streaming", () => {
    for (const text of ["```chart\n{\"type\":", "```mermaid\nflowchart LR\nA -->", "$$\\frac{a", "\\[x^2"]) {
      expect(render(text, true)).toContain("Receiving");
      expect(render(text, true)).not.toContain("<math");
      expect(render(text, true)).not.toContain("preview unavailable");
      expect(render(text, false)).toContain("code-block");
    }
  });
  it("dispatches only explicit rich fence languages, never generic JSON, HTML or JS", () => {
    const legacy = JSON.stringify({ type: "bar", series: [{ name: "Values", data: [1, 2] }] });
    const finance = JSON.stringify({ version: 1, kind: "timeseries", title: "Values", series: [{ type: "line", name: "Values", data: [{ time: "2026-09-23", value: 2 }] }] });
    for (const kind of ["category", "xy", "pie"]) {
      const value = kind === "category" ? { version: 1, kind, title: "Values", categories: ["A"], series: [{ type: "bar", name: "Values", data: [2] }] }
        : kind === "xy" ? { version: 1, kind, title: "Values", series: [{ type: "scatter", name: "Values", data: [{ x: 1, y: 2 }] }] }
          : { version: 1, kind, title: "Values", slices: [{ label: "A", value: 2 }] };
      expect(render("```chart\n" + JSON.stringify(value) + "\n```")).toContain('class="rich-chart"');
    }
    expect(render("```chart\n" + legacy + "\n```")).toContain('class="rich-chart"');
    expect(render("```chart\n" + finance + "\n```")).toContain("financial-chart-plot");
    expect(render("```json\n" + legacy + "\n```")).not.toContain('class="rich-chart"');
    expect(render("```json\n" + finance + "\n```")).not.toContain("financial-chart-plot");
    expect(render("```mermaid\nflowchart LR\nA --> B\n```")).toContain("rich-diagram-viewport");
    expect(render("```math\na^2+b^2=c^2\n```")).toContain("<math");
    expect(render("```html\n<script>alert(1)</script>\n```")).not.toContain("<script>");
  });
  it("rejects active links and retains safe links", () => {
    for (const url of ["javascript:alert", "data:text/html,evil", "vbscript:msgbox", "//evil.test", "java\nscript:foo"]) expect(safeMarkdownHref(url)).toBeNull();
    for (const url of ["https://example.com/a", "mailto:hello@example.com", "/tmp/file.txt", "./file.txt", "#heading"]) expect(safeMarkdownHref(url)).toBe(url);
    expect(render("[bad](javascript:alert) <img src=x onerror=alert(1)>")).not.toContain("href=");
    expect(render("[bad](javascript:alert) <img src=x onerror=alert(1)>")).not.toContain("<img");
  });
});

describe("safe equations", () => {
  it.each([
    String.raw`A=\begin{pmatrix}1 & 2 \\ 2 & 1\end{pmatrix}`,
    String.raw`\int_0^1 x^2\,dx=\frac{1}{3}`,
    String.raw`\begin{aligned}x+y&=3\\x-y&=1\end{aligned}`,
    String.raw`\sum_{i=1}^{n}x_i`,
    String.raw`\sqrt{x^2+y^2}`,
  ])("renders MathML as React nodes: %s", (source) => {
    const result = renderEquation(source, true);
    expect(result.ok).toBe(true);
    const html = renderToStaticMarkup(createElement(MathEquation, { source, display: true }));
    expect(html).toContain("<math display=\"block\"");
    expect(html).toContain("TeX source");
    expect(html).not.toContain("<script");
  });
  it.each([String.raw`\frac{a}{`, "x".repeat(8193), "{".repeat(65) + "x" + "}".repeat(65), String.raw`\def\x{\x}\x`])("bounds malformed and adversarial TeX", source => {
    expect(renderEquation(source, true).ok).toBe(false);
    expect(renderToStaticMarkup(createElement(MathEquation, { source, display: true }))).toContain("rich-equation-invalid");
  });
  it.each([
    String.raw`\href{javascript:alert(1)}{click}`,
    String.raw`\includegraphics{https://example.invalid/track.png}`,
    String.raw`\htmlStyle{background:url(https://example.invalid)}{x}`,
    String.raw`\text{<img src=x onerror=alert(1)>}`,
  ])("does not create active markup: %s", source => {
    const html = renderToStaticMarkup(createElement(MathEquation, { source, display: true }));
    expect(html).not.toMatch(/<(?:script|iframe|img|a|svg|style)\b/);
    expect(html).not.toMatch(/<[^>]+\s(?:href|src|style|onerror)=/);
  });
  it("rejects user macro programs before expansion and does not share definitions", () => {
    expect(renderEquation(String.raw`\gdef\mysecret{123}\mysecret`, false).ok).toBe(false);
    expect(renderEquation(String.raw`\mysecret`, false).ok).toBe(false);
    // Under the source and maxExpand limits, but creates 2.8 million tokens if
    // passed to KaTeX. The source guard must reject it before parsing starts.
    const amplification = String.raw`\def\a{` + "x".repeat(7000) + "}" + String.raw`\a`.repeat(400);
    expect(amplification.length).toBeLessThan(8192);
    expect(renderEquation(amplification, true)).toMatchObject({ ok: false, reason: expect.stringContaining("Custom TeX macros") });
    // Built-in tags define an internal macro too; callers cannot invoke it.
    expect(renderEquation(String.raw`\tag{x}\df@tag`, true)).toMatchObject({ ok: false, reason: expect.stringContaining("Custom TeX macros") });
  });
  it.each(["def", "gdef", "edef", "xdef", "let", "futurelet", "newcommand", "renewcommand", "providecommand", "global", "long", "expandafter", "noexpand", "csname", "endcsname"])("rejects macro programming command %s", command => {
    expect(renderEquation("\\" + command + String.raw`\a{x}\a`, true)).toMatchObject({ ok: false, reason: expect.stringContaining("Custom TeX macros") });
  });
  it.each(["1", "_"])("uses TeX control-word boundaries before character macro %s", character => {
    const renderer = vi.spyOn(katex, "renderToString").mockImplementation(() => { throw new Error("Must not reach KaTeX"); });
    try {
      const source = String.raw`\def` + character + "{" + "x".repeat(7000) + "}" + character.repeat(400);
      expect(renderEquation(source, true)).toMatchObject({ ok: false, reason: expect.stringContaining("Custom TeX macros") });
      expect(renderer).not.toHaveBeenCalled();
    } finally {
      renderer.mockRestore();
    }
  });
  it("bounds fallback previews while preserving the raw source outside the renderer", () => {
    const source = "x".repeat(8193);
    const html = renderToStaticMarkup(createElement(MathEquation, { source, display: true }));
    expect(html).toContain("TeX source (truncated)");
    expect(html).toContain("x".repeat(8192));
    expect(html).not.toContain(source);
    const pending = render("```chart\n" + "x".repeat(16001), true);
    expect(pending).toContain("preview truncated");
    expect(pending).not.toContain("x".repeat(16001));
  });
});
