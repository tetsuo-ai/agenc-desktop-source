import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chartNumberLabel, chartPrecision, parseChartSpec } from "../src/renderer/src/chartSpec.js";
import { availableChartRanges, chartLegend, chartMode, chartTickLabel, defaultChartRange } from "../src/renderer/src/chartPresentation.js";
import { FinancialChart } from "../src/renderer/src/components/FinancialChart.js";

const days = (count: number) => Array.from({ length: count }, (_, i) => {
  const time = new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10);
  return { time, open: 100 + i / 10, high: 102 + i / 10, low: 99 + i / 10, close: 101 + i / 10 };
});
const make = (count: number) => {
  const data = days(count);
  const parsed = parseChartSpec(JSON.stringify({ version: 1, kind: "timeseries", title: "ACME, daily", currency: "USD", series: [
    { type: "candlestick", name: "ACME", data },
    { type: "line", name: "SMA 50", data: data.map(point => ({ time: point.time, value: point.close + .0002 })) },
    { type: "histogram", name: "Volume", scale: "volume", data: data.map(point => ({ time: point.time, value: 213648432 })) },
  ] }));
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.chart;
};

describe("finance chart presentation", () => {
  it("uses two decimal prices across the shared scale unless explicitly overridden", () => {
    const chart = make(60);
    expect(chartPrecision(chart.series[0]!)).toBe(2);
    expect(chartPrecision(chart.series[1]!)).toBe(2);
    expect(chartNumberLabel(103.8902, chart.series[1]!, "en-US")).toBe("103.89");
  });
  it("builds a compact cursor legend with OHLC, change, lines and volume", () => {
    const chart = make(60);
    const legend = chartLegend(chart, chart.series[0]!.data[1]!.time, "en-US");
    expect(legend).toMatchObject({ symbol: "ACME", interval: "daily", open: "100.10", high: "102.10", low: "99.10", close: "101.10", change: "+0.10", percent: "+0.10%", volume: "213.65M" });
    expect(legend.lines).toEqual([{ name: "SMA 50", value: "101.10", colorIndex: 1 }]);
  });
  it("offers only covered ranges, fits short data, and uses a line for dense ranges", () => {
    expect(availableChartRanges(make(60))).toEqual(["1M", "All"]);
    expect(defaultChartRange(make(60), 320)).toBe("All");
    expect(availableChartRanges(make(504))).toEqual(["1M", "3M", "6M", "YTD", "1Y", "All"]);
    expect(defaultChartRange(make(504), 720)).toBe("6M");
    expect(chartMode(251)).toBe("line");
    expect(chartMode(120)).toBe("candles");
  });
  it("formats time axis by level with short unclipped labels", () => {
    expect(chartTickLabel("2026-01-02", "year", "en-US")).toBe("2026");
    expect(chartTickLabel("2026-08-03", "month", "en-US")).toBe("Aug");
    expect(chartTickLabel("2026-08-28", "day", "en-US")).toBe("28");
  });
  it("keeps as-of dates together and exposes the required notice from the Help menu", () => {
    const chart = make(60);
    const html = renderToStaticMarkup(createElement(FinancialChart, { source: JSON.stringify({ ...chart, subtitle: "Last close 2024-02-29." }) }));
    expect(html).toContain('<span class="financial-chart-date">2024-02-29</span>');
    const dialogs = readFileSync(new URL("../src/renderer/src/components/InfoDialogs.tsx", import.meta.url), "utf8");
    const settings = readFileSync(new URL("../src/renderer/src/components/SettingsView.tsx", import.meta.url), "utf8");
    const notice = readFileSync(new URL("../src/renderer/src/notices/lightweight-charts-NOTICE.txt", import.meta.url), "utf8");
    expect(dialogs).toContain("Open Source Notices");
    expect(dialogs).toContain('href="https://www.tradingview.com/"');
    expect(dialogs).toContain("TradingView Lightweight Charts™");
    expect(settings).not.toContain("Open source notices");
    expect(notice).toContain("TradingView Lightweight Charts™");
  });
});
