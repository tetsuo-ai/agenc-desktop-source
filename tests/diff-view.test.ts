import { expect, it } from "vitest";
import { parseApplyPatch } from "../src/renderer/src/components/DiffView.js";

it("parses an add, a move with context and a delete identically with LF, CRLF or mixed endings", () => {
  const lines = [
    "*** Begin Patch",
    "*** Add File: notes.txt",
    "+ \tfirst\rpart\t ",
    "*** Update File: old.txt",
    "*** Move to: new.txt",
    "@@ -3,2 +5,2 @@",
    "  \tkeep\t ",
    "-\tbefore  ",
    "+  after\t",
    "*** End of File",
    "*** Delete File: unused.txt",
    "*** End Patch",
    "",
  ];
  const lf = parseApplyPatch(lines.join("\n"));
  expect(lf).toEqual([
    { op: "add", path: "notes.txt", lines: [{ kind: "add", text: " \tfirst\rpart\t " }] },
    { op: "update", path: "old.txt", movedTo: "new.txt", lines: [
      { kind: "meta", text: "@@ -3,2 +5,2 @@" },
      { kind: "ctx", text: " \tkeep\t " },
      { kind: "del", text: "\tbefore  " },
      { kind: "add", text: "  after\t" },
      { kind: "meta", text: "*** End of File" },
    ] },
    { op: "delete", path: "unused.txt", lines: [] },
  ]);
  const crlf = lines.join("\r\n");
  expect(parseApplyPatch(crlf)).toEqual(lf);
  expect(parseApplyPatch(crlf.replace("\r\n", "\n"))).toEqual(lf);
});

it("returns null for non-patch input even with a file header", () => {
  expect(parseApplyPatch("Notes\r\n*** Add File: notes.txt\r\n+text")).toBeNull();
});
