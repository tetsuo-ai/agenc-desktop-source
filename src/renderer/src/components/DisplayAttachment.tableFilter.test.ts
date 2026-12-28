import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { displayTableCsv, type DisplayTable } from "../displaySpec.js";
import {
  DisplayAttachment,
  TableView,
  filterDisplayTableRows,
  tableFilterCountLabel,
} from "./DisplayAttachment.js";
import type { DisplayAttachment as Attachment } from "../../../shared/types.js";

const SAMPLE_TABLE: DisplayTable = {
  version: 1,
  title: "Quarterly Metrics",
  columns: [
    { key: "region", label: "Region" },
    { key: "growth", label: "Growth", format: "percent" },
    { key: "notes", label: "Notes" },
  ],
  rows: [
    { region: "North America", growth: 0.125, notes: "Strong Q4" },
    { region: "Europe", growth: 0.05, notes: null },
    { region: "LATAM (MX)", growth: -0.025, notes: "FX [vol] +3%" },
    { region: "Asia Pacific", growth: null, notes: "Launch pending" },
  ],
};

describe("DisplayAttachment TableView row filtering", () => {
  it("matches formatted percentages, mixed case, and literal regex metacharacters while preserving row order", () => {
    const pct = filterDisplayTableRows(SAMPLE_TABLE, "12.5%");
    expect(pct.matchingCount).toBe(1);
    expect(pct.totalCount).toBe(4);
    expect(pct.rows.map(r => r.region)).toEqual(["North America"]);

    const mixedCase = filterDisplayTableRows(SAMPLE_TABLE, "aMeRiCa");
    expect(mixedCase.rows.map(r => r.region)).toEqual(["North America"]);

    // Literal matching for regex characters like [vol] and (MX)
    const literal = filterDisplayTableRows(SAMPLE_TABLE, "[vol]");
    expect(literal.rows.map(r => r.region)).toEqual(["LATAM (MX)"]);

    // Preserves original row order when multiple rows match
    const multi = filterDisplayTableRows(SAMPLE_TABLE, "%");
    expect(multi.rows.map(r => r.region)).toEqual(["North America", "Europe", "LATAM (MX)"]);
  });

  it("handles null and undefined cells safely without matching the word null", () => {
    const nullQuery = filterDisplayTableRows(SAMPLE_TABLE, "null");
    expect(nullQuery.matchingCount).toBe(0);
    expect(nullQuery.totalCount).toBe(4);
    expect(nullQuery.rows).toEqual([]);

    const asia = filterDisplayTableRows(SAMPLE_TABLE, "launch");
    expect(asia.matchingCount).toBe(1);
    expect(asia.rows.map(r => r.region)).toEqual(["Asia Pacific"]);
  });

  it("renders search field, matching/total counts, Clear button, headings, and empty state on zero matches", () => {
    const initialHtml = renderToStaticMarkup(createElement(TableView, { table: SAMPLE_TABLE }));
    expect(initialHtml).toContain('type="search"');
    expect(initialHtml).toContain('aria-label="Filter rows in Quarterly Metrics"');
    expect(initialHtml).toContain("Showing 4 of 4 rows");
    expect(initialHtml).toContain("Copy CSV (all rows)");
    expect(initialHtml).not.toContain(">Clear</button>");

    const filteredHtml = renderToStaticMarkup(createElement(TableView, { table: SAMPLE_TABLE, initialQuery: "12.5%" }));
    expect(filteredHtml).toContain("Showing 1 of 4 rows");
    expect(filteredHtml).toContain(">Clear</button>");
    expect(filteredHtml).toContain("North America");
    expect(filteredHtml).not.toContain("Europe");
    // Headings preserved
    expect(filteredHtml).toContain("<th scope=\"col\">Region</th>");
    expect(filteredHtml).toContain("<th scope=\"col\">Growth</th>");
    expect(filteredHtml).toContain("<th scope=\"col\">Notes</th>");

    const zeroHtml = renderToStaticMarkup(createElement(TableView, { table: SAMPLE_TABLE, initialQuery: "nonexistent-value" }));
    expect(zeroHtml).toContain("Showing 0 of 4 rows");
    expect(zeroHtml).toContain("No matching rows.");
    expect(zeroHtml).toContain(">Clear</button>");
    // Headings still preserved in empty state
    expect(zeroHtml).toContain("<th scope=\"col\">Region</th>");
    expect(zeroHtml).toContain("<th scope=\"col\">Growth</th>");
  });

  it("restores all rows when cleared and keeps Copy CSV scoped to the complete table", () => {
    const cleared = filterDisplayTableRows(SAMPLE_TABLE, "");
    expect(cleared.hasQuery).toBe(false);
    expect(cleared.matchingCount).toBe(4);
    expect(cleared.rows).toBe(SAMPLE_TABLE.rows);
    expect(tableFilterCountLabel(1, 1)).toBe("Showing 1 of 1 row");
    expect(tableFilterCountLabel(0, 4)).toBe("Showing 0 of 4 rows");

    // Complete CSV always includes every row regardless of active filter
    const fullCsv = displayTableCsv(SAMPLE_TABLE);
    expect(fullCsv).toContain("North America");
    expect(fullCsv).toContain("Europe");
    expect(fullCsv).toContain("LATAM (MX)");
    expect(fullCsv).toContain("Asia Pacific");
  });

  it("renders TableView inside DisplayAttachment without altering attachment loading", () => {
    const attachment: Attachment = {
      id: "a".repeat(64),
      digest: "a".repeat(64),
      kind: "table",
      title: "Quarterly Metrics",
      mimeType: "application/vnd.agenc.table+json",
      size: 128,
      data: SAMPLE_TABLE,
    };
    const html = renderToStaticMarkup(createElement(DisplayAttachment, {
      attachment,
      toolName: "Reports",
      sessionId: "session-1",
      onOpenImage: () => {},
    }));
    expect(html).toContain("Filter rows in Quarterly Metrics");
    expect(html).toContain("Showing 4 of 4 rows");
    expect(html).toContain("Copy CSV (all rows)");
  });
});
