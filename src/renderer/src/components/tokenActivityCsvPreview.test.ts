import { act, createElement } from "react";
import { buttonNamed, installMiniDom, MiniEvent, type MiniElement } from "../../../../tests/helpers/mini-dom.js";
import type { DayBucket } from "../usageLocal.js";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  buildActivityCsv,
  buildActivityCsvPreview,
  TokenActivityCsvPreview,
  TokenActivityDashboard,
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

  it("writes the exact CSV through the browser clipboard fallback", async () => {
    const csv = buildActivityCsv([sampleRow(1), sampleRow(2)], "activity", [1000, 3000]);
    const clipboardSpy = vi.fn(async () => {});
    await writeActivityCsvToClipboard(csv, { browserWrite: clipboardSpy });
    expect(clipboardSpy).toHaveBeenCalledTimes(1);
    expect(clipboardSpy).toHaveBeenCalledWith(csv);
  });
});

it("previews the current filter, returns focus on Cancel and copies all days only on request", async () => {
  const dom = installMiniDom();
  const clipboardWrite = vi.fn(async (_csv: string) => {});
  dom.window.agenc = { clipboardWrite };
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  const click = (button: MiniElement) => act(async () => {
    button.focus();
    button.dispatchEvent(new MiniEvent("click"));
  });
  const preview = () => dom.document.querySelector(".tka-csv-preview")!;
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 31, 12));
  try {
    await act(async () => root.render(createElement<{ previewDays: DayBucket[] }>(TokenActivityDashboard, { previewDays: [{
      date: "2026-01-01", turns: 2, totalTokens: 100, inputTokens: 70, outputTokens: 30,
      costUsd: 1, costKnown: true, byModel: {},
      byProvider: { example: { totalTokens: 50, costUsd: 0.5, costKnown: true } },
    }] })));
    const opener = buttonNamed(dom, "Preview CSV")!;
    await click(opener);
    expect(preview().textContent).toContain("365 rows (showing first 5)");
    expect(preview().querySelector("tbody")!.querySelectorAll("tr")).toHaveLength(5);
    expect(preview().querySelectorAll("td")[1]!.textContent).toBe("100");
    await click(dom.document.querySelector('.tka-select[aria-label="Provider: All"]')!);
    await click(dom.document.querySelectorAll(".tka-option")[1]!);
    await click(buttonNamed(dom, "Burn")!);
    expect(preview().textContent).toContain("example");
    expect(preview().querySelectorAll("th")[2]!.textContent).toBe("Cumulative");
    expect(preview().querySelectorAll("td")[1]!.textContent).toBe("50");
    await click(buttonNamed(dom, "Cancel")!);
    expect(preview()).toBeNull();
    expect(clipboardWrite).not.toHaveBeenCalled();
    expect(dom.document.activeElement.textContent).toBe("Preview CSV");
    await click(opener);
    await click(preview().querySelectorAll("button").find(button => button.textContent === "Copy CSV")!);
    expect(clipboardWrite).toHaveBeenCalledTimes(1);
    const lines = clipboardWrite.mock.calls[0]![0].split("\r\n");
    expect(lines).toHaveLength(366);
    expect(lines[0]).toBe("Date,Tokens,Cumulative,Input,Output,Turns,Cost USD,Cost estimated");
    expect(lines[1]).toBe("2026-01-01,50,50,35,15,1,0.5,false");
    expect(lines.at(-1)).toBe("2026-12-31,0,50,0,0,0,0,false");
    expect(preview().textContent).toContain("Copied");
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
