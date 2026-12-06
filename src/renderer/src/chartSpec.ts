import { z } from "zod";

// Keep the timeseries rules identical to Core runtime/src/mcp-client/display-attachments.ts.
// Attachment routing in displaySpec.ts uses this validator without a second rule set.

const daily = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD").refine(value => {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}, "use a real calendar date");
const time = z.union([daily, z.number().int().finite().refine(value => Number.isSafeInteger(value) && Number.isFinite(new Date(value * 1000).valueOf()), "use a representable UNIX timestamp in seconds")]);
const number = z.number().finite();
const valuePoint = z.object({ time, value: number }).strict();
const ohlcPoint = z.object({ time, open: number, high: number, low: number, close: number }).strict().superRefine((point, ctx) => {
  if (point.high < Math.max(point.open, point.close, point.low)) ctx.addIssue({ code: "custom", path: ["high"], message: "high must be at least open, close and low" });
  if (point.low > Math.min(point.open, point.close, point.high)) ctx.addIssue({ code: "custom", path: ["low"], message: "low must be at most open, close and high" });
});
const common = { name: z.string().trim().min(1), scale: z.enum(["price", "volume", "percent"]).default("price"), precision: z.number().int().min(0).max(8).optional() };
const valueSeries = z.object({ ...common, type: z.enum(["line", "area", "histogram"]), data: z.array(valuePoint).min(1).max(5000) }).strict();
const ohlcSeries = z.object({ ...common, type: z.enum(["candlestick", "bar"]), data: z.array(ohlcPoint).min(1).max(5000) }).strict();
const schema = z.object({
  version: z.literal(1), kind: z.literal("timeseries"), title: z.string().trim().min(1),
  subtitle: z.string().optional(), currency: z.string().regex(/^[A-Z]{3}$/, "use a three-letter ISO 4217 currency code").refine(value => ISO_CURRENCIES.has(value), "use an ISO 4217 currency code").optional(),
  series: z.array(z.union([valueSeries, ohlcSeries])).min(1).max(8),
  markers: z.array(z.object({ time, text: z.string().trim().min(1) }).strict()).max(50).optional(),
}).strict().superRefine((chart, ctx) => {
  const all = new Set<string>();
  let timeKind: "daily" | "intraday" | undefined;
  chart.series.forEach((series, index) => {
    if ((series.type === "bar" || series.type === "candlestick") && series.scale !== "price") ctx.addIssue({ code: "custom", path: ["series", index, "scale"], message: "OHLC series use the price scale" });
    let previous: string | number | undefined;
    series.data.forEach((point, pointIndex) => {
      const kind = typeof point.time === "string" ? "daily" : "intraday";
      if (timeKind !== undefined && kind !== timeKind) ctx.addIssue({ code: "custom", path: ["series", index, "data", pointIndex, "time"], message: "all series must use the same time format" });
      timeKind ??= kind;
      if (previous !== undefined && point.time <= previous) ctx.addIssue({ code: "custom", path: ["series", index, "data", pointIndex, "time"], message: "times must be ascending and unique" });
      previous = point.time;
      all.add(String(point.time));
    });
  });
  chart.markers?.forEach((marker, index) => {
    if (!all.has(String(marker.time))) ctx.addIssue({ code: "custom", path: ["markers", index, "time"], message: "marker time must match a data point" });
  });
});

export type ChartSpec = z.output<typeof schema>;
export type ChartSeries = ChartSpec["series"][number];
export type ChartPoint = ChartSeries["data"][number];
export type ChartTime = ChartPoint["time"];
export type ChartParseResult = { ok: true; chart: ChartSpec } | { ok: false; error: string };

const ISO_CURRENCIES = new Set([...Intl.supportedValuesOf("currency"), "XAU", "XAG", "XPT", "XPD", "XDR", "XTS", "XXX"]);

export function chartPrecision(series: ChartSeries): number {
  if (series.precision !== undefined) return series.precision;
  if (series.scale === "price") return 2;
  const decimals = series.data.reduce((max, point) => {
    const values = "value" in point ? [point.value] : [point.open, point.high, point.low, point.close];
    return Math.max(max, ...values.map(value => {
      const str = String(value);
      const fraction = str.includes(".") ? str.split(".")[1]!.split("e")[0]!.length : 0;
      const exponent = Number(str.split("e-")[1] ?? 0);
      return fraction + exponent;
    }));
  }, series.scale === "volume" ? 0 : 2);
  return Math.min(8, decimals);
}

export function chartNumberLabel(value: number, series: ChartSeries, locale: string): string {
  const precision = chartPrecision(series);
  const formatted = new Intl.NumberFormat(locale, { minimumFractionDigits: precision, maximumFractionDigits: precision }).format(value);
  return series.scale === "percent" ? `${formatted}%` : formatted;
}

export function parseChartSpec(source: string): ChartParseResult {
  let json: unknown;
  try { json = JSON.parse(source); }
  catch (error) { return { ok: false, error: `Invalid JSON: ${error instanceof Error ? error.message : "could not parse"}` }; }
  const result = schema.safeParse(json);
  if (!result.success) {
    return { ok: false, error: result.error.issues.slice(0, 3).map(issue => `${issue.path.join(".") || "chart"}: ${issue.message}`).join("; ") };
  }
  return { ok: true, chart: result.data };
}

export function chartTimeLabel(value: ChartTime, locale: string): string {
  const date = typeof value === "string" ? new Date(`${value}T00:00:00Z`) : new Date(value * 1000);
  return new Intl.DateTimeFormat(locale, typeof value === "string"
    ? { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }
    : { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
}

export function chartValueLabel(value: number, series: ChartSeries, currency: string | undefined, locale: string): string {
  const formatted = chartNumberLabel(value, series, locale);
  return series.scale === "price" && currency ? `${formatted} ${currency}` : formatted;
}

export function chartRowsCsv(chart: ChartSpec): string {
  const quote = (value: string | number): string => `"${String(value).replaceAll('"', '""')}"`;
  return ["series,time,open,high,low,close,value", ...chart.series.flatMap(series => series.data.map(point => {
    const values = "value" in point ? ["", "", "", "", point.value] : [point.open, point.high, point.low, point.close, ""];
    return [series.name, point.time, ...values].map(quote).join(",");
  }))].join("\r\n");
}
