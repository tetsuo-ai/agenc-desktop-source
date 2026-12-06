import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { Markdown } from "../src/renderer/src/components/Markdown.js";

const repoRoot = resolve(import.meta.dirname, "..");
const productionRoots = ["src/renderer/src", "src/shared", "src/main"] as const;
const emDash = String.fromCodePoint(0x2014);
const jsxDashEntity = /&(?:mdash|#0*8212|#x0*2014);/i;

interface CopyHit { readonly line: number; readonly column: number; readonly text: string }

/** Only direct main-process console arguments are operational diagnostics, not
 * app copy. No file-wide exceptions: thrown errors, RPC responses, menus, and
 * other strings in the same file remain checked. Comments/regex are not text
 * literal nodes, so they need no allowlist and can preserve technical syntax. */
function isMainConsoleArgument(node: ts.Node, mainProcess: boolean): boolean {
  if (!mainProcess) return false;
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression) &&
      ts.isIdentifier(parent.expression.expression) && parent.expression.expression.text === "console" &&
      ["log", "info", "warn", "error", "debug", "trace"].includes(parent.expression.name.text)) {
      return parent.arguments.some(argument => node.pos >= argument.pos && node.end <= argument.end);
    }
    // A function body passed to a logger can contain app copy of its own.
    if (ts.isFunctionLike(parent)) return false;
  }
  return false;
}

function scanCopy(sourceText: string, fileName = "copy.tsx", mainProcess = false): readonly CopyHit[] {
  const source = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true);
  const hits: CopyHit[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) || ts.isJsxText(node)) {
      const isJsxCopy = ts.isJsxText(node) || ts.isJsxAttribute(node.parent);
      // TypeScript's cooked .text catches both literal U+2014 and escaped
      // \u2014 / \u{2014}. Entities decode only in JSX text/attributes, not JS strings.
      if ((node.text.includes(emDash) || (isJsxCopy && jsxDashEntity.test(node.text))) &&
        !isMainConsoleArgument(node, mainProcess)) {
        const position = source.getLineAndCharacterOfPosition(node.getStart(source));
        hits.push({ line: position.line + 1, column: position.character + 1,
          text: node.text.replace(/\s+/g, " ").trim().slice(0, 160) });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

function productionFiles(directory: string): readonly string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return productionFiles(path);
    // Main-process tests colocate with production modules; fixtures and type
    // declarations are not app-owned visible copy.
    return entry.isFile() && /\.tsx?$/.test(entry.name) && !/\.(?:test|spec|d)\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("app-owned UI punctuation", () => {
  it("finds literal, escaped, template-fragment, JSX-text and JSX-entity em dashes", () => {
    const fixtures = [
      'const title = "First — second";',
      String.raw`const title = "First \u2014 second";`,
      String.raw`const title = "First \u{2014} second";`,
      'const title = `First — ${value}`;',
      'const title = `${value} — second`;',
      'const title = `${first} — ${second}`;',
      'const view = <p>First — second</p>;',
      'const view = <p>First &mdash; second</p>;',
      'const view = <p>First &#8212; second</p>;',
      'const view = <p>First &#x2014; second</p>;',
      'const view = <input title="First &mdash; second" />;',
      String.raw`const view = <p>{"First \u2014 second"}</p>;`,
    ];
    for (const fixture of fixtures) expect(scanCopy(fixture), fixture).toHaveLength(1);
  });

  it("does not lint comments, regexes, non-decoding strings, or operational main logs", () => {
    const fixture = String.raw`
      // Comment — with punctuation, not UI copy.
      /** Another comment — unchanged. */
      const expression = /—|\u2014/g;
      const literalEntity = "&mdash;";
      const literalEscape = "\\u2014";
      console.warn("[daemon] deferred — diagnostic");
    ` + '\nconsole.info(`[daemon] ${name} — ready`);';
    expect(scanCopy(fixture, "daemon.ts", true)).toEqual([]);
    expect(scanCopy(fixture, "renderer.ts", false)).toHaveLength(2);
    expect(scanCopy('console.log(() => { throw new Error("Visible — error"); });', "daemon.ts", true)).toHaveLength(1);
    expect(scanCopy('throw new Error("Visible — error");', "daemon.ts", true)).toHaveLength(1);
  });

  it("keeps application labels, descriptions and surfaced errors free of em dashes", () => {
    const violations = productionRoots.flatMap(root => productionFiles(join(repoRoot, root)).flatMap(path =>
      scanCopy(readFileSync(path, "utf8"), path, root === "src/main").map(hit =>
        `${relative(repoRoot, path)}:${hit.line}:${hit.column} ${hit.text}`)));
    expect(violations, "Edit app-owned copy at its source. Do not filter user/model messages or dynamic content.").toEqual([]);
  });

  it.each(["User text — leave my punctuation intact.", "Model answer — preserve the original wording."])(
    "preserves external chat content: %s", text => {
      const markup = renderToStaticMarkup(createElement(Markdown, { text }));
      expect(markup).toContain(text);
      expect(markup).not.toContain(text.replaceAll(emDash, "-"));
    },
  );
});
