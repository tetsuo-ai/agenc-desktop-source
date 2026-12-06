// Full built Desktop + real Core + real whisper.cpp. Web Audio supplies the fixed
// upstream audio fixture as a FAKE microphone; a loopback mock answers the chat.
// There is no real microphone or external LLM in this test.
const { app, BrowserWindow } = require('electron');
const { accessSync, mkdtempSync, writeFileSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const assert = require('node:assert/strict');
assert.ok(process.env.AGENC_WHISPER_TEST_HOME, 'explicit isolated Core home required');
const coreConfig = readFileSync(join(process.env.AGENC_WHISPER_TEST_HOME, 'config.toml'), 'utf8');
assert.ok(/(?:^|\n)"?model_provider"?\s*=\s*"openai-compatible"/.test(coreConfig), 'isolated mock provider required');
assert.ok(/(?:^|\n)"?model"?\s*=\s*"local-pipeline-model"/.test(coreConfig), 'isolated mock model required');
assert.ok(/(?:^|\n)"?base_url"?\s*=\s*"http:\/\/127\.0\.0\.1:\d+\/v1"/.test(coreConfig), 'loopback mock endpoint required');
const fixture = '/opt/homebrew/opt/whisper-cpp/share/whisper-cpp/jfk.wav';
accessSync(fixture);
const captures = mkdtempSync(join(tmpdir(), 'agenc-whisper-e2e-'));
let window;
let finished = false;
const deadline = setTimeout(() => void finish(new Error('Whisper Desktop E2E timed out')), 180_000);
async function finish(error) {
  if (finished) return;
  finished = true;
  clearTimeout(deadline);
  if (error) console.error(error);
  if (window && !window.isDestroyed()) {
    try { writeFileSync(join(captures, error ? 'failure.png' : 'complete.png'), (await window.webContents.capturePage()).toPNG()); } catch {}
  }
  console.log('CAPTURES', captures);
  console.log('PROFILE', app.getPath('userData'));
  // Quit only this isolated Electron; Core and its downloaded model remain.
  app.exit(error ? 1 : 0);
}
require('./launch-whisper-local.cjs');
app.whenReady().then(async () => {
  try {
    for (let i = 0; i < 100 && !window; i++) {
      window = BrowserWindow.getAllWindows()[0];
      if (!window) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(window, 'actual Desktop window');
    let permissionRequests = 0;
    const js = source => window.webContents.executeJavaScript(`(async()=>{${source}})()`, true);
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const until = async (source, label, attempts = 150) => {
      for (let i = 0; i < attempts; i++) { if (await js(source)) return; await wait(200); }
      throw new Error('Missing ' + label);
    };
    await until('return !!window.agenc;', 'production preload');
    await until('return (await window.agenc.runtimeReadiness()).phase === "ready";', 'Core readiness');
    await js(`await window.agenc.completeFirstRun();
      localStorage.setItem('agenc-desktop:default-project-mode','none');
      localStorage.setItem('agenc-desktop:last-cwd',await window.agenc.defaultWorkspace());
      localStorage.setItem('agenc-desktop:app-theme','dark');
      localStorage.setItem('agenc-desktop:theme-glass','false');
      location.reload();`);
    await until('return !!document.querySelector(".composer textarea");', 'actual composer');
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, respond) => { permissionRequests++; respond(false); });
    window.webContents.session.setPermissionCheckHandler(() => false);
    let status = await js('return await window.agenc.whisper.status();');
    assert.ok(status.available, 'real local engine available');
    // Setup no longer downloads the speech model; a person downloads it from
    // Settings or the note voice shows. This check does the same, once.
    if (!status.models.some(model => model.id === 'base' && model.installed)) {
      console.log('Downloading the Base speech model into the isolated Core home, as Settings would.');
      status = await js('return await window.agenc.whisper.install("base");');
    }
    assert.ok(status.models.some(model => model.id === 'base' && model.installed), 'real Base model installed');
    assert.equal(await js('return document.querySelector(".whisper-mode-toggle").getAttribute("aria-pressed");'), 'false');
    await js(`const input = document.querySelector('.composer textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'Whisper local fixture check');
      input.dispatchEvent(new Event('input', {bubbles:true}));`);
    await wait(100);
    await js('document.querySelector(".send-btn").click();');
    await until('return document.querySelector(".transcript-zone")?.textContent.includes("OK");', 'local mock reply');
    console.log('PASS: real Desktop created an isolated chat with local mock response.');
    // Keep a typed draft while voice sends through the same chat admission path.
    await js(`const input = document.querySelector('.composer textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'Keep my typed draft');
      input.dispatchEvent(new Event('input', {bubbles:true}));`);
    await wait(100);
    // Test seam only. A MediaStreamAudioDestinationNode feeds the real capture
    // AudioWorklet from known bytes. Hardware access stays denied and renderer
    // sandboxing stays enabled (Chromium's file fake device cannot read a WAV
    // from inside the macOS audio-service sandbox).
    const fixtureData = readFileSync(fixture).toString('base64');
    await js(`window.__whisperFixtureCalls=0; window.__whisperFixtureStops=0;
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {configurable:true, value:async()=>{
        window.__whisperFixtureCalls++;
        const context = new AudioContext({sampleRate:48000});
        const bytes = Uint8Array.from(atob(${JSON.stringify(fixtureData)}), c=>c.charCodeAt(0));
        const buffer = await context.decodeAudioData(bytes.buffer);
        const source = context.createBufferSource(); source.buffer=buffer;
        const destination = context.createMediaStreamDestination(); source.connect(destination);
        for (const track of destination.stream.getTracks()) {
          const stop=track.stop.bind(track);
          track.stop=()=>{window.__whisperFixtureStops++; stop(); source.stop(); void context.close();};
        }
        await context.resume(); source.start(); return destination.stream;
      }});`);
    await js('document.querySelector(".whisper-mode-toggle").click();');
    await until('return window.__whisperFixtureCalls === 1 && document.querySelector(".composer-action")?.dataset.action === "whisper-stop";', 'fake-fixture capture');
    assert.equal(await js('return document.querySelectorAll(".side-bottom .whisper-panel").length;'), 0, 'voice controls stay out of the sidebar');
    writeFileSync(join(captures, 'listening.png'), (await window.webContents.capturePage()).toPNG());
    await until('return /ask not what your country/i.test(document.querySelector(".transcript-zone")?.textContent ?? "");', 'automatic voice message', 250);
    await js('document.querySelector(".whisper-mode-toggle").click();');
    await wait(350);
    assert.equal(await js('return document.querySelector(".composer textarea").value;'), 'Keep my typed draft');
    assert.equal(await js('return document.querySelectorAll(".whisper-panel").length;'), 0);
    assert.equal(permissionRequests, 0, 'no microphone permission requests');
    assert.equal(await js('return window.__whisperFixtureCalls;'), 1, 'one synthetic microphone stream');
    assert.equal(await js('return window.__whisperFixtureStops;'), 1, 'synthetic stream released');
    await until('return document.querySelectorAll(".msg-done").length >= 2;', 'mock response to voice');
    console.log('PASS: real AudioWorklet -> silence boundary -> WAV -> native IPC -> Core -> whisper.cpp -> automatic chat send -> local mock reply; typed draft preserved.');
    await js('window.dispatchEvent(new Event("agenc:whisper-settings"));');
    await until('return !!document.querySelector(".whisper-settings");', 'Whisper settings');
    await until('return document.querySelector(".whisper-settings").textContent.includes("Ready on this computer.");', 'engine status in settings');
    writeFileSync(join(captures, 'settings.png'), (await window.webContents.capturePage()).toPNG());
    await finish();
  } catch (error) { await finish(error); }
});
