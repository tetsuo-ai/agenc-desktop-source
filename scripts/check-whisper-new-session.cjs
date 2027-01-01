// Actual App/store/capture/chat admission, with test-only IPC and audio devices.
// No production preload, Core process, hardware microphone or network access.
const { mkdtempSync } = require('node:fs');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { build } = require('esbuild');

const repoRoot = resolve(__dirname, '..');
const directory = process.env.WHISPER_NEW_SESSION_DIRECTORY
  || mkdtempSync(join(tmpdir(), 'agenc-whisper-new-session-'));
const electron = process.versions.electron ? require('electron') : null;
// Set this before Electron can touch its default profile or singleton lock.
if (electron) electron.app.setPath('userData', join(directory, 'profile'));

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
        import { updateWhisperConfig, useWhisperMode } from './src/renderer/src/whisperMode.ts';
        import '@xterm/xterm/css/xterm.css';

        const calls = { creates: [], prompts: [], completed: [], copies: [], transcriptions: [], mutations: [], microphone: [], stops: 0 };
        const errors = [];
        addEventListener('error', event => { if (event.error) errors.push(String(event.error.stack || event.error)); });
        addEventListener('unhandledrejection', event => errors.push(String(event.reason?.stack || event.reason)));
        localStorage.clear();
        for (const [key, value] of Object.entries({
          'app-theme': 'dark', 'theme-glass': 'false',
          'last-cwd': '/home/demo/projects/agenc-desktop', 'default-project-mode': 'project',
          'last-provider': 'anthropic', 'default-model': 'claude-sonnet-5',
          'default-permission-mode': 'acceptEdits',
        })) localStorage.setItem('agenc-desktop:' + key, value);
        localStorage.setItem('agenc-desktop:session-meta', JSON.stringify({
          'mock-session-1': { title: 'Existing conversation', pinned: true },
          'mock-session-2': { title: 'Another conversation', pinned: true },
        }));
        installDevMock();
        window.agenc.platform = 'darwin';
        let chatUsable = true;
        window.agenc.providerStatus = async () => [{ provider: 'anthropic', model: 'claude-sonnet-5', status: chatUsable ? 'usable' : 'unusable', usable: chatUsable }];
        window.agenc.workspaceTrusted = async () => true;
        window.agenc.onEvent(event => {
          if (event.kind === 'turn-result' && event.result.stopReason === 'completed') calls.completed.push(event.operationId);
        });
        Object.defineProperty(navigator, 'clipboard', { configurable: true,
          value: { writeText: async text => { calls.copies.push(text); } } });
        const active = () => document.querySelector('.session-item.active')?.dataset.sessionId ?? null;
        let snapshot;
        const originalState = window.agenc.getState;
        // The bridge hands the renderer a copy of the daemon's state. Sharing the fixture's object let
        // a published row land in the store's own listing first, so its update changed nothing.
        window.agenc.getState = async () => structuredClone(snapshot = await originalState());
        let creationMode = 'immediate';
        let resolveCreation;
        let publishCreatedRow;
        window.agenc.createSession = async options => {
          calls.creates.push(options);
          if (creationMode === 'reject') throw new Error('Fixture session creation rejected');
          if (creationMode === 'delayed') await new Promise(resolve => { resolveCreation = resolve; });
          const session = { sessionId: 'voice-session-' + calls.creates.length, cwd: options.cwd,
            status: 'idle', createdAt: new Date().toISOString() };
          const publish = () => {
            snapshot.sessions = [session, ...snapshot.sessions];
            window.__mockEmit({ kind: 'sessions-updated', sessions: snapshot.sessions });
          };
          if (creationMode === 'delayed-snapshot') publishCreatedRow = publish;
          else publish();
          return { sessionId: session.sessionId, cwd: session.cwd };
        };
        const originalPrompt = window.agenc.prompt;
        let holdTurns = false;
        let heldTurn = null;
        const emitTurn = (request, event) => window.__mockEmit({ kind: 'turn-event', sessionId: request.sessionId,
          operationId: request.operationId, clientMessageId: request.clientMessageId,
          turnId: 'turn-' + request.operationId, event });
        window.agenc.prompt = request => {
          calls.prompts.push(request);
          if (!holdTurns) return originalPrompt(request);
          if (heldTurn !== null) throw Error('App dispatched while the fixture turn was still running');
          heldTurn = request;
          const sequence = calls.prompts.length * 10;
          setTimeout(() => emitTurn(request, { type: 'user_message_committed', text: request.content,
            eventId: 'held-user-' + request.operationId, sequence, turnId: 'turn-' + request.operationId,
            messageId: request.clientMessageId, clientMessageId: request.clientMessageId }), 0);
          return Promise.resolve({ accepted: true, operationId: request.operationId,
            clientMessageId: request.clientMessageId, acceptedAt: new Date().toISOString() });
        };
        for (const name of ['setDefaultModel', 'setSessionModel', 'configSet', 'reloadDaemon', 'setSessionPermissionMode', 'goalStart']) {
          const original = window.agenc[name];
          window.agenc[name] = (...args) => {
            calls.mutations.push({ name, args });
            return original ? original(...args) : Promise.resolve();
          };
        }
        // Mirror Desktop's one-use microphone permission in the isolated audio fixture.
        let captureArmed = false;
        window.agenc.armVoiceCapture = async () => { captureArmed = true; };
        window.agenc.whisper = {
          status: async () => ({ available: true, engine: 'whisper.cpp', optionsVersion: 1,
            models: [{ id: 'base', installed: true }, { id: 'small', installed: true }] }),
          install: async () => { throw new Error('Unexpected model install'); },
          transcribe: async request => {
            const wav = atob(request.data);
            calls.transcriptions.push({ model: request.model, language: request.language, wav: wav.slice(0, 4), bytes: wav.length });
            return { provider: 'local', model: request.model,
              text: calls.transcriptions.length === 1 ? 'First spoken message'
                : calls.transcriptions.length === 2 ? 'Second spoken message' : 'Spoken message ' + calls.transcriptions.length };
          },
          cancel: async () => ({ cancelled: false }),
        };

        // Synthetic browser audio APIs: no native AudioContext or device is opened.
        // The actual whisperCapture resampler, segmenter and WAV encoder still run.
        class FakeTrack extends EventTarget {
          readyState = 'live';
          stop() {
            if (this.readyState !== 'ended') calls.stops++;
            this.readyState = 'ended';
          }
        }
        Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async () => {
          if (!captureArmed) throw new Error("Unarmed microphone request");
          captureArmed = false;
          calls.microphone.push({ active: active(), creates: calls.creates.length,
            prompts: calls.prompts.length, transcriptions: calls.transcriptions.length });
          const track = new FakeTrack();
          return { getTracks: () => [track] };
        } });
        let audioNode;
        window.AudioContext = class {
          sampleRate = 16000;
          state = 'running';
          destination = {};
          audioWorklet = { addModule: async () => {} };
          async resume() {}
          async close() { this.state = 'closed'; }
          createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
        };
        window.AudioWorkletNode = class {
          constructor() { audioNode = this; }
          port = { onmessage: null, postMessage() {}, close() {} };
          connect() {}
          disconnect() {}
        };
        let whisperState;
        function WhisperStateProbe() {
          whisperState = useWhisperMode();
          return null;
        }
        window.qaWhisper = {
          calls, errors,
          holdTurns: value => { holdTurns = value; },
          completeTurn: () => {
            if (!heldTurn) throw Error('No held chat turn');
            const request = heldTurn;
            heldTurn = null;
            emitTurn(request, { type: 'message_committed', text: 'Completed: ' + request.content,
              eventId: 'held-answer-' + request.operationId, sequence: calls.prompts.length * 10 + 1,
              turnId: 'turn-' + request.operationId, messageId: 'assistant-' + request.operationId });
            window.__mockEmit({ kind: 'turn-result', sessionId: request.sessionId,
              operationId: request.operationId, clientMessageId: request.clientMessageId, turnId: 'turn-' + request.operationId,
              result: { stopReason: 'completed', exitCode: 0, finalMessage: 'Completed: ' + request.content } });
          },
          mode: value => { creationMode = value; },
          chatUsable: value => { chatUsable = value; },
          resolve: () => { if (!resolveCreation) throw Error('No delayed creation'); resolveCreation(); resolveCreation = null; },
          delayed: () => !!resolveCreation,
          rowPending: () => !!publishCreatedRow,
          publishRow: () => { if (!publishCreatedRow) throw Error('No delayed session row'); publishCreatedRow(); publishCreatedRow = null; },
          configure: () => updateWhisperConfig({ language: 'de' }),
          invalidateConnection: () => window.__mockEmit({ kind: 'session-observer-invalidated', sessionId: 'mock-session-1' }),
          utterance: () => {
            if (!audioNode?.port.onmessage) throw Error('Capture target is not ready');
            for (let frame = 0; frame < 220; frame++) {
              const samples = new Float32Array(160);
              if (frame < 60) for (let index = 0; index < samples.length; index++) samples[index] = index % 2 ? .2 : -.2;
              audioNode.port.onmessage({ data: { type: 'pcm', samples } });
            }
          },
          snapshot: () => ({ calls, errors, active: active(), welcome: !!document.querySelector('.welcome'),
            draft: document.querySelector('.composer textarea')?.value ?? null,
            phase: whisperState?.phase ?? null,
            ready: !!whisperState && !whisperState.enabled && !whisperState.starting,
            waveStyle: whisperState?.config.waveStyle ?? null,
            pressed: document.querySelector('.whisper-mode-toggle')?.getAttribute('aria-pressed'),
            running: document.querySelector('.composer .send-btn')?.dataset.running === 'true',
            queued: [...document.querySelectorAll('.queue-row .queue-text')].map(element => element.textContent),
            recovery: !!document.querySelector('.whisper-recovery'),
            recoveryText: document.querySelector('.whisper-recovery textarea')?.value ?? null,
            retryDisabled: [...document.querySelectorAll('.whisper-recovery button')].find(button => button.textContent.trim() === 'Retry send')?.disabled ?? null,
            transcript: document.querySelector('.transcript-zone')?.textContent ?? '',
            notice: document.querySelector('.quickstart-error,.session-notice')?.textContent ?? '',
            model: localStorage.getItem('agenc-desktop:default-model'),
            provider: localStorage.getItem('agenc-desktop:last-provider'),
            permissions: localStorage.getItem('agenc-desktop:default-permission-mode'),
          }),
        };
        applyTheme(loadSettings());
        document.documentElement.classList.add('platform-mac');
        createRoot(document.getElementById('root')).render(React.createElement(React.Fragment, null,
          React.createElement(App, { justOnboarded: true }), React.createElement(WhisperStateProbe)));
      `,
      resolveDir: repoRoot, sourcefile: 'whisper-new-session-harness.jsx', loader: 'jsx',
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
  const finish = async (error) => {
    if (completed) return;
    completed = true;
    clearTimeout(deadline);
    if (error) console.error(error.stack || error);
    if (window && !window.isDestroyed() && process.env.WHISPER_NEW_SESSION_CAPTURES) {
      let captureDeadline;
      try {
        const captures = process.env.WHISPER_NEW_SESSION_CAPTURES;
        await fs.mkdir(captures, { recursive: true });
        const image = await Promise.race([window.webContents.capturePage(), new Promise((_resolve, reject) => {
          captureDeadline = setTimeout(() => reject(new Error('Screenshot timed out')), 1500);
        })]);
        await fs.writeFile(join(captures, error ? 'failure.png' : 'complete.png'), image.toPNG());
      } catch { /* Preserve the original test outcome if capture fails. */ }
      finally { clearTimeout(captureDeadline); }
    }
    window?.destroy();
    // Vitest owns the profile and removes it after Chromium exits. Standalone
    // checks retry transient profile writes and still preserve the test status.
    try {
      if (!process.env.WHISPER_NEW_SESSION_DIRECTORY) {
        await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    } catch (cleanupError) { console.error('Harness profile cleanup failed:', cleanupError.message); }
    finally { app.exit(error ? 1 : 0); }
  };
  const deadline = setTimeout(() => void finish(new Error('Whisper new-session harness timed out')), 40_000);
  try {
    const htmlPath = await prepareHarness();
    await app.whenReady();
    window = new BrowserWindow({ width: 1180, height: 820, show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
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
    const until = async (code, label) => {
      const end = Date.now() + 4500;
      while (!await js('return ' + code)) {
        if (Date.now() >= end) throw Error('Missing ' + label + ': ' + JSON.stringify(await snapshot()));
        await pause(30);
      }
    };
    const snapshot = () => js('return window.qaWhisper.snapshot();');
    const click = selector => js('const element = document.querySelector(' + JSON.stringify(selector)
      + '); if (!element || element.disabled) throw Error("Missing enabled button"); element.click();');
    const fill = value => js('const input = document.querySelector(".composer textarea");'
      + 'Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(input,' + JSON.stringify(value) + ');'
      + 'input.dispatchEvent(new Event("input",{bubbles:true}));');
    const reset = async (mode, { revealSidebar = true } = {}) => {
      await window.loadFile(htmlPath);
      await until('!!document.querySelector(".welcome") && document.querySelectorAll(".session-item").length === 2', 'welcome');
      // The app keeps unsent text over a reload. Every part starts with an empty box.
      if (await js('return !!document.querySelector(".composer textarea")?.value')) await fill('');
      await js('window.qaWhisper.mode(' + JSON.stringify(mode) + ');');
      await pause(80);
      // Later scenarios exercise real sidebar navigation after an explicit reveal.
      if (revealSidebar) {
        await click('.sidebar-reveal');
        await until('!document.querySelector(".sidebar").inert', 'interactive sidebar');
      }
    };
    await window.loadURL('about:blank');
    contents.debugger.attach('1.3');
    await contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });

    await reset('immediate', { revealSidebar: false });
    await until(`window.qaWhisper.snapshot().ready && !!document.querySelector('.composer button[aria-label="Start Whisper"]')`, 'ready composer on a fresh start');
    await pause(350);
    const fresh = await snapshot();
    // The normal app boot syncs the already-saved usable provider to Core.
    // Voice must add no provider/configuration mutations of its own.
    assert.deepEqual(fresh.calls.mutations, [{ name: 'setDefaultModel', args: ['anthropic', 'claude-sonnet-5'] }]);
    assert.equal(fresh.phase, 'paused');
    assert.equal(fresh.waveStyle, 'aurora');
    assert.equal(fresh.pressed, 'false', 'the microphone is not active');
    assert.equal(fresh.calls.microphone.length, 0);
    assert.equal(fresh.calls.transcriptions.length, 0);
    assert.equal(fresh.calls.prompts.length, 0);
    assert.equal(fresh.calls.creates.length, 0, 'displaying Whisper does not create a session');
    assert.equal(await js('return !!document.querySelector(".composer .voice-recorder,.composer-whisper-mic,.composer-divider");'), false,
      'the composer has no second recorder or orphaned separator');
    assert.equal(await js(`return !!document.querySelector('.composer button[aria-label="Start Whisper"]');`), true,
      'the empty composer exposes the shared Whisper control');
    assert.equal(await js('return !!document.querySelector(".sidebar .whisper-panel,.sidebar .whisper-presence,.sidebar .whisper-wave");'), false,
      'the sidebar has no duplicate Whisper wave or listening control');
    assert.equal(await js('return document.querySelector(".app").classList.contains("sidebar-hidden");'), true,
      'initial model selection stays focused even when the composer voice control is ready');
    assert.equal(await js('return document.querySelector(".sidebar").inert;'), true);
    await click('.sidebar-reveal');
    await until('!document.querySelector(".app").classList.contains("sidebar-hidden")', 'explicit sidebar reveal');
    assert.equal(await js('return document.querySelector(".sidebar").inert;'), false);
    assert.equal((await snapshot()).calls.microphone.length, 0, 'revealing the sidebar never starts capture');
    await js('window.qaWhisper.chatUsable(false);');
    await click('.composer button[aria-label="Start Whisper"]');
    await until('window.qaWhisper.snapshot().notice.includes("Set up a chat model")', 'provider setup error');
    const blocked = await snapshot();
    assert.equal(blocked.calls.creates.length, 0, 'no provider means no session creation');
    assert.equal(blocked.calls.microphone.length, 0, 'no provider means no microphone');
    assert.equal(blocked.waveStyle, 'aurora');
    assert.equal(blocked.ready, true);
    assert.equal(blocked.pressed, 'false');
    assert.equal(await js('const notice=document.querySelector(".welcome-notice");const composer=document.querySelector(".composer");return notice.getBoundingClientRect().bottom <= composer.getBoundingClientRect().top - 32;'), true,
      'provider guidance clears the floating workspace strip');
    await js('window.qaWhisper.chatUsable(true);');
    await pause(100);
    assert.equal((await snapshot()).calls.microphone.length, 0, 'provider configuration never auto-starts listening');
    if (process.env.WHISPER_NEW_SESSION_CAPTURES) {
      await fs.mkdir(process.env.WHISPER_NEW_SESSION_CAPTURES, { recursive: true });
      await fs.writeFile(join(process.env.WHISPER_NEW_SESSION_CAPTURES, 'ready-default-aurora.png'), (await contents.capturePage()).toPNG());
    }
    await fill('Keep my typed welcome draft');
    await pause(50);
    // A retained text draft correctly exposes Send, so use the shared topbar toggle.
    await click('.whisper-mode-toggle');
    await until('window.qaWhisper.snapshot().phase === "listening"', 'listening after session creation');
    const beforeSpeech = await snapshot();
    assert.equal(beforeSpeech.active, 'voice-session-1');
    assert.equal(beforeSpeech.draft, 'Keep my typed welcome draft');
    assert.equal(beforeSpeech.running, false, 'new session is idle until speech');
    assert.equal(await js('return !!document.querySelector(".composer .voice-recorder,.composer-whisper-mic,.composer-divider");'), false,
      'session composer shares Whisper without a second recorder');
    assert.equal(await js(`return !!document.querySelector('.composer button[aria-label="Stop Whisper"]');`), true,
      'active capture replaces the primary action even with a retained draft');
    assert.equal(beforeSpeech.transcript, '', 'typed draft is not submitted');
    // A new chat carries the Light setting, on by default, and that it follows the settings defaults.
    assert.deepEqual(beforeSpeech.calls.creates, [{ cwd: '/home/demo/projects/agenc-desktop',
      provider: 'anthropic', model: 'claude-sonnet-5', permissionMode: 'acceptEdits', lightMode: true, origin: 'settings-default' }]);
    assert.deepEqual(beforeSpeech.calls.microphone, [{ active: 'voice-session-1', creates: 1, prompts: 0, transcriptions: 0 }]);
    await js('window.qaWhisper.utterance();');
    await until('window.qaWhisper.calls.prompts.length === 1 && window.qaWhisper.calls.completed.length === 1 && !window.qaWhisper.snapshot().running', 'first completed normal chat turn');
    const firstSpeech = await snapshot();
    assert.match(firstSpeech.transcript, /First spoken message/);
    assert.equal(firstSpeech.draft, 'Keep my typed welcome draft');
    assert.deepEqual(firstSpeech.queued, []);
    await js('window.qaWhisper.utterance();');
    await until('window.qaWhisper.calls.prompts.length === 2 && window.qaWhisper.calls.completed.length === 2 && !window.qaWhisper.snapshot().running', 'second completed normal chat turn');
    const secondSpeech = await snapshot();
    assert.match(secondSpeech.transcript, /Second spoken message/);
    assert.deepEqual(secondSpeech.calls.prompts.map(request => [request.sessionId, request.content]), [
      ['voice-session-1', 'First spoken message'], ['voice-session-1', 'Second spoken message'],
    ]);
    assert.deepEqual(secondSpeech.queued, []);
    const sequentialQueueLengths = [firstSpeech.queued.length, secondSpeech.queued.length];
    for (let turn = 3; turn <= 7; turn++) {
      await js('window.qaWhisper.utterance();');
      await until('window.qaWhisper.calls.prompts.length === ' + turn
        + ' && window.qaWhisper.calls.completed.length === ' + turn
        + ' && !window.qaWhisper.snapshot().running && window.qaWhisper.snapshot().phase === "listening"', 'completed spoken turn ' + turn);
      const current = await snapshot();
      assert.deepEqual(current.queued, [], 'completed speech is not permanently counted against the queue');
      assert.equal(current.recovery, false, 'normal sequential speech does not create an unsent recovery card');
      assert.equal(current.draft, 'Keep my typed welcome draft');
      assert.equal(current.calls.prompts.at(-1).content, 'Spoken message ' + turn);
      sequentialQueueLengths.push(current.queued.length);
    }
    const sequentialSpeech = await snapshot();
    assert.deepEqual(sequentialSpeech.calls.prompts.map(request => request.sessionId), Array(7).fill('voice-session-1'));
    assert.equal(sequentialSpeech.calls.creates.length, 1);
    assert.equal(sequentialSpeech.calls.microphone.length, 1);
    assert.deepEqual(sequentialSpeech.calls.mutations, fresh.calls.mutations);
    assert.equal(secondSpeech.calls.creates.length, 1);
    assert.equal(secondSpeech.draft, 'Keep my typed welcome draft');
    assert.equal(secondSpeech.model, 'claude-sonnet-5');
    assert.equal(secondSpeech.provider, 'anthropic');
    assert.equal(secondSpeech.permissions, 'acceptEdits');
    assert.deepEqual(secondSpeech.calls.mutations, fresh.calls.mutations);
    assert.ok(secondSpeech.calls.transcriptions.every(request => request.wav === 'RIFF' && request.bytes > 44));
    // A session observer can be invalidated while the connection still looks
    // connected. Existing capture must stop even when the selected ID is stable.
    await js('window.qaWhisper.invalidateConnection();');
    await until('window.qaWhisper.calls.stops === 1 && window.qaWhisper.snapshot().pressed === "false"', 'capture release on connection invalidation');
    const afterReconnect = await snapshot();
    assert.equal(afterReconnect.active, 'voice-session-1');
    assert.equal(afterReconnect.calls.microphone.length, 1, 'reconnection cannot restart capture');
    assert.equal(afterReconnect.calls.prompts.length, 7, 'reconnection cannot send a phrase');

    // A real App queue is held busy by synthetic backend admission/results.
    // Hardware and RPCs are fake, but no renderer queue or controller state is patched.
    await reset('immediate');
    await js('window.qaWhisper.holdTurns(true);');
    await click('.whisper-mode-toggle');
    await until('window.qaWhisper.snapshot().phase === "listening"', 'busy queue capture');
    await js('window.qaWhisper.utterance();');
    await until('window.qaWhisper.calls.prompts.length === 1 && window.qaWhisper.snapshot().running && window.qaWhisper.snapshot().phase === "listening"', 'held spoken turn');
    for (let turn = 2; turn <= 6; turn++) {
      await js('window.qaWhisper.utterance();');
      await until('window.qaWhisper.calls.transcriptions.length === ' + turn
        + ' && window.qaWhisper.snapshot().queued.length === ' + (turn - 1)
        + ' && window.qaWhisper.snapshot().phase === "listening"', 'bounded waiting phrase ' + turn);
      assert.equal((await snapshot()).calls.prompts.length, 1, 'busy speech stays queued');
    }
    await js('window.qaWhisper.utterance();');
    await until('window.qaWhisper.snapshot().recovery && window.qaWhisper.snapshot().phase === "paused" && window.qaWhisper.calls.stops === 1', 'visible retained overflow');
    const overflow = await snapshot();
    assert.equal(overflow.calls.transcriptions.length, 7);
    assert.equal(overflow.calls.prompts.length, 1);
    assert.equal(overflow.queued.length, 5);
    assert.equal(overflow.recoveryText, 'Spoken message 7');
    if (process.env.WHISPER_NEW_SESSION_CAPTURES) {
      await fs.mkdir(process.env.WHISPER_NEW_SESSION_CAPTURES, { recursive: true });
      await fs.writeFile(join(process.env.WHISPER_NEW_SESSION_CAPTURES, 'pending-recovery.png'), (await contents.capturePage()).toPNG());
    }
    const recoveryAction = name => js('const button = [...document.querySelectorAll(".whisper-recovery button")].find(button => button.textContent.trim() === '
      + JSON.stringify(name) + '); if (!button || button.disabled) throw Error("Missing enabled recovery action"); button.click();');
    await recoveryAction('Copy text');
    assert.deepEqual((await snapshot()).calls.copies, ['Spoken message 7']);
    await click('[data-session-id="mock-session-1"] .session-item-main');
    await until('window.qaWhisper.snapshot().active === "mock-session-1" && window.qaWhisper.snapshot().retryDisabled === true', 'cross-session retry refusal');
    const foreignRecovery = await snapshot();
    assert.equal(foreignRecovery.recoveryText, 'Spoken message 7');
    assert.equal(foreignRecovery.calls.prompts.length, 1);
    await click('[data-session-id="voice-session-1"] .session-item-main');
    await until('window.qaWhisper.snapshot().active === "voice-session-1" && window.qaWhisper.snapshot().retryDisabled === false', 'return to original recovery target');
    const drainLengths = [];
    for (let prompts = 2; prompts <= 6; prompts++) {
      await js('window.qaWhisper.completeTurn();');
      await until('window.qaWhisper.calls.prompts.length === ' + prompts
        + ' && window.qaWhisper.snapshot().queued.length === ' + (6 - prompts)
        + ' && window.qaWhisper.snapshot().running', 'FIFO queue drain ' + prompts);
      drainLengths.push((await snapshot()).queued.length);
    }
    await js('window.qaWhisper.completeTurn();');
    await until('window.qaWhisper.calls.completed.length === 6 && !window.qaWhisper.snapshot().running', 'drained busy turn completion');
    const drained = await snapshot();
    assert.equal(drained.recoveryText, 'Spoken message 7', 'draining never auto-retries retained text');
    assert.equal(drained.calls.prompts.length, 6);
    assert.deepEqual(drained.queued, []);
    await js('const button = [...document.querySelectorAll(".whisper-recovery button")].find(button => button.textContent.trim() === "Retry send"); if (!button || button.disabled) throw Error("Missing retry"); button.click(); button.click();');
    await until('window.qaWhisper.calls.prompts.length === 7 && !window.qaWhisper.snapshot().recovery', 'one explicit retry');
    await js('window.qaWhisper.completeTurn();');
    await until('window.qaWhisper.calls.completed.length === 7 && !window.qaWhisper.snapshot().running', 'retried voice completion');
    // Leaving the conversation stops capture, but Whisper remains available.
    await until('window.qaWhisper.snapshot().ready', 'ready Whisper after stopping capture');
    const recovered = await snapshot();
    assert.deepEqual(recovered.calls.prompts.map(request => request.content), [
      'First spoken message', 'Second spoken message', 'Spoken message 3', 'Spoken message 4',
      'Spoken message 5', 'Spoken message 6', 'Spoken message 7',
    ]);
    assert.deepEqual(recovered.queued, []);
    assert.equal(recovered.calls.microphone.length, 1, 'retry cannot restart the microphone');
    assert.equal(recovered.calls.stops, 1);
    assert.equal(recovered.pressed, 'false');
    assert.equal(recovered.phase, 'paused');
    const busyRecovery = { maximumQueued: overflow.queued.length, drainLengths, retainedText: overflow.recoveryText,
      crossSessionRetryDisabled: foreignRecovery.retryDisabled, explicitRetryCount: recovered.calls.prompts.length - drained.calls.prompts.length,
      completed: recovered.calls.completed.length, queueAfter: recovered.queued.length,
      microphones: recovered.calls.microphone.length, stoppedMicrophones: recovered.calls.stops, copies: recovered.calls.copies };

    await reset('reject');
    await fill('Draft after rejection');
    await click('.whisper-mode-toggle');
    await until('document.body.textContent.includes("Fixture session creation rejected")', 'creation rejection');
    const rejected = await snapshot();
    assert.equal(rejected.calls.creates.length, 1);
    assert.equal(rejected.calls.microphone.length, 0);
    assert.equal(rejected.calls.prompts.length, 0);
    assert.equal(rejected.draft, 'Draft after rejection');

    await reset('delayed');
    await js(`const button = document.querySelector('.composer button[aria-label="Start Whisper"]'); button.click(); button.click();`);
    await pause(150);
    assert.equal((await snapshot()).calls.microphone.length, 0);
    await js('if (window.qaWhisper.delayed()) window.qaWhisper.resolve();');
    await pause(500);
    const cancelled = await snapshot();
    assert.ok(cancelled.calls.creates.length <= 1, 'two clicks create at most one session');
    assert.equal(cancelled.calls.microphone.length, 0, 'cancelled start cannot open a microphone later');
    assert.equal(cancelled.calls.prompts.length, 0);
    assert.equal(cancelled.pressed, 'false');

    await reset('delayed');
    await click('.whisper-mode-toggle');
    await until('window.qaWhisper.delayed()', 'delayed create before cancellation');
    await click('.whisper-mode-toggle');
    await js('window.qaWhisper.resolve();');
    await pause(500);
    const stopped = await snapshot();
    assert.equal(stopped.calls.creates.length, 1);
    assert.equal(stopped.calls.microphone.length, 0, 'turning Whisper off invalidates pending activation');
    assert.equal(stopped.calls.prompts.length, 0);
    assert.equal(stopped.pressed, 'false');

    await reset('delayed');
    await click('.whisper-mode-toggle');
    await until('window.qaWhisper.delayed()', 'delayed create before navigation');
    await click('[data-session-id="mock-session-1"] .session-item-main');
    await until('window.qaWhisper.snapshot().active === "mock-session-1"', 'navigation to another conversation');
    await js('window.qaWhisper.resolve();');
    await pause(500);
    const navigated = await snapshot();
    assert.equal(navigated.calls.microphone.length, 0, 'navigation invalidates pending microphone activation');
    assert.equal(navigated.calls.prompts.length, 0);
    assert.equal(navigated.pressed, 'false');

    await reset('delayed');
    await click('.whisper-mode-toggle');
    await until('window.qaWhisper.delayed()', 'delayed create before New session');
    await click('.side-primary-new-session');
    await js('window.qaWhisper.resolve();');
    await pause(500);
    const newSession = await snapshot();
    assert.equal(newSession.calls.microphone.length, 0, 'New session invalidates pending activation even from welcome');
    assert.equal(newSession.calls.prompts.length, 0);
    assert.equal(newSession.pressed, 'false');

    // Core can resolve agent creation before session.list publishes its row.
    // Keep editing the same mounted welcome composer until that row arrives.
    const beginSnapshotGap = async () => {
      await reset('delayed-snapshot');
      await fill('Draft when creation begins');
      await click('.whisper-mode-toggle');
      await until('window.qaWhisper.rowPending()', 'created session waiting for its snapshot row');
      await pause(80);
      const waiting = await snapshot();
      assert.equal(waiting.welcome, true, 'welcome remains mounted while the session row is missing');
      assert.equal(waiting.active, null);
      assert.equal(waiting.calls.creates.length, 1);
      assert.equal(waiting.calls.microphone.length, 0, 'capture waits for the created session row');
      assert.equal(waiting.calls.prompts.length, 0);
      return waiting;
    };
    await beginSnapshotGap();
    await fill('Latest draft edited while the session row was pending');
    await pause(50);
    await js('window.qaWhisper.publishRow();');
    await until('window.qaWhisper.snapshot().phase === "listening"', 'capture after delayed session row');
    const delayedSnapshot = await snapshot();
    assert.equal(delayedSnapshot.active, 'voice-session-1');
    assert.equal(delayedSnapshot.draft, 'Latest draft edited while the session row was pending');
    assert.equal(delayedSnapshot.calls.creates.length, 1);
    assert.equal(delayedSnapshot.calls.microphone.length, 1);
    assert.equal(delayedSnapshot.calls.prompts.length, 0);
    assert.equal(delayedSnapshot.transcript, '');
    await click('.whisper-mode-toggle');
    await until('window.qaWhisper.calls.stops === 1', 'delayed-row synthetic stream release');


    const snapshotGapCancellations = [];
    for (const reason of ['stop', 'navigate', 'new-session', 'config', 'connection-generation']) {
      await beginSnapshotGap();
      if (reason === 'stop') await click('.whisper-mode-toggle');
      else if (reason === 'navigate') {
        await click('[data-session-id="mock-session-1"] .session-item-main');
        await until('window.qaWhisper.snapshot().active === "mock-session-1"', 'navigation while waiting for a session row');
      } else if (reason === 'new-session') await click('.side-primary-new-session');
      else if (reason === 'config') await js('window.qaWhisper.configure();');
      else await js('window.qaWhisper.invalidateConnection();');
      await pause(80);
      await js('window.qaWhisper.publishRow();');
      await pause(200);
      const cancelledGap = await snapshot();
      assert.equal(cancelledGap.calls.creates.length, 1, reason + ': no duplicate creation');
      assert.equal(cancelledGap.calls.microphone.length, 0, reason + ': late session row cannot start capture');
      assert.equal(cancelledGap.calls.prompts.length, 0);
      assert.equal(cancelledGap.pressed, 'false');
      assert.equal(cancelledGap.active, reason === 'navigate' ? 'mock-session-1' : null, reason + ': late session row cannot replace navigation');
      assert.deepEqual(cancelledGap.errors, []);
      snapshotGapCancellations.push({ reason, microphones: cancelledGap.calls.microphone.length });
    }
    for (const state of [beforeSpeech, firstSpeech, secondSpeech, sequentialSpeech, overflow, foreignRecovery, drained, recovered, rejected, cancelled, stopped, navigated, newSession,
      delayedSnapshot]) assert.deepEqual(state.errors, []);
    assert.equal(permissionRequests, 0, 'no native device permission requested');
    assert.deepEqual(externalRequests, [], 'no external network attempted');
    const result = { idleBeforeSpeech: true, draftPreserved: true, promptSessions: sequentialSpeech.calls.prompts.map(request => request.sessionId),
      completedSpokenTurns: sequentialSpeech.calls.completed.length, sequentialQueueLengths, busyRecovery,
      creates: sequentialSpeech.calls.creates.length, fakeMicrophones: sequentialSpeech.calls.microphone.length,
      rejectedMicrophones: rejected.calls.microphone.length, cancelledMicrophones: cancelled.calls.microphone.length,
      stoppedMicrophones: stopped.calls.microphone.length, navigatedMicrophones: navigated.calls.microphone.length,
      newSessionMicrophones: newSession.calls.microphone.length,
      delayedSnapshotDraft: delayedSnapshot.draft, snapshotGapCancellations,
      permissionRequests, externalRequests };
    await new Promise(resolve => process.stdout.write('WHISPER_NEW_SESSION_RESULT:' + JSON.stringify(result) + '\n', resolve));
    await finish();
  } catch (error) { await finish(error); }
}

if (process.argv.includes('--prepare-only')) {
  void prepareHarness().then(() => console.log('PASS: actual App and synthetic audio regression bundle compiles; no window, Core, microphone or network.'))
    .finally(() => fs.rm(directory, { recursive: true, force: true }))
    .catch(error => { console.error(error); process.exitCode = 1; });
} else { void runHarness(); }
