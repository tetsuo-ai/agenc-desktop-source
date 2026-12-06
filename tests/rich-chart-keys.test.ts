import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

// React reports duplicate sibling keys only while reconciling in a browser.
// Record every list the chart builds so a server render can check them too.
const lists = vi.hoisted(() => ({ duplicates: [] as string[] }));
vi.mock("react/jsx-dev-runtime", async importOriginal => {
  const actual = await importOriginal<typeof import("react/jsx-dev-runtime")>();
  const check = (children: unknown): void => {
    if (!Array.isArray(children)) return;
    const seen = new Set<string>();
    for (const child of children) {
      if (child === null || typeof child !== "object" || !("key" in child) || child.key === null) continue;
      const key = String(child.key);
      if (seen.has(key)) lists.duplicates.push(key);
      seen.add(key);
    }
  };
  return {
    ...actual,
    jsxDEV: (...args: Parameters<typeof actual.jsxDEV>) => {
      const [, props, , isStaticChildren] = args;
      const children = (props as { children?: unknown } | null)?.children;
      if (isStaticChildren && Array.isArray(children)) children.forEach(check);
      else check(children);
      return actual.jsxDEV(...args);
    },
  };
});
import { RichChartData } from "../src/renderer/src/components/RichChart.js";
import { parseDisplayChart } from "../src/renderer/src/displaySpec.js";

beforeEach(() => { lists.duplicates.length = 0; });
const render = (body: unknown): string => {
  const parsed = parseDisplayChart(body);
  if (parsed?.kind !== "rich") throw new Error("Expected a rich chart");
  return renderToStaticMarkup(createElement(RichChartData, { chart: parsed.chart }));
};

it("renders every series of a Core chart that repeats a series name", () => {
  const html = render({ version: 1, kind: "category", title: "Sales", categories: ["Jan", "Feb"],
    series: [{ name: "Revenue", values: [1, 2] }, { name: "Revenue", values: [3, 4] }] });
  expect(html.match(/aria-pressed/gu)).toHaveLength(3);
  expect(lists.duplicates).toEqual([]);
});

it.each([
  ["repeats a slice label", [{ label: "A", value: 1 }, { label: "A", value: 2 }]],
  ["has a slice named Other beside the folded rest", [{ label: "Other", value: 90 }, ...Array.from({ length: 9 }, (_, index) => ({ label: `S${index}`, value: 1 }))]],
])("keeps every slice of a Core pie that %s", (_label, slices) => {
  render({ version: 1, kind: "pie", title: "Share", slices });
  expect(lists.duplicates).toEqual([]);
});

it("keeps every series of a Core xy chart that repeats a series name", () => {
  render({ version: 1, kind: "xy", title: "Points", series: [{ name: "Run", data: [{ x: 1, y: 2 }] }, { name: "Run", data: [{ x: 1, y: 3 }] }] });
  expect(lists.duplicates).toEqual([]);
});
