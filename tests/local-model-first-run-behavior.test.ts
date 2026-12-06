import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("sets up a local model from a credential-free first run and keeps failed choices retryable", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-local-first-run-"));
  try {
    await build({ stdin: {
      contents: String.raw`
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { App } from './src/renderer/src/App.tsx';
        import { installDevMock } from './src/renderer/src/devMock.ts';
        import { applyTheme, loadSettings } from './src/renderer/src/settings.ts';
        import './src/renderer/styles.css';
        import '@xterm/xterm/css/xterm.css';
        const resume = new URLSearchParams(location.search).has('resume');
        if (!resume) localStorage.clear();
        localStorage.setItem('agenc-desktop:default-permission-mode', 'acceptEdits');
        installDevMock();
        window.agenc.platform = 'darwin';
        const calls = { creates: [], prompts: [], config: [], defaults: [], reloads: 0, scans: 0, installs: [], switches: [], microphones: 0 };
        // A fresh native install has a ready speech model and its panel enabled.
        // That must not force the navigation rail into the first model choice.
        window.agenc.whisper.status = async () => ({available:true,engine:'whisper.cpp',models:[{id:'base',installed:true}]});
        navigator.mediaDevices.getUserMedia = async () => { calls.microphones++; throw Error('Unexpected microphone access'); };
        const errors = [];
        addEventListener('error', e => errors.push(String(e.error || e.message)));
        addEventListener('unhandledrejection', e => errors.push(String(e.reason)));
        let mode = 'scan-error', installed = false, snapshot, releaseScan;
        const originalState = window.agenc.getState;
        window.agenc.getState = async () => {
          snapshot = await originalState();
          snapshot.sessions = []; snapshot.agents = [];
          snapshot.account = { authenticated: false };
          snapshot.defaultProvider = 'grok'; snapshot.defaultModel = 'grok-4.6';
          snapshot.providers = [{ name: 'grok', defaultModel: 'grok-4.6' }];
          return snapshot;
        };
        window.agenc.providerStatus = async () => [{ provider: 'grok', usable: false, status: 'unavailable', keyStatus: 'missing' }];
        window.agenc.storedKeys = async () => [];
        window.agenc.configGet = async key => key === 'reasoning_effort' ? 'xhigh' : '';
        window.agenc.configSet = async (...args) => { calls.config.push(args); };
        window.agenc.reloadDaemon = async () => { calls.reloads++; };
        window.agenc.setDefaultModel = async (...args) => { calls.defaults.push(args); };
        window.agenc.setSessionModel = async (...args) => { calls.switches.push(args); };
        window.agenc.prompt = async request => { calls.prompts.push(request); throw Error('Setup must never send a prompt'); };
        window.agenc.localModelsAvailability = async () => {
          if (mode === 'availability-error') throw Error('Fixture availability failed');
          return { checkerAvailable: true, installed: mode === 'already-installed' ? ['fixture:7b'] : [],
            runtime: mode === 'runtime-missing' ? { kind: 'missing' } : { kind: 'ready', version: 'fixture' } };
        };
        const candidate = { id: 'fixture:7b', label: 'Fixture 7B', tag: 'fixture:7b', sizeGb: 4,
          requiredGb: 5, tokensPerSecond: 25, quantization: 'Q4_K_M', score: 90,
          installCommand: 'ollama pull fixture:7b', modelUrl: 'https://ollama.com/library/fixture:7b', toolCapable: true };
        window.agenc.localModelsScan = async () => {
          calls.scans++;
          if (mode === 'slow-scan') await new Promise(resolve => { releaseScan = resolve; });
          if (mode === 'scan-error') throw Error('Fixture scan failed');
          return { hardware: { cpu: 'Fixture CPU', memoryGb: 16, backend: 'CPU', tier: 'medium' }, candidates: [candidate], droppedWithoutInstall: 0 };
        };
        window.agenc.localModelsInstall = async tag => {
          calls.installs.push(tag);
          if (mode === 'install-error') return { ok: false, reason: 'Fixture download failed' };
          installed = true; return { ok: true, tag };
        };
        window.agenc.localModelsVerifyTools = async () => ({ kind: 'tools' });
        window.agenc.localModelsRuntimeOptions = async () => [{ kind: 'ollama', label: 'Ollama', note: 'Fixture', method: 'brew', url: 'https://ollama.com/download', automatic: true }];
        window.agenc.createSession = async options => {
          calls.creates.push(options);
          if (options.provider !== 'ollama' || options.model !== 'fixture:7b') throw Error('grok provider requires credentials');
          if (!installed && mode !== 'already-installed') throw Error('Session created before installation');
          const row = { sessionId: 'local-ready', cwd: options.cwd, status: 'idle', createdAt: new Date().toISOString() };
          snapshot.sessions = [row];
          window.__mockEmit({ kind: 'sessions-updated', sessions: [row] });
          return { sessionId: row.sessionId, cwd: row.cwd };
        };
        window.fixture = { calls, errors, mode: value => { mode = value; }, releaseScan: () => releaseScan(), snap: () => ({
          calls, errors, text: document.body.innerText,
          cards: document.querySelectorAll('.welcome-card').length,
          railCollapsed: document.querySelector('.app')?.classList.contains('sidebar-hidden'),
          sidebarVisible: !!document.querySelector('.sidebar') && document.querySelector('.sidebar').getBoundingClientRect().width > 1 && Number(getComputedStyle(document.querySelector('.sidebar')).opacity) > 0,
          sidebarInert: document.querySelector('.sidebar')?.inert,
          sidebarPreference: localStorage.getItem('agenc-desktop:sidebar-hidden'),
          enabled: !!document.querySelector('[aria-label="Local model setup actions"]'),
          taken: localStorage.getItem('agenc-desktop:model-choice-taken'),
          defaultProvider: localStorage.getItem('agenc-desktop:last-provider'),
          defaultModel: localStorage.getItem('agenc-desktop:default-model'),
          picker: !!document.querySelector('[aria-label="Choose a local model"]'),
          runtime: !!document.querySelector('[aria-label="Choose a local model runtime"]'),
          status: document.querySelector('.transcript')?.innerText ?? '',
          chat: !!document.querySelector('.transcript'),
          streaming: !!document.querySelector('.transcript-zone.streaming'),
          placeholder: document.querySelector('.composer textarea')?.placeholder,
        }) };
        applyTheme(loadSettings());
        createRoot(document.getElementById('root')).render(<App justOnboarded={!resume} />);
      `,
      resolveDir: repo, loader: "tsx", sourcefile: "local-first-run-fixture.tsx",
    }, bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const { app, BrowserWindow } = require('electron');
      const assert = require('node:assert/strict');
      app.setPath('userData', process.env.LOCAL_FIRST_RUN_PROFILE);
      app.whenReady().then(async () => {
        const win = new BrowserWindow({ width: 1180, height: 820, show: false,
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: true, backgroundThrottling: false } });
        const network = [];
        win.webContents.session.webRequest.onBeforeRequest((request, callback) => {
          const external = /^(https?|wss?):/i.test(request.url);
          if (external) network.push(request.url);
          callback({ cancel: external });
        });
        const js = source => win.webContents.executeJavaScript('(() => {' + source + '})()', true).catch(error => { throw Error(source + ': ' + error.message); });
        const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
        const until = async source => { for (let n = 0; n < 100; n++) { if (await js('return ' + source)) return; await pause(50); } throw Error('Timed out: ' + source + ' ' + JSON.stringify(await js('return window.fixture?.snap()'))); };
        const snap = () => js('return window.fixture.snap()');
        const mode = value => js('window.fixture.mode(' + JSON.stringify(value) + ')');
        const click = async selector => {
          const point = await js('const node = document.querySelector(' + JSON.stringify(selector) + '); if (!node || node.disabled) throw Error("Missing enabled control"); const r = node.getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};');
          win.webContents.focus();
          for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) win.webContents.sendInputEvent({type, button:'left', clickCount:1, ...point});
          await pause(80);
        };
        const untouched = state => {
          assert.notEqual(state.taken, '1');
          assert.deepEqual(state.calls.creates, []); assert.deepEqual(state.calls.config, []);
          assert.deepEqual(state.calls.defaults, []); assert.equal(state.calls.reloads, 0);
          assert.deepEqual(state.calls.prompts, []);
          assert.equal(state.calls.microphones, 0);
          assert.ok(!state.text.includes('The turn ended with no answer'));
          assert.notEqual(state.placeholder, 'daemon offline, reconnect to continue');
        };
        const retry = () => click('[aria-label="Local model setup actions"] button');
        try {
          await win.loadFile(process.env.LOCAL_FIRST_RUN_HTML);
          win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', {enabled:true});
          await until('document.querySelectorAll(".welcome-card").length === 2');
          await pause(700);
          const initial = await snap();
          assert.equal(initial.railCollapsed, true, 'Whisper readiness must not expand the initial sidebar');
          assert.equal(initial.sidebarVisible, false);
          assert.equal(initial.sidebarInert, true, 'hidden navigation must not take keyboard focus');
          assert.equal(initial.sidebarPreference, null, 'onboarding must not persist a sidebar preference');
          await click('.sidebar-reveal');
          await until('window.fixture.snap().sidebarVisible');
          assert.equal((await snap()).railCollapsed, false, 'the user can explicitly reveal navigation');
          assert.equal((await snap()).sidebarInert, false);
          await win.loadFile(process.env.LOCAL_FIRST_RUN_HTML, { search: '?resume=1' });
          await until('document.querySelectorAll(".welcome-card").length === 2'); await pause(700);
          assert.equal((await snap()).sidebarVisible, false, 'pending model choice restarts without the rail');
          await click('.welcome-card');
          await until('window.fixture.snap().enabled && window.fixture.snap().status.includes("Fixture scan failed")');
          untouched(await snap());
          assert.equal((await snap()).cards, 0);
          assert.equal((await snap()).chat, true);
          assert.equal((await snap()).sidebarVisible, true, 'the rail returns when local model setup enters chat');
          assert.equal((await snap()).taken, 'pending');
          await win.loadFile(process.env.LOCAL_FIRST_RUN_HTML, { search: '?resume=1' });
          await until('document.querySelectorAll(".welcome-card").length === 2'); await pause(700);
          untouched(await snap());
          await mode('availability-error'); await click('.welcome-card');
          await until('window.fixture.snap().enabled && window.fixture.snap().status.includes("Fixture availability failed")');
          untouched(await snap());
          await mode('slow-scan');
          await js('const button = document.querySelector(".session-notice button"); button.click(); button.click();');
          await until('window.fixture.calls.scans === 1');
          const scanning = await snap();
          untouched(scanning);
          assert.equal(scanning.cards, 0, 'the welcome cards leave immediately, before the server replies');
          assert.equal(scanning.chat, true);
          assert.equal(scanning.streaming, true);
          assert.ok(scanning.status.includes('find the best model for my hardware'));
          assert.equal(scanning.picker, false);
          await js('window.fixture.releaseScan()');
          await until('window.fixture.snap().picker');
          assert.equal((await snap()).calls.scans, 1, 'rapid duplicate click starts only one scan');
          assert.deepEqual((await snap()).calls.creates, []);
          await click('.local-model-decline');
          await until('window.fixture.snap().enabled'); untouched(await snap());
          // Stop during a slow server response must not open a late picker.
          await mode('slow-scan'); await retry();
          await until('window.fixture.snap().streaming');
          await until('window.fixture.calls.scans === 2');
          await click('.composer button[title="Stop turn"]');
          await js('window.fixture.releaseScan()');
          await until('window.fixture.snap().enabled');
          untouched(await snap());
          assert.equal((await snap()).picker, false);
          assert.ok((await snap()).status.includes('setup stopped'));
          await mode('runtime-missing'); await retry();
          await until('window.fixture.snap().picker'); await click('.local-model-sheet .perm-choice');
          await until('window.fixture.snap().runtime'); await click('[aria-label="Choose a local model runtime"] .local-model-decline');
          await until('window.fixture.snap().enabled'); untouched(await snap());
          await mode('install-error'); await retry();
          await until('window.fixture.snap().picker'); await click('.local-model-sheet .perm-choice');
          await until('window.fixture.snap().enabled && window.fixture.snap().status.includes("Fixture download failed")');
          untouched(await snap());
          assert.deepEqual((await snap()).calls.installs, ['fixture:7b']);
          await mode('already-installed'); await retry();
          await until('window.fixture.snap().picker'); await click('.local-model-sheet .perm-choice');
          await until('window.fixture.snap().taken === "1"');
          const used = await snap();
          assert.equal(used.calls.creates.length, 1);
          assert.equal(used.calls.creates[0].provider, 'ollama');
          assert.equal(used.calls.creates[0].model, 'fixture:7b');
          assert.equal(used.calls.creates[0].permissionMode, 'acceptEdits');
          assert.deepEqual(used.calls.switches, []); assert.deepEqual(used.calls.prompts, []);
          assert.equal(used.defaultProvider, 'ollama'); assert.equal(used.defaultModel, 'fixture:7b');
          assert.ok(used.text.includes('Fixture CPU'), 'buffered hardware result follows the ready local session');
          assert.deepEqual(used.errors, []);
          await win.loadFile(process.env.LOCAL_FIRST_RUN_HTML);
          await until('document.querySelectorAll(".welcome-card").length === 2'); await pause(700);
          await mode('ready'); await click('.welcome-card'); await until('window.fixture.snap().picker');
          await click('.local-model-sheet .perm-choice'); await until('window.fixture.snap().taken === "1"');
          const downloaded = await snap();
          assert.deepEqual(downloaded.calls.installs, ['fixture:7b']);
          assert.equal(downloaded.calls.creates.length, 1);
          assert.deepEqual(downloaded.calls.prompts, []); assert.deepEqual(downloaded.errors, []);
          assert.equal(downloaded.sidebarVisible, true);
          await click('[aria-label="Hide the sidebar"]');
          await until('window.fixture.snap().sidebarPreference === "1"');
          await win.loadFile(process.env.LOCAL_FIRST_RUN_HTML, { search: '?resume=1' });
          await until('document.querySelector(".app")'); await pause(700);
          assert.equal((await snap()).sidebarVisible, false, 'a saved hidden preference survives normal relaunch');
          assert.equal((await snap()).cards, 0);
          assert.equal((await snap()).calls.microphones, 0);
          assert.deepEqual(network, []);
          process.stdout.write('LOCAL_FIRST_RUN_OK\n', () => app.exit(0));
        } catch (error) { console.error(error); app.exit(1); }
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: repo,
        env: { ...process.env, LOCAL_FIRST_RUN_PROFILE: join(directory, "profile"), LOCAL_FIRST_RUN_HTML: join(directory, "index.html") },
        stdio: ["ignore", "pipe", "pipe"] });
      let log = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Local first-run harness timed out: ${log}`)); }, 40_000);
      child.stdout.on("data", chunk => { log += String(chunk); });
      child.stderr.on("data", chunk => { log += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(log) : reject(new Error(log)); });
    });
    expect(output).toContain("LOCAL_FIRST_RUN_OK");
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 50_000);
