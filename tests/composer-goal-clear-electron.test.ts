/**
 * A Goal's text stayed in the composer after the Goal started (the lead's live test, 2026-11-20), and Enter
 * would have sent it again as a plain message. App pushes into the composer with a nonce, and the composer
 * skips a nonce equal to the last one it took. The push is dropped once taken, and App counted the next nonce
 * from the push it holds, so the count started again at 1: the second push into an open composer was skipped.
 * A Goal from the welcome screen hands its text to the new chat's composer (kept if Core refuses the run) and
 * empties it once the run starts: that clear was the second push. In an open chat, every Goal after the first
 * kept its text. App's own callbacks make the pushes here, and the real Composer takes them, in both looks.
 */
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { expect, it } from "vitest";
import { LOOK_THEMES, measureInLook } from "./helpers/look-page.js";

const app = ts.createSourceFile("App.tsx", readFileSync(new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const wanted = new Set(["composerNonceRef", "pushToComposer", "clearComposer", "returnPromptToComposer"]);
const declarations: string[] = [];
(function collect(node: ts.Node): void {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && wanted.has(node.name.text) && node.initializer) {
    declarations.push(`const ${node.name.text} = ${node.initializer.getText(app)};`);
  }
  ts.forEachChild(node, collect);
})(app);
const script = ts.transpileModule(`${declarations.join("\n")}\n({ clearComposer, returnPromptToComposer });`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;

interface Push { readonly text?: string; readonly replace?: boolean; readonly nonce: number }

/** App's push state and callbacks. Taking a push drops it, as App's onComposeConsumed does. */
function appComposer(): { readonly clearComposer: () => void; readonly returnPromptToComposer: (text: string) => void; readonly take: () => Push } {
  let pushed: Push | null = null;
  const callbacks = runInNewContext(script, {
    useCallback: (fn: unknown) => fn,
    useRef: (current: unknown) => ({ current }),
    setBrowserContext: (update: Push | null | ((current: Push | null) => Push | null)) => {
      pushed = typeof update === "function" ? update(pushed) : update;
    },
  }) as { clearComposer: () => void; returnPromptToComposer: (text: string) => void };
  return {
    ...callbacks,
    take: () => {
      const next = pushed;
      pushed = null;
      if (next === null) throw new Error("App pushed nothing");
      return next;
    },
  };
}

const goal = "Add the line export const two = 2; to src/index.js and nothing else.";
const nextGoal = "Add the line export const three = 3; to src/index.js and nothing else.";

it("empties the composer once each Goal starts, from the welcome screen and in an open chat", async () => {
  expect(declarations.some((line) => line.startsWith("const clearComposer ="))).toBe(true);
  // From the welcome screen: the new chat gets the Goal back, then run.start accepts it.
  const welcome = appComposer();
  welcome.returnPromptToComposer(goal);
  const handBack = welcome.take();
  welcome.clearComposer();
  const welcomeStart = welcome.take();
  // In an open chat: the person types each Goal, and each run.start empties the box.
  const chat = appComposer();
  chat.clearComposer();
  const firstStart = chat.take();
  chat.clearComposer();
  const secondStart = chat.take();
  const pushes = JSON.stringify({ handBack, welcomeStart, firstStart, secondStart });

  const result = await measureInLook<Record<string, string>>(String.raw`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { Composer } from './src/renderer/src/components/Composer.tsx';
    import { settingsCache } from './src/renderer/src/settingsData.ts';
    settingsCache.plugins = { plugins: [], skills: [] };
    const pushes = ${pushes};
    const root = createRoot(document.getElementById('root'));
    const draft = () => document.querySelector('.composer textarea').value;
    const settle = () => new Promise(done => setTimeout(done, 60));
    async function show(chat, inject) {
      flushSync(() => root.render(<div className="app"><main className="main">
        <Composer key={chat} running={false} onSend={() => false} onStop={() => {}} {...(inject ? { inject } : {})} onInjectConsumed={() => {}} />
      </main></div>));
      await settle();
      return draft();
    }
    async function type(text) {
      const box = document.querySelector('.composer textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, text);
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await settle();
      return draft();
    }
    window.measure = async () => {
      window.agenc.timeline = document.documentElement.classList.contains('tl-look');
      const look = window.agenc.timeline ? 'chat' : 'classic';
      const out = {};
      // The chat a welcome Goal opened: its text comes back, then the box empties.
      out.handedBack = await show(look + '-welcome', pushes.handBack);
      await show(look + '-welcome');
      out.welcomeGoalStarted = await show(look + '-welcome', pushes.welcomeStart);
      // An open chat: two Goals typed one after the other.
      await show(look + '-chat');
      out.typedFirst = await type(${JSON.stringify(goal)});
      out.firstGoalStarted = await show(look + '-chat', pushes.firstStart);
      await show(look + '-chat');
      out.typedSecond = await type(${JSON.stringify(nextGoal)});
      out.secondGoalStarted = await show(look + '-chat', pushes.secondStart);
      return out;
    };
  `, { classic: "platform-mac", chat: LOOK_THEMES.light });
  const emptied = {
    handedBack: goal,
    welcomeGoalStarted: "",
    typedFirst: goal,
    firstGoalStarted: "",
    typedSecond: nextGoal,
    secondGoalStarted: "",
  };
  expect(result).toEqual({ classic: emptied, chat: emptied });
}, 60_000);
