import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "../src/renderer/src/components/Markdown.js";

const render = (text: string): string => renderToStaticMarkup(createElement(Markdown, { text, live: false }));

/** The text a reader sees inside the code block, without markup. */
const preText = (html: string): string => {
  const match = /<pre>([\s\S]*?)<\/pre>/.exec(html);
  if (match === null) throw new Error(`no <pre> in ${html}`);
  return match[1]
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");
};

describe("fenced code blocks show their text", () => {
  it("renders an untagged fence of plain text (tester repro)", () => {
    const html = render("```\nCODE_A\nCODE_B\n```");
    expect(html).toContain("code-block");
    expect(html).toContain("code-copy");
    expect(preText(html)).toBe("CODE_A\nCODE_B\n");
  });

  it("renders the single-word untagged fence the model produced", () => {
    expect(preText(render("```\nRETRY_ME\n```"))).toBe("RETRY_ME\n");
  });

  it("renders an unknown language tag as plain text", () => {
    const html = render("```nosuchlang\nplain words here\n```");
    expect(preText(html)).toBe("plain words here\n");
  });

  it("keeps log-like output and punctuation verbatim", () => {
    const log = "ERROR 2026-09-22 disk full: /var/tmp (100%)\n  retrying <3> times & giving up";
    expect(preText(render("```\n" + log + "\n```"))).toBe(log + "\n");
  });

  it("renders tilde fences without a tag", () => {
    expect(preText(render("~~~\nTILDE_A\nTILDE_B\n~~~"))).toBe("TILDE_A\nTILDE_B\n");
  });

  it("keeps whitespace-only blocks and empty blocks as a code block", () => {
    expect(preText(render("```\n   \n\t\n```"))).toBe("   \n\t\n");
    const empty = render("```\n```");
    expect(empty).toContain("code-block");
    expect(preText(empty)).toBe("\n");
  });

  it("keeps unicode text exact in an untagged fence", () => {
    const text = "h\u00e9llo w\u00f6rld \u{1F30D} \u4e16\u754c \u00f1";
    expect(preText(render("```\n" + text + "\n```"))).toBe(text + "\n");
  });

  it("keeps a CRLF tagged fence exact and still highlighted", () => {
    const html = render("```ts\r\nconst a = 1;\r\nconst b = 2;\r\n```");
    expect(preText(html)).toBe("const a = 1;\r\nconst b = 2;\r\n");
    expect(html).toContain("hljs-keyword");
  });

  it("keeps very long untagged lines intact", () => {
    const line = "x".repeat(5000);
    const shown = preText(render("```\n" + line + "\n```"));
    expect(shown.length).toBe(line.length + 1);
    expect(shown === line + "\n").toBe(true);
  });

  it("still highlights tagged and auto-detected code", () => {
    const tagged = render("```ts\nconst x: number = 1;\n```");
    expect(tagged).toContain("hljs-keyword");
    expect(preText(tagged)).toBe("const x: number = 1;\n");
    const auto = render("```\nfunction add(a, b) { return a + b; }\n```");
    expect(auto).toContain("hljs-");
    expect(preText(auto)).toBe("function add(a, b) { return a + b; }\n");
  });
});
