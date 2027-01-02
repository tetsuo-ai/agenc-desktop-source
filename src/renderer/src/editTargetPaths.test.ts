// Which files a reopened edit step names, and in which order.
import { describe, expect, it } from "vitest";
import { namedPaths } from "./editTargets.js";
import type { ToolItem } from "./sessionProjection.js";

const named = (input?: unknown) => namedPaths({ kind: "tool", id: "t1", requestId: "r1", toolName: "apply_patch", state: "done", input } as ToolItem);

describe("files named by an edit step", () => {
  it("skips blank lines and keeps the listed order", () => {
    expect(named({ paths: "\nsrc/z.ts\n\n   \nsrc/a.ts\r\nsrc/m.ts\n" })).toEqual(["src/z.ts", "src/a.ts", "src/m.ts"]);
  });

  it("names a repeated file once, where it first appears", () => {
    expect(named({ paths: "b.ts\na.ts\n b.ts \nc.ts\na.ts" })).toEqual(["b.ts", "a.ts", "c.ts"]);
  });

  it("keeps spaces inside a filename and drops those around a line", () => {
    expect(named({ paths: "  docs/My  notes.md  \nMy file.ts" })).toEqual(["docs/My  notes.md", "My file.ts"]);
    expect(named({ path: "docs/My notes.md" })).toEqual(["docs/My notes.md"]);
  });

  it("takes file_path before path, whatever their order in the input", () => {
    expect(named({ path: "old.ts", file_path: "new.ts" })).toEqual(["new.ts"]);
    expect(named({ file_path: "new.ts", path: "old.ts" })).toEqual(["new.ts"]);
  });

  it("falls back to path when file_path is empty or not text", () => {
    expect(named({ file_path: "", path: "a.ts" })).toEqual(["a.ts"]);
    expect(named({ file_path: 7, path: "a.ts" })).toEqual(["a.ts"]);
  });

  it("uses the list before either single field, unless the list is blank or not text", () => {
    expect(named({ paths: "a.ts\nb.ts", file_path: "c.ts", path: "d.ts" })).toEqual(["a.ts", "b.ts"]);
    expect(named({ paths: " \n\n", path: "d.ts" })).toEqual(["d.ts"]);
    expect(named({ paths: ["a.ts"], path: "d.ts" })).toEqual(["d.ts"]);
  });

  it.each([[undefined], [null], [{}], [{ path: "" }], [{ paths: "", file_path: null }]])("names nothing for %j", input => {
    expect(named(input)).toEqual([]);
  });
});
