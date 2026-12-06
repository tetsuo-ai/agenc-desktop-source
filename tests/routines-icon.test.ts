import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RoutinesIcon } from "../src/renderer/src/components/RoutinesIcon.js";

const render = (size?: number): string => renderToStaticMarkup(size === undefined ? createElement(RoutinesIcon) : createElement(RoutinesIcon, { size }));

describe("shared Routines icon", () => {
  it.each([15, 18, 19, 25])("renders a crisp decorative %spx vector", size => {
    const markup = render(size);
    for (const attribute of [
      `width="${size}"`, `height="${size}"`, 'viewBox="0 0 24 24"',
      'fill="none"', 'stroke="currentColor"', 'stroke-width="1.5"',
      'stroke-linecap="round"', 'stroke-linejoin="round"',
      'aria-hidden="true"', 'focusable="false"',
    ]) expect(markup).toContain(attribute);
    expect(markup).not.toMatch(/<(?:title|text|image|foreignObject|a)\b|(?:tabindex|role|aria-label)=/iu);
  });

  it("preserves the sidebar's default 18px size", () => {
    expect(render()).toBe(render(18));
  });

  it("inherits theme color without hardcoded paint or embedded assets", () => {
    const markup = render();
    const paint = [...markup.matchAll(/(?:fill|stroke)="([^"]+)"/gu)].map(match => match[1]);
    expect(paint).not.toHaveLength(0);
    expect(paint.every(value => value === "none" || value === "currentColor")).toBe(true);
    expect(markup).not.toMatch(/#[a-f\d]{3,8}\b|(?:rgba?|hsla?)\(|(?:href|style)=|url\(/iu);
  });

  it("replaces the double orbit and play triangle with open clock/repeat geometry", () => {
    const markup = render();
    const paths = [...markup.matchAll(/<path\b[^>]*\bd="([^"]+)"/gu)].map(match => match[1]!);
    expect(paths).toEqual([
      "M4.6 7.8A8.5 8.5 0 1 1 3.5 12",
      "M4.6 3.8v4h4M12 7.5V12l3 2",
    ]);
    expect(paths.join(" ")).not.toMatch(/[zZ]/u);
    expect(markup).not.toContain("5.5 3.5-5.5 3.5");
    expect(markup).not.toContain("M19.2 8A8 8");
    expect(markup).not.toMatch(/<(?:polygon|image|use)\b/iu);
  });

  it("keeps sidebar navigation on the shared component", async () => {
    const source = await readFile(new URL("../src/renderer/src/components/Sidebar.tsx", import.meta.url), "utf8");
    expect(source).toContain('import { RoutinesIcon } from "./RoutinesIcon.js";');
    expect(source).toContain("<RoutinesIcon />");
  });

  it("keeps notices and history empty states on the shared component", async () => {
    const source = await readFile(new URL("../src/renderer/src/components/routines/RoutinesPane.tsx", import.meta.url), "utf8");
    expect(source).toContain('import { RoutinesIcon } from "../RoutinesIcon.js";');
    for (const size of [15, 25]) expect(source).toContain(`<RoutinesIcon size={${size}} />`);
    expect(source).not.toContain("5.5 3.5-5.5 3.5");
  });
});
