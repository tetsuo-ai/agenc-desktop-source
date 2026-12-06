import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Markdown } from "../src/renderer/src/components/Markdown.js";
import { matchFenceOpen, splitRichTextBlocks } from "../src/renderer/src/richText.js";

/*
 * The inline parser tries each construct at every position. A forward
 * search that started from scratch each time made a run of unmatched
 * openers quadratic: 30,000 `[` inside the plan preview's formatted cap
 * took about a second, and twice that as long took four times as long.
 * Each input here took well over a second before and now renders in a few
 * milliseconds; the limit leaves room for a loaded machine.
 */
const LIMIT_MS = 500;

function renderTime(text: string): { readonly ms: number; readonly html: string } {
  const started = performance.now();
  const html = renderToStaticMarkup(createElement(Markdown, { text }));
  return { ms: performance.now() - started, html };
}

describe("hostile markdown renders in linear time", () => {
  it.each([
    ["unmatched link openers", "[".repeat(60_000)],
    ["unmatched image openers", "![".repeat(30_000)],
    ["link openers inside a list item", "- " + "[".repeat(60_000)],
    ["link openers that never reach a target", "[a](".repeat(15_000)],
    ["a run of backslashes", "\\".repeat(60_000)],
    ["unclosed TeX openers", "a" + "\\(".repeat(30_000)],
    ["a run of backticks inside a line", "a" + "`".repeat(120_000)],
  ])("%s", (_name, text) => {
    const { ms, html } = renderTime(text);
    expect(ms).toBeLessThan(LIMIT_MS);
    expect(html.length).toBeGreaterThan(text.length / 4);
  });

  it("reads a pipe line over a long run of blanks as text, in linear time", () => {
    // The table-rule regex backtracked over the blanks: 30,000 took about half a second.
    for (const blank of [" ", "\t"]) {
      const { ms, html } = renderTime("|\n" + blank.repeat(120_000) + "-x");
      expect(ms).toBeLessThan(LIMIT_MS);
      expect(html).not.toContain("<table");
    }
    for (const rule of ["|---|:--:|", "| - | -: |", ":--|--", "|:-:|"]) {
      expect(renderTime("| a | b |\n" + rule + "\n| 1 | 2 |").html, rule).toContain("<table");
    }
    for (const notRule of ["| : - |", "|---||---|", "|--x|", "|::|"]) {
      expect(renderTime("| a | b |\n" + notRule + "\n| 1 | 2 |").html, notRule).not.toContain("<table");
    }
  });

  it("still renders what the hostile text surrounds", () => {
    const { ms, html } = renderTime("**bold** and `code` and [docs](https://example.com)\n\n" + "[".repeat(60_000));
    expect(ms).toBeLessThan(LIMIT_MS);
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain('<code class="inline">code</code>');
    expect(html).toContain('href="https://example.com"');
  });

  it("bounds auto-detection on a large unlabeled fence instead of freezing", () => {
    // highlightAuto scores the code against every language in AUTO_SUBSET; on
    // a long run of one letter that scoring is superlinear (29,000 chars
    // took 5.7s, 20,000 took 2.7s, 10,000 took 0.7s). Past the length bound
    // the block renders as plain text in the same code-block styling instead.
    const code = "a".repeat(20_000);
    const { ms, html } = renderTime("```\n" + code + "\n```");
    expect(ms).toBeLessThan(LIMIT_MS);
    expect(html).toContain("code-block");
    expect(html).not.toContain("hljs-");
    expect(html).toContain(code);
  });

  it("bounds a pathologically wide table instead of building 640,000 cells", () => {
    // A table's column count is the widest row's cell count, applied to
    // every row. An 800-column header with 800 near-empty rows is a small
    // source but 800 * 800 = 640,000 <td> elements, which took 1.45s.
    const columns = 800;
    const header = "|".repeat(columns + 1);
    const rule = "|" + Array.from({ length: columns }, () => "-").join("|") + "|";
    const rows = Array.from({ length: 800 }, (_, index) => (index === 400 ? "|MARKER_ROW|" : "|"));
    const text = [header, rule, ...rows].join("\n");
    const { ms, html } = renderTime(text);
    expect(ms).toBeLessThan(LIMIT_MS);
    expect(html).not.toContain("<table");
    expect(html).toContain("code-block");
    // Nothing from the source may be silently dropped from the page.
    expect(preText(html)).toBe(text + "\n");
  });

  it("bounds the cells of all tables in one message together", () => {
    // Each table stays just under the cap on its own: 199 columns by 200
    // rows is 39,800 cells from about 1,000 characters. Twenty of them came
    // to 796,000 cells from a 20 KB message and took 1.75s.
    const columns = 199;
    const table = (index: number): string => [
      "|".repeat(columns + 1),
      "|" + "-|".repeat(columns),
      ...Array.from({ length: columns }, (_, row) => (row === 100 ? `|T${index}|` : "|")),
    ].join("\n");
    const tables = Array.from({ length: 20 }, (_, index) => table(index));
    const { html } = renderTime(tables.join("\n\n"));
    // Counted rather than timed, so a loaded machine cannot fail it.
    expect((html.match(/<td/g) ?? []).length).toBeLessThanOrEqual(40_000);
    expect(html.match(/<table/g)).toHaveLength(1);
    // Every table past the budget shows its complete source, in order.
    expect(preTexts(html)).toEqual(tables.slice(1).map((source) => source + "\n"));
  });

  it("shows a table of 130,000 rows as its source instead of overflowing the stack", () => {
    // Spreading every row's length into Math.max threw RangeError here, so
    // the table's text never reached the fallback.
    const rows = Array.from({ length: 130_000 }, (_, index) => `|${index % 10}`);
    const text = ["| a |", "|---|", ...rows].join("\n");
    const { html } = renderTime(text);
    expect(html).not.toContain("<table");
    expect(preText(html)).toBe(text + "\n");
    // One text node, not an element per line: 130,000 line spans were
    // rebuilt on every streaming update.
    expect(html).not.toContain("code-line");
  });

  it("keeps per-line elements for a code block of ordinary length", () => {
    const code = Array.from({ length: 50 }, (_, index) => `line ${index}`).join("\n");
    const { html } = renderTime("```\n" + code + "\n```");
    expect(html.match(/class="code-line"/g)).toHaveLength(50);
    expect(preText(html)).toBe(code + "\n");
  });

  it("bounds a long labeled fence that its grammar highlights superlinearly", () => {
    // ini on an alternating two-letter run was the worst named grammar
    // measured. Past the labeled bound the block shows as plain text.
    // The section header gets an hljs class whenever the block is highlighted.
    const code = "ab".repeat(15_000) + "\n[section]";
    const { html } = renderTime("```ini\n" + code + "\n```");
    // Structural rather than timed: without the bound this highlighted
    // (3s here) and marked the section.
    expect(html).not.toContain("hljs-");
    expect(preText(html)).toBe(code + "\n");
  });

  it("scans a huge run of fence markers in linear time", () => {
    // The fence-open regex's info-string group could reabsorb the same
    // tildes its marker group had just matched, so a line that can never
    // match retried every split between the two groups: 277ms for 29,999
    // tildes then a backtick, against 30ms for 10,000. That is already
    // close to the budget, so this uses a longer run to fail clearly on
    // the current quadratic code (roughly 1.1s, extrapolating the curve).
    const text = "~".repeat(60_000) + "`";
    const { ms, html } = renderTime(text);
    expect(ms).toBeLessThan(LIMIT_MS);
    expect(html).toContain("~".repeat(60_000));
  });
});

/** The text inside a code block, with markup stripped, for exact comparison. */
function preText(html: string): string {
  const [first] = preTexts(html);
  if (first === undefined) throw new Error(`no <pre> in ${html.slice(0, 200)}`);
  return first;
}

/** The text inside every code block, in order, with markup stripped. */
function preTexts(html: string): string[] {
  return [...html.matchAll(/<pre>([\s\S]*?)<\/pre>/g)].map((match) => unescapeHtml(match[1]));
}

function unescapeHtml(fragment: string): string {
  return fragment
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");
}

describe("ordinary input renders exactly as before the new bounds", () => {
  it("still auto-highlights a short unlabeled fence", () => {
    const { html } = renderTime("```\nfunction add(a, b) { return a + b; }\n```");
    expect(html).toContain("hljs-");
    expect(preText(html)).toBe("function add(a, b) { return a + b; }\n");
  });

  it("still highlights a labeled fence unchanged", () => {
    const { html } = renderTime("```ts\nconst x: number = 1;\n```");
    expect(html).toContain("hljs-keyword");
    expect(preText(html)).toBe("const x: number = 1;\n");
  });

  it("renders an ordinary table unchanged", () => {
    const { html } = renderTime("| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |");
    expect(html).toContain("<table");
    expect(html.match(/<td/g)).toHaveLength(4);
    expect(html).toContain(">1<");
    expect(html).toContain(">4<");
  });

  it("keeps fence marker edge cases (backticks, tildes, info strings, nested markers) unchanged", () => {
    // Longer marker runs still require a matching or longer closer.
    expect(splitRichTextBlocks("````chart\n{}\n```\n~~~")[0].complete).toBe(false);
    expect(splitRichTextBlocks("~~~chart\n{}\n```")[0].complete).toBe(false);
    expect(splitRichTextBlocks("```chart\n{}\n```javascript")[0].complete).toBe(false);
    // A tilde fence's info string may itself contain tildes and backticks
    // are only forbidden when they show up after the marker run closes.
    expect(splitRichTextBlocks("~~~~ text ~~\ncode\n~~~~")).toEqual([
      { type: "code", text: "code", lang: "text ~~", complete: true },
    ]);
    // A backtick fence's info string may not contain a backtick anywhere;
    // that line is not treated as a fence opener at all.
    expect(splitRichTextBlocks("```a`b\ncode\nmore\nend")).toEqual([
      { type: "text", text: "```a`b\ncode\nmore\nend", complete: true },
    ]);
    // More than three leading spaces is not an opening fence.
    expect(splitRichTextBlocks("    ```\ncode\nmore\nend")).toEqual([
      { type: "text", text: "    ```\ncode\nmore\nend", complete: true },
    ]);
    // Exactly three leading spaces still opens one.
    expect(splitRichTextBlocks("   ```\ncode\n```")).toEqual([
      { type: "code", text: "code", lang: "", complete: true },
    ]);
    // A nested fence with a shorter marker does not close the outer one.
    expect(splitRichTextBlocks("````\n```\nstill inside\n````")).toEqual([
      { type: "code", text: "```\nstill inside", lang: "", complete: true },
    ]);
  });
});

/**
 * The regex `matchFenceOpen` replaced, kept here only as a comparison
 * oracle. It is safe to run in this test because every input below is
 * short; the quadratic case is exercised for real, at hostile sizes, in
 * "scans a huge run of fence markers in linear time" above.
 */
function oracleFenceOpen(line: string): { marker: string; length: number; info: string } | null {
  const match = /^ {0,3}(`{3,}|~{3,})([^`]*)$/.exec(line);
  return match ? { marker: match[1][0], length: match[1].length, info: match[2] } : null;
}

/** A small, deterministic PRNG (mulberry32) so random samples are reproducible. */
function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every string of length 0..maxLength over `alphabet`, shortest first. */
function* shortStrings(alphabet: readonly string[], maxLength: number): Generator<string> {
  yield "";
  let level = [""];
  for (let length = 1; length <= maxLength; length += 1) {
    const next: string[] = [];
    for (const prefix of level) {
      for (const char of alphabet) {
        const candidate = prefix + char;
        next.push(candidate);
        yield candidate;
      }
    }
    level = next;
  }
}

describe("the fence-open scan agrees with the regex it replaced", () => {
  it("agrees on every string up to length 8 over the marker alphabet", () => {
    // "x" stands in for any ordinary, non-marker character: the regex
    // treats every such character alike, so one representative is enough.
    let checked = 0;
    for (const line of shortStrings([" ", "`", "~", "x"], 8)) {
      expect(matchFenceOpen(line), JSON.stringify(line)).toEqual(oracleFenceOpen(line));
      checked += 1;
    }
    expect(checked).toBeGreaterThan(80_000);
  });

  it("agrees on random longer strings over a richer alphabet", () => {
    const random = mulberry32(0x5eed_1234);
    const alphabet = " `~xy01.-_#*[](){}\t\r".split("");
    for (let sample = 0; sample < 20_000; sample += 1) {
      const length = Math.floor(random() * 80);
      let line = "";
      for (let index = 0; index < length; index += 1) {
        line += alphabet[Math.floor(random() * alphabet.length)];
      }
      expect(matchFenceOpen(line), JSON.stringify(line)).toEqual(oracleFenceOpen(line));
    }
  });

  it("agrees on biased fence-shaped strings (spaces, then a marker run, then an info string)", () => {
    const random = mulberry32(0x1357_9bdf);
    const infoAlphabet = " `~xy.:-_".split("");
    for (let sample = 0; sample < 5_000; sample += 1) {
      const spaces = " ".repeat(Math.floor(random() * 6));
      const marker = random() < 0.5 ? "`" : "~";
      const runLength = Math.floor(random() * 10);
      const infoLength = Math.floor(random() * 20);
      let info = "";
      for (let index = 0; index < infoLength; index += 1) {
        info += infoAlphabet[Math.floor(random() * infoAlphabet.length)];
      }
      const line = spaces + marker.repeat(runLength) + info;
      expect(matchFenceOpen(line), JSON.stringify(line)).toEqual(oracleFenceOpen(line));
    }
  });
});
