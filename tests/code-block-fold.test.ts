import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "../src/renderer/src/components/Markdown.js";

const fence = (lines: number, prefix = "line"): string =>
  "```\n" + Array.from({ length: lines }, (_, i) => `${prefix} ${i + 1}`).join("\n") + "\n```";
const render = (text: string, props: { live?: boolean; incremental?: boolean; inertLinks?: boolean; literalRich?: boolean } = {}) =>
  renderToStaticMarkup(createElement(Markdown, { text, ...props }));
/** The text inside the block's <pre>, without markup. */
const preText = (html: string): string => /<pre>([\s\S]*?)<\/pre>/.exec(html)![1]!.replace(/<[^>]+>/g, "");

describe("long code blocks fold in chat answers", () => {
  it("leaves a block of 40 lines as it was", () => {
    for (const incremental of [false, true]) {
      const html = render(fence(40), { incremental });
      expect(html).not.toContain("code-folded");
      expect(html).not.toContain("code-fold");
      expect(html).not.toContain("Show all");
      expect(html).toMatch(/^<div class="md"><div class="code-block"><pre>/);
    }
  });

  it("folds a finished block over 40 lines and keeps every line in the page", () => {
    for (const incremental of [false, true]) {
      const html = render(fence(300), { incremental });
      const id = /<div id="([^"]+)" class="code-block code-folded">/.exec(html)?.[1];
      expect(id).toBeTruthy();
      expect(html).toContain(`<button type="button" class="code-fold" aria-controls="${id}" aria-expanded="false">Show all 300 lines</button>`);
      // Find in chat and selection read the hidden lines; the fold is only a clip.
      expect(preText(html)).toBe(Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join("\n") + "\n");
      // The copy button stays, and copies `code`, the whole block.
      expect(html).toContain("code-copy");
    }
    expect(render(fence(41))).toContain("Show all 41 lines");
    expect(render(fence(300), { incremental: true })).toBe(render(fence(300)));
  });

  it("counts the block's real lines, blank ones too", () => {
    expect(render("```js\n" + "a\n\n".repeat(30) + "b\n```")).toContain("Show all 61 lines");
  });

  it("never folds a block while it is being written", () => {
    const open = fence(300).slice(0, -4);
    for (const incremental of [false, true]) {
      const html = render("Here:\n\n" + open, { live: true, incremental });
      expect(html).not.toContain("code-folded");
      expect(html).not.toContain("Show all");
      // The button's row is kept, unseen, so nothing below moves when it shows.
      expect(html).toContain('<button type="button" class="code-fold" disabled="" aria-hidden="true" tabindex="-1" style="visibility:hidden">Show less</button>');
      expect(preText(html)).toContain("line 300");
    }
  });

  it("waits for the whole answer when a new chunk would remount the block", () => {
    // Without the timeline, each chunk renders the answer's blocks again, so a
    // block that just closed would fold under the reader before the answer ends.
    const html = render(fence(300) + "\n\nAnd now", { live: true });
    expect(html).not.toContain("code-folded");
    expect(html).not.toContain("Show all");
    expect(html).toContain('style="visibility:hidden">Show less</button>');
  });

  it("folds a block that arrives already finished in a timeline answer", () => {
    expect(render(fence(300, "arrived") + "\n\nAnd now", { live: true, incremental: true })).toContain("Show all 300 lines");
  });

  it("shows an approval preview's block whole", () => {
    const html = render(fence(300), { inertLinks: true, literalRich: true });
    expect(html).not.toContain("code-folded");
    expect(html).not.toContain("Show all");
  });
});
