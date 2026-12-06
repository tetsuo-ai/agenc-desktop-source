// Real Composer, shared WhisperController, capture segmenter and action rendering.
// All IPC and audio devices are test-only. No native microphone or external network.
const { mkdtempSync } = require('node:fs');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const assert = require('node:assert/strict');
const { build } = require('esbuild');

const repoRoot = resolve(__dirname, '..');
const directory = process.env.COMPOSER_ACTION_DIRECTORY || mkdtempSync(join(tmpdir(), 'agenc-composer-action-'));
const electron = process.versions.electron ? require('electron') : null;
// Never share Chromium storage or singleton locks with the user's running app.
if (electron) electron.app.setPath('userData', join(directory, 'profile'));

async function prepareHarness() {
  await build({ stdin: {
    contents: String.raw`
      import React, { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { flushSync } from 'react-dom';
      import { Composer } from './src/renderer/src/components/Composer.tsx';
      import { installDevMock } from './src/renderer/src/devMock.ts';
      import { settingsCache } from './src/renderer/src/settingsData.ts';
      import { getWhisperSpeechActive, setWhisperEnabled, setWhisperPhase,
        updateWhisperConfig, useWhisperMode, useWhisperTarget } from './src/renderer/src/whisperMode.ts';
      import './src/renderer/styles.css';

      localStorage.clear();
      installDevMock();
      window.agenc.platform = 'darwin';
      settingsCache.plugins = { plugins: [], skills: [] };
      window.agenc.fileInfo = async path => ({ exists: true, size: 12, approvedPath: path });
      const calls = { send: [], voice: [], stop: 0, toggle: 0, prepare: 0, microphones: 0,
        tracksStopped: 0, contextsClosed: 0, transcribe: [], cancel: [], framesDrawn: 0, bitmapResets: 0 };
      const errors = [];
      addEventListener('error', event => errors.push(String(event.error?.stack || event.message)));
      addEventListener('unhandledrejection', event => errors.push(String(event.reason?.stack || event.reason)));
      let resolveTranscription;
      window.agenc.whisper = {
        status: async () => ({ available: true, engine: 'whisper.cpp', optionsVersion: 1,
          models: [{ id: 'base', installed: true }, { id: 'small', installed: true }] }),
        install: async () => { throw Error('Unexpected model installation'); },
        transcribe: request => { calls.transcribe.push({ requestId: request.requestId, header: atob(request.data).slice(0, 4) });
          return new Promise(resolve => { resolveTranscription = resolve; }); },
        cancel: async requestId => { calls.cancel.push(requestId); return { cancelled: true }; },
      };
      class FakeTrack extends EventTarget {
        readyState = 'live';
        stop() { if (this.readyState !== 'ended') calls.tracksStopped++; this.readyState = 'ended'; }
      }
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async () => {
        calls.microphones++;
        const track = new FakeTrack();
        return { getTracks: () => [track] };
      } });
      let audioNode;
      window.AudioContext = class {
        sampleRate = 16000; state = 'running'; destination = {};
        audioWorklet = { addModule: async () => {} };
        async resume() {}
        async close() { if (this.state !== 'closed') calls.contextsClosed++; this.state = 'closed'; }
        createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
      };
      window.AudioWorkletNode = class {
        constructor() { audioNode = this; }
        port = { onmessage: null, postMessage() {}, close() {} };
        connect() {} disconnect() {}
      };
      const originalStroke = CanvasRenderingContext2D.prototype.stroke;
      CanvasRenderingContext2D.prototype.stroke = function(...args) {
        calls.framesDrawn++;
        return originalStroke.apply(this, args);
      };
      // Assigning either bitmap dimension clears the canvas, including a write
      // of its current value. A status change is not a resize.
      for (const name of ['width', 'height']) {
        const descriptor = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, name);
        Object.defineProperty(HTMLCanvasElement.prototype, name, { ...descriptor,
          set(value) {
            if (this.classList.contains('composer-action-whisper-wave')) calls.bitmapResets++;
            descriptor.set.call(this, value);
          },
        });
      }
      const wavePaintTimes = [];
      const originalClear = CanvasRenderingContext2D.prototype.clearRect;
      CanvasRenderingContext2D.prototype.clearRect = function(...args) {
        if (this.canvas.classList.contains('composer-action-whisper-wave')) wavePaintTimes.push(performance.now());
        return originalClear.apply(this, args);
      };
      const pendingFrames = new Set();
      const nativeFrame = requestAnimationFrame.bind(window), nativeCancel = cancelAnimationFrame.bind(window);
      window.requestAnimationFrame = callback => {
        const id = nativeFrame(time => { pendingFrames.delete(id); callback(time); });
        pendingFrames.add(id); return id;
      };
      window.cancelAnimationFrame = id => { pendingFrames.delete(id); nativeCancel(id); };
      const root = createRoot(document.getElementById('root'));
      let configure;
      let latestWhisper;
      let markedCanvas;
      let markedBitmapResets;
      let markedButton;
      let markedVisuals;
      function Fixture() {
        const [options, setOptions] = useState({ running: false, disabled: false, inject: undefined });
        configure = patch => flushSync(() => setOptions(current => ({ ...current, ...patch })));
        const whisper = useWhisperMode();
        latestWhisper = whisper;
        useWhisperTarget('composer-fixture', text => { calls.voice.push(text); return true; },
          async () => { calls.prepare++; });
        return <div className="app"><main className="main"><Composer
          running={options.running} disabled={options.disabled} inject={options.inject}
          chips={{ modelLabel: 'V4 Flash 0731', modelValue: 'deepseek-ai/deepseek-v4-flash-0731',
            providerId: 'nvidia-nim', modelOptions: [{ value: 'deepseek-ai/deepseek-v4-flash-0731', label: 'V4 Flash 0731' }],
            effortValue: 'max', onPickModel() {}, onPickEffort() {},
            permissionLabel: 'bypass', permissionValue: 'bypass',
            permissionOptions: [{ value: 'bypass', label: 'Bypass permissions' }], onPickPermission() {} }}
          onInjectConsumed={() => setOptions(current => ({ ...current, inject: undefined }))}
          whisperAvailable={true} onToggleWhisper={() => {
            calls.toggle++;
            setWhisperEnabled(!(whisper.starting || (whisper.enabled && whisper.phase !== 'paused')));
          }} onSend={(content, images) => { calls.send.push({ content, images }); return false; }}
          onStop={() => { calls.stop++; configure({ running: false }); }}
        /></main></div>;
      }
      const dimensions = element => {
        if (!element) return null;
        const style = getComputedStyle(element);
        return { width: parseFloat(style.width), height: parseFloat(style.height),
          background: style.backgroundColor, color: style.color, animation: style.animationName,
          filter: style.filter, opacity: style.opacity, transform: style.transform,
          outlineStyle: style.outlineStyle, boxShadow: style.boxShadow };
      };
      const waveHeight = canvas => {
        if (!canvas) return 0;
        const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        let first = canvas.height, last = -1;
        for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
          if (pixels[(y * canvas.width + x) * 4 + 3] > 20) { first = Math.min(first, y); last = y; }
        }
        return Math.max(0, last - first + 1) * parseFloat(getComputedStyle(canvas).height) / canvas.height;
      };
      window.qaComposer = {
        configure: patch => configure(patch),
        attach: () => configure({ inject: { image: '/fixture/sample.txt', nonce: Date.now() } }),
        start: () => setWhisperEnabled(true), stop: () => setWhisperEnabled(false),
        pause: () => setWhisperPhase('paused'),
        wave: style => updateWhisperConfig({ waveStyle: style }),
        markVisuals: () => {
          markedButton = document.querySelector('.composer-action');
          markedVisuals = [...document.querySelectorAll('.composer-action-visual')];
        },
        visualContinuity: () => ({
          sameButton: markedButton === document.querySelector('.composer-action'),
          sameLayers: markedVisuals?.length === 4 && markedVisuals.every((node, index) => node === document.querySelectorAll('.composer-action-visual')[index]),
        }),
        traceVisuals: duration => new Promise(resolveTrace => {
          const started = performance.now(), samples = [];
          const sample = timestamp => {
            samples.push({ width: document.querySelector('.composer-action').getBoundingClientRect().width,
              capsuleWidth: parseFloat(getComputedStyle(document.querySelector('.composer-action-whisper')).width),
              layers: [...document.querySelectorAll('.composer-action-visual')].map(element => ({
                icon: element.dataset.icon, visible: element.dataset.visible,
                opacity: Number(getComputedStyle(element).opacity),
              })) });
            if (timestamp - started >= duration) resolveTrace(samples);
            else nativeFrame(sample);
          };
          nativeFrame(sample);
        }),
        waveFingerprint: () => {
          const canvas = document.querySelector('.composer-action-whisper-wave');
          if (!canvas) return null;
          const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
          let hash = 2166136261;
          for (let index = 0; index < pixels.length; index++) hash = Math.imul(hash ^ pixels[index], 16777619);
          return hash;
        },
        pcm: (speech, frames = 1) => {
          if (!audioNode?.port.onmessage) throw Error('Synthetic capture is not ready');
          for (let frame = 0; frame < frames; frame++) {
            const samples = new Float32Array(160);
            if (speech) for (let index = 0; index < samples.length; index++) samples[index] = index % 2 ? .2 : -.2;
            audioNode.port.onmessage({ data: { type: 'pcm', samples } });
          }
        },
        shortSpeechChunk: () => {
          const samples = new Float32Array(960);
          for (let index = 0; index < 480; index++) samples[index] = index % 2 ? .2 : -.2;
          audioNode.port.onmessage({ data: { type: 'pcm', samples } });
        },
        resolve: () => { resolveTranscription?.({ provider: 'local', model: 'base', text: 'Late cancelled transcript' }); },
        resolveEmpty: () => { resolveTranscription?.({ provider: 'local', model: 'base', text: '' }); },
        markWave: () => {
          markedCanvas = document.querySelector('.composer-action-whisper-wave');
          markedBitmapResets = calls.bitmapResets;
        },
        waveContinuity: () => ({
          sameCanvas: markedCanvas === document.querySelector('.composer-action-whisper-wave'),
          bitmapResets: calls.bitmapResets - markedBitmapResets,
        }),
        traceMotion: (duration, silenceAfter = null) => new Promise(resolveTrace => {
          const circle = document.querySelector('.composer-action-whisper');
          const started = performance.now();
          const paintsAtStart = wavePaintTimes.length;
          const samples = [];
          let released = false;
          const sample = timestamp => {
            const elapsed = timestamp - started;
            if (!released && silenceAfter !== null && elapsed >= silenceAfter) {
              released = true;
              window.qaComposer.pcm(false);
            }
            samples.push({ elapsed, scale: new DOMMatrixReadOnly(getComputedStyle(circle).transform).a,
              speaking: circle.dataset.speaking === 'true' });
            if (elapsed >= duration) resolveTrace({ samples, paints: wavePaintTimes.slice(paintsAtStart) });
            else nativeFrame(sample);
          };
          nativeFrame(sample);
        }),
        dispose: () => flushSync(() => root.unmount()),
        snapshot: () => {
          const button = document.querySelector('.composer-action');
          const circle = button?.querySelector('.composer-action-whisper');
          const canvas = circle?.querySelector('canvas');
          return { calls, errors, action: button?.dataset.action ?? null, disabled: button?.disabled ?? null,
            typing: button?.dataset.typing === 'true', label: button?.getAttribute('aria-label') ?? null,
            draft: document.querySelector('.composer textarea')?.value ?? null,
            attachments: document.querySelectorAll('.composer-attachment').length,
            phase: latestWhisper?.phase, enabled: latestWhisper?.enabled,
            vad: getWhisperSpeechActive(), speaking: circle?.dataset.speaking === 'true',
            wave: circle?.dataset.waveStyle ?? null, pendingFrames: pendingFrames.size,
            waveActive: circle?.dataset.active === 'true',
            target: dimensions(button), icon: dimensions(button?.querySelector('.composer-action-visual[data-visible="true"] img')),
            circle: dimensions(circle), square: dimensions(circle?.querySelector('.composer-action-whisper-square')),
            stopCircle: dimensions(button?.querySelector('.composer-action-stop')),
            stopSquare: dimensions(button?.querySelector('.composer-action-stop-square')),
            canvasPainted: canvas ? canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some((value, index) => index % 4 === 3 && value > 0) : false,
            waveHeight: waveHeight(canvas),
          };
        },
      };
      flushSync(() => root.render(<Fixture />));
    `, resolveDir: repoRoot, sourcefile: 'composer-action-fixture.jsx', loader: 'jsx',
  }, bundle: true, format: 'iife', platform: 'browser', outfile: join(directory, 'renderer.js'), logLevel: 'silent',
  loader: { '.svg': 'dataurl', '.png': 'dataurl', '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl' },
  plugins: [{ name: 'fake-audio-worklet-url', setup(bundler) {
    bundler.onResolve({ filter: /whisper-capture\.worklet\.js\?worker&url$/ }, () => ({ path: 'fixture-worklet', namespace: 'fixture' }));
    bundler.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export default "about:blank";', loader: 'js' }));
  } }],
  });
  // Production can load the global theme rules after component styles. Keep
  // that cascade in the fixture, not only esbuild's bundled import order.
  await build({ entryPoints: [join(repoRoot, 'src/renderer/styles.css')], bundle: true,
    outfile: join(directory, 'global.css'), logLevel: 'silent',
    loader: { '.svg': 'dataurl', '.png': 'dataurl', '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl' } });
  const html = join(directory, 'index.html');
  await fs.writeFile(html, '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><title>Composer action regression fixture</title><link rel="stylesheet" href="renderer.css"><link id="global-styles" rel="stylesheet" href="global.css"><style>html,body,#root{height:100%;margin:0}.app>.main{display:flex;flex-direction:column;justify-content:flex-end;min-width:0;padding:24px}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
  return html;
}

async function runHarness() {
  assert.ok(electron, 'Use Electron, or --prepare-only to compile without launching.');
  const { app, BrowserWindow } = electron;
  app.commandLine.appendSwitch('disable-gpu');
  app.on('window-all-closed', () => {});
  let window, finished = false;
  const finish = async error => {
    if (finished) return;
    finished = true;
    clearTimeout(deadline);
    if (error) console.error(error.stack || error);
    window?.destroy();
    try {
      if (!process.env.COMPOSER_ACTION_DIRECTORY) await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (cleanupError) { console.error('Fixture cleanup failed:', cleanupError.message); }
    finally { app.exit(error ? 1 : 0); }
  };
  const deadline = setTimeout(() => void finish(Error('Composer action harness timed out')), 35_000);
  try {
    const html = await prepareHarness();
    await app.whenReady();
    window = new BrowserWindow({ width: 940, height: 640, show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, offscreen: true } });
    const contents = window.webContents;
    let permissionRequests = 0;
    const externalRequests = [];
    contents.session.setPermissionRequestHandler((_owner, _permission, respond) => { permissionRequests++; respond(false); });
    contents.session.setPermissionCheckHandler(() => false);
    contents.session.webRequest.onBeforeRequest((request, respond) => {
      const protocol = new URL(request.url).protocol;
      if (['http:', 'https:', 'ws:', 'wss:'].includes(protocol)) externalRequests.push(request.url);
      respond({ cancel: !['file:', 'data:', 'about:'].includes(protocol) });
    });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', event => event.preventDefault());
    const js = code => contents.executeJavaScript('(()=>{' + code + '})()', true);
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const snapshot = () => js('return window.qaComposer.snapshot();');
    const until = async (expression, label) => {
      const end = Date.now() + 4000;
      while (!await js('return ' + expression)) {
        if (Date.now() >= end) throw Error('Missing ' + label + ': ' + JSON.stringify(await snapshot()));
        await pause(25);
      }
    };
    const click = selector => js('const element=document.querySelector(' + JSON.stringify(selector) + ');if(!element||element.disabled)throw Error("Missing enabled control");element.click();');
    const fill = async (value, inputType = 'insertText') => {
      await js('const input=document.querySelector(".composer textarea");input.focus();'
        + 'Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(input,' + JSON.stringify(value) + ');'
        + 'input.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:' + JSON.stringify(inputType) + '}));');
      await pause(30);
    };
    const capture = async name => {
      if (!process.env.COMPOSER_ACTION_CAPTURES) return;
      await fs.mkdir(process.env.COMPOSER_ACTION_CAPTURES, { recursive: true });
      const image = await contents.capturePage();
      assert.equal(image.isEmpty(), false, 'A rendered screenshot must not be empty');
      await fs.writeFile(join(process.env.COMPOSER_ACTION_CAPTURES, name + '.png'), image.toPNG());
    };
    await window.loadURL('about:blank');
    contents.debugger.attach('1.3');
    await contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await window.loadFile(html);
    await until('window.qaComposer?.snapshot().action === "voice"', 'empty composer microphone');
    const empty = await snapshot();
    assert.equal(empty.calls.microphones, 0, 'A visible microphone never starts capture');
    assert.deepEqual({ width: empty.target.width, height: empty.target.height }, { width: 44, height: 44 });
    assert.deepEqual({ width: empty.icon.width, height: empty.icon.height }, { width: 20, height: 20 });
    await js('window.qaComposer.markVisuals();window.qaComposer.markWave();');
    await js('document.querySelector(".composer-action").focus();');
    await pause(160);
    assert.equal((await snapshot()).target.outlineStyle, 'none', 'Keyboard focus must not add an outer circle to the approved icon');
    assert.equal(await js('return document.querySelector(".composer-action-focus");'), null, 'No extra underline below the action');
    assert.notEqual(await js('return getComputedStyle(document.querySelector(".composer-action-visual[data-visible=true]")).filter;'), 'none', 'Keyboard focus highlights the existing visual only');
    await capture('microphone-focused');
    await js('window.qaComposer.configure({disabled:true});');
    assert.equal((await snapshot()).disabled, true, 'Disconnected voice cannot start capture');
    await js('window.qaComposer.configure({disabled:false});');

    await fill('Keep this draft');
    let current = await snapshot();
    assert.equal(current.action, 'send');
    assert.equal(current.typing, true);
    assert.equal(current.icon.animation, 'composer-action-heartbeat');
    const dissolve = await js('return window.qaComposer.traceVisuals(380);');
    assert.ok(dissolve.some(sample => sample.layers.some(layer => layer.opacity > 0 && layer.opacity < 1)), 'Action change has intermediate dissolve frames');
    assert.equal(dissolve.at(-1).layers.filter(layer => layer.opacity > .99).length, 1, 'Only the selected icon remains visible');
    assert.deepEqual(await js('return window.qaComposer.visualContinuity();'), { sameButton: true, sameLayers: true }, 'Action transitions preserve the click target and both visual layers');
    await click('.composer-action');
    assert.equal((await snapshot()).calls.send[0].content, 'Keep this draft');
    assert.equal((await snapshot()).draft, 'Keep this draft', 'Rejected chat admission keeps the draft');
    await pause(1200);
    assert.equal((await snapshot()).typing, false, 'Typing pulse stops on idle');
    await fill('Pasted draft', 'insertFromPaste');
    assert.equal((await snapshot()).typing, false, 'Paste does not impersonate typing');
    await fill('');
    await js('window.qaComposer.attach();');
    await until('window.qaComposer.snapshot().attachments === 1 && window.qaComposer.snapshot().action === "send"', 'attachment-only send');
    assert.equal((await snapshot()).typing, false);
    await click('.composer-attachment-x');
    await until('window.qaComposer.snapshot().action === "voice"', 'microphone after removing last attachment');

    await fill('Keep this draft');
    await js('window.qaComposer.configure({running:true});');
    await until('window.qaComposer.snapshot().action === "stop"', 'plain response stop');
    current = await snapshot();
    assert.deepEqual({ width: current.stopCircle.width, height: current.stopCircle.height }, { width: 26, height: 26 });
    assert.deepEqual({ width: current.stopSquare.width, height: current.stopSquare.height }, { width: 9, height: 9 });
    assert.equal(current.waveActive, false, 'The mounted transition layer never keeps Whisper active');
    for (const order of ['first', 'last']) for (const [name, classes] of [['dark', 'theme-dark'], ['light', ''], ['glass-dark', 'theme-dark theme-glass'], ['glass-light', 'theme-glass']]) {
      await js('document.documentElement.className=' + JSON.stringify(classes + ' platform-mac') + ';'
        + 'document.head.' + (order === 'first' ? 'prepend' : 'append') + '(document.getElementById("global-styles"));'
        + 'document.querySelector(".composer-action").focus();');
      await pause(160);
      current = await snapshot();
      assert.equal(current.target.background, 'rgba(0, 0, 0, 0)', name + '/' + order + ': 44px hit target must stay transparent');
      assert.equal(current.target.outlineStyle, 'none');
      assert.equal(current.stopCircle.width, 26);
      assert.equal(current.stopSquare.width, 9);
      assert.notEqual(current.stopCircle.background, current.stopSquare.background);
      await capture('response-stop-' + name + '-' + order);
    }
    await js('document.documentElement.className="theme-dark platform-mac";document.querySelector(".composer textarea").focus();');
    await fill('Edited during response');
    assert.equal((await snapshot()).action, 'stop');
    await capture('response-stop-dark-rest');
    const stopTarget = await js('const rect=document.querySelector(".composer-action").getBoundingClientRect();return {x:Math.round(rect.x+rect.width/2+18),y:Math.round(rect.y+rect.height/2)};');
    contents.sendInputEvent({ type: 'mouseMove', ...stopTarget });
    contents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...stopTarget });
    contents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...stopTarget });
    await until('window.qaComposer.snapshot().action === "send"', 'response stop preserves draft');
    assert.equal(await js('return document.activeElement === document.querySelector(".composer textarea");'), true, 'Pointer Stop preserves input focus and never adds a sticky focus decoration');
    assert.equal((await snapshot()).draft, 'Edited during response');
    assert.equal((await snapshot()).calls.stop, 1);

    // A sidebar-style activation uses the same store observed by the composer.
    await js('window.qaComposer.start();');
    await until('window.qaComposer.snapshot().phase === "listening"', 'shared Whisper capture');
    const expansion = await js('return window.qaComposer.traceVisuals(410);');
    assert.ok(expansion.some(sample => sample.width > 44.1 && sample.width < 81.9), 'The target expands smoothly into the capsule');
    assert.ok(expansion.some(sample => sample.capsuleWidth > 26.1 && sample.capsuleWidth < 63.9), 'The visible capsule opens with the target');
    assert.ok(expansion.every(sample => sample.capsuleWidth <= sample.width), 'The emerging capsule never overlaps adjacent controls outside its target');
    current = await snapshot();
    assert.equal(current.action, 'whisper-stop');
    assert.equal(current.speaking, false, 'An open microphone is not speech');
    assert.equal(current.wave, 'aurora');
    assert.equal(current.waveActive, true);
    assert.equal(current.canvasPainted, true);
    assert.ok(current.waveHeight > 8, 'Quiet waveform remains visible across the capsule: ' + current.waveHeight);
    assert.deepEqual({ width: current.circle.width, height: current.circle.height }, { width: 64, height: 24 });
    assert.deepEqual({ width: current.target.width, height: current.target.height }, { width: 82, height: 44 });
    assert.deepEqual(await js('return window.qaComposer.waveContinuity();'), { sameCanvas: true, bitmapResets: 0 }, 'Starting Whisper preserves the mounted bitmap');
    // A native worklet chunk can contain speech followed by silence. The final
    // boolean is false before a render frame, but that speech still must pulse.
    await js('window.qaComposer.shortSpeechChunk();');
    assert.equal((await snapshot()).vad, false, 'Speech ended inside the same native callback');
    await until('window.qaComposer.snapshot().speaking', 'short syllable pulse between UI polls');
    await until('!window.qaComposer.snapshot().speaking', 'short syllable pulse settles');
    await js('window.qaComposer.pcm(true,30);');
    await until('window.qaComposer.snapshot().speaking', 'actual VAD-driven pulse');
    assert.equal((await snapshot()).circle.animation, 'none', 'Speech motion uses a continuous clock, not a restarted CSS animation');
    const activeMotion = await js('return window.qaComposer.traceMotion(650);');
    assert.ok(new Set(activeMotion.samples.map(sample => sample.scale.toFixed(4))).size > 5, 'Whisper heartbeat visibly changes the transform');
    const activeGaps = activeMotion.paints.slice(1).map((time, index) => time - activeMotion.paints[index]);
    assert.ok(activeGaps.length >= 18, 'Active speech renders enough waveform frames: ' + activeGaps.length);
    const sortedGaps = [...activeGaps].sort((a, b) => a - b);
    assert.ok(sortedGaps[Math.floor(sortedGaps.length / 2)] < 28, 'Waveform follows display frames rather than a 30fps sampling gate: ' + JSON.stringify(activeGaps));
    assert.ok(Math.max(...activeGaps) < 100, 'Active waveform has no large rendering gaps: ' + JSON.stringify(activeGaps));
    await capture('whisper-speaking');
    // Release at an arbitrary point inside the ongoing beat, not its resting
    // endpoint. The last frame of speech must ease into silence, never snap.
    const releaseMotion = await js('return window.qaComposer.traceMotion(1250,97);');
    let releaseBoundary = false;
    for (let index = 1; index < releaseMotion.samples.length; index++) {
      const previous = releaseMotion.samples[index - 1], next = releaseMotion.samples[index];
      const gap = next.elapsed - previous.elapsed;
      const continuousStep = .006 + gap * .0018;
      if (previous.speaking && !next.speaking) {
        releaseBoundary = true;
        assert.ok(Math.abs(next.scale - previous.scale) < continuousStep, 'Speech release must preserve the current scale: ' + JSON.stringify({ previous, next }));
      }
      if (gap < 40) assert.ok(Math.abs(next.scale - previous.scale) < continuousStep, 'Adjacent pulse frames must be continuous: ' + JSON.stringify({ previous, next }));
    }
    assert.equal(releaseBoundary, true, 'Trace includes the actual VAD release boundary');
    assert.ok(Math.abs(releaseMotion.samples.at(-1).scale - 1) < .002, 'Pulse smoothly returns to rest');
    await until('!window.qaComposer.snapshot().speaking', 'pulse release on silence');
    assert.equal((await snapshot()).vad, false);
    assert.equal((await snapshot()).circle.animation, 'none');
    assert.ok((await snapshot()).waveHeight > 8, 'Silence retains the visible waveform');
    const quietDraws = (await snapshot()).calls.framesDrawn;
    const quietFingerprint = await js('return window.qaComposer.waveFingerprint();');
    await pause(140);
    assert.ok((await snapshot()).calls.framesDrawn > quietDraws, 'Active silence keeps a gentle animation running');
    assert.notEqual(await js('return window.qaComposer.waveFingerprint();'), quietFingerprint, 'Quiet canvas pixels keep moving after the speech pulse settles');
    assert.equal(await js('return Math.abs(new DOMMatrixReadOnly(getComputedStyle(document.querySelector(".composer-action-whisper")).transform).a - 1) < .002;'), true, 'Ambient wave does not impersonate a speech heartbeat');

    // Exercise actual controller phase changes with empty transcription results.
    // No test-only phase override, audio device restart, or chat message is used.
    await js('window.qaComposer.markWave();');
    for (let index = 0; index < 2; index++) {
      await js('window.qaComposer.pcm(true,30);window.qaComposer.pcm(false,150);');
      await until('window.qaComposer.snapshot().phase === "processing"', 'motion continuity processing phase');
      await js('window.qaComposer.pcm(true,3);');
      await pause(65);
      assert.deepEqual(await js('return window.qaComposer.waveContinuity();'), { sameCanvas: true, bitmapResets: 0 }, 'Processing preserves the mounted waveform and its bitmap');
      await js('window.qaComposer.resolveEmpty();');
      await until('window.qaComposer.snapshot().phase === "listening"', 'motion continuity listening phase');
      await pause(65);
      assert.deepEqual(await js('return window.qaComposer.waveContinuity();'), { sameCanvas: true, bitmapResets: 0 }, 'Returning to listening does not restart the canvas');
    }
    await js('window.qaComposer.pcm(false,150);');
    await pause(40);
    if ((await snapshot()).phase === 'processing') await js('window.qaComposer.resolveEmpty();');
    await until('window.qaComposer.snapshot().phase === "listening"', 'phase-continuity audio settled');
    assert.equal((await snapshot()).calls.microphones, 1, 'Phase transitions reuse the same capture owner');
    await js('window.qaComposer.wave("prism");');
    await until('window.qaComposer.snapshot().wave === "prism"', 'shared waveform setting');
    assert.equal((await snapshot()).calls.microphones, 1, 'A visual setting never reacquires capture');
    await js('window.qaComposer.configure({disabled:true,running:true});');
    assert.equal((await snapshot()).action, 'whisper-stop', 'Capture stop takes precedence over the response');
    assert.equal((await snapshot()).disabled, false, 'Capture can always be stopped');
    await click('.composer-action');
    await until('window.qaComposer.snapshot().action === "stop"', 'Whisper stop returns to live response');
    await pause(450);
    assert.equal((await snapshot()).waveActive, false);
    const stoppedDraws = (await snapshot()).calls.framesDrawn;
    await pause(140);
    assert.equal((await snapshot()).calls.framesDrawn, stoppedDraws, 'Inactive transition layer never keeps drawing');
    assert.deepEqual(await js('return window.qaComposer.visualContinuity();'), { sameButton: true, sameLayers: true });
    assert.equal((await snapshot()).draft, 'Edited during response');
    assert.equal((await snapshot()).calls.tracksStopped, 1);
    await js('window.qaComposer.configure({disabled:false,running:false});');
    await fill('');
    await click('.composer-action');
    await until('window.qaComposer.snapshot().phase === "listening"', 'microphone starts Whisper');
    await js('window.qaComposer.pause();');
    await until('window.qaComposer.snapshot().action === "voice"', 'paused Whisper offers resume');
    await click('.composer-action');
    await until('window.qaComposer.snapshot().phase === "listening"', 'resume from microphone');
    assert.equal((await snapshot()).calls.microphones, 3);
    await until('Math.abs(window.qaComposer.snapshot().target.width - 82) < .05', 'resumed capsule expansion');

    const themes = [];
    for (const [name, classes] of [['dark', 'theme-dark'], ['light', ''], ['glass-dark', 'theme-dark theme-glass'], ['glass-light', 'theme-glass']]) {
      await js('document.documentElement.className=' + JSON.stringify(classes + ' platform-mac') + ';');
      await pause(70);
      current = await snapshot();
      assert.equal(current.canvasPainted, true);
      assert.notEqual(current.square.background, current.circle.background, name + ': stop must be visible');
      assert.equal(current.square.width, 10);
      assert.equal(current.square.background, 'rgb(255, 255, 255)', name + ': Stop remains white over the stable dark pocket');
      assert.ok(current.square.boxShadow.includes('rgb(36, 36, 39)'), name + ': waveform cannot wash out Stop contrast');
      assert.equal(current.target.width, 82);
      assert.equal(current.target.height, 44);
      assert.equal(current.target.background, 'rgba(0, 0, 0, 0)');
      assert.equal(current.circle.width, 64);
      assert.equal(current.circle.height, 24);
      themes.push(name);
      await capture(name);
    }
    window.setSize(420, 640);
    await pause(130);
    const compact = await js('const pill=document.querySelector(".mep-pill").getBoundingClientRect();const action=document.querySelector(".composer-action").getBoundingClientRect();const wave=document.querySelector(".composer-action-whisper").getBoundingClientRect();return {width:innerWidth,overflow:document.documentElement.scrollWidth>innerWidth,pillRight:pill.right,actionLeft:action.left,waveRight:wave.right,pillHeight:pill.height,waveHeight:wave.height};');
    assert.equal(compact.overflow, false, 'Compact composer has no horizontal overflow');
    assert.ok(compact.pillRight <= compact.actionLeft + 1, 'Model selector and capsule remain separate targets');
    assert.ok(compact.waveRight <= compact.width, 'Capsule stays inside the compact viewport');
    assert.ok(compact.waveHeight <= compact.pillHeight + 1, 'Capsule stays within the model pill row height: ' + JSON.stringify(compact));
    await capture('compact');
    window.setSize(940, 640);
    await pause(80);
    await js('document.querySelector(".composer").style.transform="translateY(-2000px)";');
    await pause(140);
    const offscreenDraws = (await snapshot()).calls.framesDrawn;
    await pause(140);
    assert.equal((await snapshot()).calls.framesDrawn, offscreenDraws, 'Offscreen capsule stops rendering');
    await js('document.querySelector(".composer").style.transform="";');
    await until('window.qaComposer.snapshot().calls.framesDrawn > ' + offscreenDraws, 'ambient animation resumes on screen');
    await js('window.qaComposer.pcm(true,30);');
    await until('window.qaComposer.snapshot().speaking', 'speech before reduced motion');
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await until('!window.qaComposer.snapshot().speaking', 'reduced motion stops speech animation');
    assert.equal((await snapshot()).circle.animation, 'none');
    const reducedDraws = (await snapshot()).calls.framesDrawn;
    await pause(250);
    assert.equal((await snapshot()).calls.framesDrawn, reducedDraws, 'Reduced motion stops canvas work');
    await js('window.qaComposer.pcm(false,1);');
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await pause(450);
    const resumedQuiet = (await snapshot()).calls.framesDrawn;
    await pause(120);
    assert.equal((await snapshot()).speaking, false);
    assert.ok((await snapshot()).calls.framesDrawn > resumedQuiet, 'Removing reduced motion restarts the ambient wave even in silence');
    await js('window.qaComposer.pcm(false,150);');
    await until('window.qaComposer.snapshot().phase === "processing"', 'real WAV transcription pipeline');
    assert.equal((await snapshot()).calls.transcribe[0].header, 'RIFF');
    await fill('Never lose this draft');
    await click('.composer-action');
    await until('window.qaComposer.snapshot().action === "send"', 'stop processing');
    assert.equal((await snapshot()).calls.cancel.length, 1);
    await js('window.qaComposer.resolve();');
    await pause(50);
    assert.deepEqual((await snapshot()).calls.voice, [], 'Cancelled late transcription cannot send');
    assert.equal((await snapshot()).draft, 'Never lose this draft');

    await js('window.qaComposer.start();');
    await until('window.qaComposer.snapshot().phase === "listening"', 'capture before disposal');
    await js('window.qaComposer.pcm(true);');
    await until('window.qaComposer.snapshot().speaking', 'pulse before disposal');
    await js('window.qaComposer.dispose();');
    await pause(200);
    const disposed = await snapshot();
    const finalDraws = disposed.calls.framesDrawn;
    await pause(250);
    assert.equal((await snapshot()).calls.framesDrawn, finalDraws);
    assert.equal(disposed.pendingFrames, 0, 'Unmount cancels animation frames');
    assert.equal(disposed.calls.microphones, disposed.calls.tracksStopped, 'Unmount releases every synthetic capture');
    assert.equal(disposed.calls.contextsClosed, disposed.calls.microphones);
    assert.equal(disposed.vad, false);
    assert.deepEqual(disposed.errors, []);
    assert.equal(permissionRequests, 0);
    assert.deepEqual(externalRequests, []);
    console.log('COMPOSER_ACTION_RESULT:' + JSON.stringify({ emptyVoice: true, textAndAttachmentSend: true,
      typingIdle: true, responseStop: true, sharedWhisper: true, vadPulseAndSilence: true,
      pausedResume: true, waveformSetting: true, cancelledTranscript: true, preservedDraft: true,
      reducedMotion: true, themes, targetSize: 44, circleSize: 26,
      capsuleSize: { width: 64, height: 24 }, capsuleTarget: { width: 82, height: 44 },
      auroraDefault: true, smoothTransitions: true, ambientSilence: true, stopContrast: true, disposed: true,
      permissionRequests, externalRequests }));
    await finish();
  } catch (error) { await finish(error); }
}

if (process.argv.includes('--prepare-only')) {
  prepareHarness().then(html => console.log(html)).catch(error => { console.error(error); process.exitCode = 1; });
} else void runHarness();
