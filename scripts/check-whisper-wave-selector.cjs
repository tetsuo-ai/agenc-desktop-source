// Actual settings/panel components with an isolated profile and read-only fake IPC.
// No production preload, Core, hardware microphone or external network.
const { mkdtempSync } = require('node:fs');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { build } = require('esbuild');

const repoRoot = resolve(__dirname, '..');
const directory = process.env.WHISPER_WAVE_SELECTOR_DIRECTORY
  || mkdtempSync(join(tmpdir(), 'agenc-whisper-wave-selector-'));
const electron = process.versions.electron ? require('electron') : null;
if (electron) electron.app.setPath('userData', join(directory, 'profile'));

async function prepareHarness() {
  const rendererPath = join(directory, 'renderer.js');
  await build({
    stdin: {
      contents: String.raw`
        import React from 'react';
        import { createRoot } from 'react-dom/client';

        const calls = { status: 0, microphone: 0, audioContext: 0, mutations: [] };
        const errors = [];
        addEventListener('error', event => { if (event.error) errors.push(String(event.error.stack || event.error)); });
        addEventListener('unhandledrejection', event => errors.push(String(event.reason?.stack || event.reason)));
        const unexpected = name => async (...args) => {
          calls.mutations.push({ name, count: args.length });
          throw Error('Unexpected fixture mutation: ' + name);
        };
        window.agenc = new Proxy({
          platform: 'darwin',
          whisper: {
            status: async () => {
              calls.status++;
              return { available: true, engine: 'whisper.cpp', optionsVersion: 1,
                models: [{ id: 'base', installed: true }, { id: 'small', installed: true }] };
            },
            install: unexpected('install'), transcribe: unexpected('transcribe'), cancel: unexpected('cancel'),
          },
        }, { get(target, name) { return name in target ? target[name] : unexpected(String(name)); } });
        Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async () => {
          calls.microphone++;
          throw Error('The wave selector must never open a microphone');
        } });
        window.AudioContext = class { constructor() { calls.audioContext++; throw Error('Unexpected audio context'); } };
        if (localStorage.getItem('whisper-wave-fixture-seeded') !== '1') {
          localStorage.setItem('agenc-desktop:whisper-config:v1', JSON.stringify({ model: 'small', language: 'es', intensity: 'subtle' }));
          localStorage.setItem('agenc-desktop:whisper-preview-config:v1', JSON.stringify({ model: 'base', language: 'en', intensity: 'balanced' }));
          localStorage.setItem('whisper-wave-fixture-seeded', '1');
        }
        (async () => {
          const { WhisperSettings } = await import('./src/renderer/src/components/WhisperSettings.tsx');
          const { WhisperPanel } = await import('./src/renderer/src/components/WhisperMode.tsx');
          const store = await import('./src/renderer/src/whisperMode.ts');
          window.qaWhisperWaves = {
            calls, errors,
            enablePreview: () => {
              if (!store.isWhisperPreview()) throw Error('Not a visual preview');
              store.setWhisperEnabled(true);
            },
            theme: (dark, glass) => {
              // Production theme classes without native-theme IPC/vibrancy.
              document.documentElement.classList.toggle('theme-dark', dark);
              document.documentElement.classList.toggle('theme-glass', glass);
            },
            snapshot: () => ({
              calls, errors,
              selected: document.querySelector('.whisper-wave-choice[aria-checked="true"]')?.dataset.waveStyle,
              choices: [...document.querySelectorAll('.whisper-wave-choice')].map(element => ({
                style: element.dataset.waveStyle, name: element.textContent.trim(),
                role: element.getAttribute('role'), checked: element.getAttribute('aria-checked'), tabIndex: element.tabIndex,
                wave: element.querySelector('.whisper-wave')?.dataset.waveStyle,
              })),
              panelStyle: document.querySelector('.whisper-panel .whisper-wave')?.dataset.waveStyle ?? null,
              headerWaves: document.querySelectorAll('.whisper-settings-intro .whisper-wave,.whisper-settings-wave').length,
              nativeConfig: JSON.parse(localStorage.getItem('agenc-desktop:whisper-config:v1')),
              previewConfig: JSON.parse(localStorage.getItem('agenc-desktop:whisper-preview-config:v1')),
            }),
          };
          window.qaWhisperWaves.theme(true, false);
          document.documentElement.classList.add('platform-mac');
          createRoot(document.getElementById('root')).render(React.createElement('main', {
            style: { width: '100%', maxWidth: 800, margin: '0 auto', padding: '24px 20px', boxSizing: 'border-box', minWidth: 0 },
          }, React.createElement(WhisperSettings),
            React.createElement('aside', { style: { maxWidth: 350, marginTop: 24 } },
              React.createElement(WhisperPanel, {}))));
        })();
      `,
      resolveDir: repoRoot, sourcefile: 'whisper-wave-selector-harness.jsx', loader: 'jsx',
    },
    bundle: true, format: 'iife', platform: 'browser', outfile: rendererPath,
    loader: { '.svg': 'dataurl', '.png': 'dataurl', '.woff2': 'dataurl' }, logLevel: 'silent',
    plugins: [{ name: 'unreachable-audio-worklet', setup(bundler) {
      bundler.onResolve({ filter: /whisper-capture\.worklet\.js\?worker&url$/ }, () => ({ path: 'fixture-worklet', namespace: 'fixture' }));
      bundler.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export default "about:blank";', loader: 'js' }));
    } }],
  });
  const file = filename => pathToFileURL(filename).href;
  const htmlPath = join(directory, 'index.html');
  await fs.writeFile(htmlPath, '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<link rel="stylesheet" href="' + file(join(repoRoot, 'src/renderer/styles.css')) + '">'
    + '<link rel="stylesheet" href="' + file(join(directory, 'renderer.css')) + '">'
    + '<style>html,body,#root{height:auto;min-height:100%;overflow-y:auto}body{margin:0}</style>'
    + '</head><body><div id="root"></div><script src="' + file(rendererPath) + '"></script></body></html>');
  return htmlPath;
}

async function runHarness() {
  assert.ok(electron, 'Run with Electron, or use --prepare-only to compile without a window.');
  const { app, BrowserWindow } = electron;
  app.commandLine.appendSwitch('disable-gpu');
  app.on('window-all-closed', () => {});
  let window;
  let completed = false;
  const capture = async filename => {
    if (!process.env.WHISPER_WAVE_SELECTOR_CAPTURES || !window || window.isDestroyed()) return;
    const captures = process.env.WHISPER_WAVE_SELECTOR_CAPTURES;
    await fs.mkdir(captures, { recursive: true });
    const image = await window.webContents.capturePage();
    await fs.writeFile(join(captures, filename), image.toPNG());
  };
  const finish = async error => {
    if (completed) return;
    completed = true;
    clearTimeout(deadline);
    if (error) console.error(error.stack || error);
    try { if (error) await capture('failure.png'); } catch { /* Keep the assertion failure. */ }
    window?.destroy();
    try {
      if (!process.env.WHISPER_WAVE_SELECTOR_DIRECTORY) {
        await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    } catch (cleanupError) { console.error('Profile cleanup failed:', cleanupError.message); }
    finally { app.exit(error ? 1 : 0); }
  };
  const deadline = setTimeout(() => void finish(Error('Whisper wave selector harness timed out')), 35_000);
  try {
    const htmlPath = await prepareHarness();
    await app.whenReady();
    window = new BrowserWindow({ width: 1280, height: 900, show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
    const contents = window.webContents;
    let permissionRequests = 0;
    const externalRequests = [];
    contents.session.setPermissionRequestHandler((_owner, _permission, respond) => { permissionRequests++; respond(false); });
    contents.session.setPermissionCheckHandler(() => false);
    contents.session.webRequest.onBeforeRequest((details, respond) => {
      const protocol = new URL(details.url).protocol;
      if (['http:', 'https:', 'ws:', 'wss:'].includes(protocol)) externalRequests.push(details.url);
      respond({ cancel: !['file:', 'data:', 'about:'].includes(protocol) });
    });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', event => event.preventDefault());
    const js = code => contents.executeJavaScript('(()=>{' + code + '})()', true);
    const pause = ms => new Promise(resolvePause => setTimeout(resolvePause, ms));
    const snapshot = () => js('return window.qaWhisperWaves.snapshot();');
    const until = async (code, label) => {
      const end = Date.now() + 4500;
      while (!await js('return ' + code)) {
        if (Date.now() >= end) throw Error('Missing ' + label + ': ' + JSON.stringify(await snapshot()));
        await pause(30);
      }
    };
    const ready = () => until('document.querySelectorAll(".whisper-wave-choice").length === 5', 'five wave choices');
    const select = async style => {
      await js('document.querySelector(' + JSON.stringify('.whisper-wave-choice[data-wave-style="' + style + '"]') + ').click();');
      await until('window.qaWhisperWaves.snapshot().selected === ' + JSON.stringify(style), 'selected ' + style);
    };
    const assertRoving = async selected => {
      const current = await snapshot();
      assert.equal(current.selected, selected);
      assert.deepEqual(current.choices.filter(choice => choice.tabIndex === 0).map(choice => choice.style), [selected]);
      assert.deepEqual(current.choices.filter(choice => choice.checked === 'true').map(choice => choice.style), [selected]);
    };
    const press = async key => {
      await js('document.querySelector(".whisper-wave-choice[aria-checked=true]").focus();');
      contents.sendInputEvent({ type: 'keyDown', keyCode: key });
      contents.sendInputEvent({ type: 'keyUp', keyCode: key });
      await pause(50);
    };
    const paths = style => js('return [...document.querySelectorAll(' + JSON.stringify('.whisper-wave-choice[data-wave-style="' + style + '"] .whisper-wave path') + ')].map(path => path.getAttribute("d")).join("|");');
    const assertNoEffects = current => {
      assert.equal(current.calls.microphone, 0);
      assert.equal(current.calls.audioContext, 0);
      assert.deepEqual(current.calls.mutations, []);
      assert.deepEqual(current.errors, []);
    };
    const assertCenteredControl = async () => {
      const layout = await js(`
        const panel = document.querySelector('.whisper-panel');
        const button = panel.querySelector('button');
        const row = panel.getBoundingClientRect(), control = button.getBoundingClientRect();
        const bounds = [...panel.querySelectorAll('.whisper-wave__wing use')].map(use => {
          const box = use.getBoundingClientRect(); return { left: box.left, right: box.right };
        });
        const signalXs = panel.dataset.waveStyle !== 'signal' ? [] : [...panel.querySelectorAll('defs path')].flatMap(path =>
          [...path.getAttribute('d').matchAll(/[ML]([\\d.]+),/g)].map(match => row.left + Number(match[1]) / 800 * row.width));
        return { count: panel.querySelectorAll('button').length, height: row.height, width: control.width, buttonHeight: control.height,
          offsetX: control.left + control.width / 2 - row.left - row.width / 2,
          offsetY: control.top + control.height / 2 - row.top - row.height / 2,
          border: getComputedStyle(button).borderTopWidth, radius: getComputedStyle(button).borderRadius,
          shadow: getComputedStyle(button).boxShadow, split: panel.querySelector('.whisper-wave').dataset.split,
          clear: bounds.every(box => box.right <= control.left - 3 || box.left >= control.right + 3)
            && signalXs.every(x => x <= control.left - 3 || x >= control.right + 3),
          wings: bounds.length, bars: signalXs.length };
      `);
      assert.equal(layout.count, 1, 'one control, no settings shortcut');
      // CSS layout can round through fractional device pixels in glass themes.
      assert.ok(Math.abs(layout.height - 70) < .01, 'panel remains 70px high');
      assert.ok(Math.abs(layout.width - 46) < .01, 'control remains 46px wide');
      assert.ok(Math.abs(layout.buttonHeight - 46) < .01, 'control remains 46px high');
      assert.ok(Math.abs(layout.offsetX) < 1 && Math.abs(layout.offsetY) < 1, 'play/pause is centered');
      assert.equal(layout.border, '0px', 'no contrasting circle rim');
      assert.equal(layout.radius, '50%');
      assert.ok(!layout.shadow.includes('inset'), 'no inset rim');
      assert.equal(layout.split, 'true');
      assert.ok(layout.clear, 'waves stay outside the control');
      assert.ok(layout.wings === 18 || layout.bars === 52, 'two wings or 26 bars');
    };
    await window.loadURL('about:blank');
    contents.debugger.attach('1.3');
    await contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await window.loadFile(htmlPath);
    await ready();
    const initial = await snapshot();
    assert.equal(initial.headerWaves, 0, 'the decorative wave is removed from the settings header');
    assert.equal(initial.calls.status, 1, 'native settings only reads engine status');
    assert.equal(initial.selected, 'aurora', 'a missing wave preference defaults to Aurora');
    assert.equal(await js(`return !!document.querySelector('[aria-label="Whisper pause on silence"]');`), false,
      'native settings do not offer the retired quiet-animation toggle');
    assert.equal(initial.nativeConfig.model, 'small');
    assert.equal(initial.nativeConfig.language, 'es');
    assert.equal(initial.nativeConfig.waveStyle, undefined, 'loading legacy config does not rewrite storage');
    assert.equal(await js('return document.querySelector(".whisper-wave-selector").getAttribute("role");'), 'radiogroup');
    assert.equal(await js('return document.querySelector(".whisper-wave-selector").getAttribute("aria-label");'), 'Whisper wave style');
    const styles = ['aurora', 'tide', 'ember', 'prism', 'signal'];
    assert.deepEqual(initial.choices.map(choice => choice.style), styles);
    for (const choice of initial.choices) {
      assert.equal(choice.role, 'radio');
      assert.equal(choice.wave, choice.style);
      assert.ok(choice.name.includes(choice.style[0].toUpperCase() + choice.style.slice(1)));
    }
    await assertRoving('aurora');
    for (const style of styles) {
      await select(style);
      await assertRoving(style);
      if (style !== 'aurora') assert.equal((await snapshot()).nativeConfig.waveStyle, style);
    }
    await press('Home'); await assertRoving('aurora');
    await press('Right'); await assertRoving('tide');
    await press('Down'); await assertRoving('ember');
    await press('Left'); await assertRoving('tide');
    await press('Up'); await assertRoving('aurora');
    await press('Left'); await assertRoving('signal');
    await press('Home'); await assertRoving('aurora');
    await press('End'); await assertRoving('signal');
    assertNoEffects(await snapshot());
    await window.loadFile(htmlPath);
    await ready();
    await assertRoving('signal');
    const restored = await snapshot();
    assert.equal(restored.nativeConfig.model, 'small');
    assert.equal(restored.nativeConfig.language, 'es');
    assert.equal(restored.panelStyle, 'signal', 'the native panel stays ready without opening a microphone');
    assert.equal(await js(`return !!document.querySelector('[role="switch"][aria-label="Show Whisper"]');`), false,
      'settings no longer advertise the removed sidebar waveform');
    assertNoEffects(await snapshot());

    const layouts = [];
    for (const width of [360, 1280]) {
      window.setContentSize(width, 900);
      for (const [theme, dark, glass] of [['light', false, false], ['dark', true, false], ['glass-light', false, true], ['glass-dark', true, true]]) {
        await js('window.qaWhisperWaves.theme(' + dark + ',' + glass + '); document.querySelector(".whisper-wave-selector").scrollIntoView({block:"center"});');
        await pause(60);
        const bounds = await js('const group=document.querySelector(".whisper-wave-selector"); return { width:innerWidth, left:group.getBoundingClientRect().left, right:group.getBoundingClientRect().right, scrollWidth:group.scrollWidth, clientWidth:group.clientWidth, buttons:[...group.querySelectorAll("button")].map(button=>({left:button.getBoundingClientRect().left,right:button.getBoundingClientRect().right})) };');
        assert.ok(bounds.left >= 0 && bounds.right <= bounds.width + 1, 'selector fits ' + width + ' ' + theme + ': ' + JSON.stringify(bounds));
        assert.ok(bounds.scrollWidth <= bounds.clientWidth + 1, 'selector does not scroll horizontally');
        for (const boundsButton of bounds.buttons) assert.ok(boundsButton.left >= 0 && boundsButton.right <= bounds.width + 1);
        layouts.push({ width, theme });
        if (theme === 'dark') await capture('selector-' + width + '-dark.png');
        for (const style of styles) {
          await select(style);
          await js('document.querySelector(".whisper-panel").scrollIntoView({block:"center"});');
          await pause(50);
          await assertCenteredControl();
          if (width === 360 && theme === 'dark') await capture('centered-' + style + '-dark.png');
          if (style === 'signal' && width === 360) await capture('centered-signal-' + theme + '.png');
        }
      }
    }

    // Explicit preview mode is synthetic and uses its separate preference key.
    await window.loadFile(htmlPath, { query: { whisperPreview: '1' } });
    await ready();
    await assertRoving('aurora');
    assert.equal(await js(`return !!document.querySelector('[aria-label="Whisper pause on silence"]');`), false,
      'preview settings do not offer the retired quiet-animation toggle');
    await js('window.qaWhisperWaves.enablePreview();');
    await until('window.qaWhisperWaves.snapshot().panelStyle === "aurora"', 'default preview wave');
    for (const style of styles) {
      await select(style);
      await until('window.qaWhisperWaves.snapshot().panelStyle === ' + JSON.stringify(style), 'matching panel ' + style);
      assert.equal((await snapshot()).nativeConfig.waveStyle, 'signal', 'preview never rewrites native selection');
      await js('document.querySelector(".whisper-panel").scrollIntoView({block:"center"});');
      await pause(80);
      await assertCenteredControl();
      await capture('active-' + style + '.png');
    }
    await js('document.querySelector(".whisper-panel").scrollIntoView({block:"center"});');
    await until('document.querySelector(".whisper-presence").classList.contains("is-visible")', 'interactive panel after entrance');
    await until('document.querySelector(".whisper-panel button").getAttribute("aria-label") === "Pause visual preview"', 'active preview control');
    await js('document.querySelector(".whisper-panel button").click();');
    await until('document.querySelector(".whisper-panel button").getAttribute("aria-label") === "Resume visual preview"', 'paused preview control');
    assert.equal(await js('return document.querySelector(".whisper-panel__icon").dataset.paused;'), 'true');
    await js('document.querySelector(".whisper-panel button").focus();');
    assert.equal(await js('return document.activeElement.matches(".whisper-panel button");'), true);
    await contents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    await contents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await until('document.querySelector(".whisper-panel button").getAttribute("aria-label") === "Pause visual preview"', 'keyboard resumes preview');
    await js('document.activeElement.blur();');
    await select('tide');
    await js('document.querySelector(".whisper-wave-selector").scrollIntoView({block:"center"});');
    await until('document.querySelector(".whisper-wave-choice[data-wave-style=tide] .whisper-wave").dataset.animated === "true"', 'selected animation');
    await js('document.querySelector(".whisper-wave-choice[data-wave-style=ember]").focus();');
    await until('document.querySelector(".whisper-wave-choice[data-wave-style=ember] .whisper-wave").dataset.animated === "true"', 'focused animation');
    assert.equal((await snapshot()).selected, 'tide', 'focus previews without changing the chosen style');
    await js('document.activeElement.blur();');
    await until('document.querySelector(".whisper-wave-choice[data-wave-style=ember] .whisper-wave").dataset.animated === "false"', 'blur stops unselected preview');
    const hoverPoint = await js('const bounds=document.querySelector(".whisper-wave-choice[data-wave-style=prism]").getBoundingClientRect(); return { x:bounds.left+bounds.width/2,y:bounds.top+bounds.height/2 };');
    await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...hoverPoint });
    await until('document.querySelector(".whisper-wave-choice[data-wave-style=prism] .whisper-wave").dataset.animated === "true"', 'hover animation');
    assert.equal((await snapshot()).selected, 'tide', 'hover never changes the chosen style');
    await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
    await until('document.querySelector(".whisper-wave-choice[data-wave-style=prism] .whisper-wave").dataset.animated === "false"', 'pointer exit stops unselected preview');
    await pause(100);
    const moving = await paths('tide');
    await pause(180);
    assert.notEqual(await paths('tide'), moving, 'selected sample animates without audio');
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await pause(100);
    const still = await paths('tide');
    await pause(220);
    assert.equal(await paths('tide'), still, 'reduced motion leaves the selected sample static');
    const preview = await snapshot();
    assert.equal(preview.calls.status, 0, 'visual preview never contacts the speech engine');
    assertNoEffects(preview);
    await window.loadFile(htmlPath, { query: { whisperPreview: '1' } });
    await ready();
    await assertRoving('tide');
    assert.equal((await snapshot()).panelStyle, null, 'reload retains selection but starts Whisper off');
    assertNoEffects(await snapshot());
    assert.equal(permissionRequests, 0);
    assert.deepEqual(externalRequests, []);
    const result = { styles, legacyDefault: initial.selected, restoredStyle: restored.selected,
      keyboard: true, previewPanel: true, centeredControl: true, reducedMotion: true, layouts,
      nativeStatusOnly: true, microphoneRequests: 0, mutations: [], permissionRequests, externalRequests };
    await new Promise(resolveWrite => process.stdout.write('WHISPER_WAVE_SELECTOR_RESULT:' + JSON.stringify(result) + '\n', resolveWrite));
    await finish();
  } catch (error) { await finish(error); }
}

if (process.argv.includes('--prepare-only')) {
  void prepareHarness().then(() => console.log('PASS: actual Whisper settings/panel fixture compiles; no window, Core, microphone or network.'))
    .finally(() => fs.rm(directory, { recursive: true, force: true }))
    .catch(error => { console.error(error); process.exitCode = 1; });
} else { void runHarness(); }
