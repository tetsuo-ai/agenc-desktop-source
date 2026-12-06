/**
 * The chat's look in an answer's markdown (src/renderer/src/look/prose.css).
 * Only a timeline answer with the switch on renders differently. With the
 * switch off the markup is byte for byte what it was before the look: the
 * fixtures were recorded from those sources, for both render paths.
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Markdown, TimelineAnswerContext, numberColumns } from "../src/renderer/src/components/Markdown.js";

const sample = readFileSync("tests/fixtures/markdown-look/sample.md", "utf8");
const filePaths = { "scripts/bench/run.mjs": { path: "/w/scripts/bench/run.mjs", media: false } };

function render(text: string, { incremental = false, timeline = false } = {}): string {
  const markdown = createElement(Markdown, { text, incremental, filePaths, onFileClick: () => {} });
  return renderToStaticMarkup(timeline ? createElement(TimelineAnswerContext.Provider, { value: true }, markdown) : markdown);
}

/** AGENC_DESKTOP_TIMELINE=1, as the preload reports it. */
function switchOn(): void {
  vi.stubGlobal("window", { agenc: { timeline: true } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("markdown with the switch off", () => {
  it("renders exactly as before the look, in a timeline answer and anywhere else", () => {
    for (const incremental of [false, true]) {
      expect(render(sample, { incremental }), `plain ${incremental}`)
        .toBe(readFileSync("tests/fixtures/markdown-look/off-plain.html", "utf8").trimEnd());
      expect(render(sample, { incremental, timeline: true }), `timeline ${incremental}`)
        .toBe(readFileSync("tests/fixtures/markdown-look/off-timeline.html", "utf8").trimEnd());
    }
  });

  it("stays the same with the switch on outside a timeline answer", () => {
    switchOn();
    for (const incremental of [false, true]) {
      expect(render(sample, { incremental })).toBe(readFileSync("tests/fixtures/markdown-look/off-plain.html", "utf8").trimEnd());
    }
  });
});

describe("a timeline answer with the switch on", () => {
  it("renders the same markup whole and streamed", () => {
    switchOn();
    expect(render(sample, { timeline: true, incremental: true })).toBe(render(sample, { timeline: true }));
  });

  it("right-aligns number columns with tabular figures, their header too", () => {
    switchOn();
    const html = render(sample, { timeline: true });
    for (const header of ["Tasks", "Tokens", "Wall time", "Share"]) {
      expect(html).toContain(`<th class="md-num" style="text-align:right">${header}</th>`);
    }
    expect(html).toContain('<td class="md-num" style="text-align:right">106,963,429</td>');
    expect(html).toContain('<td class="md-num" style="text-align:right">1h 33m 03s</td>');
    expect(html).toContain('<td class="md-num" style="text-align:right"><strong>30</strong></td>');
    expect(html).toContain('<td class="md-num" style="text-align:right">n/a</td>');
    // Text columns stay as they were, and the author's own colons still decide.
    expect(html).toContain('<th style="text-align:left">Agent</th>');
    expect(html).toContain('<th style="text-align:left">Model</th>');
    expect(html).toContain('<th style="text-align:left">Note</th>');
    expect(html).toContain('<th class="md-num" style="text-align:right">Cost</th>');
  });

  it("keeps a number column on the side the author's rule asks for", () => {
    switchOn();
    const html = render("| Year | Runs |\n|:--|:-:|\n| 2025 | 12 |\n| 2026 | 30 |", { timeline: true });
    expect(html).toContain('<td class="md-num" style="text-align:left">2025</td>');
    expect(html).toContain('<td class="md-num" style="text-align:center">12</td>');
  });

  it("keeps a text cell that is one short word on one line", () => {
    switchOn();
    const html = render("| Region | Note |\n|---|---|\n| eu-west-1 | low after the deploy settles |", { timeline: true });
    expect(html).toContain('<td class="md-word" style="text-align:left">eu-west-1</td>');
    expect(html).toContain('<td style="text-align:left">low after the deploy settles</td>');
  });

  it("scrolls a table in its own box inside the one the stream motion counts", () => {
    switchOn();
    expect(render(sample, { timeline: true })).toContain('<div class="md-table-wrap"><div class="md-table-scroll"><table>');
  });

  it("nests lists by their indentation", () => {
    switchOn();
    const html = render(sample, { timeline: true });
    expect(html).toContain("<ul><li><strong>Token use</strong> fell by about a third.<ul><li>Cached input is counted once per turn.</li>"
      + "<li>Tool output past 64 KB is trimmed.<ol><li>Then summarised.</li></ol></li></ul></li><li>Wall time follows the slowest task.</li></ul>");
    expect(html).toContain("<ol><li>Pick the set.</li><li>Run each agent twice.<ol><li>Keep the faster run.</li></ol></li><li>Compare the totals.</li></ol>");
  });

  it("keeps a sublist's first number, reads tabs as indentation and ignores a one-space shift", () => {
    switchOn();
    expect(render("1. a\n   3. b\n   4. c\n2. d", { timeline: true })).toContain('<ol><li>a<ol start="3"><li>b</li><li>c</li></ol></li><li>d</li></ol>');
    expect(render("- a\n\t- b", { timeline: true })).toContain("<ul><li>a<ul><li>b</li></ul></li></ul>");
    expect(render("- a\n - b", { timeline: true })).toContain("<ul><li>a</li><li>b</li></ul>");
    // A shallower item closes the sublists it left.
    expect(render("- a\n    - b\n        - c\n- d", { timeline: true })).toContain("<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li><li>d</li></ul>");
  });

  it("puts a file icon before a link to a local file", () => {
    switchOn();
    const html = render(sample, { timeline: true });
    const link = /<button class="message-file-link" title="\/w\/scripts\/bench\/run\.mjs">(<svg class="md-file-icon"[^>]*>.*?<\/svg>)run\.mjs<\/button>/.exec(html);
    expect(link?.[1]).toContain('aria-hidden="true"');
    expect(html.match(/class="md-file-icon"/g)).toHaveLength(2);
  });

  it("puts the same file icon before a file:// link to a local file", () => {
    switchOn();
    const html = renderToStaticMarkup(createElement(TimelineAnswerContext.Provider, { value: true }, createElement(Markdown, {
      text: "[run.mjs](file:///w/scripts/bench/run.mjs)",
      filePaths: { "/w/scripts/bench/run.mjs": { path: "/w/scripts/bench/run.mjs", media: false } },
      onFileClick: () => {},
    })));
    const link = /<button class="message-file-link" title="\/w\/scripts\/bench\/run\.mjs">(<svg class="md-file-icon"[^>]*>.*?<\/svg>)run\.mjs<\/button>/.exec(html);
    expect(link?.[1]).toContain('aria-hidden="true"');
    expect(html).not.toContain("file:");
  });

  it("shows copy as an icon with a name", () => {
    switchOn();
    const html = render(sample, { timeline: true });
    expect(html).toContain('<button class="code-copy" aria-label="Copy" title="Copy"><svg class="ui-icon-svg" data-ui-icon="copy"');
    expect(html).not.toMatch(/>copy</);
  });
});

describe("number columns", () => {
  const column = (...cells: string[]): boolean => numberColumns(cells.map((cell) => [cell]), 1)[0]!;

  it("knows numbers, money, percentages, durations, counts and sizes", () => {
    for (const value of ["106,963,429", "$0.62", "-4.5%", "+12", "1h 33m 03s", "2.4 s", "350ms", "1:33:03", "45m", "64 KB",
      "1.2M", "27/30", "3.60 SOL", "~2 s", "1e-6", "€1,200", "**30**", "`12`", "\\$5", "−3", "1.5×"]) {
      expect(column(value), value).toBe(true);
    }
  });

  it("leaves dates, versions, names and words on the left", () => {
    for (const value of ["2026-11-18", "0.19.38", "gpt 6 astra", "v4", "fastest", "#123", "12 files", "1–3"]) {
      expect(column(value), value).toBe(false);
    }
  });

  it("skips empty and placeholder cells but needs one value", () => {
    expect(column("12", "", "-", "—", "n/a", "N/A", "none")).toBe(true);
    expect(column("", "-", "n/a")).toBe(false);
    expect(column("12", "about 12")).toBe(false);
  });

  it("gives up at once on a hostile cell", () => {
    const started = performance.now();
    expect(column(`${"1".repeat(200_000)}x`)).toBe(false);
    expect(performance.now() - started).toBeLessThan(50);
  });
});
