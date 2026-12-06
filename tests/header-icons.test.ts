/**
 * The window header's icons in the chat look (timeline switch on): one set on a 16 px grid with
 * 1.5 px strokes, round caps and joins, currentColor and no fills, matched to the context ring.
 * Straight strokes keep both edges on the half-pixel grid (centrelines on .25 or .75) so they
 * are whole device pixels at 2x. With the switch off the shared controls keep their own icons.
 */
import { readFileSync } from "node:fs";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { ChatNavigationControls } from "../src/renderer/src/components/ChatNavigationControls.js";
import { HeaderIcon, type HeaderIconName } from "../src/renderer/src/components/HeaderIcons.js";
import { LineageIcon } from "../src/renderer/src/components/LineagePanel.js";
import { SidebarToggleIcon } from "../src/renderer/src/components/SidebarToggle.js";

const NAMES: readonly HeaderIconName[] = [
  "sidebar", "back", "forward", "search", "bell", "folder", "chevron",
  "lineage", "git", "whisper", "terminal", "browser",
];
const source = (path: string): string => readFileSync(new URL(`../src/renderer/${path}`, import.meta.url), "utf8");
const html = (name: HeaderIconName): string => renderToStaticMarkup(createElement(HeaderIcon, { name }));
const attr = (markup: string, name: string): string[] =>
  [...markup.matchAll(new RegExp(`\\s${name}="([^"]*)"`, "g"))].map(match => match[1]!);

/** Absolute straight segments of a path (the commands the set uses: M L H V A C Z, either case). */
function straightSegments(d: string): Array<{ x1: number; y1: number; x2: number; y2: number }> {
  const tokens = d.match(/[a-zA-Z]|-?(?:\d*\.\d+|\d+)(?:e-?\d+)?/g) ?? [];
  const arity: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, a: 7, c: 6, z: 0 };
  const segments: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  let x = 0, y = 0, startX = 0, startY = 0, command = "";
  let i = 0;
  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i]!)) command = tokens[i++]!;
    const lower = command.toLowerCase();
    const relative = command === lower;
    const n = arity[lower];
    if (n === undefined) throw new Error(`unsupported path command ${command}`);
    if (n === 0) {
      if (x !== startX || y !== startY) segments.push({ x1: x, y1: y, x2: startX, y2: startY });
      x = startX; y = startY;
      continue;
    }
    const args = tokens.slice(i, i + n).map(Number);
    i += n;
    let nx = x, ny = y;
    if (lower === "h") nx = (relative ? x : 0) + args[0]!;
    else if (lower === "v") ny = (relative ? y : 0) + args[0]!;
    else { nx = (relative ? x : 0) + args[n - 2]!; ny = (relative ? y : 0) + args[n - 1]!; }
    if (lower === "m") {
      startX = nx; startY = ny;
      // Pairs after a moveto are linetos.
      command = relative ? "l" : "L";
    } else if (lower === "l" || lower === "h" || lower === "v") {
      segments.push({ x1: x, y1: y, x2: nx, y2: ny });
    }
    x = nx; y = ny;
  }
  return segments;
}

/** A 1.5 px stroke has both edges on the half-pixel grid when its centreline sits on .25 or .75. */
const onHalfGrid = (value: number): boolean => Math.abs(((value * 4) % 2) - 1) < 1e-9;

describe("the header's icon set", () => {
  it.each(NAMES)("draws %s on the 16 px grid with the set's stroke", name => {
    const markup = html(name);
    expect(markup).toMatch(/^<svg class="look-icon"/);
    expect(markup).toContain(`data-look-icon="${name}"`);
    expect(markup).toContain('viewBox="0 0 16 16" width="16" height="16"');
    expect(markup).toContain('fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"');
    expect(markup).toContain('aria-hidden="true" focusable="false"');
    // One weight, one colour, no fills: the shapes inherit everything from the svg.
    expect(attr(markup, "stroke-width")).toEqual(["1.5"]);
    expect(attr(markup, "fill")).toEqual(["none"]);
    expect(attr(markup, "stroke")).toEqual(["currentColor"]);
    expect(markup).not.toContain("class=\"ui-icon-svg\"");
  });

  it.each(NAMES)("keeps %s's straight strokes on the half-pixel grid and inside the 1 to 15 px box", name => {
    const markup = html(name);
    for (const d of attr(markup, "d")) {
      for (const segment of straightSegments(d)) {
        for (const value of [segment.x1, segment.y1, segment.x2, segment.y2]) {
          expect(value).toBeGreaterThanOrEqual(1.75);
          expect(value).toBeLessThanOrEqual(14.25);
        }
        if (segment.x1 === segment.x2) expect(onHalfGrid(segment.x1), `${name} ${d}`).toBe(true);
        if (segment.y1 === segment.y2) expect(onHalfGrid(segment.y1), `${name} ${d}`).toBe(true);
      }
    }
    for (const rect of markup.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)) {
      const [x, y, w, h] = rect.slice(1).map(Number) as [number, number, number, number];
      for (const edge of [x, y, x + w, y + h]) expect(onHalfGrid(edge), `${name} rect`).toBe(true);
      expect(x).toBeGreaterThanOrEqual(1.75);
      expect(x + w).toBeLessThanOrEqual(14.25);
    }
  });

  it("sizes its round shapes to the ring's box: no outer edge past 1 or 15 px", () => {
    for (const name of NAMES) {
      const markup = html(name);
      for (const circle of markup.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/g)) {
        const [cx, cy, r] = circle.slice(1).map(Number) as [number, number, number];
        expect(cx - r - 0.75).toBeGreaterThanOrEqual(1);
        expect(cy - r - 0.75).toBeGreaterThanOrEqual(1);
        expect(cx + r + 0.75).toBeLessThanOrEqual(15);
        expect(cy + r + 0.75).toBeLessThanOrEqual(15);
      }
    }
  });
});

describe("the shared header controls", () => {
  const globals = globalThis as { window?: unknown };
  afterEach(() => { delete globals.window; });
  const nav = (): string => renderToStaticMarkup(createElement(ChatNavigationControls, {
    canGoBack: true, canGoForward: false, onGoBack: () => {}, onGoForward: () => {},
  }));

  it("keep their own icons with the switch off", () => {
    expect(renderToStaticMarkup(createElement(SidebarToggleIcon, { action: "collapse" }))).toContain('data-sidebar-state="open"');
    expect(nav()).toContain('data-ui-icon="arrow-back"');
    expect(nav()).not.toContain("look-icon");
  });

  it("draw the look's set with the switch on, with the same labels and states", () => {
    globals.window = { agenc: { timeline: true } };
    for (const action of ["collapse", "expand"] as const) {
      const icon = renderToStaticMarkup(createElement(SidebarToggleIcon, { action }));
      expect(icon).toContain('data-look-icon="sidebar"');
      expect(icon).not.toContain("data-sidebar-state");
    }
    const markup = nav();
    expect(markup).toContain('data-look-icon="back"');
    expect(markup).toContain('data-look-icon="forward"');
    expect(markup).toContain('aria-label="Go back"');
    expect(markup).toContain('aria-label="Go forward" disabled=""');
    expect(markup).not.toContain("data-ui-icon");
  });

  it("gives the lineage toggle and panel the set's lineage glyph (lineage exists only with the switch on)", () => {
    expect(renderToStaticMarkup(createElement(LineageIcon))).toBe(html("lineage"));
  });
});

describe("the header's call sites", () => {
  const app = source("src/App.tsx");
  const session = source("src/components/SessionView.tsx");
  const sidebar = source("src/components/Sidebar.tsx");
  const index = source("index.tsx");
  const css = source("src/look/icons.css");

  it("switch the pane tools, the folder, the title chevron, search and activity behind the timeline switch", () => {
    expect(app).toContain("const headerIcons = timelineEnabled();");
    expect(app).toContain('<HeaderIcon name="git" />');
    expect(app).toContain('{headerIcons ? <HeaderIcon name="whisper" /> : <WhisperIcon size={17} />}');
    expect(app).toContain('{headerIcons ? <HeaderIcon name="terminal" /> : (');
    expect(app).toContain('{headerIcons ? <HeaderIcon name="browser" /> : (');
    expect(session).toContain('{timelineOn ? <HeaderIcon name="folder" /> : <FolderIcon />}');
    expect(session).toContain('<HeaderIcon name="chevron" className="session-title-chevron" />');
    expect(sidebar).toContain('{timelineEnabled() ? <HeaderIcon name="search" /> : <SearchIcon />}');
    expect(sidebar).toContain('{timelineEnabled() ? <HeaderIcon name="bell" /> : <BellIcon />}');
  });

  it("loads the icons stylesheet with the other look files, every rule under the switch", () => {
    expect(index).toContain('import "./src/look/icons.css";');
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, "").split("}").map(rule => rule.trim()).filter(Boolean);
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) expect(rule.startsWith(":root.tl-look ")).toBe(true);
    expect(css).toMatch(/\.side-header-actions \.side-icon-button > svg\.look-icon\s*\{[^}]*width:\s*var\(--look-icon\)/);
  });
});
