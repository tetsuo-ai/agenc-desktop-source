/** Presentation-only parsing. Never changes the stored transcript or executes a fence. */
export interface RichTextBlock {
  readonly type: "text" | "code" | "math";
  readonly text: string;
  readonly lang?: string;
  readonly complete: boolean;
}

export function isEscaped(text: string, index: number): boolean {
  let slashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i -= 1) slashes += 1;
  return slashes % 2 === 1;
}

function closingDelimiter(text: string, delimiter: string, start: number): number {
  let cursor = start;
  while (cursor < text.length) {
    const index = text.indexOf(delimiter, cursor);
    if (index < 0) return -1;
    if (!isEscaped(text, index)) return index;
    cursor = index + delimiter.length;
  }
  return -1;
}

function firstAtOrAfter(sorted: readonly number[], from: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sorted[middle]! < from) low = middle + 1;
    else high = middle;
  }
  return low < sorted.length ? sorted[low]! : -1;
}

interface BacktickRuns {
  readonly starts: readonly number[];
  readonly ends: readonly number[];
  readonly byLength: ReadonlyMap<number, readonly number[]>;
}

/**
 * Remembers what forward searches in one text found. The parsers try each
 * construct at every position, and an attempt that searched forward from
 * scratch made a run of unmatched openers (`[`, `\(`, backticks) cost
 * quadratic time: a hostile plan within the preview cap froze the renderer
 * for a second. With a scan each part of the text is searched once. Results
 * are exactly those of the plain searches.
 */
export class InlineScan {
  readonly #text: string;
  #bracket: { readonly from: number; readonly at: number } | null = null;
  #targetStop: { readonly from: number; readonly at: number } | null = null;
  readonly #closers = new Map<string, { readonly from: number; readonly at: number }>();
  #runs: BacktickRuns | null = null;

  constructor(text: string) {
    this.#text = text;
  }

  /** The first `]` at or after `from`, or -1. */
  closeBracket(from: number): number {
    const known = this.#bracket;
    if (known !== null && known.from <= from && (known.at < 0 || from <= known.at)) return known.at;
    const at = this.#text.indexOf("]", from);
    this.#bracket = { from, at };
    return at;
  }

  /** For the `]` at `close`: the `)` ending a following `(target)`, or -1. */
  linkTargetEnd(close: number): number {
    if (this.#text[close + 1] !== "(") return -1;
    const stop = this.#firstTargetStop(close + 2);
    return stop > close + 2 && this.#text[stop] === ")" ? stop : -1;
  }

  /** The first `)` or white space at or after `from`, or the text's end. */
  #firstTargetStop(from: number): number {
    const known = this.#targetStop;
    if (known !== null && known.from <= from && from <= known.at) return known.at;
    const target = /[^)\s]*/y;
    target.lastIndex = from;
    const at = from + (target.exec(this.#text)?.[0].length ?? 0);
    this.#targetStop = { from, at };
    return at;
  }

  /**
   * The first unescaped `delimiter` at or after `from`, or -1. Only for
   * delimiters that cannot overlap themselves (`$`, `\)`).
   */
  closer(delimiter: string, from: number): number {
    const known = this.#closers.get(delimiter);
    if (known !== undefined && known.from <= from && (known.at < 0 || from <= known.at)) return known.at;
    const at = closingDelimiter(this.#text, delimiter, from);
    this.#closers.set(delimiter, { from, at });
    return at;
  }

  #runTable(): BacktickRuns {
    if (this.#runs !== null) return this.#runs;
    const starts: number[] = [];
    const ends: number[] = [];
    const byLength = new Map<number, number[]>();
    const runs = /`+/g;
    let run: RegExpExecArray | null;
    while ((run = runs.exec(this.#text)) !== null) {
      starts.push(run.index);
      ends.push(run.index + run[0].length);
      const sameLength = byLength.get(run[0].length);
      if (sameLength === undefined) byLength.set(run[0].length, [run.index]);
      else sameLength.push(run.index);
    }
    this.#runs = { starts, ends, byLength };
    return this.#runs;
  }

  /** Where the run of backticks holding `index` ends, or `index` itself. */
  backtickRunEnd(index: number): number {
    const { starts, ends } = this.#runTable();
    let low = 0;
    let high = starts.length - 1;
    let found = -1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (starts[middle]! <= index) {
        found = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    return found >= 0 && index < ends[found]! ? ends[found]! : index;
  }

  /** The start of the first run of exactly `length` backticks at or after `from`. */
  backtickRunFrom(length: number, from: number): number {
    const sameLength = this.#runTable().byLength.get(length);
    return sameLength === undefined ? -1 : firstAtOrAfter(sameLength, from);
  }
}

export function inlineCodeAt(
  text: string,
  index: number,
  scan: InlineScan = new InlineScan(text),
): { text: string; end: number } | null {
  if (text[index] !== "`" || isEscaped(text, index)) return null;
  // The opening is the rest of its run; the code closes at the next run of
  // exactly that length.
  const opened = scan.backtickRunEnd(index);
  const length = opened - index;
  const close = scan.backtickRunFrom(length, opened);
  return close < 0 ? null : { text: text.slice(opened, close), end: close + length };
}

/** A `[label](target)` starting at `index`, matched as the renderer always did. */
export function markdownLinkAt(
  text: string,
  index: number,
  scan: InlineScan,
  allowEmptyLabel = false,
): { readonly label: string; readonly target: string; readonly end: number } | null {
  if (text[index] !== "[") return null;
  const close = scan.closeBracket(index + 1);
  if (close < 0 || (!allowEmptyLabel && close === index + 1)) return null;
  const end = scan.linkTargetEnd(close);
  return end < 0
    ? null
    : { label: text.slice(index + 1, close), target: text.slice(close + 2, end), end: end + 1 };
}

/** Explicit inline TeX, leaving ordinary dollar amounts and code alone. */
export function inlineMathAt(
  text: string,
  index: number,
  scan?: InlineScan,
): { text: string; end: number } | null {
  // The cheap character checks first: checking for an escape at every
  // position of a long run of backslashes was quadratic.
  const parenthesized = text.startsWith("\\(", index);
  if (!parenthesized && (text[index] !== "$" || text[index + 1] === "$" || text[index - 1] === "$")) return null;
  if (isEscaped(text, index)) return null;
  const start = index + (parenthesized ? 2 : 1);
  const delimiter = parenthesized ? "\\)" : "$";
  const close = scan === undefined ? closingDelimiter(text, delimiter, start) : scan.closer(delimiter, start);
  if (close < 0 || close - start > 8192) return null;
  const body = text.slice(start, close);
  if (!body.trim() || body.includes("\n")) return null;
  if (!parenthesized && (/^\s|\s$/.test(body) || /\d/.test(text[close + 1] ?? ""))) return null;
  return { text: body, end: close + (parenthesized ? 2 : 1) };
}

function splitDisplayMath(text: string): RichTextBlock[] {
  const blocks: RichTextBlock[] = [];
  const scan = new InlineScan(text);
  let start = 0;
  let cursor = 0;
  let count = 0;
  while (cursor < text.length && count < 128) {
    // Do not interpret examples inside an inline code span.
    if (text[cursor] === "`" && !isEscaped(text, cursor)) {
      const code = inlineCodeAt(text, cursor, scan);
      cursor = code === null ? scan.backtickRunEnd(cursor) : code.end;
      continue;
    }
    // A URL or Markdown link (or image) is one token, not a display-math container.
    const bracket = text[cursor] === "[" ? cursor : text[cursor] === "!" && text[cursor + 1] === "[" ? cursor + 1 : -1;
    const linkEnd = bracket < 0 ? -1 : markdownLinkAt(text, bracket, scan, true)?.end ?? -1;
    const url = linkEnd < 0 && text[cursor] === "h" ? /^https?:\/\/\S+/.exec(text.slice(cursor)) : null;
    const tokenEnd = linkEnd >= 0 ? linkEnd : url !== null ? cursor + url[0].length : -1;
    if (tokenEnd >= 0 && !isEscaped(text, cursor)) { cursor = tokenEnd; continue; }
    const open = text.startsWith("$$", cursor) ? "$$" : text.startsWith("\\[", cursor) ? "\\[" : null;
    if (open === null || isEscaped(text, cursor)) { cursor += 1; continue; }
    const close = open === "$$" ? "$$" : "\\]";
    const end = closingDelimiter(text, close, cursor + open.length);
    if (cursor > start) blocks.push({ type: "text", text: text.slice(start, cursor), complete: true });
    blocks.push({ type: "math", text: text.slice(cursor + open.length, end < 0 ? text.length : end), complete: end >= 0 });
    count += 1;
    start = end < 0 ? text.length : end + close.length;
    cursor = start;
  }
  if (start < text.length) blocks.push({ type: "text", text: text.slice(start), complete: true });
  return blocks;
}

/**
 * A code fence's opening line: up to 3 leading spaces, then a run of 3 or
 * more identical backticks or tildes, then an info string running to the
 * end of the line. This replaced `/^ {0,3}(`{3,}|~{3,})([^`]*)$/`, which
 * was quadratic on a long run of tildes followed by a backtick (277ms for
 * 29,999 tildes, against 30ms for 10,000): the info string's `[^`]*` can
 * match the same tildes the marker group just matched, so a line that can
 * never match (no split leaves the backtick for anything to consume) still
 * retried every split between the two groups before giving up. A single
 * forward scan gives the same accept/reject result, since the marker run
 * is always the maximal run of one character starting right after the
 * leading spaces, and the info string is whatever follows it, with no
 * backtick allowed anywhere in it for either marker.
 */
export function matchFenceOpen(line: string): { readonly marker: string; readonly length: number; readonly info: string } | null {
  let spaces = 0;
  while (spaces < line.length && line[spaces] === " ") spaces += 1;
  if (spaces > 3) return null;
  const marker = line[spaces];
  if (marker !== "`" && marker !== "~") return null;
  let end = spaces + 1;
  while (end < line.length && line[end] === marker) end += 1;
  const length = end - spaces;
  if (length < 3) return null;
  const info = line.slice(end);
  if (info.includes("`")) return null;
  return { marker, length, info };
}

export function isFenceClose(line: string, fence: { marker: string; length: number }): boolean {
  const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
  return !!close && close[1][0] === fence.marker && close[1].length >= fence.length;
}

/** Fences close only with the same marker and at least the opening length. */
export function splitRichTextBlocks(source: string): RichTextBlock[] {
  const blocks: RichTextBlock[] = [];
  let text: string[] = [];
  let code: string[] = [];
  let fence: { marker: string; length: number; lang: string } | null = null;
  const flush = (): void => {
    if (text.length) blocks.push(...splitDisplayMath(text.join("\n")));
    text = [];
  };
  for (const line of source.split("\n")) {
    if (fence !== null) {
      if (isFenceClose(line, fence)) {
        blocks.push({ type: "code", text: code.join("\n"), lang: fence.lang, complete: true });
        fence = null; code = [];
      } else code.push(line);
    } else {
      const open = matchFenceOpen(line);
      if (open) {
        flush();
        fence = { marker: open.marker, length: open.length, lang: open.info.trim() };
      } else text.push(line);
    }
  }
  if (fence !== null) blocks.push({ type: "code", text: code.join("\n"), lang: fence.lang, complete: false });
  flush();
  return blocks;
}

/** Markdown links are data; never hand script/data schemes to Chromium. */
export function safeMarkdownHref(href: string): string | null {
  const clean = href.trim();
  if (/[\u0000-\u0020\u007f]/.test(clean) || clean.startsWith("//")) return null;
  if (/^(?:https?:|mailto:|agenc-media:)/i.test(clean) || /^(?:\/|#|\.\/|\.\.\/)/.test(clean)) return clean;
  return null;
}
