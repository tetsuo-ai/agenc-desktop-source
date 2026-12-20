import { ownValue } from "../../shared/ownValue.js";
import { z } from "zod";
import { parseChartSpec } from "./chartSpec.js";
import { parseCoreDisplayRichChart, type RichChartSpec } from "./richChart.js";

// Mirror Core runtime/src/mcp-client/display-attachments.ts. Changes to chartSpec.ts,
// richChart.ts or Core's chart/table validator must be checked in both locations.
const number = z.number().finite();
const table = z.object({ version: z.literal(1), title: z.string().trim().min(1), columns: z.array(z.object({ key: z.string().min(1), label: z.string().min(1), format: z.string().max(64).optional() }).strict()).min(1).max(32), rows: z.array(z.record(z.string(), z.union([z.string(), number, z.boolean(), z.null()]))).max(1000) }).strict().superRefine((value, ctx) => {
  const keys = value.columns.map(column => column.key);
  if (new Set(keys).size !== keys.length) ctx.addIssue({ code: "custom", path: ["columns"], message: "column keys must be unique" });
  value.rows.forEach((row, index) => { if (Object.keys(row).some(key => !keys.includes(key))) ctx.addIssue({ code: "custom", path: ["rows", index], message: "row has an undeclared column" }); });
});
export type DisplayTable = z.output<typeof table>;
export function parseDisplayTable(value: unknown): DisplayTable | null {
  let source: string;
  try { source = JSON.stringify(value); } catch { return null; }
  if (typeof source !== "string" || new TextEncoder().encode(source).length > 512 * 1024) return null;
  return table.safeParse(value).data ?? null;
}

export function parseDisplayChart(value: unknown): { kind: "timeseries"; source: string } | { kind: "rich"; chart: RichChartSpec } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  let source: string;
  try { source = JSON.stringify(value); } catch { return null; }
  if (typeof source !== "string") return null;
  if (new TextEncoder().encode(source).length > 512 * 1024) return null;
  if ((value as { kind?: unknown }).kind === "timeseries") return parseChartSpec(source).ok ? { kind: "timeseries", source } : null;
  const chart = parseCoreDisplayRichChart(value);
  return chart === null ? null : { kind: "rich", chart };
}

/** One quoting and spreadsheet-formula policy for display attachments and Markdown. */
export function tableCsv(rows: readonly (readonly unknown[])[]): string {
  const cell = (input: unknown): string => {
    const raw = input === null || input === undefined ? "" : String(input);
    const safe = typeof input === "string" && /^[=+@\-\t\r]/u.test(raw) ? `'${raw}` : raw;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  return rows.map(row => row.map(cell).join(",")).join("\r\n");
}

export function displayTableCsv(value: DisplayTable): string {
  return tableCsv([
    value.columns.map(column => column.label),
    ...value.rows.map(row => value.columns.map(column => ownValue(row, column.key))),
  ]);
}
