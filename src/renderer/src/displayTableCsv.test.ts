// The exact text of an exported table. One wrong quote moves every later cell into another column.
import { describe, expect, it } from "vitest";
import { displayTableCsv, parseDisplayTable, tableCsv } from "./displaySpec.js";

describe("table export", () => {
  it("escapes a small table exactly", () => {
    expect(tableCsv([
      ["Name", "Note", "Count"],
      ["Lamp, small", 'He said "on"', 0],
      ["Two\nlines", "Windows\r\nlines", null],
      ["Café 東京 🚲", '"', undefined],
    ])).toBe([
      '"Name","Note","Count"',
      '"Lamp, small","He said ""on""","0"',
      '"Two\nlines","Windows\r\nlines",""',
      '"Café 東京 🚲","""",""',
    ].join("\r\n"));
  });

  it("keeps zero, false and an empty text apart from each other, and shows a missing value as empty", () => {
    expect(tableCsv([[0, -0, false, "", null, undefined]])).toBe('"0","0","false","","",""');
  });

  it("keeps commas, quotes and line breaks that touch the edges of a cell", () => {
    expect(tableCsv([[",a,", '"a"', "\na\n", " a "]])).toBe('",a,","""a""","\na\n"," a "');
  });

  it("writes cells and rows in the order given, with no line break at the end", () => {
    expect(tableCsv([["b", "a"], ["2", "1"]])).toBe('"b","a"\r\n"2","1"');
    expect(tableCsv([["only"]])).toBe('"only"');
    expect(tableCsv([])).toBe("");
  });

  it("follows the order of the columns, not of the fields in a row", () => {
    const table = parseDisplayTable({
      version: 1, title: "Stock",
      columns: [{ key: "b", label: "Second, first" }, { key: "a", label: "First" }, { key: "c", label: "Empty" }],
      rows: [{ a: "x", b: 0 }, { c: null, b: "é", a: 'y"' }],
    })!;
    expect(displayTableCsv(table))
      .toBe('"Second, first","First","Empty"\r\n"0","x",""\r\n"é","y""",""');
  });
});
