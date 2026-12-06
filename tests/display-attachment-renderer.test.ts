import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { AttachmentErrorBoundary, DisplayAttachment, formatDisplayCell, resolveDisplayAttachmentData } from "../src/renderer/src/components/DisplayAttachment.js";
import { displayTableCsv, parseDisplayChart, parseDisplayTable } from "../src/renderer/src/displaySpec.js";
import { formatChartNumber, layoutRichChart, nearestMarksByPixel } from "../src/renderer/src/richChart.js";
import type { DisplayAttachment as Attachment } from "../src/shared/types.js";
import { DisplayArtifactReadCoordinator } from "../src/main/displayArtifact.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";

beforeAll(() => vi.stubGlobal("window", { agenc: { platform: "darwin" } }));
const id = "a".repeat(64);
function attachment(kind: Attachment["kind"], data?: unknown): Attachment {
  return { kind, id, digest: id, title: "Quarterly report", mimeType: kind === "chart" ? "application/vnd.agenc.chart+json" : kind === "table" ? "application/vnd.agenc.table+json" : kind === "image" ? "image/png" : "text/csv", size: 100, ...(data !== undefined ? { data } : {}) };
}
const render = (item: Attachment) => renderToStaticMarkup(createElement(DisplayAttachment, { attachment: item, toolName: "Reports", sessionId: "session-1", onOpenImage: () => {} }));

describe("display attachment renderer", () => {
  it("shows when a snapshot omitted older history", () => {
    const html = renderToStaticMarkup(createElement(Transcript, { items: [], streaming: false, snapshotTruncated: true }));
    expect(html).toContain("Older history is not shown.");
  });

  it("routes timeseries to FinancialChart and category, xy and pie to RichChart", () => {
    const timeseries = { version: 1, kind: "timeseries", title: "Price", series: [{ name: "Close", type: "line", data: [{ time: "2026-09-23", value: 12 }] }] };
    const category = { version: 1, kind: "category", title: "Sales", categories: ["Jan"], series: [{ name: "Revenue", values: [12] }] };
    const xy = { version: 1, kind: "xy", title: "XY", series: [{ name: "Points", data: [{ x: 1, y: 2 }] }] };
    const pie = { version: 1, kind: "pie", title: "Share", slices: [{ label: "A", value: 2 }] };
    expect(parseDisplayChart(timeseries)?.kind).toBe("timeseries");
    for (const body of [category, xy, pie]) expect(parseDisplayChart(body)?.kind).toBe("rich");
    expect(render(attachment("chart", timeseries))).toContain("financial-chart");
    expect(render(attachment("chart", category))).toContain("rich-chart");
    expect(render(attachment("chart", xy))).toContain("rich-chart");
    expect(render(attachment("chart", pie))).toContain("rich-chart");
  });

  it.each([
    ["two huge slices", [1e308, 1e308], [0.5, 0.5]],
    ["huge slices folded into Other", [1e308, ...Array.from({ length: 9 }, () => 1e308)], [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.3]],
  ])("keeps pie shares right for %s", (_name, values, shares) => {
    const pie = { version: 1, kind: "pie", title: "Shares", slices: values.map((value, index) => ({ label: `S${index}`, value })) };
    const parsed = parseDisplayChart(pie);
    if (parsed?.kind !== "rich") throw new Error("Expected rich chart");
    const slices = layoutRichChart(parsed.chart).pieSlices;
    expect(slices.map(slice => Number(slice.percent.toFixed(6)))).toEqual(shares);
    expect(slices.every(slice => Number.isFinite(slice.start) && Number.isFinite(slice.end))).toBe(true);
    const other = slices.find(slice => slice.label === "Other");
    if (other !== undefined) {
      expect(other.valueLabel).toBe("3e308");
    }
  });

  it.each([
    ["horizontal", ["A category label long enough to turn the bars sideways", "Another category label long enough to turn them"]],
    ["vertical", ["A", "B"]],
  ])("keeps huge %s bars finite and in proportion", (orientation, categories) => {
    const chart = { version: 1, kind: "category", title: "Huge", categories, series: [{ name: "Size", values: [1e308, 1.7e308] }] };
    const parsed = parseDisplayChart(chart);
    if (parsed?.kind !== "rich") throw new Error("Expected rich chart");
    for (const width of [360, 640, 760]) {
      const layout = layoutRichChart(parsed.chart, width);
      expect(layout.orientation).toBe(orientation);
      expect(Number.isFinite(layout.domain.min) && Number.isFinite(layout.domain.max)).toBe(true);
      const lengths = layout.marks.map(mark => orientation === "horizontal" ? mark.barWidth : mark.barHeight);
      expect(lengths[0]).toBeGreaterThan(1);
      expect(lengths[1]! / lengths[0]!).toBeCloseTo(1.7, 1);
    }
  });

  it("keeps huge bars and their axis labels inside the chart", () => {
    const chart = { version: 1, kind: "category", title: "Huge", categories: ["A", "B"], series: [{ name: "Size", values: [1e308, 1.7e308] }] };
    const parsed = parseDisplayChart(chart);
    if (parsed?.kind !== "rich") throw new Error("Expected rich chart");
    for (const width of [360, 640, 760]) {
      const layout = layoutRichChart(parsed.chart, width);
      expect(layout.plot.left).toBeLessThanOrEqual(Math.round(width * .3));
      for (const mark of layout.marks) {
        expect(mark.barX).toBeGreaterThanOrEqual(layout.plot.left - 1);
        expect(mark.barX + mark.barWidth).toBeLessThanOrEqual(layout.plot.right + 1);
      }
      expect(layout.yTicks.every(tick => tick.label.length <= 16)).toBe(true);
    }
  });

  it("picks the hovered point by screen distance when value distances overflow", () => {
    const chart = { version: 1, kind: "xy", title: "Far apart", series: [
      { name: "Right", data: [{ x: 1.7e308, y: 5 }] },
      { name: "Left", data: [{ x: -1.7e308, y: 11 }, { x: -1e308, y: 22 }] },
    ] };
    const parsed = parseDisplayChart(chart);
    if (parsed?.kind !== "rich") throw new Error("Expected rich chart");
    const layout = layoutRichChart(parsed.chart, 640);
    const right = layout.marks.find(mark => mark.seriesIndex === 0)!;
    const nearest = nearestMarksByPixel(layout.marks, 2, right.x);
    expect(nearest.map(mark => mark.value)).toEqual([5, 22]);
  });

  it("prefers the exact hovered x when two values share a pixel", () => {
    const chart = { version: 1, kind: "xy", title: "Shared pixel", series: [{ name: "S", data: [{ x: 0, y: 11 }, { x: 1, y: 22 }, { x: 1e20, y: 33 }] }] };
    const parsed = parseDisplayChart(chart);
    if (parsed?.kind !== "rich") throw new Error("Expected rich chart");
    const layout = layoutRichChart(parsed.chart, 640);
    const data = parsed.chart.series[0]!.data as { x: number; y: number }[];
    const atOne = layout.marks.find(mark => data[mark.pointIndex]!.x === 1)!;
    const nearest = nearestMarksByPixel(layout.marks, 1, atOne.x, { x: 1, xOf: mark => data[mark.pointIndex]!.x });
    expect(nearest.map(mark => mark.value)).toEqual([22]);
  });

  it("keeps every digit of a large value in full displays and short labels on axes", () => {
    expect(formatChartNumber(1000000000000000, undefined, true, "en-US")).not.toBe(formatChartNumber(1000000000000001, undefined, true, "en-US"));
    expect(formatChartNumber(1.7e308, undefined, true, "en-US")).toBe("1.7E308");
    expect(formatChartNumber(1.5e308, undefined, true, "en-US")).toBe("1.5E308");
    expect(formatChartNumber(1234567890123456789012, undefined, true, "en-US")).toBe("1.2345678901234568E21");
    expect(formatChartNumber(1.7e308, { style: "number", compact: true }, false, "en-US").length).toBeLessThanOrEqual(8);
  });

  it("keeps distinct small doubles in full chart values and rendered table cells", () => {
    const first = 1.000000000000001e-8;
    const second = 1.000000000000002e-8;
    expect(formatChartNumber(first, undefined, true, "en-US")).toBe("0.00000001000000000000001");
    expect(formatChartNumber(second, undefined, true, "en-US")).toBe("0.00000001000000000000002");
    for (const value of [Number.MIN_VALUE, 1e-9, first, second, 0.30000000000000004, 1e20 + 32768, Number.MAX_VALUE]) {
      expect(Number(formatChartNumber(value, undefined, true, "en-US").replaceAll(",", ""))).toBe(value);
    }
    expect(formatChartNumber(first, undefined, false, "en-US").length).toBeLessThan(12);
    const body = { version: 1, title: "Small doubles", columns: [{ key: "value", label: "Value" }], rows: [{ value: first }, { value: second }] };
    const html = render(attachment("table", body));
    expect(html).toContain("0.00000001000000000000001");
    expect(html).toContain("0.00000001000000000000002");
  });

  it("keeps a Core-valid extreme XY chart from crashing the transcript", () => {
    const xy = { version: 1, kind: "xy", title: "Extreme", series: [{ name: "Range", data: [{ x: 1, y: -1e308 }, { x: 2, y: 1e308 }] }] };
    expect(parseDisplayChart(xy)?.kind).toBe("rich");
    const parsed = parseDisplayChart(xy);
    if (parsed?.kind !== "rich") throw new Error("Expected rich chart");
    expect(layoutRichChart(parsed.chart).marks.every(mark => Number.isFinite(mark.x) && Number.isFinite(mark.y))).toBe(true);
    expect(() => render(attachment("chart", xy))).not.toThrow();
    expect(render(attachment("chart", xy))).toContain("rich-chart");
  });

  it("uses an unavailable notice after an attachment renderer error", () => {
    const boundary = new AttachmentErrorBoundary({ children: createElement("span", null, "original") });
    boundary.state = AttachmentErrorBoundary.getDerivedStateFromError();
    expect(renderToStaticMarkup(boundary.render())).toContain("Attachment unavailable");
  });

  it("renders a fetched reference-only chart", async () => {
    const body = { version: 1, kind: "category", title: "Sales", categories: ["Jan"], series: [{ name: "Revenue", values: [12] }] };
    const source = Buffer.from(JSON.stringify(body));
    const chartId = createHash("sha256").update(source).digest("hex");
    const referenced = { ...attachment("chart"), id: chartId, digest: chartId, size: source.length };
    const reads = new DisplayArtifactReadCoordinator();
    const read = vi.fn(async (sessionId: string, request: typeof referenced) => reads.read(sessionId, request, true,
      async () => ({ sessionId, events: [{ type: "tool_call_completed", payload: { displayAttachments: [referenced] } }] } as never),
      async () => ({ sessionId, id: request.id, encoding: "base64", data: source.toString("base64"), size: source.length, offset: 0, nextOffset: null } as never)));
    const loaded = await resolveDisplayAttachmentData(referenced, "session-1", read);
    expect(read).toHaveBeenCalledWith("session-1", expect.objectContaining({ id: referenced.id, kind: "chart", mimeType: referenced.mimeType, size: referenced.size, title: referenced.title }));
    expect(render(loaded)).toContain("rich-chart");
  });

  it("renders formatted accessible cells and copies quoted CSV", () => {
    const body = { version: 1, title: "Quarterly report", columns: [{ key: "name", label: "Name" }, { key: "rate", label: "Rate", format: "percent" }, { key: "revenue", label: "Revenue", format: "currency:USD" }], rows: [{ name: '=SUM(1,2)', rate: 0.25, revenue: 12.5 }] };
    const table = parseDisplayTable(body)!;
    const html = render(attachment("table", body));
    expect(html).toContain("<table>");
    expect(html).toContain('scope="col"');
    expect(html).toContain("25%");
    expect(html).toContain("Copy CSV");
    expect(formatDisplayCell(12.5, "currency:USD")).toContain("$");
    expect(displayTableCsv(table)).toContain('"\'=SUM(1,2)"');
  });

  it("keeps percent scaling, currency and units in rendered tiny table cells", () => {
    const body = { version: 1, title: "Tiny values", columns: [
      { key: "rate", label: "Rate", format: "percent" },
      { key: "cost", label: "Cost", format: "currency:USD" },
      { key: "time", label: "Time", format: "unit:ms" },
    ], rows: [{ rate: 1e-9, cost: 1e-9, time: 1e-9 }] };
    const html = render(attachment("table", body));
    expect(html).toContain("0.0000001%");
    expect(html).toContain("$1E-9");
    expect(html).toContain("1E-9 ms");
    expect(formatChartNumber(1e-9, { style: "percent" }, false, "en-US")).toBe("1E-7%");
    expect(formatChartNumber(1e-9, { style: "currency", currency: "USD" }, false, "en-US")).toBe("$1E-9");
  });

  it("rejects an oversized inline table even when its declared size is small", () => {
    const body = { version: 1, title: "Large", columns: [{ key: "text", label: "Text" }], rows: [{ text: "x".repeat(600_000) }] };
    expect(parseDisplayTable(body)).toBeNull();
    expect(render(attachment("table", body))).toContain("Attachment unavailable");
  });

  it("shows a blob-loading image card, session-bound file action and compact invalid notice", () => {
    expect(render(attachment("image"))).toContain("Loading image");
    const file = render(attachment("file"));
    expect(file).toContain("Show in Finder");
    expect(file).toContain("text/csv");
    expect(file).not.toContain(">Open</button>");
    expect(render({ ...attachment("chart"), data: { version: 1, kind: "pie", title: "No", slices: [] } })).toContain("Attachment unavailable");
    expect(render({ ...attachment("file"), id: "../escape" })).toContain("Attachment unavailable");
  });
});

describe("verified reference chart data", () => {
  const body = { version: 1, kind: "category", title: "Sales", categories: ["Jan"], series: [{ name: "Revenue", values: [12] }] };
  const source = Buffer.from(JSON.stringify(body));
  const chartId = createHash("sha256").update(source).digest("hex");
  const referenced: Attachment = { kind: "chart", id: chartId, digest: chartId, title: "Sales", mimeType: "application/vnd.agenc.chart+json", size: source.length };
  const bytes = { data: source.toString("base64"), kind: "chart" as const, mimeType: referenced.mimeType, size: referenced.size, title: referenced.title };

  it("is read once when a reloaded transcript hands the same attachment over again", async () => {
    const read = vi.fn(async () => bytes);
    await resolveDisplayAttachmentData({ ...referenced }, "cache-once", read);
    await expect(resolveDisplayAttachmentData({ ...referenced }, "cache-once", read)).resolves.toMatchObject({ data: body });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("stays shown when a later read of it would fail", async () => {
    await resolveDisplayAttachmentData({ ...referenced }, "cache-kept", vi.fn(async () => bytes));
    const failing = vi.fn(async () => { throw new Error("Display artifact is unavailable for this session"); });
    await expect(resolveDisplayAttachmentData({ ...referenced }, "cache-kept", failing)).resolves.toMatchObject({ data: body });
    expect(failing).not.toHaveBeenCalled();
  });

  it("is read again after a failed read, and never lent to another session", async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValue(bytes);
    await expect(resolveDisplayAttachmentData({ ...referenced }, "cache-retry", read)).rejects.toThrow("unavailable");
    await expect(resolveDisplayAttachmentData({ ...referenced }, "cache-retry", read)).resolves.toMatchObject({ data: body });
    await expect(resolveDisplayAttachmentData({ ...referenced }, "cache-other", read)).resolves.toMatchObject({ data: body });
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("renders at once when its card mounts again", async () => {
    await resolveDisplayAttachmentData({ ...referenced }, "cache-mount", vi.fn(async () => bytes));
    const html = renderToStaticMarkup(createElement(DisplayAttachment, { attachment: { ...referenced }, toolName: "Reports", sessionId: "cache-mount", onOpenImage: () => {} }));
    expect(html).toContain("rich-chart");
    expect(html).not.toContain("Loading attachment");
  });
});
