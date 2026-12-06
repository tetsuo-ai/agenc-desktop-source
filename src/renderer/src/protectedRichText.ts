/** Offsets stay in the original string: display-only transforms never rewrite code or TeX. */
export interface RichDiscoverySegment {
  readonly text: string;
  readonly protected: boolean;
}

function escaped(source: string, index: number): boolean {
  let count = 0;
  for (let i = index - 1; i >= 0 && source[i] === "\\"; i--) count++;
  return count % 2 === 1;
}

function closeDelimiter(source: string, delimiter: string, start: number): number {
  let cursor = start;
  while (cursor < source.length) {
    const index = source.indexOf(delimiter, cursor);
    if (index < 0) return -1;
    if (!escaped(source, index)) return index;
    cursor = index + delimiter.length;
  }
  return -1;
}

/** Inline backtick filenames intentionally retain the app's existing link-card behavior. */
function codeSpanEnd(source: string, start: number): number | null {
  let size = 1;
  while (source[start + size] === "`") size++;
  let cursor = start + size;
  while (cursor < source.length) {
    const next = source.indexOf("`", cursor);
    if (next < 0) return null;
    let length = 1;
    while (source[next + length] === "`") length++;
    if (length === size) return next + length;
    cursor = next + length;
  }
  return null;
}

/** Dollar characters in an actual Markdown link/path are not equation delimiters. */
function linkEnd(source: string, start: number): number | null {
  let cursor = start + (source[start] === "!" ? 1 : 0);
  if (source[cursor] !== "[") return null;
  let brackets = 1;
  cursor++;
  while (cursor < source.length && brackets > 0) {
    if (source[cursor] === "\\") { cursor += 2; continue; }
    if (source[cursor] === "[") brackets++;
    if (source[cursor] === "]") brackets--;
    if (brackets > 8) return null;
    cursor++;
  }
  if (brackets > 0 || source[cursor] !== "(") return null;
  let parentheses = 1;
  cursor++;
  while (cursor < source.length && parentheses > 0) {
    if (source[cursor] === "\\") { cursor += 2; continue; }
    if (source[cursor] === "(") parentheses++;
    if (source[cursor] === ")") parentheses--;
    if (parentheses > 8) return null;
    cursor++;
  }
  return parentheses === 0 ? cursor : null;
}

function mathSegments(source: string): RichDiscoverySegment[] {
  const segments: RichDiscoverySegment[] = [];
  let cursor = 0;
  let start = 0;
  while (cursor < source.length) {
    if (source.startsWith("\\\\", cursor)) { cursor += 2; continue; }
    if (escaped(source, cursor)) { cursor++; continue; }
    if (source[cursor] === "`") {
      const end = codeSpanEnd(source, cursor);
      if (end !== null) cursor = end;
      else while (source[cursor] === "`") cursor++;
      continue;
    }
    if (source.startsWith("https://", cursor) || source.startsWith("http://", cursor)) {
      while (cursor < source.length && !/[\s<>()\[\]"'`]/.test(source[cursor])) cursor++;
      continue;
    }
    if (source[cursor] === "[" || (source[cursor] === "!" && source[cursor + 1] === "[")) {
      const end = linkEnd(source, cursor);
      if (end !== null) { cursor = end; continue; }
    }
    const display = source.startsWith("$$", cursor) ? "$$" : source.startsWith("\\[", cursor) ? "\\[" : null;
    const inline = source.startsWith("\\(", cursor) ? "\\(" : source[cursor] === "$" && source[cursor - 1] !== "$" && source[cursor + 1] !== "$" ? "$" : null;
    const opening = display ?? inline;
    if (opening === null) { cursor++; continue; }
    const closing = opening === "\\[" ? "\\]" : opening === "\\(" ? "\\)" : opening;
    const close = closeDelimiter(source, closing, cursor + opening.length);
    // Single dollars are ambiguous with prices. Match the renderer's completed
    // inline-math rule; explicit \(, \[ and $$ remain protected while streaming.
    if (opening === "$") {
      const body = source.slice(cursor + 1, close < 0 ? source.length : close);
      if (close < 0 || !body.trim() || /^\s|\s$/.test(body) || body.includes("\n") || /\d/.test(source[close + 1] ?? "")) {
        cursor++;
        continue;
      }
    }
    const end = close < 0 ? source.length : close + closing.length;
    if (cursor > start) segments.push({ text: source.slice(start, cursor), protected: false });
    segments.push({ text: source.slice(cursor, end), protected: true });
    cursor = end;
    start = end;
  }
  if (start < source.length) segments.push({ text: source.slice(start), protected: false });
  return segments;
}

/**
 * Fence markers, indentation, CRLFs, and incomplete tails stay byte-for-byte
 * intact. Longer outer fences may contain shorter examples without closing.
 */
export function richDiscoverySegments(source: string): readonly RichDiscoverySegment[] {
  const segments: RichDiscoverySegment[] = [];
  let plainStart = 0;
  let cursor = 0;
  let fence: { start: number; marker: string; length: number; quoteDepth: number } | null = null;
  while (cursor < source.length) {
    const newline = source.indexOf("\n", cursor);
    const end = newline < 0 ? source.length : newline + 1;
    const line = source.slice(cursor, newline < 0 ? source.length : newline).replace(/\r$/, "");
    // Quoted examples are still examples, even when a simpler renderer falls
    // back to displaying their blockquote text instead of a nested code block.
    const quote = /^ {0,3}(?:>[ \t]?)+/.exec(line)?.[0] ?? "";
    const quoteDepth = (quote.match(/>/g) ?? []).length;
    const unquoted = line.slice(quote.length);
    if (fence !== null) {
      const close = quoteDepth === fence.quoteDepth
        ? /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(unquoted)
        : null;
      if (close && close[1][0] === fence.marker && close[1].length >= fence.length) {
        segments.push({ text: source.slice(fence.start, end), protected: true });
        fence = null;
        plainStart = end;
      }
    } else {
      const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(unquoted);
      if (open && (open[1][0] !== "`" || !open[2].includes("`"))) {
        if (cursor > plainStart) segments.push(...mathSegments(source.slice(plainStart, cursor)));
        fence = { start: cursor, marker: open[1][0], length: open[1].length, quoteDepth };
      }
    }
    cursor = end;
  }
  if (fence !== null) segments.push({ text: source.slice(fence.start), protected: true });
  else if (plainStart < source.length) segments.push(...mathSegments(source.slice(plainStart)));
  return segments;
}

export function discoveryProseFrom(source: string): readonly string[] {
  return richDiscoverySegments(source).filter((segment) => !segment.protected).map((segment) => segment.text);
}

/** Trims only outer prose; never trims the final newline or spacing of a protected block. */
export function transformDiscoveryProse(source: string, transform: (text: string) => string): string {
  const segments = richDiscoverySegments(source);
  return segments.map((segment, index) => {
    if (segment.protected) return segment.text;
    let text = transform(segment.text);
    if (index === 0) text = text.trimStart();
    if (index === segments.length - 1) text = text.trimEnd();
    return text;
  }).join("");
}
