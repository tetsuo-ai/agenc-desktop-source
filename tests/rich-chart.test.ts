import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RichChart } from "../src/renderer/src/components/RichChart";
import { Markdown } from "../src/renderer/src/components/Markdown";
import { formatChartNumber, layoutRichChart, parseRichChart, RICH_CHART_MAX_SOURCE } from "../src/renderer/src/richChart";

const chart = { version: 1, kind: "category", title: "Daily visitors", categories: ["Mon", "Tue", "Wed"], series: [{ type: "bar", name: "Current", data: [1, -3, 2] }, { type: "bar", name: "Previous", data: [0, 2, 1] }] };
const parse = (value: unknown) => parseRichChart(JSON.stringify(value));
const html = (value: unknown) => renderToStaticMarkup(createElement(RichChart, { source: JSON.stringify(value) }));

describe("strict chart blocks", () => {
  it("normalizes legacy line, bar and numeric scatter blocks", () => {
    for (const type of ["line", "bar"]) expect(parse({ type, labels: ["A", "B"], series: [{ name: "Old", data: [1, 2] }] })).toMatchObject({ ok: true, chart: { kind: "category", legacy: true, categories: ["A", "B"] } });
    expect(parse({ type: "scatter", series: [{ name: "Old", data: [{ x: 1, y: 2 }] }] })).toMatchObject({ ok: true, chart: { kind: "xy", legacy: true } });
  });
  it("rejects every nested unknown field and markup is escaped", () => {
    for (const unsafe of [ { ...chart, html: "<b>" }, { ...chart, format: { style: "number", url: "x" } }, { ...chart, series: [{ ...chart.series[0], options: {} }] }, { version: 1, kind: "xy", title: "XY", series: [{ type: "line", name: "A", data: [{ x: 1, y: 2, href: "x" }] }] } ]) expect(parse(unsafe).ok).toBe(false);
    const malicious = '<img src=x onerror="alert(1)">';
    const markup = html({ ...chart, title: malicious, categories: [malicious, "B", "C"] });
    expect(markup).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    expect(markup).not.toContain('<img');
    expect(parse({ type: "line", series: [{ name: "A", type: "line", data: [1] }] }).ok).toBe(false);
  });
  it("bounds source, categories, series, points and values", () => {
    expect(parseRichChart(" ".repeat(RICH_CHART_MAX_SOURCE + 1)).ok).toBe(false);
    expect(parse({ ...chart, categories: Array(501).fill("A") }).ok).toBe(false);
    expect(parse({ ...chart, series: Array.from({ length: 13 }, (_, i) => ({ type: "bar", name: String(i), data: [1, 2, 3] })) }).ok).toBe(false);
    expect(parse({ ...chart, series: [{ type: "bar", name: "A", data: [1e16, 2, 3] }] }).ok).toBe(false);
    expect(parseRichChart('{"version":1,"kind":"category","title":"X","categories":["A"],"series":[{"type":"bar","name":"A","data":[1e309]}]}').ok).toBe(false);
  });
  it("keeps a stable placeholder for incomplete streaming JSON and compact errors for invalid source", () => {
    expect(renderToStaticMarkup(createElement(Markdown, { text: '```chart\n{"version":1,"kind":', live: true }))).toContain("rich-chart-pending");
    expect(renderToStaticMarkup(createElement(RichChart, { source: '{"version":1,"kind":' }))).toContain("Chart preview unavailable");
    expect(renderToStaticMarkup(createElement(RichChart, { source: "<script>" }))).toContain("Chart preview unavailable");
  });
});

describe("pixel geometry", () => {
  it("keeps scatter markers away from every plot edge", () => {
    const parsed = parse({ version: 1, kind: "xy", title: "Scatter", series: [{ type: "scatter", name: "A", data: [{ x: 1, y: 2 }, { x: 4, y: 6 }] }] });
    if (!parsed.ok) throw new Error(parsed.error);
    const layout = layoutRichChart(parsed.chart, 360);
    expect(layout.marks.every(mark => mark.x >= layout.plot.left + 4 && mark.x <= layout.plot.right - 4 && mark.y >= layout.plot.top + 4 && mark.y <= layout.plot.bottom - 4)).toBe(true);
  });
  it("keeps area fills on the plot baseline", () => {
    const parsed = parse({ version: 1, kind: "category", title: "Area", categories: ["A", "B"], series: [{ type: "area", name: "A", data: [1200, 1500] }] });
    if (!parsed.ok) throw new Error(parsed.error);
    const layout = layoutRichChart(parsed.chart, 360);
    expect(layout.marks.every(mark => mark.baseY === layout.plot.bottom)).toBe(true);
  });
  it("sizes the y gutter from formatted ticks and separates horizontal ticks", () => {
    const parsed = parse({ version: 1, kind: "xy", title: "Latency", format: { style: "unit", unit: "ms" }, series: [{ type: "line", name: "A", data: [{ x: 1, y: 200 }, { x: 2, y: 0 }] }] });
    if (!parsed.ok) throw new Error(parsed.error);
    const measure = (label: string) => label.length * 8;
    const layout = layoutRichChart(parsed.chart, 760, [true], measure);
    expect(layout.plot.left).toBeGreaterThanOrEqual(Math.max(...layout.yTicks.map(t => measure(t.label))) + 12);
    const bars = parse({ version: 1, kind: "category", title: "Bars", categories: ["Customer Operations", "Infrastructure"], orientation: "horizontal", format: { style: "unit", unit: "ms" }, series: [{ type: "bar", name: "A", data: [50, 250] }] });
    if (!bars.ok) throw new Error(bars.error);
    for (const width of [360, 760]) {
      const ticks = layoutRichChart(bars.chart, width, [true], measure).xTicks;
      expect(ticks.every((tick, i) => i === 0 || tick.position - measure(tick.label) / 2 >= ticks[i - 1]!.position + measure(ticks[i - 1]!.label) / 2 + 6)).toBe(true);
      expect(ticks.every(tick => tick.position - measure(tick.label) / 2 >= 0 && tick.position + measure(tick.label) / 2 <= width)).toBe(true);
    }
  });
  it("includes zero and stacks positive and negative values independently", () => {
    const parsed = parse({ ...chart, stacked: true, series: [{ type: "bar", name: "A", data: [3, -2, 1] }, { type: "bar", name: "B", data: [4, -5, 1] }] });
    if (!parsed.ok) throw new Error(parsed.error);
    const layout = layoutRichChart(parsed.chart, 360);
    expect(layout.domain.min).toBeLessThanOrEqual(-7);
    expect(layout.domain.max).toBeGreaterThanOrEqual(7);
    expect(layout.yTicks.some(t => t.label === "0")).toBe(true);
    expect(layout.marks.find(m => m.seriesIndex === 1 && m.pointIndex === 0)?.end).toBe(7);
    expect(layout.marks.find(m => m.seriesIndex === 1 && m.pointIndex === 1)?.end).toBe(-7);
  });
  it("keeps every coordinate finite for extreme representable values", () => {
    for (const values of [[0], [1e15, 1e15], [1e15 - .25, 1e15], [Number.MIN_VALUE, Number.MIN_VALUE * 2], [-1e15, 1e15]]) {
      const parsed = parse({ version: 1, kind: "category", title: "Extreme", categories: values.map((_, i) => String(i)), series: [{ type: "bar", name: "A", data: values }] });
      if (!parsed.ok) throw new Error(parsed.error);
      const layout = layoutRichChart(parsed.chart, 360);
      for (const mark of layout.marks) for (const n of [mark.x, mark.y, mark.barX, mark.barY, mark.barWidth, mark.barHeight]) expect(Number.isFinite(n)).toBe(true);
    }
  });
  it("places every 300-category label at a nonoverlapping interval", () => {
    const parsed = parse({ version: 1, kind: "category", title: "Many", categories: Array.from({ length: 300 }, (_, i) => `Day ${i}`), series: [{ type: "bar", name: "A", data: Array(300).fill(1) }] });
    if (!parsed.ok) throw new Error(parsed.error);
    const layout = layoutRichChart(parsed.chart, 360);
    expect(layout.categoryTicks.length).toBeLessThanOrEqual(5);
    expect(layout.categoryTicks.every((t, i, all) => i === 0 || t.position - all[i - 1]!.position >= 50)).toBe(true);
  });
  it("keeps exact values available in full precision formatting", () => {
    expect(formatChartNumber(.123456789, undefined, true)).toContain("0.123456789");
    expect(formatChartNumber(1234567, { style: "number", compact: true })).toContain("M");
  });
});
