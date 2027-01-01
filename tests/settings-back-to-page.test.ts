// "Back to app" in Settings goes back to the page the person came from. App's own lines about its page run here,
// without the rest of App.
import { readFileSync } from "node:fs";
import { act, createElement, useCallback, useRef, useState } from "react";
import type { Root } from "react-dom/client";
import ts from "typescript";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installMiniDom } from "./helpers/mini-dom.js";

const app = ts.createSourceFile("App.tsx", readFileSync(new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let state: ts.VariableStatement | undefined;
let back: string | undefined;
(function visit(node: ts.Node): void {
  if (ts.isVariableStatement(node) && node.declarationList.declarations[0]!.name.getText(app) === "[view, setViewValue]") state = node;
  if (ts.isJsxAttribute(node) && node.name.getText(app) === "onBack" && node.initializer && ts.isJsxExpression(node.initializer)
    && (node.parent.parent as ts.JsxSelfClosingElement).tagName.getText(app) === "SettingsView") back = node.initializer.expression!.getText(app);
  ts.forEachChild(node, visit);
})(app);
// From the page's state to the first line that is about something else.
const lines = (state!.parent as ts.Block).statements;
const rest = lines.slice(lines.indexOf(state!));
const own = rest.slice(0, rest.findIndex(line => line.getText(app).startsWith("const routineEditorRef")));
const code = ts.transpileModule(`const usePage = () => { ${own.map(line => line.getText(app)).join("\n")}
  return { view, setView, back: ${back} }; };`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

type Page = { view: string; setView: (next: string) => void; back: () => void };
const write = vi.fn();
let page: Page;
let root: Root;

beforeEach(async () => {
  const dom = installMiniDom();
  write.mockClear();
  const usePage = new Function("useState", "useRef", "useCallback", "initialPage", "rememberPage", "cancelWhisperPreparation", "window", "document", `${code}\nreturn usePage;`)(
    useState, useRef, useCallback, () => "main", () => {}, () => {}, { setTimeout: (run: () => void) => run() }, { querySelector: () => ({ focus: write }) }) as () => Page;
  const { createRoot } = await import("react-dom/client");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  root = createRoot(container as unknown as Element);
  await act(async () => { root.render(createElement(() => { page = usePage(); return null; })); });
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  vi.unstubAllGlobals();
});

const open = (next: string) => act(async () => { page.setView(next); });
const goBack = () => act(async () => { page.back(); });

it.each(["market", "messages", "routines", "plugins"])("goes from Settings back to %s", async from => {
  await open(from);
  await open("settings");
  // A link inside Settings can open Settings again. The page before it stays the same.
  await open("settings");
  await goBack();
  expect(page.view).toBe(from);
  expect(write).not.toHaveBeenCalled();
});

it("goes back to the chat and its message when Settings was opened there", async () => {
  await open("settings");
  await goBack();
  expect(page.view).toBe("main");
  expect(write).toHaveBeenCalledOnce();
});
