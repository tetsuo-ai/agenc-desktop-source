import { randomUUID } from "node:crypto";
import { Script } from "node:vm";
import type { WebContents } from "electron";
import { BrowserPreDispatchError, BrowserScriptError, BrowserCompletedActionError, BrowserNavigatedDuringEvaluationError } from "./navigationError.js";

// The intrinsic constructor compiles a function body without invoking it. This
// uses Electron main's bundled V8, not page-controlled constructors or eval.
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (body: string) => unknown;

function compiles(body: string): boolean {
  try { new AsyncFunction(body); return true; }
  catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

/**
 * Exactly one expression. The parenthesized position alone also accepts text that
 * closes the parenthesis itself, such as `1); run(`. That text cannot close an array
 * bracket too, so text accepted in both positions is one balanced expression.
 */
function isExpression(source: string): boolean {
  return compiles(`return (${source}\n);`) && compiles(`return [${source}\n];`);
}

/**
 * The async function body that runs the submitted code once. V8 decides its form,
 * not a search for the word `return`, which also matches nested functions, strings
 * and comments. An expression returns its value. Anything else runs as a function
 * body, where only a top-level return statement produces a value.
 */
function browserEvaluationBody(source: string): string {
  if (isExpression(source)) return `return (${source}\n);`;
  // One expression statement, such as `document.title;`, keeps its value.
  const end = source.trimEnd();
  let head = end;
  while (head.endsWith(";")) head = head.slice(0, -1).trimEnd();
  if (head !== end && isExpression(head)) return `return (${head}\n);`;
  // Code that is neither throws its SyntaxError here, before anything runs.
  new AsyncFunction(source);
  return source;
}

/** Parse the submitted unit separately: it cannot terminate the enclosing function. */
export function browserEvaluationScript(expression: string, marker = randomUUID()): string {
  const body = browserEvaluationBody(expression);
  const tag = JSON.stringify(marker);
  // The body starts a line, as it did when the constructor compiled it.
  return `(async () => {
    let value;
    try { value = await (async () => {\n${body}\n})(); }
    catch (error) {
      let message = "Page script threw an unreadable exception";
      try { message = String(error && error.message !== undefined ? error.message : error); } catch {}
      return { __proto__: null, marker: ${tag}, ok: false, phase: "expression", message };
    }
    try {
      let result;
      try { result = typeof value === "string" ? value : JSON.stringify(value); }
      catch { result = String(value); }
      return { __proto__: null, marker: ${tag}, ok: true, value: result === undefined ? "undefined" : result };
    } catch {
      return { __proto__: null, marker: ${tag}, ok: false, phase: "formatting", message: "The expression returned, but formatting its result failed." };
    }
  })()`;
}

/** Only an in-page completion is a receipt. Transport rejections stay ambiguous. */
export async function evaluateBrowserExpression(contents: WebContents, expression: string, timeoutMs = 30_000): Promise<string> {
  const marker = randomUUID();
  let script: string;
  // Electron's main and page use the same V8 parser. Parse only, never run page code here.
  // Nothing has reached the page yet, so any compile failure is a refusal. A RangeError
  // from deep nesting is not a SyntaxError, but nothing ran either.
  try { script = browserEvaluationScript(expression, marker); new Script(script); }
  catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new BrowserPreDispatchError(`The expression could not be compiled and was not invoked: ${reason}`);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let interrupt: (error: Error) => void = () => {};
  const interrupted = new Promise<never>((_resolve, reject) => {
    interrupt = reject;
    timer = setTimeout(() => reject(new Error("Browser evaluation timed out; its outcome is unknown.")), timeoutMs);
  });
  // A main-frame navigation that starts while the expression runs is an observed
  // effect in the page, usually the expression's own (location.reload(), a form
  // submit). Reporting it as happened keeps a reload from locking the session;
  // a crashed or closed page leaves nothing observed and stays unknown.
  const navigating = (_event: unknown, url: string, inPlace: boolean, mainFrame: boolean) => {
    if (mainFrame && !inPlace) {
      interrupt(new BrowserNavigatedDuringEvaluationError(`The page started navigating to ${String(url).slice(0, 512)} while the expression ran; the navigation happened and the expression's value is not available.`));
    }
  };
  const closed = () => interrupt(new Error("Browser evaluation interrupted by a closed or crashed page; its outcome is unknown."));
  contents.on("did-start-navigation", navigating);
  contents.on("render-process-gone", closed);
  contents.on("destroyed", closed);
  try {
    const result = await Promise.race([contents.executeJavaScript(script, true), interrupted]);
    const keys = result && typeof result === "object" ? Object.keys(result).sort().join(",") : "";
    if (result?.marker !== marker || typeof result.ok !== "boolean"
      || (result.ok ? keys !== "marker,ok,value" || typeof result.value !== "string"
        : keys !== "marker,message,ok,phase" || typeof result.message !== "string"
          || !["expression", "formatting"].includes(result.phase))) {
      throw new Error("Browser evaluation returned an invalid completion.");
    }
    if (!result.ok) {
      if (result.phase === "formatting") throw new BrowserCompletedActionError(result.message);
      throw new BrowserScriptError(result.message);
    }
    return result.value;
  } finally {
    clearTimeout(timer);
    contents.removeListener("did-start-navigation", navigating);
    contents.removeListener("render-process-gone", closed);
    contents.removeListener("destroyed", closed);
  }
}
