/**
 * The `|---|:--:|` row that turns the line above it into a table header:
 * cells of dashes with optional alignment colons, between optional outer
 * pipes. A scan, not a regex, so a hostile line cannot make it backtrack.
 */
function isTableRule(line: string): boolean {
  let body = line.trim();
  if (body.startsWith("|")) body = body.slice(1);
  if (body.endsWith("|")) body = body.slice(0, -1);
  if (body.length === 0) return false;
  for (const raw of body.split("|")) {
    const cell = raw.trim();
    const start = cell.startsWith(":") ? 1 : 0;
    const end = cell.length > start && cell.endsWith(":") ? cell.length - 1 : cell.length;
    if (end <= start) return false;
    for (let index = start; index < end; index += 1) if (cell[index] !== "-") return false;
  }
  return true;
}

export function isTableAt(lines: readonly string[], index: number): boolean {
  const header = lines[index];
  const rule = lines[index + 1];
  if (header === undefined || rule === undefined) return false;
  if (!header.includes("|") || !isTableRule(rule)) return false;
  // A rule with a single cell and no pipes is a horizontal rule, not a table.
  return rule.includes("|");
}

export const markdownLine = {
  heading: /^(#{1,6})\s+(.*)$/,
  bullet: /^\s*[-*•]\s+(.*)$/,
  ordered: /^\s*\d+[.)]\s+(.*)$/,
  quote: /^>\s?(.*)$/,
  horizontalRule: /^\s*(-{3,}|\*{3,}|_{3,})\s*$/,
};

// Keep the first list marker's grouping and the table parser's one-line lookahead.
export function proseBlocks(text: string): string[] {
  const lines = text.split("\n");
  const blocks: string[] = [];
  let start = 0;
  let group: "list" | "paragraph" | undefined;
  const flush = (end: number): void => {
    if (group) blocks.push(lines.slice(start, end).join("\n"));
    group = undefined;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) {
      flush(i);
    } else if (isTableAt(lines, i)) {
      flush(i);
      const header = i;
      i++;
      while (i + 1 < lines.length && lines[i + 1].includes("|")) i++;
      blocks.push(lines.slice(header, i + 1).join("\n"));
    } else if (markdownLine.heading.test(line) || markdownLine.quote.test(line) || markdownLine.horizontalRule.test(line)) {
      flush(i);
      blocks.push(line);
    } else {
      const next = markdownLine.bullet.test(line) || markdownLine.ordered.test(line) ? "list" : "paragraph";
      if (next !== group) {
        flush(i);
        start = i;
        group = next;
      }
    }
  }
  flush(lines.length);
  return blocks;
}
