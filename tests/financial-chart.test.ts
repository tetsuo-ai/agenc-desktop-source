import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { chartRowsCsv, chartTimeLabel, chartValueLabel, parseChartSpec } from "../src/renderer/src/chartSpec.js";
import { FinancialChart } from "../src/renderer/src/components/FinancialChart.js";
import { Markdown } from "../src/renderer/src/components/Markdown.js";

vi.mock("../src/renderer/src/chartRuntime.js", () => { throw new Error("chart runtime loaded before visibility"); });

const base = { version: 1, kind: "timeseries", title: "ACME", currency: "USD", series: [
  { type: "candlestick", name: "ACME", scale: "price", precision: 3, data: [
    { time: "2026-09-22", open: 100.123, high: 103.5, low: 99, close: 102.456 },
    { time: "2026-09-23", open: 102, high: 104, low: 101, close: 103.125 },
  ] },
  { type: "histogram", name: "Volume", scale: "volume", data: [
    { time: "2026-09-22", value: 1030000 }, { time: "2026-09-23", value: 2100000 },
  ] },
], markers: [{ time: "2026-09-23", text: "Event" }] };
const parse = (value: unknown) => parseChartSpec(JSON.stringify(value));
const clone = () => structuredClone(base);

describe("chart block v1 validator", () => {
  it("accepts all series types, daily and intraday timestamps, both axes, and markers", () => {
    expect(parse(base).ok).toBe(true);
    for (const type of ["line", "area", "histogram", "bar", "candlestick"]) {
      const data = type === "bar" || type === "candlestick" ? [{ time: 1700000000, open: 1, high: 3, low: 0, close: 2 }] : [{ time: 1700000000, value: 2 }];
      expect(parse({ version: 1, kind: "timeseries", title: "Intraday", series: [{ type, name: type, data }] }).ok).toBe(true);
    }
    expect(parse({ version: 1, kind: "timeseries", title: "Return", series: [{ type: "line", name: "Return", scale: "percent", data: [{ time: "2026-09-22", value: -1.5 }] }] }).ok).toBe(true);
  });
  it.each([
    ["version", { ...base, version: 2 }], ["kind", { ...base, kind: "bar" }], ["title", { ...base, title: "" }],
    ["currency", { ...base, currency: "dollars" }], ["series count low", { ...base, series: [] }],
    ["unknown currency", { ...base, currency: "ZZZ" }],
    ["series count high", { ...base, series: Array.from({ length: 9 }, () => base.series[0]) }],
    ["type", { ...base, series: [{ ...base.series[0], type: "scatter" }] }],
    ["name", { ...base, series: [{ ...base.series[0], name: "" }] }],
    ["scale", { ...base, series: [{ ...base.series[0], scale: "invalid" }] }],
    ["precision", { ...base, series: [{ ...base.series[0], precision: 9 }] }],
    ["point count low", { ...base, series: [{ ...base.series[0], data: [] }] }],
    ["point count high", { ...base, series: [{ ...base.series[0], data: Array.from({ length: 5001 }, () => base.series[0].data[0]) }] }],
    ["time format", { ...base, series: [{ ...base.series[0], data: [{ ...base.series[0].data[0], time: "2026-02-30" }] }] }],
    ["timestamp range", { ...base, series: [{ ...base.series[0], data: [{ ...base.series[0].data[0], time: 1e100 }] }] }],
    ["time order", { ...base, series: [{ ...base.series[0], data: [...base.series[0].data].reverse() }] }],
    ["duplicate time", { ...base, series: [{ ...base.series[0], data: [base.series[0].data[0], base.series[0].data[0]] }] }],
    ["mixed time", { ...base, series: [{ ...base.series[0], data: [base.series[0].data[0], { ...base.series[0].data[1], time: 1700000000 }] }] }],
    ["high", { ...base, series: [{ ...base.series[0], data: [{ ...base.series[0].data[0], high: 100 }] }] }],
    ["low", { ...base, series: [{ ...base.series[0], data: [{ ...base.series[0].data[0], low: 103 }] }] }],
    ["finite", '{"version":1,"kind":"timeseries","title":"A","series":[{"type":"line","name":"A","data":[{"time":1,"value":1e309}]}]}' ],
    ["marker count", { ...base, markers: Array.from({ length: 51 }, () => base.markers[0]) }],
    ["marker match", { ...base, markers: [{ time: "2026-09-21", text: "Unknown" }] }],
    ["extra field", { ...base, onclick: "bad" }],
  ])("rejects %s", (_rule, value) => {
    const result = typeof value === "string" ? parseChartSpec(value) : parse(value);
    expect(result.ok).toBe(false);
  });
  it("reports invalid JSON and preserves the source in a collapsed error card", () => {
    const source = '{"version":';
    expect(parseChartSpec(source)).toMatchObject({ ok: false, error: expect.stringContaining("Invalid JSON") });
    const html = renderToStaticMarkup(createElement(FinancialChart, { source }));
    expect(html).toContain("Chart unavailable");
    expect(html).toContain("View chart JSON");
    expect(html).toContain("&quot;version&quot;");
    expect(html).not.toContain("<canvas");
  });
  it("formats exact cursor values and CSV", () => {
    const chart = parse(base);
    if (!chart.ok) throw new Error(chart.error);
    expect(chartValueLabel(102.456, chart.chart.series[0], "USD", "en-US")).toBe("102.456 USD");
    expect(chartValueLabel(1030000, chart.chart.series[1], "USD", "en-US")).toBe("1,030,000");
    expect(chartTimeLabel(1700000000, "en-US")).toMatch(/2023/);
    expect(chartRowsCsv(chart.chart)).toContain('"ACME","2026-09-22","100.123","103.5","99","102.456",""');
  });
  it("keeps the chart library out of the initial render and waits for a complete fence", () => {
    const source = '```chart\n' + JSON.stringify(base) + '\n```';
    const complete = renderToStaticMarkup(createElement(Markdown, { text: source }));
    expect(complete).toContain("financial-chart");
    expect(complete).toContain("Chart ready to display");
    expect(complete).not.toContain("<canvas");
    const partial = renderToStaticMarkup(createElement(Markdown, { text: source.slice(0, -3), live: true }));
    expect(partial).toContain("Receiving visualization");
    expect(partial).not.toContain("financial-chart-plot");
  });
});
