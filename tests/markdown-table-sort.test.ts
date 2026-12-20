/**
 * Copy CSV and the header sort cycle for a table in a chat answer.
 * Quoting is displayTableCsv's. The cycle is what a header button runs for a
 * click and for Enter or Space.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Markdown, TimelineAnswerContext, cycleTableSort, markdownTableCsv, numberColumns, tableRowOrder, type TableSort } from "../src/renderer/src/components/Markdown.js";
import { displayTableCsv } from "../src/renderer/src/displaySpec.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function render(text: string, timeline: boolean): string {
  vi.stubGlobal("window", { agenc: { timeline } });
  const markdown = createElement(Markdown, { text });
  return renderToStaticMarkup(timeline ? createElement(TimelineAnswerContext.Provider, { value: true }, markdown) : markdown);
}

describe("markdown table CSV", () => {
  it("drops markdown marks and quotes cells the way displayTableCsv does", () => {
    const header = ["=Name", "Note"];
    const rows = [
      ["**bold**", "say \"hi\""],
      ["+plus", "line\nbreak"],
      ["`12`", "@cmd"],
      ["\\$5", "\t=1"], // a leading tab is trimmed with the cell, then '=' is still quoted
      ["~~gone~~", "-4.5%"],
      ["__keep__", "=SUM(1,2)"],
    ];
    const csv = markdownTableCsv(header, rows);
    expect(csv).toBe(displayTableCsv({
      version: 1,
      title: "Table",
      columns: [{ key: "c0", label: "=Name" }, { key: "c1", label: "Note" }],
      rows: [
        { c0: "bold", c1: "say \"hi\"" },
        { c0: "+plus", c1: "line\nbreak" },
        { c0: "12", c1: "@cmd" },
        { c0: "$5", c1: "=1" },
        { c0: "gone", c1: "-4.5%" },
        { c0: "keep", c1: "=SUM(1,2)" },
      ],
    }));
    expect(csv).toContain("\"'=Name\"");
    expect(csv).toContain("\"'+plus\"");
    expect(csv).toContain("\"'@cmd\"");
    expect(csv).toContain("\"'=SUM(1,2)\"");
    expect(csv).toContain("\"'-4.5%\"");
    expect(csv).not.toContain("**");
    expect(csv).not.toContain("`");
    expect(csv.split("\r\n")).toHaveLength(rows.length + 1);
  });
});

describe("table sort cycle", () => {
  const rows = [
    ["b", "10", "1h 33m 03s", "$0.62", "41%"],
    ["a", "2", "2h 04m 51s", "$1.07", "n/a"],
    ["c", "**2**", "1:33:03", "$0.91", "33.5%"],
    ["", "", "350ms", "", ""],
  ];
  const numeric = numberColumns(rows, rows[0]!.length);

  const names = (sort: TableSort | null, column = 0): string[] =>
    tableRowOrder(rows, sort, numeric).map((index) => rows[index]![column]!);

  it("goes up, down, then back to the original order", () => {
    const up = cycleTableSort(null, 0);
    expect(up).toEqual({ column: 0, direction: "up" });
    expect(names(up)).toEqual(["a", "b", "c", ""]);
    const down = cycleTableSort(up, 0);
    expect(down).toEqual({ column: 0, direction: "down" });
    expect(names(down)).toEqual(["c", "b", "a", ""]);
    const original = cycleTableSort(down, 0);
    expect(original).toBeNull();
    expect(tableRowOrder(rows, original, numeric)).toEqual([0, 1, 2, 3]);
  });

  it("starts a different header at up", () => {
    expect(cycleTableSort({ column: 0, direction: "down" }, 1)).toEqual({ column: 1, direction: "up" });
  });

  it("sorts number columns by numeric value, with blanks last and ties stable", () => {
    expect(numeric).toEqual([false, true, true, true, true]);
    const up = cycleTableSort(null, 1);
    expect(names(up, 1)).toEqual(["2", "**2**", "10", ""]);
    expect(names(up, 0)).toEqual(["a", "c", "b", ""]);
    const down = cycleTableSort(up, 1);
    expect(names(down, 1)).toEqual(["10", "2", "**2**", ""]);
    expect(names(down, 0)).toEqual(["b", "a", "c", ""]);
  });

  it("sorts durations, money and percentages by magnitude", () => {
    const time = cycleTableSort(null, 2);
    expect(names(time, 2)).toEqual(["350ms", "1h 33m 03s", "1:33:03", "2h 04m 51s"]);
    const timeDown = cycleTableSort(time, 2);
    // Equal durations (1h 33m 03s and 1:33:03) keep the order the answer wrote.
    expect(names(timeDown, 2)).toEqual(["2h 04m 51s", "1h 33m 03s", "1:33:03", "350ms"]);
    expect(names(cycleTableSort(null, 3), 3)).toEqual(["$0.62", "$0.91", "$1.07", ""]);
    expect(names(cycleTableSort(null, 4), 4)).toEqual(["33.5%", "41%", "n/a", ""]);
    const shareDown = cycleTableSort({ column: 4, direction: "up" }, 4);
    expect(names(shareDown, 4)).toEqual(["41%", "33.5%", "n/a", ""]);
  });

  it("sorts sizes and ratios by magnitude", () => {
    const sized = [["a", "1 MB"], ["b", "64 KB"], ["c", "512 KB"], ["d", "27/30"], ["e", "1/2"]];
    expect(numberColumns(sized, 2)[1]).toBe(true);
    const up = { column: 1, direction: "up" as const };
    // Sizes and a ratio are not one column together; check each shape on its own.
    const sizes = sized.slice(0, 3);
    expect(tableRowOrder(sizes, up, numberColumns(sizes, 2)).map((index) => sizes[index]![1])).toEqual(["64 KB", "512 KB", "1 MB"]);
    const ratios = sized.slice(3);
    expect(tableRowOrder(ratios, up, numberColumns(ratios, 2)).map((index) => ratios[index]![1])).toEqual(["1/2", "27/30"]);
    const signed = [["a", "−3"], ["b", "+12"], ["c", "-4.5%"], ["d", "1e-6"], ["e", "€1,200"]];
    expect(tableRowOrder(signed, up, numberColumns(signed, 2)).map((index) => signed[index]![1])).toEqual(["-4.5%", "−3", "1e-6", "+12", "€1,200"]);
  });
});

describe("table actions in an answer", () => {
  const text = "| A | B |\n|---|---|\n| a | 2 |\n| b | 10 |";

  it("adds Copy CSV and Open only when the look is on", () => {
    expect(render(text, false)).not.toContain("Copy CSV");
    expect(render(text, false)).not.toContain(">Open<");
    vi.stubGlobal("window", { agenc: { timeline: true } });
    expect(render(text, false)).not.toContain("Copy CSV");
    const html = render(text, true);
    expect(html).toContain('<div class="md-table-wrap"><div class="md-table-scroll"><table>');
    expect(html).toContain('<div class="md-table-actions"><button type="button">Copy CSV</button><button type="button">Open</button></div>');
    expect(html).not.toContain("md-table-view");
  });
});
