/** Validated chart data and CSS-pixel geometry. No source field becomes code, markup, a URL or CSS.
 * Core display chart v1 rules live in runtime/src/mcp-client/display-attachments.ts;
 * Desktop mirrors them below, while displaySpec.ts routes them to this view. */
import { z } from "zod";
export const RICH_CHART_MAX_SOURCE = 65_536;
export const RICH_CHART_MAX_POINTS = 5_000;
export const RICH_CHART_MAX_SERIES = 12;
const MAX_VALUE = 1e15;
const multipliers = [1, 2, 2.5, 5, 10];
export type ChartFormat = Readonly<{ style: "number" | "percent" | "currency" | "unit"; currency?: string; unit?: string; decimals?: number; compact?: boolean }>;
export type ChartPoint = Readonly<{ x: number; y: number; label: string }>;
export type ChartSeries = Readonly<{ name: string; type: "bar" | "line" | "area" | "scatter"; axis: "left" | "right"; format?: ChartFormat; data: readonly number[] | readonly ChartPoint[] }>;
export type RichChartSpec = Readonly<{ kind: "category" | "xy" | "pie"; title: string; subtitle?: string; xLabel: string; yLabel: string; categories: readonly string[]; series: readonly ChartSeries[]; slices: readonly { label: string; value: number }[]; stacked: boolean; orientation?: "vertical" | "horizontal"; donut: boolean; format: ChartFormat; xFormat?: ChartFormat; legacy?: boolean }>;
// These simple chart v1 schemas exactly mirror Core's display-attachments.ts,
// including its caps for the SVG renderer below: 500 categories and 5,000 xy
// points per chart.
const CORE_CHART_MAX_CATEGORIES = 500;
// The richer model-authored chart grammar below remains a separate format.
const coreNumber = z.number().finite();
const coreCategory = z.object({ version: z.literal(1), kind: z.literal("category"), title: z.string().trim().min(1), categories: z.array(z.string().min(1)).min(1).max(CORE_CHART_MAX_CATEGORIES), series: z.array(z.object({ name: z.string().min(1), values: z.array(coreNumber).min(1).max(CORE_CHART_MAX_CATEGORIES) }).strict()).min(1).max(8) }).strict().superRefine((chart, ctx) => {
  chart.series.forEach((series, index) => { if (series.values.length !== chart.categories.length) ctx.addIssue({ code: "custom", path: ["series", index, "values"], message: "values must match categories" }); });
});
const coreXy = z.object({ version: z.literal(1), kind: z.literal("xy"), title: z.string().trim().min(1), series: z.array(z.object({ name: z.string().min(1), data: z.array(z.object({ x: coreNumber, y: coreNumber }).strict()).min(1).max(RICH_CHART_MAX_POINTS) }).strict()).min(1).max(8) }).strict().superRefine((chart, ctx) => {
  if (chart.series.reduce((sum, series) => sum + series.data.length, 0) > RICH_CHART_MAX_POINTS) ctx.addIssue({ code: "custom", path: ["series"], message: `at most ${RICH_CHART_MAX_POINTS} points in all series` });
});
const corePie = z.object({ version: z.literal(1), kind: z.literal("pie"), title: z.string().trim().min(1), slices: z.array(z.object({ label: z.string().min(1), value: coreNumber.nonnegative() }).strict()).min(1).max(100) }).strict();
export function parseCoreDisplayRichChart(value: unknown): RichChartSpec | null {
  const base = (kind: RichChartSpec["kind"], title: string): RichChartSpec => ({ kind, title, xLabel: "", yLabel: "", categories: [], series: [], slices: [], stacked: false, donut: false, format: { style: "number" } });
  const category = coreCategory.safeParse(value);
  if (category.success) return { ...base("category", category.data.title), categories: category.data.categories, series: category.data.series.map(s => ({ name: s.name, type: "bar" as const, axis: "left" as const, data: s.values })) };
  const xy = coreXy.safeParse(value);
  if (xy.success) return { ...base("xy", xy.data.title), series: xy.data.series.map(s => ({ name: s.name, type: "scatter" as const, axis: "left" as const, data: s.data.map(p => ({ ...p, label: String(p.x) })) })) };
  const pie = corePie.safeParse(value);
  if (pie.success) return { ...base("pie", pie.data.title), slices: pie.data.slices };
  return null;
}
export type RichChartParseResult = { ok: true; chart: RichChartSpec } | { ok: false; error: string };
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const keys = (v: Record<string, unknown>, allowed: readonly string[]) => Object.keys(v).every(k => allowed.includes(k));
const short = (v: unknown, max = 80): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= MAX_VALUE;
const fail = (error: string): RichChartParseResult => ({ ok: false, error });
const defaultFormat: ChartFormat = { style: "number" };
function parseFormat(v: unknown): ChartFormat | null {
  if (!isObject(v) || !keys(v, ["style", "currency", "unit", "decimals", "compact"])) return null;
  if (!["number", "percent", "currency", "unit"].includes(String(v.style))) return null;
  if (v.compact !== undefined && typeof v.compact !== "boolean") return null;
  if (v.decimals !== undefined && (!Number.isInteger(v.decimals) || (v.decimals as number) < 0 || (v.decimals as number) > 8)) return null;
  if (v.style === "currency" ? (typeof v.currency !== "string" || !/^[A-Z]{3}$/.test(v.currency)) : v.currency !== undefined) return null;
  if (v.style === "unit" ? (typeof v.unit !== "string" || !/^[\p{L}%°µ/]{1,8}$/u.test(v.unit)) : v.unit !== undefined) return null;
  if (v.style === "currency") { try { new Intl.NumberFormat(undefined, { style: "currency", currency: v.currency as string }); } catch { return null; } }
  if (v.style === "currency" && typeof Intl.supportedValuesOf === "function" && !Intl.supportedValuesOf("currency").includes(v.currency as string)) return null;
  return v as ChartFormat;
}
function base(title: string, kind: RichChartSpec["kind"]): RichChartSpec {
  return { kind, title, xLabel: "", yLabel: "", categories: [], series: [], slices: [], stacked: false, donut: false, format: defaultFormat };
}
function parseLegacy(v: Record<string, unknown>): RichChartParseResult {
  if (!keys(v, ["type", "title", "xLabel", "yLabel", "labels", "series"])) return fail("Unsupported chart field.");
  if (!["line", "bar", "scatter"].includes(String(v.type))) return fail("Chart type must be line, bar or scatter.");
  for (const k of ["title", "xLabel", "yLabel"]) if (v[k] !== undefined && !short(v[k])) return fail(`${k} must contain 1 to 80 characters.`);
  if (!Array.isArray(v.series) || v.series.length < 1 || v.series.length > 8) return fail("A chart needs 1 to 8 named series.");
  if (v.series.some(s => !isObject(s) || !keys(s, ["name", "data"]))) return fail("Legacy series support only name and data.");
  const first = v.series[0];
  const numeric = isObject(first) && Array.isArray(first.data) && isObject(first.data[0]);
  if (v.type === "scatter" && !numeric || v.type === "bar" && numeric) return fail("Legacy chart data does not match its type.");
  const length = isObject(first) && Array.isArray(first.data) ? first.data.length : 0;
  const labels = v.labels === undefined ? Array.from({ length }, (_, i) => String(i + 1)) : v.labels;
  if ((!numeric && (!Array.isArray(labels) || labels.length !== length || !labels.every(x => short(x)))) || (numeric && v.labels !== undefined)) return fail("Labels must match category data.");
  const mapped = { version: 1, kind: numeric ? "xy" : "category", title: v.title ?? `${String(v.type)[0]!.toUpperCase()}${String(v.type).slice(1)} chart`, xLabel: v.xLabel, yLabel: v.yLabel, ...(numeric ? {} : { categories: labels }), series: v.series.map((s: unknown) => isObject(s) ? { ...s, type: v.type } : s) };
  const parsed = parseV1(mapped);
  return parsed.ok ? { ok: true, chart: { ...parsed.chart, legacy: true } } : parsed;
}
function parseV1(v: Record<string, unknown>): RichChartParseResult {
  if (v.version !== 1) return fail("Chart version must be 1.");
  if (v.kind !== "category" && v.kind !== "xy" && v.kind !== "pie") return fail("Unsupported chart kind.");
  const kind = v.kind;
  const common = ["version", "kind", "title", "subtitle", "format"];
  const allowed = kind === "category" ? [...common, "categories", "series", "stacked", "orientation", "xLabel", "yLabel"] : kind === "xy" ? [...common, "series", "xLabel", "yLabel", "xFormat"] : [...common, "slices", "donut"];
  if (!keys(v, allowed)) return fail("Unsupported chart field.");
  if (!short(v.title, 120) || v.subtitle !== undefined && !short(v.subtitle, 200)) return fail("A chart needs a short title and optional subtitle.");
  if (v.xLabel !== undefined && !short(v.xLabel) || v.yLabel !== undefined && !short(v.yLabel)) return fail("Axis titles must be short text.");
  const format = v.format === undefined ? defaultFormat : parseFormat(v.format);
  const xFormat = v.xFormat === undefined ? undefined : parseFormat(v.xFormat);
  if (!format || v.xFormat !== undefined && !xFormat) return fail("Invalid number format.");
  const seed = { ...base(v.title.trim(), kind), subtitle: typeof v.subtitle === "string" ? v.subtitle.trim() : undefined, xLabel: typeof v.xLabel === "string" ? v.xLabel.trim() : "", yLabel: typeof v.yLabel === "string" ? v.yLabel.trim() : "", format, xFormat: xFormat ?? undefined };
  if (kind === "pie") {
    if (v.donut !== undefined && typeof v.donut !== "boolean") return fail("Donut must be a boolean.");
    if (!Array.isArray(v.slices) || v.slices.length < 1 || v.slices.length > RICH_CHART_MAX_POINTS) return fail("Pie needs 1 to 5000 slices.");
    const slices: { label: string; value: number }[] = [];
    for (const slice of v.slices) {
      if (!isObject(slice) || !keys(slice, ["label", "value"]) || !short(slice.label) || !finite(slice.value) || slice.value < 0) return fail("Pie slices need a short label and nonnegative value.");
      slices.push({ label: slice.label.trim(), value: slice.value });
    }
    return { ok: true, chart: { ...seed, slices, donut: v.donut === true } };
  }
  if (!Array.isArray(v.series) || v.series.length < 1 || v.series.length > RICH_CHART_MAX_SERIES) return fail("A chart needs 1 to 12 named series.");
  if (kind === "category" && (!Array.isArray(v.categories) || v.categories.length < 1 || v.categories.length > 500 || !v.categories.every(x => short(x)))) return fail("Categories need 1 to 500 short labels.");
  if (v.stacked !== undefined && typeof v.stacked !== "boolean" || v.orientation !== undefined && v.orientation !== "vertical" && v.orientation !== "horizontal") return fail("Invalid chart layout option.");
  const categories = kind === "category" ? (v.categories as string[]).map(x => x.trim()) : [];
  const series: ChartSeries[] = [];
  const names = new Set<string>(); let total = 0; let right = false;
  for (const raw of v.series) {
    if (!isObject(raw) || !keys(raw, ["type", "name", "axis", "format", "data"]) || !short(raw.name)) return fail("Series need a name, type and data without extra fields.");
    const type = raw.type;
    if (kind === "category" ? !["bar", "line", "area"].includes(String(type)) : !["line", "area", "scatter"].includes(String(type))) return fail("Unsupported series type for this chart kind.");
    if (raw.axis !== undefined && raw.axis !== "left" && raw.axis !== "right") return fail("Axis must be left or right.");
    if (raw.axis === "right") right = true;
    const seriesFormat = raw.format === undefined ? undefined : parseFormat(raw.format);
    if (raw.format !== undefined && !seriesFormat) return fail("Invalid series format.");
    const name = raw.name.trim(); if (names.has(name)) return fail("Series names must be unique."); names.add(name);
    if (!Array.isArray(raw.data)) return fail("Each series needs a data array.");
    total += raw.data.length; if (total > RICH_CHART_MAX_POINTS) return fail("A chart may contain at most 5000 points.");
    let data: number[] | ChartPoint[];
    if (kind === "category") {
      if (raw.data.length !== 0 && raw.data.length !== categories.length || !raw.data.every(finite)) return fail("Series values must match categories and be finite.");
      data = raw.data as number[];
    } else {
      const points: ChartPoint[] = [];
      for (const p of raw.data) {
        if (!isObject(p) || !keys(p, ["x", "y", "label"]) || !finite(p.x) || !finite(p.y) || p.label !== undefined && !short(p.label)) return fail("XY points need finite x and y values.");
        points.push({ x: p.x, y: p.y, label: typeof p.label === "string" ? p.label.trim() : formatChartNumber(p.x, xFormat ?? defaultFormat, true) });
      }
      data = points.sort((a, b) => a.x - b.x);
    }
    series.push({ name, type: type as ChartSeries["type"], axis: raw.axis === "right" ? "right" : "left", format: seriesFormat ?? undefined, data });
  }
  if (kind === "category" && (v.stacked === true && !series.some(s => s.type === "bar" || s.type === "area") || v.orientation !== undefined && series.some(s => s.type !== "bar") || v.stacked === true && series.some(s => s.axis === "right"))) return fail("Stacking or orientation is incompatible with these series.");
  if (series.every(s => s.axis === "right")) return fail("A chart needs a primary axis series.");
  for (const axis of ["left", "right"] as const) {
    const signatures = new Set(series.filter(s => s.axis === axis).map(s => { const f = s.format ?? format; return `${f.style}:${f.currency ?? ""}:${f.unit ?? ""}`; }));
    if (signatures.size > 1) return fail("Series on one axis must use compatible formats.");
  }
  if (kind === "category" && right && v.orientation === "horizontal") return fail("A horizontal chart cannot use a right axis.");
  return { ok: true, chart: { ...seed, categories, series, stacked: v.stacked === true, orientation: v.orientation as RichChartSpec["orientation"] } };
}
export function parseRichChart(source: string): RichChartParseResult {
  if (new TextEncoder().encode(source).length > RICH_CHART_MAX_SOURCE) return fail("Chart source exceeds the 64 KB limit.");
  if (!source.trim()) return fail("Add chart JSON.");
  let value: unknown; try { value = JSON.parse(source); } catch { return fail("Chart source must be valid JSON."); }
  if (!isObject(value)) return fail("A chart must be a JSON object.");
  return "version" in value || "kind" in value ? parseV1(value) : parseLegacy(value);
}
const formatterCache = new Map<string, Intl.NumberFormat>();
function formatter(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${locale}:${JSON.stringify(options)}`;
  let f = formatterCache.get(key); if (!f) { f = new Intl.NumberFormat(locale, options); formatterCache.set(key, f); }
  return f;
}
const HUGE_CHART_VALUE = 1e15;
/** Significant digits of the shortest decimal that reads back as `value`. */
function roundTripDigits(value: number): number {
  const mantissa = Math.abs(value).toExponential().split("e")[0]!;
  return Math.min(21, Math.max(1, mantissa.replace(".", "").length));
}
export function formatChartNumber(value: number, format: ChartFormat = defaultFormat, full = false, locale = typeof navigator !== "undefined" ? navigator.language : "en-US"): string {
  const decimals = format.decimals ?? 1;
  const displayedMagnitude = Math.abs(value) * (format.style === "percent" ? 100 : 1);
  const tiny = value !== 0 && (full ? displayedMagnitude : Math.abs(value)) < 1e-8;
  const options: Intl.NumberFormatOptions = full
    ? { maximumSignificantDigits: roundTripDigits(value), notation: tiny || Math.abs(value) >= 1e21 ? "scientific" : "standard" }
    : tiny
      ? { maximumSignificantDigits: 2, notation: "scientific" }
      : { maximumFractionDigits: decimals, minimumFractionDigits: format.decimals ?? 0, notation: format.compact ? "compact" : "standard" };
  // Past a quadrillion, compact labels spell every digit, so they switch to
  // short scientific notation. Full values use the shortest round-trip
  // precision, with scientific notation outside ordinary magnitudes.
  if (!full && Math.abs(value) >= HUGE_CHART_VALUE) Object.assign(options, { notation: "scientific", maximumFractionDigits: 2, minimumFractionDigits: 0 });
  if (format.style === "percent") options.style = "percent";
  if (format.style === "currency") { options.style = "currency"; options.currency = format.currency; options.currencyDisplay = "narrowSymbol"; }
  const text = formatter(locale, options).format(value);
  return format.style === "unit" ? `${text} ${format.unit}` : text;
}
function stepDecimals(step: number): number {
  for (let digits = 0; digits <= 8; digits++) {
    const scaled = step * 10 ** digits;
    if (Math.abs(scaled - Math.round(scaled)) <= Math.max(1e-8, Math.abs(scaled) * 1e-10)) return digits;
  }
  return 8;
}
export function formatChartTick(value: number, step: number, format: ChartFormat = defaultFormat, locale = typeof navigator !== "undefined" ? navigator.language : "en-US"): string {
  const magnitude = format.compact ? Math.abs(value) >= 1e12 ? 1e12 : Math.abs(value) >= 1e9 ? 1e9 : Math.abs(value) >= 1e6 ? 1e6 : Math.abs(value) >= 1e3 ? 1e3 : 1 : 1;
  const decimals = stepDecimals(step * (format.style === "percent" ? 100 : 1) / magnitude);
  const options: Intl.NumberFormatOptions = { minimumFractionDigits: 0, maximumFractionDigits: decimals, notation: format.compact ? "compact" : "standard" };
  if (Math.abs(value) >= HUGE_CHART_VALUE) Object.assign(options, { notation: "scientific", maximumFractionDigits: 3 });
  if (format.style === "percent") options.style = "percent";
  if (format.style === "currency") { options.style = "currency"; options.currency = format.currency; options.currencyDisplay = "narrowSymbol"; }
  const label = formatter(locale, options).format(value);
  return format.style === "unit" ? `${label} ${format.unit}` : label;
}
export function formatChartDate(date: Date, spanMs: number, locale = typeof navigator !== "undefined" ? navigator.language : "en-US"): string {
  const options: Intl.DateTimeFormatOptions = spanMs < 2 * 86_400_000 ? { hour: "numeric", minute: "2-digit" } : spanMs < 90 * 86_400_000 ? { month: "short", day: "numeric" } : spanMs < 2 * 365 * 86_400_000 ? { month: "short", year: "numeric" } : { year: "numeric" };
  return new Intl.DateTimeFormat(locale, options).format(date);
}
/** Exact endpoints and a scaled midpoint, for spans a nice step cannot cover in a double. */
function endpointTicks(min: number, max: number): { min: number; max: number; ticks: readonly { value: number; label: string }[] } {
  const middle = min / 2 + max / 2;
  return { min, max, ticks: [min, middle, max].map(value => ({ value, label: formatChartNumber(value, defaultFormat, true) })) };
}
export function niceChartTicks(minimum: number, maximum: number, height: number, includeZero = false): { min: number; max: number; ticks: readonly { value: number; label: string }[] } {
  let min = Math.min(minimum, includeZero ? 0 : minimum), max = Math.max(maximum, includeZero ? 0 : maximum);
  if (!Number.isFinite(min) || !Number.isFinite(max)) throw new Error("Chart axis is unavailable");
  if (min === max) { const pad = min === 0 ? 1 : Math.max(Math.abs(min) * .05, Number.MIN_VALUE); min -= pad; max += pad; }
  if (!Number.isFinite(min) || !Number.isFinite(max)) throw new Error("Chart axis is unavailable");
  // Subtracting two valid Core numbers can overflow. Keep their exact endpoints
  // and use a scaled midpoint; the layout projection uses the same scale.
  if (!Number.isFinite(max - min)) return endpointTicks(min, max);
  const target = Math.max(3, Math.min(7, Math.round(height / 52) + 1));
  const raw = Math.max((max - min) / (target - 1), Number.MIN_VALUE, Math.max(Math.abs(min), Math.abs(max)) * Number.EPSILON);
  const power = Math.max(Number.MIN_VALUE, 10 ** Math.floor(Math.log10(raw)));
  let best: { step: number; first: number; last: number; score: number } | undefined;
  for (const m of multipliers) for (const exponent of [-1, 0, 1, 2]) {
    const step = m * power * 10 ** exponent; if (!Number.isFinite(step) || step <= 0) continue;
    const first = Math.floor(min / step), last = Math.ceil(max / step), count = last - first + 1;
    if (count < 3 || count > 7) continue;
    // A rounded-out tick can pass the largest double even when the data does not.
    if (!Number.isFinite(first * step) || !Number.isFinite(last * step) || !Number.isFinite(last * step - first * step)) continue;
    const score = Math.abs(count - target) + ((last * step - first * step) - (max - min)) / Math.max(max - min, Number.MIN_VALUE) * .15;
    if (!best || score < best.score) best = { step, first, last, score };
  }
  if (!best) { const step = raw; best = { step, first: Math.floor(min / step), last: Math.ceil(max / step), score: 0 }; }
  let ticks = Array.from({ length: Math.min(7, best.last - best.first + 1) }, (_, i) => {
    const value = (best!.first + i) * best!.step;
    const clean = value === 0 ? 0 : Number(value.toPrecision(14));
    return { value: clean, label: formatChartTick(clean, best!.step, { style: "number", compact: Math.abs(clean) >= 1000 }) };
  });
  ticks = ticks.filter((tick, index, all) => index === 0 || tick.value > all[index - 1]!.value);
  if (new Set(ticks.map(t => t.label)).size !== ticks.length) {
    ticks = ticks.map(t => ({ ...t, label: formatChartNumber(t.value, defaultFormat, true) }));
  }
  if (!ticks.length || ticks.some(tick => !Number.isFinite(tick.value)) ||
    !Number.isFinite(ticks.at(-1)!.value - ticks[0]!.value)) return endpointTicks(min, max);
  return { min: Math.min(min, ticks[0]!.value), max: Math.max(max, ticks.at(-1)!.value), ticks };
}
/**
 * Per series, the mark at exactly the hovered x value, else the mark nearest
 * its pixel. Pixels never overflow, but distinct values can share a pixel.
 */
export function nearestMarksByPixel(marks: readonly LayoutMark[], seriesCount: number, pixel: number,
  hovered?: { readonly x: number; readonly xOf: (mark: LayoutMark) => number }): LayoutMark[] {
  const nearest: LayoutMark[] = [];
  for (let seriesIndex = 0; seriesIndex < seriesCount; seriesIndex++) {
    let best: LayoutMark | undefined;
    for (const mark of marks) {
      if (mark.seriesIndex !== seriesIndex) continue;
      if (hovered !== undefined && hovered.xOf(mark) === hovered.x) { best = mark; break; }
      if (best === undefined || Math.abs(mark.x - pixel) < Math.abs(best.x - pixel)) best = mark;
    }
    if (best !== undefined) nearest.push(best);
  }
  return nearest;
}
export type LayoutMark = { seriesIndex: number; pointIndex: number; x: number; y: number; baseY: number; value: number; label: string; barX: number; barY: number; barWidth: number; barHeight: number; start: number; end: number };
/** `scale * factor` in scientific notation, for totals too large for a double. */
export function scientificLabel(scale: number, factor: number): string {
  const log = Math.log10(scale) + Math.log10(factor);
  let exponent = Math.floor(log);
  let mantissa = Number((10 ** (log - exponent)).toPrecision(4));
  if (mantissa >= 10) { mantissa /= 10; exponent += 1; }
  return `${mantissa}e${exponent}`;
}
export type ChartLayout = { width: number; height: number; plot: { left: number; right: number; top: number; bottom: number }; orientation: "vertical" | "horizontal"; domain: { min: number; max: number }; marks: readonly LayoutMark[]; xTicks: readonly { position: number; label: string }[]; yTicks: readonly { position: number; label: string }[]; rightTicks: readonly { position: number; label: string }[]; categoryTicks: readonly { position: number; label: string; fullLabel: string }[]; pieSlices: readonly { label: string; value: number; valueLabel?: string; start: number; end: number; percent: number; colorIndex: number }[]; zero: number };
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
let labelCanvas: HTMLCanvasElement | undefined;
export function measureChartLabel(label: string): number {
  if (typeof document === "undefined") return label.length * 6.5;
  labelCanvas ??= document.createElement("canvas");
  const context = labelCanvas.getContext("2d");
  if (!context) return label.length * 6.5;
  context.font = `11px ${getComputedStyle(document.documentElement).getPropertyValue("--sans").trim() || "system-ui"}`;
  return context.measureText(label).width;
}
export function thinChartTicks<T extends { position: number; label: string }>(ticks: readonly T[], width: number, measure = measureChartLabel): T[] {
  const shown: T[] = [];
  for (let i = 0; i < ticks.length; i++) {
    const tick = ticks[i]!;
    const half = measure(tick.label) / 2;
    const positioned = { ...tick, position: clamp(tick.position, half + 2, Math.max(half + 2, width - half - 2)) };
    const start = positioned.position - half;
    while (i === ticks.length - 1 && shown.length && start < shown.at(-1)!.position + measure(shown.at(-1)!.label) / 2 + 6) shown.pop();
    if (shown.length && start < shown.at(-1)!.position + measure(shown.at(-1)!.label) / 2 + 6) continue;
    shown.push(positioned);
  }
  return shown;
}
export function layoutRichChart(chart: RichChartSpec, width = 640, visible: readonly boolean[] = chart.series.map(() => true), measure = measureChartLabel): ChartLayout {
  const w = Math.max(80, Math.round(width)), height = 310;
  const active = chart.series.flatMap((s, i) => visible[i] ? [{ s, i }] : []);
  const horizontal = chart.kind === "category" && (chart.orientation === "horizontal" || chart.orientation === undefined && chart.series.every(s => s.type === "bar") && chart.categories.some(c => c.length > 18));
  const orientation = horizontal ? "horizontal" : "vertical";
  let left = horizontal ? clamp(Math.max(...chart.categories.map(c => c.length), 6) * 6 + 16, Math.min(96, w * .28), Math.min(190, w * .42)) : 62;
  let right = Math.max(left + 8, w - (chart.series.some(s => s.axis === "right") ? 57 : 16));
  const plot = { left, right, top: chart.yLabel ? 30 : 16, bottom: height - (chart.xLabel ? 48 : 32) };
  const empty: ChartLayout = { width: w, height, plot, orientation, domain: { min: 0, max: 1 }, marks: [], xTicks: [], yTicks: [], rightTicks: [], categoryTicks: [], pieSlices: [], zero: plot.bottom };
  if (chart.kind === "pie") {
    const ordered = [...chart.slices].sort((a, b) => b.value - a.value);
    // Core accepts any finite value, so a plain sum can overflow. Shares come
    // from weights scaled by the largest slice, which always stay finite.
    const scale = Math.max(0, ...ordered.map(s => Math.abs(s.value)));
    const weight = (value: number) => scale > 0 ? value / scale : 0;
    const rest = ordered.slice(7);
    const restValue = rest.reduce((a, b) => a + b.value, 0);
    const shown = ordered.length <= 8 ? ordered.map(s => ({ ...s, share: weight(s.value) })) : [
      ...ordered.slice(0, 7).map(s => ({ ...s, share: weight(s.value) })),
      (() => {
        const share = rest.reduce((a, b) => a + weight(b.value), 0);
        // A total past the largest double is shown exactly, in scientific notation.
        return Number.isFinite(restValue)
          ? { label: "Other", value: restValue, share }
          : { label: "Other", value: restValue, valueLabel: scientificLabel(scale, share), share };
      })(),
    ];
    const total = shown.reduce((a, b) => a + b.share, 0); let angle = -Math.PI / 2;
    return { ...empty, pieSlices: shown.map(({ share, ...s }, i) => { const start = angle; angle += total ? share / total * Math.PI * 2 : 0; return { ...s, start, end: angle, percent: total ? share / total : 0, colorIndex: i }; }) };
  }
  const allValues: number[] = [];
  if (chart.kind === "category" && chart.stacked) {
    for (let j = 0; j < chart.categories.length; j++) { let pos = 0, neg = 0; for (const { s } of active) if (s.type === "bar" || s.type === "area") { const v = (s.data as number[])[j]!; if (v >= 0) pos += v; else neg += v; } allValues.push(pos, neg); }
  }
  for (const { s } of active) if (s.axis === "left") for (const point of s.data) allValues.push(typeof point === "number" ? point : point.y);
  if (!allValues.length) allValues.push(0);
  const scatter = chart.kind === "xy" && active.some(a => a.s.type === "scatter");
  const yMin = Math.min(...allValues), yMax = Math.max(...allValues);
  const ySpan = yMax - yMin;
  const yPad = scatter ? Math.max(Number.isFinite(ySpan) ? ySpan * .06 : 0, Math.abs(yMax || yMin) * .03, .01) : 0;
  const main = niceChartTicks(Number.isFinite(yMin - yPad) ? yMin - yPad : yMin, Number.isFinite(yMax + yPad) ? yMax + yPad : yMax, horizontal ? right - left : plot.bottom - plot.top, active.some(a => a.s.type === "bar") || chart.stacked);
  const rightValues = active.filter(a => a.s.axis === "right").flatMap(a => a.s.data.map(p => typeof p === "number" ? p : p.y));
  const secondary = rightValues.length ? niceChartTicks(Math.min(...rightValues), Math.max(...rightValues), plot.bottom - plot.top) : null;
  const axisFormat = (axis: "left" | "right") => chart.series.find(s => s.axis === axis && s.format)?.format ?? chart.format;
  const labelsFor = (ticks: readonly { value: number }[], format: ChartFormat): string[] => {
    const step = ticks.length > 1 ? Math.abs(ticks[1]!.value - ticks[0]!.value) : 1;
    const labels = ticks.map(t => formatChartTick(t.value, step, { ...format, compact: format.compact ?? Math.abs(t.value) >= 1000 }));
    return new Set(labels).size === labels.length ? labels : ticks.map(t => formatChartNumber(t.value, { ...format, compact: false }, true));
  };
  const leftLabels = labelsFor(main.ticks, axisFormat("left"));
  const rightLabels = secondary ? labelsFor(secondary.ticks, axisFormat("right")) : [];
  // Axis labels never push the plot out of view.
  const gutterCap = Math.round(w * .3);
  if (!horizontal) left = Math.max(24, Math.min(gutterCap, Math.ceil(Math.max(...leftLabels.map(measure), 0) + 14)));
  if (secondary) right = w - Math.min(gutterCap, Math.ceil(Math.max(...rightLabels.map(measure), 0) + 16));
  right = Math.max(left + 8, right);
  plot.left = left; plot.right = right;
  const fraction = (v: number, axis: typeof main): number => {
    const span = axis.max - axis.min;
    const scale = Math.max(Math.abs(axis.min), Math.abs(axis.max), Math.abs(v));
    const result = Number.isFinite(span) && span > 0
      ? (v - axis.min) / span
      : (v / scale - axis.min / scale) / (axis.max / scale - axis.min / scale);
    // Never draw a wrong chart: the attachment's error boundary shows a notice.
    if (!Number.isFinite(result)) throw new Error("Chart axis is unavailable");
    return result;
  };
  const px = (v: number, axis = main) => left + fraction(v, axis) * (right - left);
  const py = (v: number, axis = main) => plot.bottom - fraction(v, axis) * (plot.bottom - plot.top);
  const zero = horizontal ? clamp(px(0), left, right) : clamp(py(0), plot.top, plot.bottom);
  const count = chart.kind === "category" ? chart.categories.length : 0;
  const categoryPos = (i: number) => (horizontal ? plot.top + (i + .5) * (plot.bottom - plot.top) / count : left + (i + .5) * (right - left) / count);
  // Vertical category slots fit the widest label (capped), so short labels are thinned, never cut
  // to an ambiguous stub like "Day 1…"; only genuinely long labels get an ellipsis.
  const widestCategory = horizontal || count === 0 ? 0 : Math.min(110, Math.max(...chart.categories.map(measure)));
  const labelSpace = horizontal ? 16 : Math.max(62, Math.ceil(widestCategory) + 12);
  const labelStep = Math.max(1, Math.ceil(count / Math.max(1, Math.floor((horizontal ? plot.bottom - plot.top : right - left) / labelSpace))));
  const labelLimit = horizontal ? Math.max(3, Math.floor((left - 16) / 6)) : Math.max(3, Math.floor((labelSpace - 8) / 6));
  const categoryTicks = chart.categories.flatMap((label, i) => i % labelStep === 0 ? [{ position: categoryPos(i), label: label.length > labelLimit ? `${label.slice(0, labelLimit - 1)}…` : label, fullLabel: label }] : []);
  const xValues = chart.kind === "xy" ? active.flatMap(a => (a.s.data as ChartPoint[]).map(p => p.x)) : [];
  if (chart.kind === "xy" && !xValues.length) xValues.push(0);
  const xMin = Math.min(...xValues), xMax = Math.max(...xValues);
  const xSpan = xMax - xMin;
  const xPad = scatter ? Math.max(Number.isFinite(xSpan) ? xSpan * .06 : 0, Math.abs(xMax || xMin) * .03, .01) : 0;
  const xAxis = chart.kind === "xy" ? niceChartTicks(Number.isFinite(xMin - xPad) ? xMin - xPad : xMin, Number.isFinite(xMax + xPad) ? xMax + xPad : xMax, right - left) : null;
  const xCoord = (v: number) => xAxis ? px(v, xAxis) : 0;
  const barSeries = active.filter(a => a.s.type === "bar");
  const slot = count ? (horizontal ? plot.bottom - plot.top : right - left) / count : 0;
  const group = slot * .74;
  const barSize = Math.max(.5, chart.stacked ? group : group / Math.max(1, barSeries.length) - Math.min(3, group * .06));
  const posStack = Array(count).fill(0) as number[], negStack = Array(count).fill(0) as number[];
  const marks: LayoutMark[] = [];
  for (const { s, i } of active) for (let j = 0; j < s.data.length; j++) {
    const datum = s.data[j]!; const value = typeof datum === "number" ? datum : datum.y;
    const label = typeof datum === "number" ? chart.categories[j]! : datum.label;
    const axis = s.axis === "right" && secondary ? secondary : main;
    const center = chart.kind === "category" ? categoryPos(j) : xCoord((datum as ChartPoint).x);
    const offset = s.type === "bar" && !chart.stacked ? (barSeries.findIndex(a => a.i === i) + .5) * group / barSeries.length - group / 2 : 0;
    let start = s.type === "area" ? axis.min <= 0 && axis.max >= 0 ? 0 : axis.min : 0, end = value;
    if (chart.stacked && (s.type === "bar" || s.type === "area")) { start = value >= 0 ? posStack[j]! : negStack[j]!; end = start + value; if (value >= 0) posStack[j] = end; else negStack[j] = end; }
    const a = horizontal ? px(start, axis) : py(start, axis), b = horizontal ? px(end, axis) : py(end, axis);
    const x = horizontal ? b : center + offset, y = horizontal ? center + offset : py(end, axis);
    marks.push({ seriesIndex: i, pointIndex: j, x, y, baseY: py(start, axis), value, label, start, end, barX: horizontal ? Math.min(a, b) : x - barSize / 2, barY: horizontal ? y - barSize / 2 : Math.min(a, b), barWidth: horizontal ? Math.max(.5, Math.abs(b - a)) : barSize, barHeight: horizontal ? barSize : Math.max(.5, Math.abs(b - a)) });
  }
  const xLabels = xAxis ? labelsFor(xAxis.ticks, chart.xFormat ?? defaultFormat) : [];
  const xTicks = horizontal ? main.ticks.map((t, i) => ({ position: px(t.value), label: leftLabels[i]! })) : chart.kind === "xy" ? xAxis!.ticks.map((t, i) => ({ position: xCoord(t.value), label: xLabels[i]! })) : categoryTicks.map(t => ({ position: t.position, label: t.label }));
  return { ...empty, domain: { min: main.min, max: main.max }, marks, categoryTicks, zero, xTicks: thinChartTicks(xTicks, w, measure), yTicks: horizontal ? categoryTicks.map(t => ({ position: t.position, label: t.label })) : main.ticks.map((t, i) => ({ position: py(t.value), label: leftLabels[i]! })), rightTicks: secondary ? secondary.ticks.map((t, i) => ({ position: py(t.value, secondary), label: rightLabels[i]! })) : [] };
}
