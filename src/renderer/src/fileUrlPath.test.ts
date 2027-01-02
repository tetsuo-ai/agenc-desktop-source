// The local path that a markdown link's file:// address names. Any other address, or a damaged one, must give null.
import { describe, expect, it } from "vitest";
import { fileUrlPath } from "./filePathLinks.js";

describe("local file links", () => {
  it.each([
    ["an encoded space", "file:///home/sam/My%20notes.txt", "/home/sam/My notes.txt"],
    ["encoded Unicode", "file:///home/sam/caf%C3%A9.md", "/home/sam/café.md"],
    ["localhost", "file://localhost/tmp/report.csv", "/tmp/report.csv"],
    ["angle brackets", "<file:///tmp/a%20b.txt>", "/tmp/a b.txt"],
    ["spaces around the link", "  file:///tmp/a.txt \n", "/tmp/a.txt"],
    ["an upper-case scheme", "FILE:///tmp/a.txt", "/tmp/a.txt"],
    ["a drive letter", "file:///C:/Users/Sam/My%20notes.txt", "C:/Users/Sam/My notes.txt"],
    ["a lower-case drive letter", "file:///d:/work/a.txt", "d:/work/a.txt"],
  ])("reads a link with %s", (_name, link, path) => {
    expect(fileUrlPath(link)).toBe(path);
  });

  it.each([
    ["a web link", "https://example.com/tmp/a.txt"],
    ["a web link that mentions a file link", "https://example.com/?next=file:///tmp/a.txt"],
    ["a mail link that mentions a file link", "mailto:sam@example.com?body=file:///tmp/a.txt"],
    ["a plain path", "/tmp/a.txt"],
    ["another computer", "file://server/share/a.txt"],
    ["a cut-off percent code", "file:///tmp/100%"],
    ["a percent code that is not UTF-8", "file:///tmp/%FF.txt"],
    ["an encoded null character", "file:///tmp/a%00.txt"],
    ["no file at all", "file:///"],
    ["empty text", ""],
  ])("gives null for %s", (_name, link) => {
    expect(fileUrlPath(link)).toBeNull();
  });
});
