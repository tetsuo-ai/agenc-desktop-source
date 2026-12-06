import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RoutineScheduleIcon, RoutineTemplateIcon } from "../src/renderer/src/components/routines/RoutineTemplateIcon.js";
import { ROUTINE_TEMPLATES } from "../src/renderer/src/components/routines/routineForm.js";

const expectedIcons = [
  ["Code briefing", "briefing"],
  ["Repository health", "health"],
  ["Dependency check", "dependencies"],
  ["Release notes draft", "release-notes"],
  ["Documentation check", "documentation"],
] as const;

describe("routine template icons", () => {
  it("binds each template to a semantic icon independent of array position", () => {
    expect(ROUTINE_TEMPLATES.map(({ name, icon }) => [name, icon])).toEqual(expectedIcons);
    for (const template of [...ROUTINE_TEMPLATES].reverse()) {
      const markup = renderToStaticMarkup(createElement(RoutineTemplateIcon, { name: template.icon }));
      expect(markup).toContain(`data-routine-icon="${template.icon}"`);
    }
  });

  it.each(expectedIcons)("renders %s as a decorative vector with consistent sizing", (_template, name) => {
    const markup = renderToStaticMarkup(createElement(RoutineTemplateIcon, { name }));
    for (const attribute of [
      'class="routine-template-icon"', 'width="18"', 'height="18"', 'viewBox="0 0 24 24"',
      'fill="none"', 'stroke="currentColor"', 'stroke-width="1.6"',
      'stroke-linecap="round"', 'stroke-linejoin="round"', 'aria-hidden="true"', 'focusable="false"',
    ]) expect(markup).toContain(attribute);
    expect(markup).toMatch(/<(?:path|circle|rect|line|polyline|polygon)\b/);
    expect(markup).not.toMatch(/<(?:text|image|foreignObject|title)\b|(?:role|aria-label|tabindex)=/);
    expect(markup).not.toMatch(/>[^<]+</);
  });

  it("gives every template distinct vector geometry", () => {
    const geometry = expectedIcons.map(([, name]) => renderToStaticMarkup(createElement(RoutineTemplateIcon, { name }))
      .replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, ""));
    expect(new Set(geometry).size).toBe(expectedIcons.length);
  });

  it.each([true, false])("keeps the manual=%s schedule hint compact and decorative", manual => {
    const markup = renderToStaticMarkup(createElement(RoutineScheduleIcon, { manual }));
    expect(markup).toContain(`data-routine-schedule="${manual ? "manual" : "scheduled"}"`);
    expect(markup).toContain('width="12" height="12" viewBox="0 0 16 16"');
    expect(markup).toContain('aria-hidden="true" focusable="false"');
    expect(markup).toContain('stroke-width="1.25"');
    expect(markup.includes("<circle")).toBe(!manual);
    expect(markup).not.toMatch(/<(?:text|title)\b|(?:role|aria-label|tabindex)=/);
  });
});
