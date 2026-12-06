import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
import type { WebContents } from "electron";
import { describe, expect, it, vi } from "vitest";
import { browserEvaluationScript, evaluateBrowserExpression } from "./browserEvaluation.js";
import { BrowserNavigatedDuringEvaluationError, BrowserPreDispatchError, BrowserScriptError } from "./navigationError.js";
import { navigationFailure } from "./desktopTools.js";

function contents(execute = (script: string) => runInNewContext(script, { window: {} })) {
  return Object.assign(new EventEmitter(), { executeJavaScript: vi.fn(execute) }) as unknown as WebContents;
}
const meta = { "agenccode/toolUseId": "owner-call" };
describe("browser evaluation completion", () => {
  it.each([
    ['"text"', "text"], ['123', "123"], ['true', "true"], ['null', "null"], ['undefined', "undefined"],
    ['({a:1})', '{"a":1}'], ['[1,"x"]', '[1,"x"]'], ['NaN', 'null'], ['1n', '1'],
    ['return await Promise.resolve({ok:true})', '{"ok":true}'],
    ['const x = {}; x.self = x; return x', '[object Object]'], ['(()=>{})', 'undefined'],
  ])("preserves %s", async (source, expected) => {
    expect(await evaluateBrowserExpression(contents(), source)).toBe(expected);
  });
  it.each(['JSON.stringify({state: window.nitro.runState})', '(()=>{throw new Error("sync")})()', 'return Promise.reject(new Error("async"))'])
    ("acknowledges script failure %s as committed", async source => {
      let failure: unknown;
      try { await evaluateBrowserExpression(contents(), source); } catch (error) { failure = error; }
      expect(failure).toBeInstanceOf(BrowserScriptError);
      expect(navigationFailure(failure, "browser_evaluate", meta)).toMatchObject({ isError: true, _meta: {
        "agenc.desktopControl.effect": { version: 1, toolUseId: "owner-call", toolName: "browser_evaluate", disposition: "confirmed_committed", evidence: expect.stringContaining((failure as Error).message) },
      } });
    });
  it("does not confuse a returned error-shaped value with an exception", async () => {
    expect(await evaluateBrowserExpression(contents(), '({ok:false,message:"mine"})')).toBe('{"ok":false,"message":"mine"}');
  });
  it("bounds receipt evidence and requires call identity", () => {
    const error = new BrowserScriptError('x'.repeat(4000));
    const result = navigationFailure(error, 'browser_evaluate', meta);
    expect('_meta' in result && result._meta['agenc.desktopControl.effect'].evidence.length).toBe(2048);
    expect(navigationFailure(error, 'browser_evaluate', {})).not.toHaveProperty('_meta');
  });
  it("times out without claiming an outcome and removes listeners", async () => {
    const page = contents(() => new Promise(() => {}));
    const error = await evaluateBrowserExpression(page, 'await new Promise(()=>{})', 5).catch(e => e);
    expect(error).not.toBeInstanceOf(BrowserScriptError);
    expect(() => navigationFailure(error, 'browser_evaluate', meta)).toThrow('timed out');
    expect(page.listenerCount('destroyed')).toBe(0);
  });
  it.each(['render-process-gone', 'destroyed'])('keeps %s unknown', async event => {
    const page = contents(() => new Promise(() => {}));
    const result = evaluateBrowserExpression(page, '1');
    page.emit(event, {}, 'http://next.test', false, true);
    const error = await result.catch(e => e);
    expect(error).not.toBeInstanceOf(BrowserScriptError);
    expect(() => navigationFailure(error, 'browser_evaluate', meta)).toThrow('interrupted');
  });
  it("settles a main-frame navigation during the expression as happened", async () => {
    // (location.reload(), 'reloading now') left a DeepSeek session locked behind
    // Core's unknown-outcome gate: the reload is the effect the model asked for.
    const page = contents(() => new Promise(() => {}));
    const result = evaluateBrowserExpression(page, "(location.reload(), 'reloading now')");
    page.emit('did-start-navigation', {}, 'http://localhost:5177/', false, true);
    const error = await result.catch(e => e);
    expect(error).toBeInstanceOf(BrowserNavigatedDuringEvaluationError);
    expect(navigationFailure(error, 'browser_evaluate', meta)).toMatchObject({ isError: true, _meta: {
      'agenc.desktopControl.effect': { toolUseId: 'owner-call', toolName: 'browser_evaluate', disposition: 'confirmed_committed', evidence: expect.stringContaining('http://localhost:5177/') },
    } });
    expect(page.listenerCount('did-start-navigation')).toBe(0);
    expect(page.listenerCount('destroyed')).toBe(0);
  });
  it.each([[true, true], [false, false]])('ignores in-place (%s) or sub-frame (main frame %s) navigations', async (inPlace, mainFrame) => {
    let finish: (value: unknown) => void = () => {};
    const page = contents(script => new Promise(resolve => { finish = () => resolve(runInNewContext(script, { window: {} })); }));
    const result = evaluateBrowserExpression(page, '42');
    page.emit('did-start-navigation', {}, 'http://localhost:5177/#hud', inPlace, mainFrame);
    finish(undefined);
    expect(await result).toBe('42');
  });
  it("keeps IPC rejection unknown", async () => {
    const error = await evaluateBrowserExpression(contents(() => Promise.reject(new Error('IPC lost'))), '1').catch(e => e);
    expect(() => navigationFailure(error, 'browser_evaluate', meta)).toThrow('IPC lost');
  });
  it("catches rejections in the page itself", async () => {
    expect(await runInNewContext(browserEvaluationScript('return Promise.reject("failure")'))).toMatchObject({ok:false,phase:"expression",message:'failure'});
  });
});

it("acknowledges syntax refusal before the expression is invoked", async () => {
  const error = await evaluateBrowserExpression(contents(), '({').catch(e => e);
  expect(navigationFailure(error, 'browser_evaluate', meta)).toMatchObject({_meta:{'agenc.desktopControl.effect':{disposition:'confirmed_no_effect'}}});
});

it("refuses a compile failure that is not a SyntaxError before the expression is invoked", async () => {
  // V8 throws RangeError, not SyntaxError, when nesting exhausts the parser's stack.
  // 40,000 pairs stay within the tool's 100,000-character input limit.
  const deep = "(".repeat(40_000) + "1" + ")".repeat(40_000);
  expect(() => browserEvaluationScript(deep)).toThrow(RangeError);
  const page = contents();
  const error = await evaluateBrowserExpression(page, deep).catch(e => e);
  expect(error).toBeInstanceOf(BrowserPreDispatchError);
  expect(page.executeJavaScript).not.toHaveBeenCalled();
  expect(navigationFailure(error, 'browser_evaluate', meta)).toMatchObject({_meta:{'agenc.desktopControl.effect':{disposition:'confirmed_no_effect'}}});
});

it.each([{ok:false}, {ok:false,message:"forged"}, {ok:true,value:"forged"}])("rejects malformed or unbound completion %s", async result => {
  const error = await evaluateBrowserExpression(contents(() => Promise.resolve(result)), '1').catch(e => e);
  expect(() => navigationFailure(error, 'browser_evaluate', meta)).toThrow('invalid completion');
});
it("separates formatting failure from expression failure", async () => {
  const error = await evaluateBrowserExpression(contents(), 'return {toJSON(){throw 1},toString(){throw 2}}').catch(e => e);
  expect(navigationFailure(error, 'browser_evaluate', meta)).toMatchObject({_meta:{'agenc.desktopControl.effect':{disposition:'confirmed_committed',evidence:expect.stringContaining('formatting')}}});
});

it("validates every envelope field even with the current marker", async () => {
  for (const fields of [{ok:false}, {ok:false,message:12,phase:'expression'}, {ok:true,value:12}, {ok:false,message:'x',phase:'other'}]) {
    const page = contents(script => {
      const marker = JSON.parse(script.match(/marker: ("[^"\n]+")/)![1]);
      return Promise.resolve({marker,...fields});
    });
    const error = await evaluateBrowserExpression(page, '1').catch(e => e);
    expect(() => navigationFailure(error, 'browser_evaluate', meta)).toThrow('invalid completion');
  }
});
it("rejects an envelope replayed from an earlier call", async () => {
  let prior: unknown;
  const page = contents(async script => prior ??= await runInNewContext(script));
  expect(await evaluateBrowserExpression(page, '1')).toBe('1');
  const error = await evaluateBrowserExpression(page, '1').catch(e => e);
  expect(() => navigationFailure(error, 'browser_evaluate', meta)).toThrow('invalid completion');
});

describe("browser evaluation input forms", () => {
  // A page whose globals record every effect, so a test sees how often the submitted code ran.
  function page() {
    const effects: string[] = [];
    const tab = contents(script => runInNewContext(script, {
      window: {},
      hit: () => { effects.push("hit"); },
      location: { reload: () => { effects.push("reload"); } },
    }));
    return { tab, effects };
  }

  it.each([
    // A plain expression.
    ["42", "42"],
    ["6 * 7", "42"],
    // A `return` inside a nested function belongs to that function, not to the input.
    ["(() => { return 42; })()", "42"],
    ["(function () { return 42; })()", "42"],
    ["(n => { return n * 2; })(21)", "42"],
    ["[1, 2, 3].map(n => { return n * 2; })", "[2,4,6]"],
    ["(async () => { await null; return 42; })()", "42"],
    // The word inside a literal or a comment is not a statement.
    ['"return"', "return"],
    ["'no return here'", "no return here"],
    ["`return ${6 * 7}`", "return 42"],
    ["/* return */ 42", "42"],
    ["42 // return", "42"],
    ["// return\n42", "42"],
    // Object literals, including one with a key named return.
    ["{a: 1}", '{"a":1}'],
    ["{ return: 1 }", '{"return":1}'],
    ['({ label: "return" })', '{"label":"return"}'],
    // One expression statement keeps its value.
    ["6 * 7;", "42"],
    ['"return";', "return"],
    // Statements return what a top-level return statement returns, like any function body.
    ["return 42", "42"],
    ["const x = 6; return x * 7", "42"],
    ['if (true) { return "yes"; } return "no";', "yes"],
    ["return (() => { return 42; })()", "42"],
    ["const x = 6; x * 7", "undefined"],
    // The body runs where it was compiled: at the start of a line.
    ["--> a note\nreturn 42", "42"],
  ])("returns the value of %j", async (source, expected) => {
    const { tab } = page();
    expect(await evaluateBrowserExpression(tab, source)).toBe(expected);
    expect(tab.executeJavaScript).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["hit()", ["hit"], "undefined"],
    ["hit();", ["hit"], "undefined"],
    ["hit(); hit()", ["hit", "hit"], "undefined"],
    ["hit(); return 42", ["hit"], "42"],
    ["(() => { hit(); return 42; })()", ["hit"], "42"],
    ["location.reload(); 'x'", ["reload"], "undefined"],
    ["location.reload(); return 'x'", ["reload"], "x"],
  ])("runs %j exactly once", async (source, expectedEffects, expected) => {
    const { tab, effects } = page();
    expect(await evaluateBrowserExpression(tab, source)).toBe(expected);
    expect(effects).toEqual(expectedEffects);
    expect(tab.executeJavaScript).toHaveBeenCalledTimes(1);
  });

  it("reports the rejection of an async IIFE instead of dropping it", async () => {
    const { tab } = page();
    const error = await evaluateBrowserExpression(tab, '(async () => { const value = await Promise.reject(new Error("late")); return value; })()').catch(e => e);
    expect(error).toBeInstanceOf(BrowserScriptError);
    expect(error.message).toBe("late");
  });

  it.each([
    "({",
    "1 +",
    "}",
    // Text that closes the expression's parenthesis itself is not an expression.
    "1); hit(",
    "a) => (b",
    // Text that closes the wrapper's function is not a body.
    "return 1; })(); hit(); (async () => {",
    // Valid on its own, but not inside the page wrapper.
    "new.target",
  ])("refuses %j before invoking anything", async source => {
    const { tab, effects } = page();
    const error = await evaluateBrowserExpression(tab, source).catch(e => e);
    expect(error).toBeInstanceOf(BrowserPreDispatchError);
    expect(error.message).toMatch(/^The expression could not be compiled and was not invoked: /);
    expect(navigationFailure(error, "browser_evaluate", meta)).toMatchObject({ _meta: { "agenc.desktopControl.effect": { disposition: "confirmed_no_effect" } } });
    expect(tab.executeJavaScript).not.toHaveBeenCalled();
    expect(effects).toEqual([]);
  });

  it.each(["location.reload(); 'x'", "location.reload(); return 'x'"])("settles a navigation started by %j as happened", async source => {
    const tab = contents(() => new Promise(() => {}));
    const result = evaluateBrowserExpression(tab, source);
    tab.emit("did-start-navigation", {}, "http://localhost:5177/", false, true);
    const error = await result.catch(e => e);
    expect(error).toBeInstanceOf(BrowserNavigatedDuringEvaluationError);
    expect(navigationFailure(error, "browser_evaluate", meta)).toMatchObject({ isError: true, _meta: {
      "agenc.desktopControl.effect": { toolName: "browser_evaluate", disposition: "confirmed_committed", evidence: expect.stringContaining("http://localhost:5177/") },
    } });
    expect(tab.listenerCount("did-start-navigation")).toBe(0);
  });
});
