import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { RichChart } from "./src/components/RichChart";
import { FinancialChart } from "./src/components/FinancialChart";
import { TokenActivityDashboard, activityDayKey } from "./src/components/TokenActivity";
import type { DayBucket } from "./src/usageLocal";
import "./styles.css";
import "./src/chart-theme.css";
import "./chart-gallery.css";

const categories = ["Q1 2025", "Q2 2025", "Q3 2025", "Q4 2025"];
const examples: { label: string; source: string }[] = [
  { label: "Grouped bars", source: JSON.stringify({ version: 1, kind: "category", title: "Revenue by quarter", subtitle: "Source: company filings", categories, format: { style: "currency", currency: "USD", compact: true }, series: [{ type: "bar", name: "North America", data: [12_100_000, 13_400_000, 15_000_000, 16_200_000] }, { type: "bar", name: "Europe", data: [9_200_000, 10_100_000, 11_800_000, 12_600_000] }] }) },
  { label: "Stacked bars", source: JSON.stringify({ version: 1, kind: "category", title: "Channel mix", categories, stacked: true, format: { style: "percent" }, series: [{ type: "bar", name: "Organic", data: [.35, .42, .38, .44] }, { type: "bar", name: "Paid", data: [.21, .23, .19, .18] }, { type: "bar", name: "Referral", data: [.12, .11, .15, .14] }] }) },
  { label: "Horizontal bars", source: JSON.stringify({ version: 1, kind: "category", title: "Support response by team", categories: ["Customer Operations", "Infrastructure", "Documentation", "Partner Services"], orientation: "horizontal", format: { style: "unit", unit: "ms" }, series: [{ type: "bar", name: "Median", data: [152, 91, 225, 180] }] }) },
  { label: "Signed bars", source: JSON.stringify({ version: 1, kind: "category", title: "Net change", categories, series: [{ type: "bar", name: "Change", data: [-12, 18, -6, 22] }, { type: "bar", name: "Prior", data: [4, -7, 10, -9] }] }) },
  { label: "Line and area with right axis", source: JSON.stringify({ version: 1, kind: "category", title: "Volume and conversion", categories: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug"], series: [{ type: "area", name: "Sessions", data: [1200, 1340, 1180, 1580, 1620, 1800, 1710, 1920] }, { type: "line", name: "Conversion", axis: "right", format: { style: "percent", decimals: 1 }, data: [.21, .22, .19, .25, .27, .26, .29, .31] }] }) },
  { label: "XY line", source: JSON.stringify({ version: 1, kind: "xy", title: "Latency against load", xLabel: "Concurrent requests", yLabel: "Latency", format: { style: "unit", unit: "ms" }, series: [{ type: "line", name: "p50", data: [{ x: 1, y: 14 }, { x: 10, y: 18 }, { x: 25, y: 27 }, { x: 50, y: 43 }, { x: 100, y: 95 }] }, { type: "line", name: "p95", data: [{ x: 1, y: 31 }, { x: 10, y: 42 }, { x: 25, y: 56 }, { x: 50, y: 82 }, { x: 100, y: 170 }] }] }) },
  { label: "XY scatter", source: JSON.stringify({ version: 1, kind: "xy", title: "Sample variation", xLabel: "Input", yLabel: "Output", series: [{ type: "scatter", name: "Run A", data: [{ x: 1, y: 0.123456789 }, { x: 2, y: 3.1 }, { x: 3, y: 2.7 }, { x: 4, y: 4.2 }] }, { type: "scatter", name: "Run B", data: [{ x: 1.2, y: 1.8 }, { x: 2.4, y: 2.6 }, { x: 3.4, y: 3.8 }] }] }) },
  { label: "Pie", source: JSON.stringify({ version: 1, kind: "pie", title: "Traffic sources", slices: [{ label: "Direct", value: 42 }, { label: "Search", value: 28 }, { label: "Social", value: 15 }, { label: "Referral", value: 10 }, { label: "Other", value: 5 }] }) },
  { label: "Donut", source: JSON.stringify({ version: 1, kind: "pie", title: "Spend allocation", donut: true, slices: Array.from({ length: 11 }, (_, i) => ({ label: `Team ${i + 1}`, value: 24 - i })) }) },
  { label: "300 categories", source: JSON.stringify({ version: 1, kind: "category", title: "Daily jobs across 300 days", categories: Array.from({ length: 300 }, (_, i) => `Day ${i + 1}`), series: [{ type: "bar", name: "Jobs", data: Array.from({ length: 300 }, (_, i) => Math.round(120 + Math.sin(i / 13) * 45 + Math.cos(i / 5) * 20)) }] }) },
  { label: "Long labels", source: JSON.stringify({ version: 1, kind: "category", title: "Survey results by a long response category", categories: ["Very satisfied with the overall experience", "Somewhat satisfied with the overall experience", "Neither satisfied nor dissatisfied", "Somewhat dissatisfied with the experience"], series: [{ type: "bar", name: "Responses", data: [182, 114, 76, 38] }] }) },
  { label: "Legacy", source: JSON.stringify({ type: "line", title: "Original chart block", labels: ["Mon", "Tue", "Wed", "Thu", "Fri"], series: [{ name: "Visits", data: [14, 18, 22, 17, 27] }] }) },
  { label: "Invalid", source: '{"version":1,"kind":"category","title":"Invalid","url":"https://example.invalid"}' },
];
const dailyTime = (index: number): string => new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10);
function financeExample(count: number): string {
  const candles = Array.from({ length: count }, (_, i) => {
    const close = 90 + i * .07 + Math.sin(i / 9) * 4 + Math.cos(i / 23) * 2;
    const open = close + Math.sin(i * 1.7) * 1.3;
    return { time: dailyTime(i), open, high: Math.max(open, close) + 1.1, low: Math.min(open, close) - 1.2, close };
  });
  const average = (window: number) => candles.slice(window - 1).map((candle, index) => ({ time: candle.time, value: candles.slice(index, index + window).reduce((sum, item) => sum + item.close, 0) / window }));
  return JSON.stringify({ version: 1, kind: "timeseries", title: `Stonks, ${count} daily bars`, subtitle: `Source: illustrative data. As of ${dailyTime(count - 1)}.`, currency: "USD", series: [
    { type: "candlestick", name: "Stonks", scale: "price", precision: 2, data: candles },
    ...(count >= 200 ? [{ type: "line", name: "SMA 50", scale: "price", precision: 2, data: average(50) }, { type: "line", name: "SMA 200", scale: "price", precision: 2, data: average(200) }] : []),
    { type: "histogram", name: "Volume", scale: "volume", data: candles.map((candle, i) => ({ time: candle.time, value: Math.round(1_000_000 + 180_000 * Math.sin(i / 7) + i * 800) })) },
  ] });
}
const financeExamples = [{ label: "Finance, 60 bars", source: financeExample(60) }, { label: "Finance, 500 bars with SMA 50 and 200", source: financeExample(500) }];
const today = new Date();
const previewDays: DayBucket[] = Array.from({ length: 365 }, (_, i) => {
  const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 364 + i);
  const totalTokens = i % 8 === 0 ? 0 : Math.round((4200 + Math.sin(i / 15) * 2800 + Math.cos(i / 4) * 800) * (i > 320 ? 2.1 : 1));
  const dim = { totalTokens, costUsd: totalTokens / 100000, costKnown: true };
  return { date: activityDayKey(date), turns: totalTokens ? 2 : 0, inputTokens: totalTokens * .74, outputTokens: totalTokens * .26, totalTokens, costUsd: dim.costUsd, costKnown: true, byProvider: { openai: dim }, byModel: { "gpt-6": dim }, byPair: { "openai:gpt-6": dim } };
});
function Gallery() {
  const [theme, setTheme] = useState("light"), [width, setWidth] = useState(560);
  document.documentElement.className = theme === "dark" ? "theme-dark" : "";
  return <main className="chart-gallery"><header className="chart-gallery-head"><h1>Chart gallery</h1><div role="group" aria-label="Theme">{["light", "dark"].map(t => <button key={t} aria-pressed={theme === t} onClick={() => setTheme(t)}>{t}</button>)}</div><div role="group" aria-label="Chart width">{[360, 560, 760].map(w => <button key={w} aria-pressed={width === w} onClick={() => setWidth(w)}>{w} px</button>)}</div></header><div className="chart-gallery-list" style={{ width }}>{examples.map(example => <section key={example.label}><h2>{example.label}</h2><RichChart source={example.source} /></section>)}{financeExamples.map(example => <section key={example.label}><h2>{example.label}</h2><FinancialChart source={example.source} /></section>)}<section><h2>Token Activity</h2><TokenActivityDashboard previewDays={previewDays} /></section></div></main>;
}
createRoot(document.getElementById("root")!).render(<Gallery />);
