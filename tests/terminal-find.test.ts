import { describe, expect, it, vi } from "vitest";
vi.mock("@xterm/xterm", () => ({ Terminal: class {} }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class {} }));
import {
  TerminalFindState,
  findTerminalMatches,
  terminalFindKeyAction,
  type TerminalFindBuffer,
} from "../src/renderer/src/components/terminalFind.js";
import { TerminalPaneRegistry } from "../src/renderer/src/components/TerminalPane.js";

/**
 * A synthetic xterm buffer: rows of text, each optionally the wrapped
 * continuation of the row above. Cells mirror xterm's own layout — a wide
 * glyph is a width-2 cell plus a width-0 continuation, a combining
 * sequence or emoji is one cell holding several UTF-16 units — so match
 * coordinates are asserted in buffer cells, not string offsets. A row may
 * also give its cells explicitly, for blank wrap padding a printed space
 * never produces.
 */
interface SyntheticCell { readonly chars: string; readonly width: number }
function cellsOf(text: string): SyntheticCell[] {
  const cells: SyntheticCell[] = [];
  const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text);
  for (const { segment } of graphemes) {
    const wide = [...segment].some(char => {
      const code = char.codePointAt(0)!;
      return code >= 0x1100 && (code <= 0x115f || code >= 0x2e80);
    });
    cells.push({ chars: segment, width: wide ? 2 : 1 });
    if (wide) cells.push({ chars: "", width: 0 });
  }
  return cells;
}
function syntheticBuffer(rows: readonly {
  text?: string;
  cells?: readonly SyntheticCell[];
  wrapped?: boolean;
}[]): TerminalFindBuffer {
  const lines = rows.map(row => row.cells ?? cellsOf(row.text ?? ""));
  return {
    length: rows.length,
    getLine: y => {
      const row = rows[y];
      const cells = lines[y];
      if (row === undefined || cells === undefined) return undefined;
      return {
        isWrapped: row.wrapped ?? false,
        length: cells.length,
        getCell: x => {
          const cell = cells[x];
          if (cell === undefined) return undefined;
          return { getChars: () => cell.chars, getWidth: () => cell.width };
        },
      };
    },
  };
}

const key = (partial: Partial<Parameters<typeof terminalFindKeyAction>[0]>) => ({
  key: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...partial,
});

describe("find in terminal scrollback", () => {
  it("keeps printed trailing spaces but excludes unwritten padding after CRLF", () => {
    const padding = { chars: "", width: 1 };
    const buffer = syntheticBuffer([
      { cells: [...cellsOf("log 1  "), ...Array.from({ length: 5 }, () => padding)] },
      { cells: Array.from({ length: 12 }, () => padding) },
    ]);
    expect(findTerminalMatches(buffer, "1  ")).toEqual([{ line: 0, column: 4, length: 3 }]);
    expect(findTerminalMatches(buffer, "1   ")).toEqual([]);
  });

  it("matches literal text repeatedly, case-insensitively, with position and total", () => {
    const buffer = syntheticBuffer([
      { text: "$ npm run build" },
      { text: "error: missing module" },
      { text: "warning: retrying" },
      { text: "Error: missing module again" },
      { text: "error error" },
    ]);
    const state = new TerminalFindState();
    expect(state.search(buffer, "error")).toEqual({ line: 1, column: 0, length: 5 });
    expect(state.label).toBe("1 of 4");
    expect(state.step(1)).toEqual({ line: 3, column: 0, length: 5 });
    expect(state.label).toBe("2 of 4");
    expect(state.step(1)).toEqual({ line: 4, column: 0, length: 5 });
    expect(state.step(1)).toEqual({ line: 4, column: 6, length: 5 });
    expect(state.label).toBe("4 of 4");
    // Previous and Next wrap at both ends.
    expect(state.step(1)).toEqual({ line: 1, column: 0, length: 5 });
    expect(state.step(-1)).toEqual({ line: 4, column: 6, length: 5 });
    expect(state.label).toBe("4 of 4");
  });

  it("treats the query as literal text, not a pattern", () => {
    const buffer = syntheticBuffer([
      { text: "a.c and abc and a*c" },
    ]);
    expect(findTerminalMatches(buffer, "a.c")).toEqual([{ line: 0, column: 0, length: 3 }]);
    expect(findTerminalMatches(buffer, "a*c")).toEqual([{ line: 0, column: 16, length: 3 }]);
  });

  it("matches across wrapped rows and reports where the match starts", () => {
    const buffer = syntheticBuffer([
      { text: "building module-very-long-name-" },
      { text: "with-error-inside.ts", wrapped: true },
      { text: "done" },
    ]);
    // The needle spans the wrap boundary.
    expect(findTerminalMatches(buffer, "name-with-error")).toEqual([
      { line: 0, column: 26, length: 15 },
    ]);
    // A needle wholly inside the wrapped row reports that row.
    expect(findTerminalMatches(buffer, "error")).toEqual([
      { line: 1, column: 5, length: 5 },
    ]);
    // Trailing padding on the final row is not searchable text.
    const padded = syntheticBuffer([{
      cells: [...cellsOf("short"), ...Array.from({ length: 3 }, () => ({ chars: "", width: 1 }))],
    }]);
    expect(findTerminalMatches(padded, "t   ")).toEqual([]);
  });

  it("reports no matches and steps nowhere", () => {
    const buffer = syntheticBuffer([{ text: "all quiet" }]);
    const state = new TerminalFindState();
    expect(state.search(buffer, "error")).toBeNull();
    expect(state.label).toBe("No matches");
    expect(state.step(1)).toBeNull();
    expect(state.step(-1)).toBeNull();
    expect(state.search(buffer, "")).toBeNull();
    expect(state.label).toBe("");
  });

  it("clears stale results when the buffer changes under it", () => {
    const state = new TerminalFindState();
    const before = syntheticBuffer([
      { text: "error one" },
      { text: "error two" },
      { text: "error three" },
    ]);
    state.search(before, "error");
    state.step(1);
    state.step(1);
    expect(state.label).toBe("3 of 3");
    // The shell cleared and rewrote the scrollback: old positions must
    // not survive, and the reader clamps to what remains.
    const after = syntheticBuffer([{ text: "error only" }]);
    expect(state.refresh(after)).toEqual({ line: 0, column: 0, length: 5 });
    expect(state.label).toBe("1 of 1");
    const gone = syntheticBuffer([{ text: "clean now" }]);
    expect(state.refresh(gone)).toBeNull();
    expect(state.label).toBe("No matches");
    expect(state.matches).toEqual([]);
  });

  it("searches only the buffer it is given, so a tab switch starts clean", () => {
    const tabA = syntheticBuffer([{ text: "error in a" }, { text: "error again" }]);
    const tabB = syntheticBuffer([{ text: "nothing here" }]);
    const state = new TerminalFindState();
    state.search(tabA, "error");
    expect(state.label).toBe("1 of 2");
    // The pane closes find on a tab switch; the cleared state carries no
    // positions from the previous tab into the next search.
    state.clear();
    expect(state.current).toBeNull();
    expect(state.label).toBe("");
    expect(state.search(tabB, "error")).toBeNull();
    expect(state.label).toBe("No matches");
  });


  it("reports cell coordinates after wide glyphs, not string offsets", () => {
    // 界 occupies cells 0-1, so "error" starts at cell 3, not offset 2,
    // and searching 界 itself selects both of its cells.
    const buffer = syntheticBuffer([{ text: "界 error 界" }]);
    expect(findTerminalMatches(buffer, "error")).toEqual([
      { line: 0, column: 3, length: 5 },
    ]);
    expect(findTerminalMatches(buffer, "界")).toEqual([
      { line: 0, column: 0, length: 2 },
      { line: 0, column: 9, length: 2 },
    ]);
  });

  it("keeps combining sequences and emoji in their single cells", () => {
    // café with a combining accent is 4 cells; the emoji is one width-2
    // cell at column 5, so "error" starts at cell 8.
    const buffer = syntheticBuffer([{ text: "cafe\u0301 \u{1f600} error" }]);
    expect(findTerminalMatches(buffer, "cafe\u0301")).toEqual([
      { line: 0, column: 0, length: 4 },
    ]);
    expect(findTerminalMatches(buffer, "\u{1f600}")).toEqual([
      { line: 0, column: 5, length: 2 },
    ]);
    expect(findTerminalMatches(buffer, "error")).toEqual([
      { line: 0, column: 8, length: 5 },
    ]);
  });

  it("maps matches back to cells when case folding expands a character", () => {
    // İ folds to "i" + combining dot above: two UTF-16 units from one
    // cell. Neither the match on it nor the text after it may shift.
    const buffer = syntheticBuffer([{ text: "\u0130 error \u0130STANBUL" }]);
    expect(findTerminalMatches(buffer, "i\u0307")).toEqual([
      { line: 0, column: 0, length: 1 },
      { line: 0, column: 8, length: 1 },
    ]);
    expect(findTerminalMatches(buffer, "\u0130")).toEqual([
      { line: 0, column: 0, length: 1 },
      { line: 0, column: 8, length: 1 },
    ]);
    expect(findTerminalMatches(buffer, "error")).toEqual([
      { line: 0, column: 2, length: 5 },
    ]);
    expect(findTerminalMatches(buffer, "i\u0307stanbul")).toEqual([
      { line: 0, column: 8, length: 8 },
    ]);
    // Greek final sigma: typed either way, the word still matches.
    const greek = syntheticBuffer([{ text: "\u039f\u0394\u039f\u03a3 error" }]);
    expect(findTerminalMatches(greek, "\u03bf\u03b4\u03bf\u03c2")).toEqual([
      { line: 0, column: 0, length: 4 },
    ]);
    expect(findTerminalMatches(greek, "error")).toEqual([
      { line: 0, column: 5, length: 5 },
    ]);
  });

  it("matches across a wrapped line that carries wide glyphs", () => {
    const buffer = syntheticBuffer([
      { text: "error-\u754c-" },
      { text: "tail error", wrapped: true },
    ]);
    // The needle spans the wrap: 界 (2 cells) + "-" + "tail" from cell 6.
    expect(findTerminalMatches(buffer, "\u754c-tail")).toEqual([
      { line: 0, column: 6, length: 7 },
    ]);
    expect(findTerminalMatches(buffer, "error")).toEqual([
      { line: 0, column: 0, length: 5 },
      { line: 1, column: 5, length: 5 },
    ]);
  });

  it("crosses wrap padding left by a wide glyph, keeps printed spaces", () => {
    // A wide glyph that does not fit leaves a blank padding cell at the
    // wrap boundary; it is not text, but a spanning selection crosses it.
    const padded = syntheticBuffer([
      { cells: [
        { chars: "a", width: 1 }, { chars: "b", width: 1 },
        { chars: "c", width: 1 }, { chars: "d", width: 1 },
        { chars: "", width: 1 },
      ] },
      { text: "\u754c error", wrapped: true },
    ]);
    expect(findTerminalMatches(padded, "d\u754c")).toEqual([
      { line: 0, column: 3, length: 4 },
    ]);
    expect(findTerminalMatches(padded, "error")).toEqual([
      { line: 1, column: 3, length: 5 },
    ]);
    // Printed spaces at a wrap boundary are text and stay searchable.
    const spaced = syntheticBuffer([
      { text: "ab   " },
      { text: "cd", wrapped: true },
    ]);
    expect(findTerminalMatches(spaced, "b   c")).toEqual([
      { line: 0, column: 1, length: 5 },
    ]);
  });

  it("refreshes onto reflowed coordinates after a resize rewraps the line", () => {
    const state = new TerminalFindState();
    const wide = syntheticBuffer([{ text: "xxxx error" }]);
    expect(state.search(wide, "error")).toEqual({ line: 0, column: 5, length: 5 });
    // The pane narrowed: the same logical line now wraps before the match.
    const narrow = syntheticBuffer([
      { text: "xxxx " },
      { text: "error", wrapped: true },
    ]);
    expect(state.refresh(narrow)).toEqual({ line: 1, column: 0, length: 5 });
    expect(state.label).toBe("1 of 1");
    // And widening again moves it back.
    expect(state.refresh(wide)).toEqual({ line: 0, column: 5, length: 5 });
  });

  it("owns the find keys and leaves the rest to the shell", () => {
    // Open: Ctrl+F off macOS, Cmd+F on it; the other modifier is the shell's.
    expect(terminalFindKeyAction(key({ key: "f", ctrlKey: true }), false, "linux")).toBe("open");
    expect(terminalFindKeyAction(key({ key: "f", metaKey: true }), false, "darwin")).toBe("open");
    expect(terminalFindKeyAction(key({ key: "f", metaKey: true }), false, "linux")).toBeNull();
    expect(terminalFindKeyAction(key({ key: "f", ctrlKey: true, shiftKey: true }), false, "linux")).toBeNull();
    // While open: Escape closes, Enter walks, Shift+Enter walks back.
    expect(terminalFindKeyAction(key({ key: "Escape" }), true, "linux")).toBe("close");
    expect(terminalFindKeyAction(key({ key: "Enter" }), true, "linux")).toBe("next");
    expect(terminalFindKeyAction(key({ key: "Enter", shiftKey: true }), true, "linux")).toBe("previous");
    // While closed, Escape and Enter belong to the shell; typing always does.
    expect(terminalFindKeyAction(key({ key: "Escape" }), false, "linux")).toBeNull();
    expect(terminalFindKeyAction(key({ key: "Enter" }), false, "linux")).toBeNull();
    expect(terminalFindKeyAction(key({ key: "e" }), true, "linux")).toBeNull();
    expect(terminalFindKeyAction(key({ key: "c", ctrlKey: true }), true, "linux")).toBeNull();
  });

  it("creates or closes no terminal across a find session", async () => {
    // PTY input is asserted where it can actually happen: the mounted
    // pane test spies on the real IPC surface during keyboard find.
    const api = {
      terminalList: vi.fn(async () => []),
      terminalStart: vi.fn(async () => ({ ok: true })),
      terminalKill: vi.fn(async () => {}),
      onTerminalOpened: () => () => {},
      onTerminalClosed: () => () => {},
    };
    const registry = new TerminalPaneRegistry(
      api as unknown as ConstructorParameters<typeof TerminalPaneRegistry>[0], "/project");
    const disconnect = registry.connect(() => {});
    for (let i = 0; i < 5; i++) await Promise.resolve();
    const startsBefore = api.terminalStart.mock.calls.length;
    const tabsBefore = registry.snapshot.tabs.map(tab => tab.id);

    // A full find session: open, type, walk both ways, refresh, close.
    const buffer = syntheticBuffer([{ text: "error one" }, { text: "error two" }]);
    const state = new TerminalFindState();
    expect(terminalFindKeyAction(key({ key: "f", ctrlKey: true }), false, "linux")).toBe("open");
    state.search(buffer, "error");
    expect(terminalFindKeyAction(key({ key: "Enter" }), true, "linux")).toBe("next");
    state.step(1);
    state.step(-1);
    state.refresh(buffer);
    expect(terminalFindKeyAction(key({ key: "Escape" }), true, "linux")).toBe("close");
    state.clear();

    expect(api.terminalStart.mock.calls.length).toBe(startsBefore);
    expect(api.terminalKill).not.toHaveBeenCalled();
    expect(registry.snapshot.tabs.map(tab => tab.id)).toEqual(tabsBefore);
    disconnect();
  });
});
