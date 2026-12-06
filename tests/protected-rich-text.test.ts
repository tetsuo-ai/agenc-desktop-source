import { describe, expect, it } from "vitest";
import { discoveryProseFrom, richDiscoverySegments, transformDiscoveryProse } from "../src/renderer/src/protectedRichText.js";
import { linkTargetsFrom, mediaPathsFrom, stripMediaMarkdown } from "../src/renderer/src/components/Transcript.js";

const hidden = '![private image](/secret.png) [private page](/private.html) https://private.example/page';
const assertProtected = (source: string): void => {
  expect(mediaPathsFrom(source)).toEqual([]);
  expect(linkTargetsFrom(source, "/repo")).toEqual([]);
  expect(stripMediaMarkdown(source)).toBe(source);
  expect(richDiscoverySegments(source).map((segment) => segment.text).join("")).toBe(source);
};

describe("protected rich transcript regions", () => {
  it.each(["chart", "diagram", "model", "mermaid", "math", "latex", "tex", "json", "html"])("does not discover or strip media/link labels in %s fences", (lang) => {
    assertProtected(`\x60\x60\x60${lang}\n${hidden}\n\x60\x60\x60`);
  });
  it("keeps actual JSON and Mermaid label source intact", () => {
    const chart = { type: "line", series: [{ name: hidden, data: [1, 2] }] };
    assertProtected(`\x60\x60\x60chart\n${JSON.stringify(chart)}\n\x60\x60\x60`);
    assertProtected(`\x60\x60\x60mermaid\ngraph TD; A["${hidden}"]\n\x60\x60\x60`);
  });
  it.each(["~~~", "~~~~~", "````", "``````"])("honors matching %s fence markers and lengths", (marker) => {
    assertProtected(`${marker}model\n${hidden}\n\x60\x60\x60\n${hidden}\n${marker}`);
  });
  it("does not close a longer outer fence at a nested shorter example", () => {
    const source = `\x60\x60\x60\x60markdown\n\x60\x60\x60chart\n${hidden}\n\x60\x60\x60\n${hidden}\n\x60\x60\x60\x60`;
    assertProtected(source);
  });
  it("preserves exact indentation, CRLF, tabs and blank lines inside fences", () => {
    assertProtected(`   ~~~chart\r\n${hidden}\t\r\n\r\n\r\n  ~~~~  \r\n`);
  });
  it("treats quoted fenced examples as protected too", () => {
    assertProtected(`> \x60\x60\x60chart\n> ${hidden}\n> \x60\x60\x60`);
  });
  it("does not close an unquoted fence with a quoted marker from its contents", () => {
    assertProtected(`\x60\x60\x60text\nfirst\n> \x60\x60\x60\n${hidden}\n\x60\x60\x60`);
  });
  it("does not close a quoted fence at a different quote depth", () => {
    assertProtected(`> \x60\x60\x60text\n> first\n> > \x60\x60\x60\n> ${hidden}\n> \x60\x60\x60`);
  });
  it("keeps unfinished fences protected through every streaming prefix", () => {
    const source = `\x60\x60\x60chart\n${hidden}\n\x60\x60\x60`;
    for (let length = 3; length <= source.length; length++) assertProtected(source.slice(0, length));
  });
  it.each([["$$", "$$"], ["\\[", "\\]"], ["\\(", "\\)"], ["$", "$"]])("protects TeX delimited by %s and %s", (opening, closing) => {
    assertProtected(`${opening}${hidden}${closing}`);
  });
  it.each(["$$", "\\[", "\\("])("protects incomplete explicit %s math while streaming", (opening) => {
    const source = `${opening}${hidden}`;
    for (let length = opening.length; length <= source.length; length++) assertProtected(source.slice(0, length));
  });
  it("preserves display math whitespace exactly", () => {
    assertProtected(`$$\n${hidden}  \n\n\n  x^2\t\n$$`);
  });
  it("combines protected math and fences without rewriting either", () => {
    const source = `$$${hidden}$$\n\x60\x60\x60chart\n${hidden}\n\x60\x60\x60\n\\[${hidden}\\]`;
    assertProtected(source);
  });
});

describe("normal prose and attachment compatibility", () => {
  it("still discovers real attachments and prose links on either side of rich content", () => {
    const protectedBlock = `\x60\x60\x60chart\n${hidden}\n\x60\x60\x60`;
    const source = `Before ![real](/real.png) https://visible.example/one\n${protectedBlock}\nAfter ![other](/other.png) [open](/visible.html)`;
    expect(mediaPathsFrom(source)).toEqual(["/real.png", "/other.png"]);
    expect(linkTargetsFrom(source, "/repo")).toEqual(["https://visible.example/one", "/visible.html"]);
    expect(stripMediaMarkdown(source)).toContain(protectedBlock);
    expect(stripMediaMarkdown(source)).not.toContain("![real]");
    expect(stripMediaMarkdown(source)).not.toContain("![other]");
  });
  it("does not match a synthetic target assembled across a protected block", () => {
    const source = "![image](\n```chart\ncontent\n```\nrelative.png)";
    expect(mediaPathsFrom(source)).toEqual([]);
    expect(stripMediaMarkdown(source)).toBe(source);
  });
  it("retains the app's inline-backtick filename/link behavior", () => {
    expect(linkTargetsFrom("Abre `index.html` en el navegador.", "/repo")).toEqual(["/repo/index.html"]);
    expect(mediaPathsFrom("Saved `/real.png`.")).toEqual(["/real.png"]);
    expect(discoveryProseFrom("`$not math$` and ``\\[not math\\]``").join("")).toBe("`$not math$` and ``\\[not math\\]``");
  });
  it.each(["`", "``"])("does not let an unmatched %s suppress later explicit math protection", (ticks) => {
    const source = `unmatched ${ticks} then \\[${hidden}\\]`;
    expect(mediaPathsFrom(source)).toEqual([]);
    expect(linkTargetsFrom(source)).toEqual([]);
    expect(stripMediaMarkdown(source)).toBe(source);
  });
  it("does not misclassify dollars inside real Markdown links/attachments", () => {
    const source = "![cost $x$](/real$image$.png) [page](https://visible.example/$value$)";
    expect(mediaPathsFrom(source)).toEqual(["/real$image$.png"]);
    expect(linkTargetsFrom(source)).toEqual(["https://visible.example/$value$"]);
    expect(stripMediaMarkdown(source)).toBe("[page](https://visible.example/$value$)");
  });
  it("leaves dollar characters in bare web URLs unchanged", () => {
    expect(linkTargetsFrom("See https://visible.example/$value$/page")).toEqual(["https://visible.example/$value$/page"]);
  });
  it("does not treat ordinary prices as inline formulas", () => {
    expect(linkTargetsFrom("Costs $5 and $10. See https://visible.example/prices")).toEqual(["https://visible.example/prices"]);
  });
  it("honors escaped math delimiters", () => {
    const source = "\\$x ![real](/real.png)\\$";
    expect(mediaPathsFrom(source)).toEqual(["/real.png"]);
  });
  it("applies transforms only to prose and preserves all protected bytes", () => {
    const protectedBlock = "```text\nKEEP  \n\n\n```\n";
    expect(transformDiscoveryProse(`  change\n${protectedBlock}`, (text) => text.replace("change", "done"))).toBe(`done\n${protectedBlock}`);
  });
  it("keeps bounded target discovery stable around many incomplete brackets", () => {
    const source = "[".repeat(50_000) + "\n$$" + hidden + "$$";
    expect(discoveryProseFrom(source).join("")).toBe("[".repeat(50_000) + "\n");
  });
  it("scans long escaped runs without re-reading each complete prefix", () => {
    const slashes = "\\".repeat(50_000);
    expect(discoveryProseFrom(slashes + `\n$$${hidden}$$`).join("")).toBe(slashes + "\n");
    expect(discoveryProseFrom(`[${slashes}](https://visible.example)`).join("")).toBe(`[${slashes}](https://visible.example)`);
  });
});
