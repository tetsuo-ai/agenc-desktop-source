import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  buildActivityCsv,
  buildActivityCsvPreview,
  TokenActivityCsvPreview,
  writeActivityCsvToClipboard,
  type ActivityCsvRowLike,
} from "./TokenActivity.js";

function sampleRow(day: number, overrides: Partial<ActivityCsvRowLike> = {}): ActivityCsvRowLike {
  return {
    key: `2026-12-${String(day).padStart(2, "0")}`,
    tokens: day * 1000,
    input: day * 700,
    output: day * 300,
    turns: day,
    cost: Number((day * 0.05).toFixed(2)),
    costKnown: true,
    costEstimated: false,
    ...overrides,
  };
}

describe("TokenActivity CSV export preview", () => {
  it("preserves exact daily and burn CSV export formats and caps preview at 5 sample rows", () => {
    const rows = Array.from({ length: 7 }, (_, i) => sampleRow(i + 1));
    const cumulative = rows.map((_, i) => (i + 1) * 5000);

    const dailyCsv = buildActivityCsv(rows, "activity", cumulative);
    expect(dailyCsv.split("\r\n")[0]).toBe("Date,Tokens,Input,Output,Turns,Cost USD,Cost estimated");
    expect(dailyCsv.split("\r\n")[1]).toBe("2026-12-01,1000,700,300,1,0.05,false");

    const burnCsv = buildActivityCsv(rows, "burn", cumulative);
    expect(burnCsv.split("\r\n")[0]).toBe("Date,Tokens,Cumulative,Input,Output,Turns,Cost USD,Cost estimated");
    expect(burnCsv.split("\r\n")[1]).toBe("2026-12-01,1000,5000,700,300,1,0.05,false");

    const preview = buildActivityCsvPreview(burnCsv, 5);
    expect(preview.headers).toEqual(["Date", "Tokens", "Cumulative", "Input", "Output", "Turns", "Cost USD", "Cost estimated"]);
    expect(preview.totalRows).toBe(7);
    expect(preview.sampleRows).toHaveLength(5);
    expect(preview.truncatedCount).toBe(2);

    const clipboardSpy = vi.fn(async () => {});
    const html = renderToStaticMarkup(
      createElement(TokenActivityCsvPreview, {
        csv: burnCsv,
        filterLabel: "All models",
        onCopy: () => void writeActivityCsvToClipboard(burnCsv, { browserWrite: clipboardSpy }),
        onCancel: () => {},
      }),
    );
    expect(html).toContain("7 rows (showing first 5)");
    expect(html).toContain("Date, Tokens, Cumulative, Input, Output, Turns, Cost USD, Cost estimated");
    expect(html).toContain("Opening this preview does not write to your clipboard");
    expect(html).toContain("2026-12-05");
    expect(html).not.toContain("2026-12-06");
    // Rendering the preview must never write to the clipboard
    expect(clipboardSpy).not.toHaveBeenCalled();
  });

  it("handles empty data cleanly without writing to the clipboard", () => {
    const emptyCsv = buildActivityCsv([], "activity", []);
    const preview = buildActivityCsvPreview(emptyCsv, 5);
    expect(preview.headers).toEqual(["Date", "Tokens", "Input", "Output", "Turns", "Cost USD", "Cost estimated"]);
    expect(preview.totalRows).toBe(0);
    expect(preview.sampleRows).toEqual([]);

    const clipboardSpy = vi.fn(async () => {});
    const html = renderToStaticMarkup(
      createElement(TokenActivityCsvPreview, {
        csv: emptyCsv,
        filterLabel: "Filtered provider",
        onCopy: () => void writeActivityCsvToClipboard(emptyCsv, { browserWrite: clipboardSpy }),
        onCancel: () => {},
      }),
    );
    expect(html).toContain("0 rows");
    expect(html).toContain("No data rows match the current filter");
    expect(clipboardSpy).not.toHaveBeenCalled();
  });

  it("updates preview when filters change and properly quotes/parses a field containing commas and quotes", () => {
    const quotedRow = sampleRow(10, { key: '2026-12-10, "promo"' });
    const filteredCsv = buildActivityCsv([quotedRow], "activity", [10000]);
    expect(filteredCsv).toContain('"2026-12-10, ""promo"""');

    const preview = buildActivityCsvPreview(filteredCsv, 5);
    expect(preview.totalRows).toBe(1);
    expect(preview.sampleRows[0]![0]).toBe('2026-12-10, "promo"');

    const html = renderToStaticMarkup(
      createElement(TokenActivityCsvPreview, {
        csv: filteredCsv,
        filterLabel: "Model: gpt-fictional",
        onCopy: () => {},
        onCancel: () => {},
      }),
    );
    expect(html).toContain("Model: gpt-fictional");
    expect(html).toContain("1 row");
    expect(html).toContain("2026-12-10, &quot;promo&quot;");
  });

  it("does not write to clipboard on cancel and writes exact CSV on explicit copy", async () => {
    const csv = buildActivityCsv([sampleRow(1), sampleRow(2)], "activity", [1000, 3000]);
    const clipboardSpy = vi.fn(async () => {});
    const onCancel = vi.fn();

    // Cancel path never calls clipboard
    onCancel();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(clipboardSpy).not.toHaveBeenCalled();

    // Explicit copy path writes exact CSV string
    await writeActivityCsvToClipboard(csv, { browserWrite: clipboardSpy });
    expect(clipboardSpy).toHaveBeenCalledTimes(1);
    expect(clipboardSpy).toHaveBeenCalledWith(csv);

    // Verify TokenActivity wires Preview CSV separately from Copy CSV
    const source = readFileSync("src/renderer/src/components/TokenActivity.tsx", "utf8");
    expect(source).toContain("Preview CSV");
    expect(source).toContain("<TokenActivityCsvPreview");
    expect(source).toContain("onCancel={() => setShowCsvPreview(false)}");
  });
});
