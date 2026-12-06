// Voice without the speech model, in the actual App on the browser mock: setup
// no longer downloads the model, so the microphone and Settings must offer it.
// Test-only IPC and audio devices: no Core, microphone, model or network.
const { mkdtempSync } = require('node:fs');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { build } = require('esbuild');

const repoRoot = resolve(__dirname, '..');
const directory = process.env.WHISPER_MODEL_NOTE_DIRECTORY
  || mkdtempSync(join(tmpdir(), 'agenc-whisper-model-note-'));
const electron = process.versions.electron ? require('electron') : null;
// Set this before Electron can touch its default profile or singleton lock.
if (electron) electron.app.setPath('userData', join(directory, 'profile'));

const BASE_BYTES = 147951465;

async function prepareHarness() {
  const rendererPath = join(directory, 'renderer.js');
  await build({
    stdin: {
      contents: String.raw`
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { App } from './src/renderer/src/App.tsx';
        import { installDevMock } from './src/renderer/src/devMock.ts';
        import { applyTheme, loadSettings } from './src/renderer/src/settings.ts';
        import '@xterm/xterm/css/xterm.css';
        const errors = [];
        addEventListener('error', event => { if (event.error) errors.push(String(event.error.stack || event.error)); });
        addEventListener('unhandledrejection', event => errors.push(String(event.reason?.stack || event.reason)));
        localStorage.clear();
        for (const [key, value] of Object.entries({
          'app-theme': 'dark', 'theme-glass': 'false',
          'last-cwd': '/home/demo/projects/agenc-desktop', 'default-project-mode': 'project',
          'last-provider': 'anthropic', 'default-model': 'claude-sonnet-5', 'default-permission-mode': 'acceptEdits',
        })) localStorage.setItem('agenc-desktop:' + key, value);
        localStorage.setItem('agenc-desktop:session-meta', JSON.stringify({
          'mock-session-1': { title: 'Existing conversation', pinned: true },
          'mock-session-2': { title: 'Another conversation', pinned: true },
        }));
        installDevMock();
        window.agenc.platform = 'darwin';
        window.agenc.providerStatus = async () => [{ provider: 'anthropic', model: 'claude-sonnet-5', status: 'usable', usable: true }];
        window.agenc.workspaceTrusted = async () => true;
        const calls = { creates: 0, installs: [], microphone: 0 };
        const originalCreate = window.agenc.createSession;
        window.agenc.createSession = async options => { calls.creates++; return originalCreate(options); };
        let installed = false, settle = null, progress = null;
        const status = () => ({ available: true, engine: 'whisper.cpp', optionsVersion: 1,
          models: [{ id: 'base', installed, bytes: ${BASE_BYTES} }, { id: 'small', installed: false, bytes: 487601967 }] });
        window.agenc.whisper = {
          status: async () => status(),
          install: model => { calls.installs.push(model); return new Promise((resolve, reject) => {
            settle = { resolve: () => { installed = true; resolve(status()); }, reject }; }); },
          onInstallProgress: next => { progress = next; return () => { if (progress === next) progress = null; }; },
          transcribe: async () => { throw new Error('Nothing was said'); },
          cancel: async () => ({ cancelled: false }),
        };
        Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async () => {
          calls.microphone++;
          const track = { readyState: 'live', stop() { this.readyState = 'ended'; }, addEventListener() {}, removeEventListener() {} };
          return { getTracks: () => [track] };
        } });
        window.AudioContext = class { sampleRate = 16000; state = 'running'; destination = {}; audioWorklet = { addModule: async () => {} };
          async resume() {} async close() { this.state = 'closed'; } createMediaStreamSource() { return { connect() {}, disconnect() {} }; } };
        window.AudioWorkletNode = class { port = { onmessage: null, postMessage() {}, close() {} }; connect() {} disconnect() {} };
        const text = node => node ? node.innerText.replace(/\s+/g, ' ').trim() : null;
        window.qaNote = {
          bytes: n => progress?.(n),
          fail: () => settle?.reject(new Error("Error invoking remote method 'agenc:whisper:install': Error: WHISPER_DOWNLOAD_FAILED: The Whisper model download failed. Check your connection and try again.")),
          finish: () => settle?.resolve(),
          snapshot: () => {
            const note = document.querySelector('.whisper-model-note');
            const row = [...document.querySelectorAll('.whisper-settings .setting-row')].find(node => /^Speech model/.test(text(node)));
            const bar = (note ?? row)?.querySelector('[role=progressbar]');
            return { calls: { ...calls, installs: [...calls.installs] }, errors: [...errors],
              active: document.querySelector('.session-item.active')?.dataset.sessionId ?? null,
              welcome: !!document.querySelector('.welcome'),
              note: note ? { state: note.dataset.state, text: text(note), welcome: note.classList.contains('welcome-notice'),
                buttons: [...note.querySelectorAll('button')].map(button => button.textContent.trim()) } : null,
              settings: !!document.querySelector('.whisper-settings'),
              firstRowIsModel: /^Speech model/.test(text(document.querySelector('.whisper-settings .setting-row'))),
              row: row ? { text: text(row), buttons: [...row.querySelectorAll('button:not(.select-trigger)')].map(button => button.textContent.trim()),
                selectDisabled: row.querySelector('.select-trigger')?.disabled ?? null } : null,
              bar: bar ? { now: bar.getAttribute('aria-valuenow'), text: bar.getAttribute('aria-valuetext') } : null,
              pressed: document.querySelector('.whisper-mode-toggle')?.getAttribute('aria-pressed') ?? null };
          },
        };
        applyTheme(loadSettings());
        document.documentElement.classList.add('platform-mac');
        createRoot(document.getElementById('root')).render(React.createElement(App, { justOnboarded: false }));
      `,
      resolveDir: repoRoot, sourcefile: 'whisper-model-note-harness.jsx', loader: 'jsx',
    },
    bundle: true, format: 'iife', platform: 'browser', outfile: rendererPath,
    loader: { '.svg': 'dataurl', '.png': 'dataurl', '.woff2': 'dataurl' }, logLevel: 'silent',
    plugins: [{ name: 'fake-audio-worklet-url', setup(bundler) {
      bundler.onResolve({ filter: /whisper-capture\.worklet\.js\?worker&url$/ }, () => ({ path: 'fixture-worklet', namespace: 'fixture' }));
      bundler.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export default "about:blank";', loader: 'js' }));
    } }],
  });
  const file = filename => pathToFileURL(filename).href;
  const htmlPath = join(directory, 'index.html');
  await fs.writeFile(htmlPath, '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="'
    + file(join(directory, 'renderer.css')) + '"><link rel="stylesheet" href="'
    + file(join(repoRoot, 'src/renderer/styles.css')) + '"></head><body><div id="root"></div><script src="'
    + file(rendererPath) + '"></script></body></html>');
  return htmlPath;
}

async function runHarness() {
  assert.ok(electron, 'Run with Electron, or use --prepare-only to compile without opening a window.');
  const { app, BrowserWindow } = electron;
  app.commandLine.appendSwitch('disable-gpu');
  app.on('window-all-closed', () => {});
  let window;
  let completed = false;
  const captures = process.env.WHISPER_MODEL_NOTE_CAPTURES;
  const finish = async (error) => {
    if (completed) return;
    completed = true;
    clearTimeout(deadline);
    if (error) console.error(error.stack || error);
    window?.destroy();
    try {
      if (!process.env.WHISPER_MODEL_NOTE_DIRECTORY) await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (cleanupError) { console.error('Harness profile cleanup failed:', cleanupError.message); }
    finally { app.exit(error ? 1 : 0); }
  };
  const deadline = setTimeout(() => void finish(new Error('Whisper model note harness timed out')), 40_000);
  try {
    const htmlPath = await prepareHarness();
    await app.whenReady();
    window = new BrowserWindow({ width: 1180, height: 820, show: false,
      webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
    let permissionRequests = 0;
    const externalRequests = [];
    const contents = window.webContents;
    contents.session.setPermissionRequestHandler((_owner, _permission, respond) => { permissionRequests++; respond(false); });
    contents.session.setPermissionCheckHandler(() => false);
    contents.session.webRequest.onBeforeRequest((details, respond) => {
      const protocol = new URL(details.url).protocol;
      const external = ['http:', 'https:', 'ws:', 'wss:'].includes(protocol);
      if (external) externalRequests.push(details.url);
      respond({ cancel: !['file:', 'data:', 'about:'].includes(protocol) });
    });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', event => event.preventDefault());
    const js = code => contents.executeJavaScript('(()=>{' + code + '})()', true);
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const snapshot = () => js('return window.qaNote.snapshot();');
    const until = async (code, label) => {
      const end = Date.now() + 5000;
      while (!await js('return ' + code)) {
        if (Date.now() >= end) throw Error('Missing ' + label + ': ' + JSON.stringify(await snapshot()));
        await pause(30);
      }
    };
    const click = async selector => {
      const pressed = await js('const element = document.querySelector(' + JSON.stringify(selector)
        + '); if (!element || element.disabled) return false; element.click(); return true;');
      if (!pressed) throw Error('Missing enabled ' + selector + ': ' + JSON.stringify(await snapshot()));
    };
    const press = async (scope, label) => {
      const pressed = await js('const element = [...document.querySelectorAll(' + JSON.stringify(scope + ' button') + ')].find(button => button.textContent.trim() === '
        + JSON.stringify(label) + '); if (!element || element.disabled) return false; element.click(); return true;');
      if (!pressed) throw Error('Missing enabled ' + label + ' in ' + scope + ': ' + JSON.stringify(await snapshot()));
    };
    const capture = async name => {
      if (!captures) return;
      // Let the notice's entrance finish and the offscreen frame repaint.
      await pause(500);
      await fs.mkdir(captures, { recursive: true });
      await fs.writeFile(join(captures, name + '.png'), (await contents.capturePage()).toPNG());
    };
    const reset = async () => {
      await window.loadFile(htmlPath);
      await until(`!!document.querySelector('.welcome') && !!document.querySelector('.composer button[aria-label="Start Whisper"]')`, 'welcome with the voice control');
      await pause(150);
    };
    await window.loadURL('about:blank');
    contents.debugger.attach('1.3');
    await contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });

    // 1. The microphone on the welcome screen: no chat is made, the note says what to do.
    await reset();
    await click('.composer button[aria-label="Start Whisper"]');
    await until('window.qaNote.snapshot().note?.state === "missing"', 'model note on welcome');
    const missing = await snapshot();
    assert.equal(missing.calls.creates, 0, 'no chat is made for voice that cannot listen');
    assert.equal(missing.calls.microphone, 0);
    assert.deepEqual(missing.calls.installs, [], 'pressing the microphone downloads nothing by itself');
    assert.equal(missing.welcome, true);
    assert.equal(missing.note.welcome, true, 'the note clears the workspace strip over the welcome composer');
    assert.equal(missing.note.text, 'Whisper needs the speech model on this computer (141 MB). It downloads once. Download Whisper settings Dismiss');
    assert.deepEqual(missing.note.buttons, ['Download', 'Whisper settings', 'Dismiss']);
    assert.equal(await js('const note=document.querySelector(".whisper-model-note");const composer=document.querySelector(".composer");return note.getBoundingClientRect().bottom <= composer.getBoundingClientRect().top - 32;'), true,
      'the note clears the floating workspace strip');
    await capture('note-missing');

    // 2. Its second way: the Settings section, where the model row comes first.
    await press('.whisper-model-note', 'Whisper settings');
    await until('window.qaNote.snapshot().settings && !!window.qaNote.snapshot().row', 'Whisper settings');
    const settings = await snapshot();
    assert.equal(settings.firstRowIsModel, true, 'the speech model is the first row of the Whisper section');
    assert.equal(settings.row.text, 'Speech model Not downloaded yet. Base is 141 MB. It downloads once and runs on this computer. Base Download');
    assert.deepEqual(settings.row.buttons, ['Download']);
    await capture('settings-not-downloaded');

    // 3. The one step from the note: download right there, with its progress.
    await reset();
    await click('.composer button[aria-label="Start Whisper"]');
    await until('window.qaNote.snapshot().note?.state === "missing"', 'model note again');
    await press('.whisper-model-note', 'Download');
    await until('window.qaNote.snapshot().note?.state === "downloading"', 'download in the note');
    await js('window.qaNote.bytes(37000000);');
    await until('window.qaNote.snapshot().bar?.text === "35 of 141 MB"', 'bytes in the note');
    const downloading = await snapshot();
    assert.deepEqual(downloading.calls.installs, ['base']);
    assert.equal(downloading.note.text, 'downloading the speech model 35 of 141 MB');
    assert.equal(downloading.bar.now, '25');
    assert.equal(downloading.calls.creates, 0);
    assert.equal(downloading.calls.microphone, 0);
    await capture('note-downloading');
    await js('window.qaNote.fail();');
    await until('window.qaNote.snapshot().note?.state === "failed"', 'failed download');
    const failed = await snapshot();
    assert.equal(failed.note.text, 'The Whisper model download failed. Check your connection and try again. Try again Whisper settings Dismiss');
    await capture('note-failed');
    await press('.whisper-model-note', 'Try again');
    await until('window.qaNote.snapshot().calls.installs.length === 2 && window.qaNote.snapshot().note?.state === "downloading"', 'second attempt');
    await js('window.qaNote.finish();');
    await until('window.qaNote.snapshot().note?.state === "ready"', 'ready note');
    const ready = await snapshot();
    assert.equal(ready.note.text, 'The speech model is ready. Start listening Dismiss');
    assert.equal(ready.calls.microphone, 0, 'a finished download never opens the microphone by itself');
    assert.equal(ready.calls.creates, 0);
    await capture('note-ready');
    await press('.whisper-model-note', 'Start listening');
    await until('window.qaNote.snapshot().calls.microphone === 1', 'listening after the download');
    await until('!window.qaNote.snapshot().note', 'note gone once listening');
    const listening = await snapshot();
    assert.equal(listening.calls.creates, 1, 'the chat is made only when voice can listen');
    assert.equal(listening.pressed, 'true');

    // 4. The microphone in an open chat: the same note, no other chat made.
    await reset();
    if (await js('return !!document.querySelector(".sidebar-reveal");')) await click('.sidebar-reveal');
    await until(`!!document.querySelector('.session-item[data-session-id="mock-session-1"] .session-item-main')`, 'chat row');
    await click('.session-item[data-session-id="mock-session-1"] .session-item-main');
    await until('window.qaNote.snapshot().active === "mock-session-1"', 'open chat');
    await until(`!!document.querySelector('.composer button[aria-label="Start Whisper"]')`, 'chat voice control');
    await click('.composer button[aria-label="Start Whisper"]');
    await until('window.qaNote.snapshot().note?.state === "missing"', 'model note in a chat');
    const inChat = await snapshot();
    assert.equal(inChat.active, 'mock-session-1');
    assert.equal(inChat.calls.creates, 0);
    assert.equal(inChat.calls.microphone, 0);
    assert.equal(inChat.note.welcome, false);
    assert.equal(inChat.pressed, 'false');
    await capture('note-in-chat');

    // 5. Settings alone: size before, progress during, plain words after.
    await reset();
    await js('window.dispatchEvent(new Event("agenc:whisper-settings"));');
    await until('!!window.qaNote.snapshot().row?.buttons.includes("Download")', 'Settings download button');
    assert.equal(await js('const row=[...document.querySelectorAll(".whisper-settings .setting-row")].find(node=>/^Speech model/.test(node.innerText.trim()));const button=[...row.querySelectorAll("button")].find(node=>node.textContent.trim()==="Download");if(!button)return false;button.click();return true;'), true);
    await until('window.qaNote.snapshot().row?.buttons.length === 0', 'download in Settings');
    await js('window.qaNote.bytes(74000000);');
    await until('window.qaNote.snapshot().bar?.text === "70 of 141 MB"', 'bytes in Settings');
    const settingsDownloading = await snapshot();
    assert.equal(settingsDownloading.row.text, 'Speech model downloading the speech model 70 of 141 MB Base');
    assert.equal(settingsDownloading.row.selectDisabled, true, 'the model cannot change under its own download');
    assert.equal(settingsDownloading.bar.now, '50');
    assert.equal(settingsDownloading.note, null, 'Settings shows the download in its row, not a second note');
    await capture('settings-downloading');
    await js('window.qaNote.finish();');
    await until('/^Speech model Downloaded/.test(window.qaNote.snapshot().row?.text ?? "")', 'downloaded in Settings');
    const settingsDone = await snapshot();
    assert.equal(settingsDone.row.text, 'Speech model Downloaded, 141 MB. It runs on this computer. Your chat model stays unchanged. Base');
    assert.deepEqual(settingsDone.row.buttons, []);
    assert.equal(settingsDone.calls.microphone, 0);
    assert.equal(settingsDone.note, null, 'a download from Settings raises no ready note');

    for (const state of [missing, settings, downloading, failed, ready, listening, inChat, settingsDownloading, settingsDone]) {
      assert.deepEqual(state.errors, []);
      assert.doesNotMatch(JSON.stringify(state), /—|–|…/u, 'no long dash or ellipsis in what is shown');
    }
    assert.equal(permissionRequests, 0, 'no native device permission requested');
    assert.deepEqual(externalRequests, [], 'no external network attempted');
    await new Promise(resolve => process.stdout.write('WHISPER_MODEL_NOTE_OK\n', resolve));
    await finish();
  } catch (error) { await finish(error); }
}

if (process.argv.includes('--prepare-only')) {
  void prepareHarness().then(() => console.log('PASS: actual App voice note bundle compiles; no window, Core, microphone or network.'))
    .finally(() => fs.rm(directory, { recursive: true, force: true }))
    .catch(error => { console.error(error); process.exitCode = 1; });
} else { void runHarness(); }
