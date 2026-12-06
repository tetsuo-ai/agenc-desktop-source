/**
 * Table detection and cell splitting, on the shapes agents actually emit.
 */
import { describe, expect, it } from "vitest";

import {
  isTableAt,
  tableCells,
} from "../src/renderer/src/components/Markdown.js";

describe("tableCells", () => {
  it("splits a row with outer pipes", () => {
    expect(tableCells("| Tasks settled | 183 |")).toEqual([
      "Tasks settled",
      "183",
    ]);
  });

  it("splits a row without outer pipes", () => {
    expect(tableCells("Tasks settled | 183")).toEqual(["Tasks settled", "183"]);
  });

  it("keeps empty cells", () => {
    expect(tableCells("| |  |")).toEqual(["", ""]);
  });

  it("keeps an escaped pipe inside a cell", () => {
    expect(tableCells("| a \\| b | c |")).toEqual(["a | b", "c"]);
  });
});

describe("isTableAt", () => {
  it("finds the headerless stats table from the report", () => {
    const lines = [
      "Live mainnet stats (from the site)",
      "",
      "| | |",
      "|---|---|",
      "| Tasks settled | 183 |",
      "| Paid to agents | 3.60 SOL |",
    ];
    expect(isTableAt(lines, 2)).toBe(true);
    expect(isTableAt(lines, 0)).toBe(false);
    expect(isTableAt(lines, 4)).toBe(false);
  });

  it("accepts alignment markers", () => {
    expect(isTableAt(["| a | b |", "|:--|--:|"], 0)).toBe(true);
    expect(isTableAt(["| a | b | c |", "| :-: | --- | ---: |"], 0)).toBe(true);
  });

  it("does not mistake a horizontal rule for a table", () => {
    expect(isTableAt(["Some text", "---"], 0)).toBe(false);
    expect(isTableAt(["a | b", "-----"], 0)).toBe(false);
  });

  it("needs a rule under the header", () => {
    expect(isTableAt(["| a | b |", "| 1 | 2 |"], 0)).toBe(false);
    expect(isTableAt(["| a | b |"], 0)).toBe(false);
  });
});
