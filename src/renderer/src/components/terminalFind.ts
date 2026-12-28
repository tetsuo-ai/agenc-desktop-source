/**
 * Find in the active terminal's scrollback.
 *
 * Pure search over the xterm buffer the view already holds: no PTY input,
 * no terminal creation or closure, and the buffered text is never touched.
 * A match is a buffer line, a column on that line, and a length in cells;
 * the view brings it into sight with scrollToLine + select.
 *
 * Coordinates are buffer cells, never string offsets. The haystack is
 * built cell by cell — a wide glyph is one cell of width 2 plus its
 * width-0 continuation, a combining sequence or emoji is one cell whose
 * text may be several UTF-16 units — and every folded character remembers
 * the cell it came from, so a match span maps back to the exact cells it
 * covers even when case folding expands a character (İ folds to two).
 */

/** The slice of an xterm buffer cell the search reads. */
export interface TerminalFindCell {
  getChars(): string;
  getWidth(): number;
}

/** The slice of an xterm buffer line the search reads. */
export interface TerminalFindLine {
  readonly isWrapped: boolean;
  readonly length: number;
  getCell(x: number): TerminalFindCell | undefined;
}

/** The slice of an xterm buffer the search reads. */
export interface TerminalFindBuffer {
  readonly length: number;
  getLine(y: number): TerminalFindLine | undefined;
}

export interface TerminalFindMatch {
  readonly line: number;
  readonly column: number;
  readonly length: number;
}

/** One buffer cell in a logical line, with the text it contributes. */
interface LogicalCell {
  readonly line: number;
  readonly column: number;
  readonly width: number;
  /** Raw cell chars: "" for a never-written cell, " " for a printed space. */
  readonly chars: string;
  /** Searchable text: the cell's chars, a space for a blank cell, or ""
   * for a wide glyph's continuation and for wrap padding. */
  readonly text: string;
}

/**
 * Case-fold one piece of text for comparison. Folding is per cell on the
 * haystack side, so the final-sigma context rule cannot apply there;
 * folding ς and σ to the same letter on both sides keeps Greek words
 * matching however they were typed.
 */
function fold(text: string): string {
  return text.toLowerCase().replaceAll("ς", "σ");
}

/**
 * Literal, case-insensitive matches in one buffer. Wrapped rows are joined
 * back into their logical line first, so text split by the terminal width
 * still matches, and the hit is reported at the row and cell column where
 * it starts, with a length in cells that covers every cell the match
 * touches — across a wrap, and including wide glyphs at their full width.
 * Overlapping hits are reported once, left to right.
 */
export function findTerminalMatches(
  buffer: TerminalFindBuffer,
  query: string,
): TerminalFindMatch[] {
  const matches: TerminalFindMatch[] = [];
  if (query.length === 0) return matches;
  const needle = fold(query);
  let y = 0;
  while (y < buffer.length) {
    // One logical line: a row plus every wrapped row that continues it.
    const rows: { y: number; line: TerminalFindLine }[] = [];
    let row = buffer.getLine(y);
    if (row === undefined) { y += 1; continue; }
    rows.push({ y, line: row });
    while (y + 1 < buffer.length) {
      const next = buffer.getLine(y + 1);
      if (next === undefined || !next.isWrapped) break;
      y += 1;
      rows.push({ y, line: next });
    }
    y += 1;

    // Flatten the rows into cells. A blank cell reads as a space; a
    // width-0 continuation contributes no text of its own. Only the last
    // row may be trimmed: trailing blanks there are padding, while a
    // wrapped row's cells are part of the line the shell printed — except
    // blank cells at a wrap boundary, which are the padding xterm leaves
    // when a wide glyph does not fit and moves to the next row. Those
    // contribute no text but still count as cells a spanning selection
    // must cross.
    const cells: LogicalCell[] = [];
    rows.forEach(({ y: rowY, line }, rowIndex) => {
      const lastRow = rowIndex === rows.length - 1;
      const rowCells: LogicalCell[] = [];
      for (let x = 0; x < line.length; x += 1) {
        const cell = line.getCell(x);
        if (cell === undefined) continue;
        const chars = cell.getChars();
        const width = cell.getWidth();
        rowCells.push({
          line: rowY,
          column: x,
          width,
          chars,
          text: chars.length > 0 ? chars : width > 0 ? " " : "",
        });
      }
      if (lastRow) {
        // Only unwritten padding may be dropped. Printed spaces are literal.
        let end = rowCells.length;
        while (end > 0 && rowCells[end - 1]!.chars === "") end -= 1;
        rowCells.length = end;
      } else {
        // Wrap padding: trailing never-written cells (no chars, width 1)
        // at the boundary. A printed space keeps its char and stays text.
        for (let i = rowCells.length - 1; i >= 0; i -= 1) {
          const cell = rowCells[i]!;
          if (cell.text !== " " || cell.chars !== "") break;
          rowCells[i] = { ...cell, text: "" };
        }
      }
      cells.push(...rowCells);
    });

    // Fold cell by cell, remembering which cell each folded UTF-16 unit
    // came from. A match found in folded space then maps back to cells,
    // however folding changed the lengths along the way.
    let haystack = "";
    const cellOfUnit: number[] = [];
    cells.forEach((cell, index) => {
      const folded = fold(cell.text);
      haystack += folded;
      for (let i = 0; i < folded.length; i += 1) cellOfUnit.push(index);
    });

    let from = 0;
    for (;;) {
      const at = haystack.indexOf(needle, from);
      if (at === -1) break;
      const startIndex = cellOfUnit[at]!;
      const endIndex = cellOfUnit[at + needle.length - 1]!;
      const start = cells[startIndex]!;
      const end = cells[endIndex]!;
      matches.push({
        line: start.line,
        column: start.column,
        // Cells from the first touched cell through the last, counting a
        // wide final glyph at its full width (its continuation cell is
        // the next cell in the list, so endIndex + width reaches past it).
        length: endIndex + Math.max(1, end.width) - startIndex,
      });
      from = at + Math.max(1, needle.length);
    }
  }
  return matches;
}

/**
 * The find bar's state for one terminal tab. Re-searching after the buffer
 * changes replaces the match list wholesale, so a position on screen never
 * points at text that has scrolled away or been rewritten.
 */
export class TerminalFindState {
  #query = "";
  #matches: readonly TerminalFindMatch[] = [];
  #index = 0;

  get query(): string { return this.#query; }
  get matches(): readonly TerminalFindMatch[] { return this.#matches; }
  get index(): number { return this.#index; }
  get current(): TerminalFindMatch | null {
    return this.#matches[this.#index] ?? null;
  }
  /** "3 of 12", "No matches", or "" before anything is typed. */
  get label(): string {
    if (this.#query.length === 0) return "";
    return this.#matches.length === 0
      ? "No matches"
      : `${this.#index + 1} of ${this.#matches.length}`;
  }

  /** A new query starts at the first match. */
  search(buffer: TerminalFindBuffer, query: string): TerminalFindMatch | null {
    this.#query = query;
    this.#matches = findTerminalMatches(buffer, query);
    this.#index = 0;
    return this.current;
  }

  /**
   * The buffer changed under an open find: recompute from what is there
   * now, keeping the reader on the same match when it survives and
   * clamping to the list that remains when it does not.
   */
  refresh(buffer: TerminalFindBuffer): TerminalFindMatch | null {
    if (this.#query.length === 0) return null;
    const before = this.current;
    this.#matches = findTerminalMatches(buffer, this.#query);
    const same = before === null ? -1 : this.#matches.findIndex(match =>
      match.line === before.line && match.column === before.column);
    this.#index = same >= 0
      ? same
      : Math.min(this.#index, Math.max(0, this.#matches.length - 1));
    return this.current;
  }

  /** Step with wrap-around in both directions. */
  step(delta: 1 | -1): TerminalFindMatch | null {
    if (this.#matches.length === 0) return null;
    const count = this.#matches.length;
    this.#index = (this.#index + delta + count) % count;
    return this.current;
  }

  clear(): void {
    this.#query = "";
    this.#matches = [];
    this.#index = 0;
  }
}

export type TerminalFindKeyAction = "open" | "close" | "next" | "previous";

/**
 * Which keys the find control owns. The platform find shortcut opens it
 * from the terminal; while it is open, Escape closes it and Enter /
 * Shift+Enter walk the matches. Everything else belongs to the input
 * field (or, when closed, to the shell) untouched.
 */
export function terminalFindKeyAction(
  event: {
    readonly key: string;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
    readonly altKey: boolean;
    readonly shiftKey: boolean;
  },
  open: boolean,
  platform: string,
): TerminalFindKeyAction | null {
  const primary = platform === "darwin"
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
  if (primary && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
    return "open";
  }
  if (!open) return null;
  if (event.key === "Escape") return "close";
  if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.altKey) {
    return event.shiftKey ? "previous" : "next";
  }
  return null;
}
