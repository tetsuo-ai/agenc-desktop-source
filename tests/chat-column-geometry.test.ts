/**
 * The chat's column is the composer's, edge for edge, scrolling or not. The
 * scroller reaches into the panel's side padding, and its two gutters plus
 * its own side padding add up to that padding: its content box is then the
 * panel's content box, where the composer sits. The layout itself is measured
 * in tests/chat-column-behavior.test.ts.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const styles = read("../src/renderer/styles.css");
const transcript = read("../src/renderer/src/components/Transcript.tsx");

/** What scrolls a whole page: the chat, Settings, Market and Plugins. */
const scrollers = [".transcript", ".settings-scroll", ".market-workspace-panel", ".plugin-workspace-scroll"];

/** The body of a standalone rule: the selector opens the block itself. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = styles.match(new RegExp(`(?<!,)\\n${escaped}\\s*\\{([^}]*)\\}`));
  expect(match, `missing ${selector} rule`).not.toBeNull();
  return match![1]!;
}

function px(body: string, property: string): number[] {
  const match = body.match(new RegExp(`(?:^|\\n)\\s*${property}:\\s*([^;]+);`));
  expect(match, `missing ${property}`).not.toBeNull();
  return match![1]!.trim().split(/\s+/).map((value) => Number.parseFloat(value));
}

describe("the chat's column", () => {
  it("fills the panel's padding with the scroller's gutters and padding", () => {
    const [panelPadding] = px(rule(".panel"), "padding");
    const scroller = rule(".transcript");
    const [bleed] = px(rule(".panel"), "--transcript-gutter-bleed");
    const [, paddingInline] = px(scroller, "padding");
    const [gutter] = px(rule(scrollers.map(one => `${one}::-webkit-scrollbar`).join(",\n")), "width");
    expect(scroller).toContain("scrollbar-gutter: stable both-edges");
    expect(scroller).toContain("margin-inline: calc(-1 * var(--transcript-gutter-bleed, 0px))");
    expect(bleed).toBe(panelPadding);
    expect(gutter! + paddingInline!).toBe(panelPadding);
    // Room for a focus ring (2px outline, 2px offset) at the column's edges.
    expect(paddingInline).toBeGreaterThanOrEqual(4);
  });

  it("draws the app's own thin scrollbar, here, in Settings, Market and Plugins, so it is the same on every platform", () => {
    const own = rule(scrollers.map(one => `${one},\n${one}:hover`).join(",\n"));
    expect(own.trim().split(/\s*;\s*/)).toEqual(["scrollbar-width: auto", "scrollbar-color: auto", ""]);
    // Without the arrows Linux draws at its ends.
    expect(rule(scrollers.map(one => `${one}::-webkit-scrollbar-button`).join(",\n"))).toContain("display: none");
    for (const at of ["", ":hover"]) rule(`html:root :is(${scrollers.join(", ")})${at}::-webkit-scrollbar-thumb`);
  });

  it("lines the ticker band up without measuring the scrollbar", () => {
    expect(px(rule(".ticker-overlay"), "padding")).toEqual([0]);
    expect(styles).not.toContain("--scrollbar-w");
    expect(transcript).not.toContain("--scrollbar-w");
  });
});
