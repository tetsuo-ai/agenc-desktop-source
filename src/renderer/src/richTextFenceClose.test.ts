// Which line of a streamed reply ends a code block. A wrong "yes" shows the rest of the code as text; a wrong "no" swallows the reply.
import { describe, expect, it } from "vitest";
import { isFenceClose, matchFenceOpen, splitRichTextBlocks } from "./richText.js";

const MARKERS = [["backtick", "`", "~"], ["tilde", "~", "`"]] as const;

describe.each(MARKERS)("closing a %s fence", (_name, marker, other) => {
  const fence = { marker, length: 4 };

  it("takes the opening length or a longer one, and no shorter one", () => {
    expect(isFenceClose(marker.repeat(4), fence)).toBe(true);
    expect(isFenceClose(marker.repeat(5), fence)).toBe(true);
    expect(isFenceClose(marker.repeat(40), fence)).toBe(true);
    expect(isFenceClose(marker.repeat(3), fence)).toBe(false);
    expect(isFenceClose(marker.repeat(3), { marker, length: 3 })).toBe(true);
    expect(isFenceClose(marker.repeat(2), { marker, length: 3 })).toBe(false);
  });

  it("does not take the other marker, at any length or mixed in", () => {
    expect(isFenceClose(other.repeat(4), fence)).toBe(false);
    expect(isFenceClose(other.repeat(9), fence)).toBe(false);
    expect(isFenceClose(marker.repeat(4) + other, fence)).toBe(false);
    expect(isFenceClose(other + marker.repeat(4), fence)).toBe(false);
  });

  it("does not take a line with words after the marker, but ignores trailing spaces, tabs and a carriage return", () => {
    expect(isFenceClose(marker.repeat(4) + "ts", fence)).toBe(false);
    expect(isFenceClose(marker.repeat(4) + " end", fence)).toBe(false);
    expect(isFenceClose(marker.repeat(4) + "  \t", fence)).toBe(true);
    expect(isFenceClose(marker.repeat(4) + "\r", fence)).toBe(true);
  });

  it("allows three leading spaces, not four and no tab", () => {
    expect(isFenceClose("   " + marker.repeat(4), fence)).toBe(true);
    expect(isFenceClose("    " + marker.repeat(4), fence)).toBe(false);
    expect(isFenceClose("\t" + marker.repeat(4), fence)).toBe(false);
  });

  it("keeps a streamed block open through every line that only looks like its end", () => {
    const open = marker.repeat(4) + "ts";
    expect(matchFenceOpen(open)).toEqual({ marker, length: 4, info: "ts" });
    const code = [marker.repeat(3), other.repeat(4), marker.repeat(4) + " end", "    " + marker.repeat(4)];
    let reply = open;
    code.forEach((line, i) => {
      reply += "\n" + line;
      expect(splitRichTextBlocks(reply)).toEqual([
        { type: "code", text: code.slice(0, i + 1).join("\n"), lang: "ts", complete: false },
      ]);
    });
    expect(splitRichTextBlocks(reply + "\n   " + marker.repeat(5) + "\nafter")).toEqual([
      { type: "code", text: code.join("\n"), lang: "ts", complete: true },
      { type: "text", text: "after", complete: true },
    ]);
  });
});
