/**
 * The motion system (AGENC_DESKTOP_TIMELINE=1): one clock in motion.css,
 * word-end pacing, fresh-word spans, and the switch-off guarantee that none
 * of it applies without the timeline switch.
 */
import { readFileSync } from "node:fs";

import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { Collapse, MOTION, motionEnabled, nextWordReveal } from "../src/renderer/src/motion";
import { FRESH_FLOOR, fading, freshOpacity, nextBursts, renderedLength, wrapFresh } from "../src/renderer/src/streamMotion";

const motionCss = readFileSync(new URL("../src/renderer/motion.css", import.meta.url), "utf8");
const styles = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
const entry = readFileSync(new URL("../src/renderer/index.tsx", import.meta.url), "utf8");

const html = (nodes: ReactNode): string => renderToStaticMarkup(createElement("div", null, nodes));

function setTimeline(on: boolean | undefined): void {
  (globalThis as { window?: unknown }).window = on === undefined ? undefined : { agenc: { timeline: on } };
}
afterEach(() => setTimeline(undefined));

describe("one clock", () => {
  it("defines every duration, curve and distance once, and zeroes them for reduced motion", () => {
    for (const name of ["--m-quick", "--m-short", "--m-medium", "--m-text", "--m-ease-out", "--m-ease-in-out", "--m-ease-exit", "--m-rise", "--m-rise-small"]) {
      expect(motionCss).toContain(`${name}:`);
    }
    const reduced = motionCss.match(/@media \(prefers-reduced-motion: reduce\) \{\s*:root\.tl-motion \{([^}]*)\}/);
    expect(reduced).not.toBeNull();
    for (const name of ["--m-quick", "--m-short", "--m-medium", "--m-text"]) expect(reduced![1]).toContain(`${name}: 0ms`);
    expect(reduced![1]).toContain("--m-rise: 0px");
  });

  it("mirrors the CSS clock in code", () => {
    expect(motionCss).toContain(`--m-quick: ${MOTION.quick}ms`);
    expect(motionCss).toContain(`--m-short: ${MOTION.short}ms`);
    expect(motionCss).toContain(`--m-medium: ${MOTION.medium}ms`);
    expect(motionCss).toContain(`--m-text: ${MOTION.text}ms`);
    expect(motionCss).toContain(`--m-ease-out: ${MOTION.easeOut}`);
  });

  it("uses no literal durations in its rules and animates only opacity and transform", () => {
    const rules = motionCss.replace(/:root\.tl-motion \{[^}]*\}/g, "");
    expect(rules).not.toMatch(/(animation|transition)[^;]*\b\d+m?s\b(?![^;]*infinite)/);
    for (const match of motionCss.matchAll(/@keyframes [\w-]+ \{/g)) {
      let depth = 1;
      let end = match.index! + match[0].length;
      while (depth > 0) { if (motionCss[end] === "{") depth++; if (motionCss[end] === "}") depth--; end++; }
      const body = motionCss.slice(match.index! + match[0].length, end - 1);
      for (const [, property] of body.matchAll(/([a-z-]+):/g)) expect(["opacity", "transform", ]).toContain(property);
    }
  });

  it("scopes every rule under the switch's root class", () => {
    const selectors = motionCss.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@keyframes [\w-]+ \{[\s\S]*?\n\}/g, "")
      .replace(/@keyframes [^\n]*\n/g, "").replace(/@media[^{]*\{/g, "").match(/[^{}]+(?=\{)/g) ?? [];
    for (const selector of selectors.map(s => s.trim()).filter(Boolean)) {
      if (/^(from|to|\d+%)$/.test(selector)) continue;
      for (const part of selector.split(/,(?![^(]*\))/)) expect(part.trim()).toMatch(/^:root\.tl-motion\b/);
    }
  });

  it("loads after the main stylesheet and leaves it untouched", () => {
    expect(entry.indexOf('import "./motion.css"')).toBeGreaterThan(entry.indexOf('import "./styles.css"'));
    expect(styles).not.toContain("tl-motion");
    expect(styles).not.toContain("md-fresh");
  });
});

describe("the switch", () => {
  it("is off without the timeline", () => {
    setTimeline(undefined);
    expect(motionEnabled()).toBe(false);
    setTimeline(false);
    expect(motionEnabled()).toBe(false);
    setTimeline(true);
    expect(motionEnabled()).toBe(true);
  });

  it("folds exactly as before with the switch off", () => {
    setTimeline(false);
    expect(html(createElement(Collapse, { open: true }, createElement("ol", { className: "tl-steps" })))).toBe('<div><ol class="tl-steps"></ol></div>');
    expect(html(createElement(Collapse, { open: false }, createElement("ol", { className: "tl-steps" })))).toBe("<div></div>");
  });

  it("wraps an open fold in a height and opacity frame with the switch on", () => {
    setTimeline(true);
    const markup = html(createElement(Collapse, { open: true }, createElement("ol", { className: "tl-steps" })));
    expect(markup).toContain('class="m-collapse"');
    expect(markup).toContain('<div class="m-collapse-inner"><ol class="tl-steps"></ol></div>');
    expect(html(createElement(Collapse, { open: false }, "x"))).toBe("<div></div>");
  });
});

describe("pacing at word ends", () => {
  const text = "The quick brown fox jumps over the lazy dog and keeps on running ";

  it("never stops inside a word", () => {
    let shown = 0;
    for (let frame = 0; frame < 200 && shown < text.length; frame++) {
      shown = nextWordReveal(shown, text, 16, 0);
      expect(shown === text.length || /\s/.test(text[shown]!), `stopped at ${shown}: "${text.slice(0, shown)}"`).toBe(true);
    }
    expect(shown).toBe(text.length);
  });

  it("spreads a burst over a few frames instead of one", () => {
    const burst = "word ".repeat(60);
    const first = nextWordReveal(0, burst, 16, 0);
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(burst.length / 2);
    let shown = first;
    let frames = 1;
    while (shown < burst.length) { shown = nextWordReveal(shown, burst, 16, 0); frames++; }
    expect(frames).toBeGreaterThanOrEqual(4);
    expect(frames).toBeLessThanOrEqual(40);
  });

  it("holds a half-written last word briefly, then shows it", () => {
    const partial = "Hello wor";
    expect(nextWordReveal(0, partial, 16, 0)).toBe("Hello".length);
    expect(nextWordReveal("Hello".length, partial, 16, 0)).toBe("Hello ".length);
    expect(nextWordReveal("Hello ".length, partial, 16, 200)).toBe(partial.length);
  });

  it("never trails the model by more than a long paragraph", () => {
    const huge = "a ".repeat(5000);
    expect(nextWordReveal(0, huge, 16, 0)).toBeGreaterThanOrEqual(huge.length - 902);
  });
});

describe("fresh words", () => {
  it("opens a burst when the text grows and groups close bursts", () => {
    const one = nextBursts(undefined, 10, 1000);
    expect(one.bursts).toEqual([{ start: 0, at: 1000 }]);
    const grouped = nextBursts(one, 20, 1000 + MOTION.textGroup - 10);
    expect(grouped.bursts).toHaveLength(1);
    const two = nextBursts(grouped, 30, 1000 + MOTION.textGroup + 50);
    expect(two.bursts.map(b => b.start)).toEqual([0, 20]);
  });

  it("drops a burst once its fade is over", () => {
    const state = nextBursts(nextBursts(undefined, 10, 0), 20, 200);
    const later = nextBursts(state, 20, MOTION.text + 150);
    expect(later.bursts.map(b => b.start)).toEqual([10]);
    expect(nextBursts(later, 20, 5000).bursts).toEqual([]);
  });

  it("eases each burst from faint ink to full, with no blank frame", () => {
    expect(freshOpacity(0)).toBe(FRESH_FLOOR);
    expect(freshOpacity(MOTION.text / 4)).toBeGreaterThan(0.5);
    expect(freshOpacity(MOTION.text)).toBe(1);
    expect(freshOpacity(MOTION.text * 3)).toBe(1);
    expect(fading([{ start: 0, at: 0 }], MOTION.text - 1)).toBe(true);
    expect(fading([{ start: 0, at: 0 }], MOTION.text)).toBe(false);
  });

  it("sets each span's ink from its age", () => {
    const markup = html(wrapFresh([createElement("p", { key: "p" }, "old new")], [{ start: 4, at: 1000 }], 1000));
    expect(markup).toBe(`<div><p>old <span class="md-fresh" style="opacity:${FRESH_FLOOR}">new</span></p></div>`);
  });

  it("wraps only the new stretch, keyed by where its burst starts", () => {
    const nodes = [createElement("p", { key: "p" }, "Hello there ", createElement("strong", { key: "s" }, "friend"), " again")];
    expect(renderedLength(nodes)).toBe("Hello there friend again".length);
    const markup = html(wrapFresh(nodes, [{ start: 6, at: 0 }, { start: 15, at: 50 }]));
    expect(markup).toBe('<div><p>Hello <span class="md-fresh">there </span><strong><span class="md-fresh">fri</span><span class="md-fresh">end</span></strong><span class="md-fresh"> again</span></p></div>');
  });

  it("leaves tables and code alone", () => {
    const nodes = [createElement("div", { key: "t", className: "md-table-wrap" }, createElement("table", null, createElement("tbody", null, createElement("tr", null, createElement("td", null, "cell"))))),
      createElement("p", { key: "p" }, "after")];
    expect(html(wrapFresh(nodes, [{ start: 0, at: 0 }]))).toBe('<div><div class="md-table-wrap"><table><tbody><tr><td>cell</td></tr></tbody></table></div><p><span class="md-fresh">after</span></p></div>');
  });

  it("returns the nodes untouched with no live burst", () => {
    const nodes = [createElement("p", { key: "p" }, "settled")];
    expect(wrapFresh(nodes, [])).toBe(nodes);
  });
});
