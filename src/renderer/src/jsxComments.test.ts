import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const rendererRoot = resolve(import.meta.dirname, "..");

function tsxFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return tsxFiles(path);
    return entry.isFile() && entry.name.endsWith(".tsx") ? [path] : [];
  });
}

function visibleComments(text: string, fileName: string): string[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const violations: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node)) {
      const trimmed = node.text.trim();
      if (trimmed.startsWith("/*") || trimmed.startsWith("//")) {
        const offset = node.pos + node.text.length - node.text.trimStart().length;
        const { line, character } = source.getLineAndCharacterOfPosition(offset);
        violations.push(`${fileName}:${line + 1}:${character + 1} ${trimmed}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return violations;
}

it.each(["/* visible comment */", "// visible comment"])(
  "detects JSX text starting with %s after trimming", comment => {
    expect(visibleComments(`const view = <div><span />\n  ${comment}\n</div>;`, "fixture.tsx"))
      .toEqual([`fixture.tsx:2:3 ${comment}`]);
  },
);

it("allows code comments and JSX text that does not start with a comment", () => {
  expect(visibleComments(`
    // Ordinary code comment
    /* Ordinary block comment */
    const view = <div>
      {/* Proper JSX comment */}
      {true ? /* Expression comment */ <span /> : null}
      <span>Text mentioning /* or // later</span>
    </div>;
  `, "fixture.tsx")).toEqual([]);
});

it("keeps code comments out of visible JSX text in every renderer TSX file", () => {
  const files = tsxFiles(rendererRoot).sort();
  expect(files.length).toBeGreaterThan(0);
  const violations = files.flatMap(path => visibleComments(
    readFileSync(path, "utf8"),
    `src/renderer/${relative(rendererRoot, path)}`,
  ));
  expect(violations, "Wrap JSX comments in braces so they do not render as visible text.").toEqual([]);
});
