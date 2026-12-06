import { proseBlocks } from "./markdownBlocks.js";
import { isFenceClose, matchFenceOpen, splitRichTextBlocks, type RichTextBlock } from "./richText.js";

export interface MarkdownStream {
  readonly source: string;
  readonly blocks: readonly RichTextBlock[];
  readonly stableEnd: number;
  readonly stableCount: number;
}

// Only resume at a complete line. A closing fence at EOF can still gain a
// suffix that makes it ordinary code. A snapshot can also replace any prefix.
export function parseMarkdownStream(source: string, previous?: MarkdownStream): MarkdownStream {
  const reuse = previous && source.startsWith(previous.source);
  let start = reuse ? previous.stableEnd : 0;
  const blocks = reuse ? previous.blocks.slice(0, previous.stableCount) : [];
  let fence: ReturnType<typeof matchFenceOpen> = null;
  let ambiguous = false;
  const flush = (end: number): void => {
    if (end > start) {
      for (const block of splitRichTextBlocks(source.slice(start, end))) {
        if (block.type !== "text") blocks.push(block);
        else {
          for (const text of proseBlocks(block.text)) blocks.push({ ...block, text });
        }
      }
    }
  };
  const seal = (end: number, contentEnd = end): void => {
    flush(contentEnd);
    start = end;
    ambiguous = false;
  };
  for (let at = start; at < source.length;) {
    const newline = source.indexOf("\n", at);
    if (newline < 0) break;
    const line = source.slice(at, newline);
    if (fence) {
      if (isFenceClose(line, fence)) {
        seal(newline + 1);
        fence = null;
      }
    } else {
      fence = matchFenceOpen(line);
      if (fence) seal(at, at - 1);
      // In prose, a later delimiter can change how earlier display math is
      // interpreted. Keep that region together until the canonical fence cut.
      else if (!line.trim() && !ambiguous) seal(newline + 1);
      else if (/[`\[$]/.test(line)) ambiguous = true;
    }
    at = newline + 1;
  }
  const stableCount = blocks.length;
  flush(source.length);
  return { source, blocks, stableEnd: start, stableCount };
}
