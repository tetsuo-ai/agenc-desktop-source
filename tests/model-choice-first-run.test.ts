import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("offers the model choice before a fresh timeline chat and keeps the selected defaults", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agenc-model-choice-"));
  try {
    await build({
      stdin: { contents: String.raw`
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { App } from './src/renderer/src/App.tsx';
        import { installDevMock } from './src/renderer/src/devMock.ts';
        import './src/renderer/styles.css';
        installDevMock();
        window.agenc.timeline = true;
        const resume = location.search.includes('resume');
        const legacy = location.search.includes('legacy');
        if (!resume) localStorage.clear();
        const getState = window.agenc.getState;
        window.agenc.getState = async () => ({
          ...await getState(), sessions: legacy ? [{ sessionId: 'legacy-chat', status: 'idle', cwd: '/workspace/hello-project', provider: 'grok', model: 'default' }] : [],
          agents: [], defaultProvider: 'grok', defaultModel: 'grok-4.6',
          providers: [{ name: 'grok', defaultModel: 'grok-4.6' }],
        });
        const calls = window.calls = { create: [], outside: [], prompts: [], defaults: [], switches: [] };
        window.agenc.configGet = async () => '';
        window.agenc.providerStatus = async () => [
          { provider: 'grok', status: 'unavailable', usable: false, keyStatus: 'missing' },
          { provider: 'ollama', status: 'ready', usable: true },
        ];
        window.agenc.probeLocalModels = async provider => ({ ok: provider === 'ollama', models: provider === 'ollama' ? ['fixture:7b'] : [] });
        window.agenc.outsideAgents = async () => ({
          enabled: true, agents: [
            { id: 'codex', label: 'Codex', installed: true, version: null },
            { id: 'claude-code', label: 'Claude Code', installed: false, version: null },
            { id: 'pi', label: 'Pi', installed: true, unavailable: 'Unavailable', version: null },
          ],
        });
        window.agenc.pickDirectory = async () => '/workspace/hello-project';
        window.agenc.directoryExists = async () => true;
        window.agenc.setDefaultModel = async (provider, model) => { calls.defaults.push({ provider, model }); };
        window.agenc.setSessionModel = async request => { calls.switches.push(request); return { applied: true, model: request.model, provider: request.provider }; };
        window.agenc.grokOauthStatus = async () => false;
        window.agenc.grokOauthLogin = () => new Promise(resolve => { window.completeXSignIn = () => resolve('test account'); });
        window.agenc.setProviderAuthMode = async () => { calls.completedAuth = true; };
        window.agenc.reloadDaemon = async () => {};
        window.agenc.createSession = async options => {
          calls.create.push(options);
          const session = { sessionId: 'native-new', cwd: options.cwd, model: options.model, provider: options.provider, status: 'idle' };
          window.__mockEmit({ kind: 'sessions-updated', sessions: [session] });
          return session;
        };
        window.agenc.createOutsideChat = async (agent, cwd) => {
          calls.outside.push({ agent, cwd });
          const session = { sessionId: 'oa-1234', cwd, outsideAgent: agent, status: 'idle' };
          window.__mockEmit({ kind: 'sessions-updated', sessions: [session] });
          return { ok: true, session };
        };
        window.agenc.prompt = async request => { calls.prompts.push(request); return { stopReason: 'completed' }; };
        createRoot(document.getElementById('root')).render(<App justOnboarded={!resume} />);
      `, resolveDir: repo, sourcefile: "model-choice-fixture.tsx", loader: "tsx" },
      bundle: true, platform: "browser", format: "iife", outfile: join(dir, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
    });
    await writeFile(join(dir, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><div id="root"></div><script src="renderer.js"></script>');
    await writeFile(join(dir, "main.cjs"), String.raw`
      const { app, BrowserWindow } = require('electron');
      const assert = require('node:assert/strict');
      app.setPath('userData', process.env.MODEL_CHOICE_PROFILE);
      app.whenReady().then(async () => {
        const win = new BrowserWindow({ width: 1180, height: 820, show: false, webPreferences: {
          sandbox: true, contextIsolation: true, offscreen: true, backgroundThrottling: false,
        } });
        const web = win.webContents;
        web.session.webRequest.onBeforeRequest((request, callback) => callback({ cancel: /^(https?|wss?):/i.test(request.url) }));
        const js = source => web.executeJavaScript('(() => {' + source + '})()', true);
        const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
        const until = async (expression, label) => {
          for (let attempt = 0; attempt < 160; attempt++) {
            if (await js('return ' + expression)) return;
            await pause(40);
          }
          throw Error('Timed out waiting for ' + label + '\n' + await js('return document.body.innerText'));
        };
        const click = async (selector, label) => {
          const elements = 'Array.from(document.querySelectorAll(' + JSON.stringify(selector) + '))';
          const target = elements + '.find(b => !b.disabled' + (label ? ' && (b.textContent.trim().startsWith(' + JSON.stringify(label) + ') || b.getAttribute("aria-label") === ' + JSON.stringify(label) + ')' : '') + ')';
          await until('!!' + target, label || selector);
          await js(target + '.click()');
        };
        const input = async text => {
          await js('document.querySelector("textarea[aria-label=Message]").focus()');
          await web.insertText(text);
        };
        try {
          await win.loadFile(process.env.MODEL_CHOICE_HTML);
          const modal = 'dialog.model-choice-dialog[open]';
          const stored = key => 'localStorage.getItem(' + JSON.stringify('agenc-desktop:' + key) + ')';
          await until('!!document.querySelector(' + JSON.stringify(modal) + ')', 'automatic model choice');
          for (const label of ['Use a coding agent', 'Add an API key', 'Sign in with X', 'Use a local model']) {
            assert.ok(await js('return document.querySelector("' + modal + '").innerText.includes(' + JSON.stringify(label) + ')'));
          }
          await click(modal + ' .model-choice-card:has(.model-choice-x)');
          await click(modal + ' button', 'Sign in with X');
          await until('typeof window.completeXSignIn === "function"', 'pending X sign-in');
          await click(modal + ' button', 'Skip for now');
          await until('!' + 'document.querySelector("' + modal + '")', 'skip');
          await js('window.completeXSignIn()');
          await pause(100);
          assert.equal(await js('return window.calls.completedAuth'), undefined);
          assert.equal(await js('return document.querySelector(".composer-ws-label").innerText'), 'Choose a project');
          assert.equal(await js('return document.querySelector(".model-choice-chip").innerText'), 'Choose a model');
          await input('Hello');
          await click('button', 'Send message');
          await until('document.querySelector("' + modal + ' [role=status]")?.innerText === "Choose a model to start."', 'plain send notice');
          assert.deepEqual(await js('return window.calls.create'), []);
          await click(modal + ' button', 'Use a local model');
          await click(modal + ' button', 'Ollama · fixture:7b');
          await until(stored('default-model') + ' === "fixture:7b" && window.calls.defaults.length === 1', 'saved local default');
          assert.equal(await js('return document.querySelector("textarea[aria-label=Message]").value'), 'Hello');
          await click('.composer-ws');
          await click('.ws-row.new');
          await until('document.querySelector(".composer-ws-label")?.innerText === "hello-project"', 'chosen project');
          await click('button', 'Send message');
          await until('window.calls.create.length === 1 && window.calls.prompts.length === 1', 'first local prompt');
          assert.equal(await js('return window.calls.create[0].model'), 'fixture:7b');
          assert.equal(await js('return window.calls.create[0].provider'), 'ollama');
          await win.loadFile(process.env.MODEL_CHOICE_HTML, { query: { resume: '1' } });
          await until('document.querySelector(".mep-pill")?.innerText.toLowerCase().includes("fixture")', 'model in fresh composer');
          assert.equal(await js('return !!document.querySelector("' + modal + '")'), false);
          await js('localStorage.removeItem("agenc-desktop:default-model"); localStorage.removeItem("agenc-desktop:last-provider")');
          await win.loadFile(process.env.MODEL_CHOICE_HTML, { query: { resume: '1' } });
          await click('.model-choice-chip', 'Choose a model');
          await click(modal + ' button', 'Use a coding agent');
          await until('document.querySelector(".model-choice-rows")?.innerText.includes("Codex")', 'available coding agents');
          assert.equal(await js('return document.querySelector(".model-choice-rows").innerText'), 'Codex');
          await click(modal + ' button', 'Codex');
          await until(stored('default-agent') + ' === "codex" && document.querySelector(".model-choice-chip")?.innerText === "Codex"', 'default coding agent');
          await input('Hello again');
          await click('button', 'Send message');
          await until('window.calls.outside.length === 1 && window.calls.prompts.length === 1', 'first coding agent prompt');
          assert.deepEqual(await js('return window.calls.outside[0]'), { agent: 'codex', cwd: '/workspace/hello-project' });
          assert.deepEqual(await js('return window.calls.create'), []);
          await js('localStorage.removeItem("agenc-desktop:default-agent")');
          await win.loadFile(process.env.MODEL_CHOICE_HTML, { query: { resume: '1', legacy: '1' } });
          await click('[data-session-id=legacy-chat] .session-item-main');
          await until('document.querySelector(".model-choice-chip")?.innerText === "Choose a model"', 'legacy chat model chip');
          await js('window.dispatchEvent(new Event("agenc:open-chat-picker"))');
          await click(modal + ' button', 'Use a local model');
          await click(modal + ' button', 'Ollama · fixture:7b');
          await until('window.calls.switches.length === 1', 'legacy chat switched to the selected model');
          const switched = await js('return window.calls.switches[0]');
          assert.deepEqual([switched.sessionId, switched.provider, switched.model], ['legacy-chat', 'ollama', 'fixture:7b']);
          assert.deepEqual(await js('return window.calls.defaults'), []);
          app.exit(0);
        } catch (error) {
          console.error(error);
          app.exit(1);
        }
      });
    `);
    const status = await new Promise<{ code: number | null; output: string }>((resolveStatus, reject) => {
      const child = spawn(electron, [join(dir, "main.cjs")], { env: {
        ...process.env, MODEL_CHOICE_PROFILE: join(dir, "profile"), MODEL_CHOICE_HTML: join(dir, "index.html"),
      }, stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      child.stdout.on("data", chunk => { output += chunk; });
      child.stderr.on("data", chunk => { output += chunk; });
      const timeout = setTimeout(() => child.kill(), 28_000);
      child.on("error", reject);
      child.on("close", code => {
        clearTimeout(timeout);
        resolveStatus({ code, output });
      });
    });
    expect(status.code, status.output).toBe(0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 32_000);
