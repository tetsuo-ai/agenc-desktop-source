/**
 * A new chat Core refuses keeps its message (the lead's live check, 2026-11-20: "xAI Grok needs a key", and the
 * composer was empty). While the chat is made, the pending shell takes the welcome view's place, so the composer
 * that held the message unmounts; the one that came back after the refusal started empty. App's own quickStart
 * runs here against a create Core refuses, then one it accepts. The real Composer then mounts the way the welcome
 * view mounts it again: after the refusal, and after Settings (the refusal's Add key), with the message and its
 * attachment both times.
 */
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { composerModesAfterSend, stripModePrefixes } from "../src/renderer/src/components/composerModes.js";
import { measureInLook } from "./helpers/look-page.js";

const app = ts.createSourceFile("App.tsx", readFileSync(new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let quickStartSource = "";
/** What App spreads into the welcome view's Composer (the one that publishes the welcome draft) to hand it a draft. */
let welcomeTransferSource = "";
(function collect(node: ts.Node): void {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "quickStart" && node.initializer) {
    quickStartSource = `const quickStart = ${node.initializer.getText(app)};`;
  }
  if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(app) === "Composer"
    && node.attributes.properties.some((attribute) => attribute.getText(app) === "onDraftChange={rememberWelcomeDraft}")) {
    const spread = node.attributes.properties.find((attribute) => ts.isJsxSpreadAttribute(attribute) && /\bdraftTransfer\b/.test(attribute.getText(app)));
    if (spread !== undefined && ts.isJsxSpreadAttribute(spread)) welcomeTransferSource = spread.expression.getText(app);
  }
  ts.forEachChild(node, collect);
})(app);
const script = ts.transpileModule(`${quickStartSource}\nquickStart;`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;

const prompt = "Say hi in three words.";

type QuickStart = (content: string | null, images?: readonly string[], guard?: {
  readonly current: () => boolean; readonly deferActivation: (sessionId: string, activate: () => void) => void;
}) => Promise<string | null | undefined>;

/** App's quickStart with in-memory state; `answers` are Core's: a session id, or null when it refuses the chat. */
function welcome(answers: Array<string | null>, activeSessionId: string | null = null) {
  let kept: string | null = null;
  const shells: unknown[] = [];
  let ids = 0;
  const settings = { defaultProjectMode: "project", defaultCwd: "/work/project", defaultProvider: "grok",
    defaultModel: "grok-4.6", defaultPermissionMode: "default" };
  const createSession = vi.fn(async () => answers.shift() ?? null);
  const quickStart = runInNewContext(script, {
    useCallback: (fn: unknown) => fn,
    remote: null, settings, draftSettings: settings, snapshot: null,
    welcomeAgent: "agenc", welcomeModelUsable: true,
    createAgentChat: vi.fn(), commitSessionNavigation: vi.fn(), sendPrompt: vi.fn(),
    configuredProjectCwd: () => "/work/project", changeSettings: vi.fn(), divertToGoal: () => undefined,
    homeModesRef: { current: [] }, setHomeModes: vi.fn(), setModesBySession: vi.fn(), composerModesAfterSend,
    stripModePrefixes, dispatch: vi.fn(), setCreateError: vi.fn(), nextPermissionRef: { current: null },
    welcomeVerbosityRef: { current: null }, pickWelcomeVerbosity: vi.fn(),
    setPendingStart: (shell: unknown) => { shells.push(shell); },
    createSession,
    stateRef: { current: { activeSessionId } },
    setWelcomeDraftKept: (next: string | null) => { kept = next; },
    uid: () => `kept-${++ids}`,
    window: { agenc: { defaultWorkspace: async () => "" } },
  }) as QuickStart;
  return { quickStart, createSession, kept: () => kept, shells };
}

describe("a new chat Core refuses, sent from the welcome view", () => {
  it("gives the message back to the welcome composer that comes back", async () => {
    expect(quickStartSource).not.toBe("");
    const view = welcome([null]);
    await expect(view.quickStart(prompt)).resolves.toBeNull();
    // The shell took the welcome view's place, then went away again.
    expect(view.shells).toEqual([{ id: expect.stringMatching(/^pending-/), cwd: "/work/project" }, null]);
    expect(view.kept()).toBe("kept-1");
  });

  it("the next send takes it: a chat Core makes keeps nothing for the welcome view, a refusal gives it back again", async () => {
    const view = welcome([null, "chat-1", null]);
    await view.quickStart(prompt);
    expect(view.kept()).toBe("kept-1");
    await expect(view.quickStart(prompt)).resolves.toBe("chat-1");
    expect(view.kept()).toBeNull();
    await view.quickStart(prompt);
    expect(view.kept()).toBe("kept-2");
  });

  it("a Whisper chat Core makes takes it too", async () => {
    const view = welcome([null, "voice-chat"]);
    await view.quickStart(prompt);
    expect(view.kept()).toBe("kept-1");
    await view.quickStart(null, [], { current: () => true, deferActivation: () => {} });
    expect(view.kept()).toBeNull();
  });

  it("a queued message sent to a side chat from an open chat gives nothing back to the welcome view", async () => {
    const view = welcome([null], "open-chat");
    await view.quickStart(prompt);
    expect(view.kept()).toBeNull();
  });
});

it("the welcome composer that comes back shows the message and its attachment, also after Settings", async () => {
  expect(welcomeTransferSource).toMatch(/\bwelcomeDraftKept\b/);
  const welcomeTransfer = ts.transpileModule(`const welcomeTransfer = () => (${welcomeTransferSource});`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  const result = await measureInLook<Record<string, unknown>>(String.raw`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { Composer } from './src/renderer/src/components/Composer.tsx';
    import { settingsCache } from './src/renderer/src/settingsData.ts';
    settingsCache.plugins = { plugins: [], skills: [] };
    const root = createRoot(document.getElementById('root'));
    const settle = () => new Promise(done => setTimeout(done, 80));
    // App's state after the refusal: the kept mark quickStart set, and what the welcome composer last published.
    const welcomeDraftKept = 'kept-1';
    const welcomeDraftRef = { current: { text: ${JSON.stringify(prompt)}, attachments: ['/work/project/notes.md'] } };
    ${welcomeTransfer}
    const read = () => ({
      text: document.querySelector('.composer textarea')?.value ?? null,
      attachments: [...document.querySelectorAll('.composer-attachment')].map(chip => chip.title),
    });
    // The welcome view as App draws it again: a new Composer, with what App spreads into it.
    async function welcomeView(key) {
      flushSync(() => root.render(<div className="app"><main className="main">
        <Composer key={key} running={false} clearOnSend={false} onSend={() => false} onStop={() => {}}
          onDraftChange={draft => { welcomeDraftRef.current = draft; }} {...welcomeTransfer()} />
      </main></div>));
      await settle();
      return read();
    }
    async function elsewhere() {
      flushSync(() => root.render(<div className="app"><main className="main"><p>Settings</p></main></div>));
      await settle();
    }
    window.measure = async () => {
      const out = {};
      out.afterRefusal = await welcomeView('after-refusal');
      // The person adds a word, opens Settings for Add key, and comes back.
      const box = document.querySelector('.composer textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, ${JSON.stringify(prompt)} + ' Please.');
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await settle();
      await elsewhere();
      out.afterSettings = await welcomeView('after-settings');
      return out;
    };
  `, { chat: "platform-mac tl-motion tl-look" });
  expect(result).toEqual({ chat: {
    afterRefusal: { text: prompt, attachments: ["/work/project/notes.md"] },
    afterSettings: { text: `${prompt} Please.`, attachments: ["/work/project/notes.md"] },
  } });
}, 60_000);
