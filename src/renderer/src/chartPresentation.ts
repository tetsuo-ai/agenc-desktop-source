import { chartNumberLabel, type ChartSpec, type ChartTime } from "./chartSpec.js";

export type ChartRange = "1M" | "3M" | "6M" | "YTD" | "1Y" | "All";
const ranges: ReadonlyArray<ChartRange> = ["1M", "3M", "6M", "YTD", "1Y", "All"];
const rangeDays: Partial<Record<ChartRange, number>> = { "1M": 30, "3M": 90, "6M": 183, "1Y": 365 };
const dateOf = (time: ChartTime): Date => new Date(typeof time === "string" ? `${time}T00:00:00Z` : time * 1000);
const primary = (chart: ChartSpec) => chart.series.find(series => series.scale === "price") ?? chart.series[0]!;

export function availableChartRanges(chart: ChartSpec): ChartRange[] {
  const data = primary(chart).data;
  const first = dateOf(data[0]!.time);
  const last = dateOf(data.at(-1)!.time);
  const span = (last.valueOf() - first.valueOf()) / 86_400_000;
  const yearStart = Date.UTC(last.getUTCFullYear(), 0, 1);
  return ranges.filter(range => range === "All" || (range === "YTD" ? first.valueOf() < yearStart && last.valueOf() > yearStart : span >= rangeDays[range]!));
}

export function defaultChartRange(chart: ChartSpec, width: number): ChartRange {
  const count = primary(chart).data.length;
  if (count <= Math.min(120, Math.floor(width / 4.5))) return "All";
  const available = availableChartRanges(chart);
  return available.includes("6M") ? "6M" : available.includes("3M") ? "3M" : available.includes("1M") ? "1M" : "All";
}

export function chartRangeIndices(chart: ChartSpec, range: ChartRange): { from: number; to: number } {
  const data = primary(chart).data;
  const to = data.length - 1;
  if (range === "All") return { from: 0, to };
  const end = dateOf(data[to]!.time);
  const cutoff = range === "YTD" ? Date.UTC(end.getUTCFullYear(), 0, 1) : end.valueOf() - rangeDays[range]! * 86_400_000;
  const from = data.findIndex(point => dateOf(point.time).valueOf() >= cutoff);
  return { from: Math.max(0, from), to };
}

export function chartMode(visibleBars: number): "candles" | "line" {
  return visibleBars > 250 ? "line" : "candles";
}

export function chartTickLabel(time: ChartTime, level: "year" | "month" | "day" | "time", locale: string): string {
  const date = dateOf(time);
  if (level === "year") return new Intl.DateTimeFormat(locale, { year: "numeric", timeZone: "UTC" }).format(date);
  if (level === "month") return new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" }).format(date);
  if (level === "day") return new Intl.DateTimeFormat(locale, { day: "numeric", timeZone: "UTC" }).format(date);
  return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(date);
}

export function compactVolume(value: number, locale: string): string {
  const amount = Math.abs(value);
  const unit = amount >= 1e9 ? "B" : amount >= 1e6 ? "M" : amount >= 1e3 ? "K" : "";
  const divisor = unit === "B" ? 1e9 : unit === "M" ? 1e6 : unit === "K" ? 1e3 : 1;
  return new Intl.NumberFormat(locale, { maximumFractionDigits: unit ? 2 : 0 }).format(value / divisor) + unit;
}

export interface ChartLegend {
  symbol: string; interval: string; time: ChartTime; open?: string; high?: string; low?: string; close: string;
  change?: string; percent?: string; direction: "up" | "down" | "flat";
  lines: Array<{ name: string; value: string; colorIndex: number }>;
  volume?: string;
}

export type LegendDrop = "volume" | "change" | `line-value:${number}` | `line-swatch:${number}`;

export function legendDropsToFit(
  lineCount: number,
  hasVolume: boolean,
  fits: () => { first: boolean; second: boolean },
  drop: (item: LegendDrop) => void,
): LegendDrop[] {
  const dropped: LegendDrop[] = [];
  const remove = (item: LegendDrop): void => { drop(item); dropped.push(item); };
  if (hasVolume && !fits().second) remove("volume");
  for (let index = lineCount - 1; index >= 0 && !fits().second; index--) remove(`line-value:${index}`);
  if (!fits().first) remove("change");
  for (let index = lineCount - 1; index >= 0 && !fits().second; index--) remove(`line-swatch:${index}`);
  return dropped;
}

export function shouldShowAsOf(subtitle: string | undefined, date: string): boolean {
  return !subtitle?.includes(date);
}
export function chartLegend(chart: ChartSpec, time: ChartTime | undefined, locale: string): ChartLegend {
  const main = primary(chart);
  const data = main.data;
  const index = Math.max(0, time === undefined ? data.length - 1 : data.findIndex(point => point.time === time));
  const point = data[index]!;
  const close = "close" in point ? point.close : point.value;
  const previous = data[index - 1];
  const previousClose = previous ? "close" in previous ? previous.close : previous.value : undefined;
  const change = previousClose === undefined ? undefined : close - previousClose;
  const signed = (value: number, suffix = "") => `${value > 0 ? "+" : ""}${chartNumberLabel(value, main, locale)}${suffix}`;
  const volume = chart.series.find(series => series.scale === "volume")?.data.find(value => value.time === point.time);
  return {
    symbol: main.name, interval: chart.title.includes(",") ? chart.title.split(",").at(-1)!.trim() : "", time: point.time,
    ...("close" in point ? { open: chartNumberLabel(point.open, main, locale), high: chartNumberLabel(point.high, main, locale), low: chartNumberLabel(point.low, main, locale) } : {}),
    close: chartNumberLabel(close, main, locale), change: change === undefined ? undefined : signed(change),
    percent: change === undefined || !previousClose ? undefined : signed(change / previousClose * 100, "%"),
    direction: change === undefined || change === 0 ? "flat" : change > 0 ? "up" : "down",
    lines: chart.series.flatMap((series, colorIndex) => {
      if (series === main || series.scale === "volume") return [];
      const value = series.data.find(item => item.time === point.time);
      return value ? [{ name: series.name, value: chartNumberLabel("value" in value ? value.value : value.close, series, locale), colorIndex }] : [];
    }),
    volume: volume && "value" in volume ? compactVolume(volume.value, locale) : undefined,
  };
}
