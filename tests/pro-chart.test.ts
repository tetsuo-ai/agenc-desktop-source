import { describe, expect, it } from "vitest";
import { formatChartNumber, formatChartDate, formatChartTick, niceChartTicks, layoutRichChart, parseRichChart } from "../src/renderer/src/richChart";

const category = { version: 1, kind: "category", title: "Revenue", categories: ["A", "B"], series: [{ type: "bar", name: "Sales", data: [2, -1] }] };
const parse = (value: unknown) => parseRichChart(JSON.stringify(value));

describe("versioned chart blocks", () => {
  it("accepts category, xy and pie, and maps legacy blocks", () => {
    expect(parse(category)).toMatchObject({ ok: true, chart: { kind: "category" } });
    expect(parse({ version: 1, kind: "xy", title: "XY", series: [{ type: "scatter", name: "A", data: [{ x: 1, y: 2 }] }] })).toMatchObject({ ok: true, chart: { kind: "xy" } });
    expect(parse({ version: 1, kind: "pie", title: "Share", slices: [{ label: "A", value: 3 }] })).toMatchObject({ ok: true, chart: { kind: "pie" } });
    expect(parse({ type: "line", labels: ["A"], series: [{ name: "Old", data: [2] }] })).toMatchObject({ ok: true, chart: { kind: "category" } });
  });
  it.each([
    { ...category, url: "https://example.com" },
    { ...category, categories: Array(501).fill("x"), series: [{ type: "bar", name: "Sales", data: Array(501).fill(1) }] },
    { ...category, series: [{ type: "bar", name: "Sales", data: [1e16, 1] }] },
    { ...category, series: [{ type: "scatter", name: "Sales", data: [1, 2] }], stacked: true },
    { ...category, orientation: "horizontal", series: [{ type: "line", name: "Sales", data: [1, 2] }] },
    { ...category, format: { style: "currency", currency: "not-a-code" } },
    { ...category, series: [{ type: "line", name: "A", axis: "right", data: [1, 2] }] },
    { ...category, series: [{ type: "line", name: "A", format: { style: "percent" }, data: [1, 2] }, { type: "line", name: "B", format: { style: "currency", currency: "USD" }, data: [2, 3] }] },
    { version: 1, kind: "xy", title: "XY", series: [{ type: "bar", name: "A", data: [{ x: 1, y: 2 }] }] },
    { version: 1, kind: "pie", title: "Pie", slices: [{ label: "A", value: -1 }] },
  ])("rejects unsupported or unsafe block %#", value => expect(parse(value).ok).toBe(false));
  it("rejects a source over 64 KB and more than 5000 total points", () => {
    expect(parseRichChart(" ".repeat(65_537)).ok).toBe(false);
    expect(parse({ version: 1, kind: "xy", title: "Huge", series: [{ type: "line", name: "A", data: Array.from({ length: 5001 }, (_, x) => ({ x, y: x })) }] }).ok).toBe(false);
  });
  it("keeps an empty series valid without inventing values", () => {
    const result = parse({ ...category, series: [{ type: "bar", name: "Waiting", data: [] }] });
    if (!result.ok) throw new Error(result.error);
    expect(layoutRichChart(result.chart, 360).marks).toEqual([]);
  });
});

describe("chart scale and layout", () => {
  it("formats axis precision from the step without rounding a tick away", () => {
    expect(formatChartTick(12.5, 2.5)).toBe("12.5");
    expect(formatChartTick(1.5, .5)).toBe("1.5");
    expect(formatChartTick(20_000_000, 5_000_000, { style: "currency", currency: "USD", compact: true })).toBe("$20M");
    expect(formatChartTick(.8, .2, { style: "percent" })).toBe("80%");
    expect(formatChartTick(0, 50, { style: "unit", unit: "ms" })).toBe("0 ms");
    expect(niceChartTicks(12.5, 27.5, 280).ticks.some(t => t.value === 12.5 && t.label === "12.5")).toBe(true);
    expect(niceChartTicks(0, 20_000, 280).ticks.some(t => t.label === "5K")).toBe(true);
  });
  it("uses 3 to 7 nice ticks and locale aware formats", () => {
    expect(niceChartTicks(-3, 21, 280, true).ticks.map(t => t.value)).toContain(0);
    expect(niceChartTicks(0, 100, 280).ticks.length).toBeGreaterThanOrEqual(3);
    const precise = niceChartTicks(1e15 - .25, 1e15, 280).ticks;
    expect(new Set(precise.map(t => t.label)).size).toBe(precise.length);
    expect(formatChartNumber(1234, { style: "number", compact: true })).toContain("K");
    expect(formatChartNumber(.25, { style: "percent" })).toBe("25%");
    expect(formatChartNumber(12.5, { style: "currency", currency: "USD" })).toContain("12.5");
    expect(formatChartNumber(12.5, { style: "unit", unit: "ms" })).toContain("ms");
    expect(formatChartNumber(12.125, { style: "number", decimals: 0 }, true)).toContain("12.125");
    expect(formatChartDate(new Date("2026-01-01T10:00:00Z"), 3_600_000)).toMatch(/10|11/);
    expect(formatChartDate(new Date("2026-01-01T10:00:00Z"), 7 * 86_400_000)).toContain("Jan");
    expect(formatChartDate(new Date("2026-01-01T10:00:00Z"), 180 * 86_400_000)).toContain("2026");
    expect(formatChartDate(new Date("2026-01-01T10:00:00Z"), 4 * 365 * 86_400_000)).toBe("2026");
  });
  it("switches long labels, separates category ticks, and calculates signed stacks", () => {
    const result = parse({ ...category, categories: ["An unusually long category name", "Another unusually long category name"], stacked: true, series: [{ type: "bar", name: "A", data: [3, -2] }, { type: "bar", name: "B", data: [4, -5] }] });
    if (!result.ok) throw new Error(result.error);
    const layout = layoutRichChart(result.chart, 360);
    expect(layout.orientation).toBe("horizontal");
    expect(layout.domain.min).toBeLessThanOrEqual(-7);
    expect(layout.domain.max).toBeGreaterThanOrEqual(7);
    expect(layout.categoryTicks.every((tick, i, all) => i === 0 || tick.position - all[i - 1]!.position >= 12)).toBe(true);
  });
  it("keeps grouped bars separate and signed bars on either side of zero", () => {
    const result = parse({ ...category, series: [{ type: "bar", name: "A", data: [3, -2] }, { type: "bar", name: "B", data: [4, -5] }] });
    if (!result.ok) throw new Error(result.error);
    const layout = layoutRichChart(result.chart, 360);
    const first = layout.marks.find(m => m.seriesIndex === 0 && m.pointIndex === 0)!;
    const second = layout.marks.find(m => m.seriesIndex === 1 && m.pointIndex === 0)!;
    expect(first.barX + first.barWidth).toBeLessThan(second.barX);
    expect(layout.marks.find(m => m.seriesIndex === 0 && m.pointIndex === 1)!.barY).toBeGreaterThanOrEqual(layout.zero);
  });
  it("merges pie slices after the seventh into Other", () => {
    const result = parse({ version: 1, kind: "pie", title: "Pie", slices: Array.from({ length: 11 }, (_, i) => ({ label: String(i), value: i + 1 })) });
    if (!result.ok) throw new Error(result.error);
    const layout = layoutRichChart(result.chart, 360);
    expect(layout.pieSlices).toHaveLength(8);
    expect(layout.pieSlices.at(-1)?.label).toBe("Other");
  });
  it("formats the secondary axis independently of the primary axis", () => {
    const result = parse({ version: 1, kind: "category", title: "Mixed", categories: ["A", "B"], format: { style: "currency", currency: "USD", compact: true }, series: [{ type: "bar", name: "Sales", data: [1200, 2200] }, { type: "line", axis: "right", name: "Margin", format: { style: "percent" }, data: [.2, .3] }] });
    if (!result.ok) throw new Error(result.error);
    const layout = layoutRichChart(result.chart, 560);
    expect(layout.yTicks.some(t => t.label.includes("$"))).toBe(true);
    expect(layout.rightTicks.some(t => t.label.includes("%"))).toBe(true);
  });
});

describe("category label thinning", () => {
  it("thins short labels instead of cutting them to ambiguous stubs", () => {
    const categories = Array.from({ length: 300 }, (_, i) => `Day ${i + 1}`);
    const result = parse({ version: 1, kind: "category", title: "Daily jobs", categories,
      series: [{ type: "bar", name: "Jobs", data: categories.map((_, i) => 50 + (i % 97)) }] });
    if (!result.ok) throw new Error(result.error);
    for (const width of [360, 560, 760]) {
      const labels = layoutRichChart(result.chart, width).categoryTicks.map((tick) => tick.label);
      expect(labels.length).toBeGreaterThan(1);
      expect(labels.every((label) => !label.includes("\u2026"))).toBe(true);
    }
  });

  it("still shortens genuinely long labels with an ellipsis and keeps the full text", () => {
    const long = "A very long response category that cannot fit under one bar";
    const result = parse({ version: 1, kind: "category", title: "Survey", orientation: "vertical",
      categories: [long, `${long} again`, `${long} once more`],
      series: [{ type: "bar", name: "Responses", data: [3, 2, 1] }] });
    if (!result.ok) throw new Error(result.error);
    const ticks = layoutRichChart(result.chart, 360).categoryTicks;
    expect(ticks.some((tick) => tick.label.endsWith("\u2026"))).toBe(true);
    expect(ticks.every((tick) => tick.fullLabel.startsWith("A very long"))).toBe(true);
  });
});
