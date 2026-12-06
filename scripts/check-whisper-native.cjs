/*
 * Real, isolated native Whisper smoke. Never uses the user's daemon or mic.
 *
 * AGENC_WHISPER_TEST_HOME=/private/tmp/<owned-fixture>/core \
 *   npx electron scripts/check-whisper-native.cjs
 *
 * The test daemon and model must already exist. Downloads are forbidden unless
 * AGENC_WHISPER_TEST_ALLOW_INSTALL=1 is explicitly supplied. This script never
 * starts/stops Core, creates a session, or sends a chat message.
 * Compile-only check: node scripts/check-whisper-native.cjs --prepare-only
 * Add --advanced-options to verify CPU-only, English translation and vocabulary
 * through the same real native boundary (no chat model is involved).
 */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { mkdtempSync } = require('node:fs');
const { createServer } = require('node:http');
const { tmpdir, homedir } = require('node:os');
const { join, resolve, relative, isAbsolute, sep } = require('node:path');
const { build } = require('esbuild');

const ROOT = resolve(__dirname, '..');
const FIXTURE = '/opt/homebrew/opt/whisper-cpp/share/whisper-cpp/jfk.wav';
const TIMEOUT_MS = 135_000;

function inside(parent, child) {
  const path = relative(parent, child);
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

async function testHome(input) {
  assert.ok(typeof input === 'string' && input.length > 0 && isAbsolute(input), 'AGENC_WHISPER_TEST_HOME must name an explicit isolated absolute home.');
  const home = await fs.realpath(input);
  const tempRoots = [await fs.realpath(tmpdir())];
  if (process.platform !== 'win32') tempRoots.push(await fs.realpath('/tmp'));
  assert.ok(tempRoots.some(temp => inside(temp, home) && relative(temp, home).split(sep)[0].startsWith('agenc-whisper-')),
    'Test Core home must be inside an agenc-whisper-* temporary directory, never the user or Desktop Core home.');
  assert.notEqual(home, resolve(homedir(), '.agenc'));
  const info = await fs.lstat(home);
  assert.ok(info.isDirectory() && !info.isSymbolicLink(), 'Test Core home must be a real directory.');
  if (process.platform !== 'win32') {
    assert.equal(info.uid, process.getuid(), 'Test Core home must belong to this user.');
    assert.equal(info.mode & 0o077, 0, 'Test Core home must be private (0700).');
  }
  return home;
}

/** Strip optional fixture RIFF metadata in memory; only PCM16 mono16k is admitted. */
function canonicalFixtureWav(bytes) {
  assert.ok(bytes.length > 44 && bytes.length <= 2_000_000, 'Unexpected fixture size.');
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF'); assert.equal(bytes.toString('ascii', 8, 12), 'WAVE');
  assert.equal(bytes.readUInt32LE(4), bytes.length - 8, 'Invalid fixture RIFF length.');
  let format, audio;
  for (let offset = 12; offset < bytes.length;) {
    assert.ok(offset + 8 <= bytes.length, 'Truncated WAV chunk.');
    const name = bytes.toString('ascii', offset, offset + 4), length = bytes.readUInt32LE(offset + 4), start = offset + 8;
    assert.ok(start + length <= bytes.length, 'Truncated WAV payload.');
    if (name === 'fmt ') { assert.equal(format, undefined, 'Duplicate WAV format.'); format = bytes.subarray(start, start + length); }
    if (name === 'data') { assert.equal(audio, undefined, 'Duplicate WAV audio.'); audio = bytes.subarray(start, start + length); }
    offset = start + length + length % 2;
  }
  assert.ok(format && format.length >= 16 && audio && audio.length > 0 && audio.length <= 960_000 && audio.length % 2 === 0, 'Fixture format or duration unsupported.');
  assert.equal(format.readUInt16LE(0), 1); assert.equal(format.readUInt16LE(2), 1); assert.equal(format.readUInt32LE(4), 16_000);
  assert.equal(format.readUInt32LE(8), 32_000); assert.equal(format.readUInt16LE(12), 2); assert.equal(format.readUInt16LE(14), 16);
  const wav = Buffer.alloc(44 + audio.length);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  format.copy(wav, 20, 0, 16); wav.write('data', 36); wav.writeUInt32LE(audio.length, 40); audio.copy(wav, 44);
  return wav;
}

async function prepareNativeBundles() {
  const directory = await fs.mkdtemp(join(tmpdir(), 'agenc-whisper-native-bundle-'));
  try {
    const main = join(directory, 'native.cjs'), preload = join(directory, 'preload.cjs');
    await build({ absWorkingDir: ROOT, stdin: { contents: [
      'export { WhisperBridge, parseWhisperRequest } from "./src/main/whisperBridge.ts";',
      'export { registerWhisperIpc } from "./src/main/whisperIpc.ts";',
      'export { connect, resolveDaemonSocketPath, resolveDaemonCookiePath } from "./src/vendor/agenc-sdk/index.ts";',
    ].join('\n'), resolveDir: ROOT, sourcefile: 'whisper-native-test-entry.ts', loader: 'ts' }, outfile: main,
      bundle: true, platform: 'node', format: 'cjs', external: ['electron'], logLevel: 'silent' });
    // The real production preload is sandbox-compatible: only Electron remains
    // external. No test implementation of the window.agenc.whisper API.
    await build({ absWorkingDir: ROOT, entryPoints: ['src/preload/index.ts'], outfile: preload,
      bundle: true, platform: 'browser', format: 'cjs', external: ['electron'], logLevel: 'silent' });
    return { directory, main, preload };
  } catch (error) { await fs.rm(directory, { recursive: true, force: true }); throw error; }
}

async function assertNoDesktopAudio(directory) {
  let visited = 0;
  async function inspect(path) {
    for (const entry of await fs.readdir(path, { withFileTypes: true })) {
      assert.ok(++visited <= 10_000, 'Unexpectedly large isolated Desktop profile.');
      assert.ok(!/\.(?:wav|mp3|m4a|aac|flac|ogg|webm|pcm)$/iu.test(entry.name) && entry.name !== 'recordings', 'Desktop wrote an audio file.');
      // Chromium can create lock symlinks. Never follow them outside this
      // invocation's profile; their names cannot conceal audio artifacts.
      if (entry.isDirectory()) await inspect(join(path, entry.name));
    }
  }
  await inspect(directory);
}

async function runNativeSmoke() {
  const { app, BrowserWindow } = require('electron');
  assert.ok(app && BrowserWindow, 'Run this smoke with Electron, not Node.');
  // Set the profile before readiness to avoid the running app's singleton lock.
  const profile = mkdtempSync(join(tmpdir(), 'agenc-whisper-native-profile-'));
  app.setPath('userData', profile);
  app.setName('AgenC Whisper Native Check');
  let window, server, bundles, bridge;
  const clients = new Set(), methods = [], timeouts = [];
  let permissionRequests = 0, blockedRequests = 0, navigationBlocks = 0, shutdown = false, finishing = false;
  let deadline;
  const cleanup = async () => {
    if (shutdown) return;
    shutdown = true;
    clearTimeout(deadline);
    bridge?.close();
    window?.destroy();
    await Promise.allSettled([...clients].map(client => client.close()));
    if (server) await new Promise(done => { server.close(done); server.closeAllConnections(); });
  };
  const finish = async code => {
    if (finishing) return;
    finishing = true;
    await cleanup();
    try {
      await assertNoDesktopAudio(profile);
      if (bundles) await assertNoDesktopAudio(bundles.directory);
      // Only directories created by this invocation are removed.
      await fs.rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      if (bundles) await fs.rm(bundles.directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch { console.error('Native check cleanup/audio-file assertion failed.'); code = 1; }
    app.exit(code);
  };
  try {
    deadline = setTimeout(() => { console.error('Native Whisper smoke timed out.'); void finish(1); }, TIMEOUT_MS);
    const home = await testHome(process.env.AGENC_WHISPER_TEST_HOME);
    const audio = canonicalFixtureWav(await fs.readFile(FIXTURE));
    bundles = await prepareNativeBundles();
    console.log('Native Whisper: isolated home and real preload/bridge bundles ready.');
    const native = require(bundles.main);
    const env = { AGENC_HOME: home };
    const socketPath = native.resolveDaemonSocketPath(env), cookiePath = native.resolveDaemonCookiePath(env);
    assert.ok(process.platform === 'win32' || inside(home, socketPath), 'Test socket escaped the isolated Core home.');
    assert.ok(inside(home, cookiePath), 'Test cookie escaped the isolated Core home.');
    // No inherited AGENC socket/home/credential overrides, no autostart and no
    // CLI or provider work. The already-started isolated Core owns inference.
    bridge = new native.WhisperBridge(async requestTimeoutMs => {
      timeouts.push(requestTimeoutMs);
      const client = await native.connect({ env, socketPath, cookiePath, autostart: false, readyTimeoutMs: 10_000,
        requestTimeoutMs, clientName: 'agenc-desktop-whisper-native-smoke' });
      clients.add(client);
      return { request: (method, params) => {
        assert.ok(['audio.whisper.status', 'audio.whisper.install', 'audio.whisper.transcribe'].includes(method), 'Unexpected daemon method.');
        if (method === 'audio.whisper.install') assert.equal(process.env.AGENC_WHISPER_TEST_ALLOW_INSTALL, '1', 'Model installation not authorized.');
        methods.push(method); return client.request(method, params);
      }, close: async () => { await client.close(); clients.delete(client); } };
    });
    const advanced = process.argv.includes('--advanced-options');
    const request = { requestId: 'native-fixture-jfk', data: audio.toString('base64'), model: 'base', language: 'en',
      ...(advanced ? { task: 'translate', compute: 'cpu', prompt: 'United States, country' } : {}) };
    native.parseWhisperRequest(request);
    server = createServer((incoming, response) => {
      if (incoming.method !== 'GET' || incoming.url !== '/') { response.writeHead(404); response.end(); return; }
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; script-src 'none'; connect-src 'none'; frame-src 'none'; img-src 'none'; media-src 'none'" });
      response.end('<!doctype html><html lang="en"><meta charset="utf-8"><title>Isolated Whisper fixture check</title><body>Native local Whisper fixture check. No microphone or chat session.</body></html>');
    });
    await new Promise((yes, no) => { server.once('error', no); server.listen(0, '127.0.0.1', yes); });
    const origin = `http://127.0.0.1:${server.address().port}`;
    await app.whenReady();
    window = new BrowserWindow({ width: 540, height: 240, show: false, webPreferences: {
      preload: bundles.preload, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false,
    } });
    const contents = window.webContents;
    contents.session.setPermissionRequestHandler((_owner, _permission, respond) => { permissionRequests++; respond(false); });
    contents.session.setPermissionCheckHandler(() => false);
    contents.session.webRequest.onBeforeRequest((incoming, respond) => {
      const url = new URL(incoming.url);
      const allowed = url.protocol === 'http:' && url.origin === origin;
      if (!allowed) blockedRequests++;
      respond({ cancel: !allowed });
    });
    contents.setWindowOpenHandler(() => { navigationBlocks++; return { action: 'deny' }; });
    contents.on('will-navigate', (event, url) => { if (url !== `${origin}/`) { navigationBlocks++; event.preventDefault(); } });
    contents.on('will-redirect', event => { navigationBlocks++; event.preventDefault(); });
    native.registerWhisperIpc(bridge, event => !window.isDestroyed() && event.sender === contents && event.senderFrame === contents.mainFrame && event.senderFrame.url === `${origin}/`);
    await window.loadURL(`${origin}/`);
    console.log('Native Whisper: sandboxed renderer loaded; checking real native IPC.');
    assert.deepEqual(await contents.executeJavaScript('({platform: window.agenc.platform, api: typeof window.agenc.whisper.transcribe, node: typeof process})'),
      { platform: process.platform, api: 'function', node: 'undefined' });
    let status = await contents.executeJavaScript('window.agenc.whisper.status()');
    console.log('Native Whisper: isolated Core status received.');
    assert.equal(status.engine, 'whisper.cpp');
    if (advanced) assert.equal(status.optionsVersion, 1, 'Core does not support the requested transcription options.');
    if (!status.models.some(model => model.id === 'base' && model.installed) && process.env.AGENC_WHISPER_TEST_ALLOW_INSTALL === '1') {
      console.log('Native Whisper: installing base model through the authorized native IPC.');
      status = await contents.executeJavaScript('window.agenc.whisper.install("base")');
    }
    assert.equal(status.available, true, 'Isolated Core reports that whisper.cpp is unavailable.');
    assert.ok(status.models.some(model => model.id === 'base' && model.installed), 'The isolated base model is not installed. No automatic download was performed.');
    const started = Date.now();
    console.log('Native Whisper: transcribing the static fixture locally.');
    const result = await contents.executeJavaScript(`window.agenc.whisper.transcribe(${JSON.stringify(request)})`);
    assert.equal(result.provider, 'local'); assert.equal(result.model, 'base');
    assert.match(result.text.toLowerCase().replace(/\s+/gu, ' '), /ask not what your country can do for you/u, 'Expected fixture phrase not transcribed.');
    assert.deepEqual(await contents.executeJavaScript('window.agenc.whisper.cancel("native-fixture-jfk")'), { cancelled: false });
    assert.equal(permissionRequests, 0); assert.equal(blockedRequests, 0); assert.equal(navigationBlocks, 0);
    assert.equal(clients.size, 0, 'Dedicated daemon connections leaked.');
    assert.equal(methods.filter(method => method === 'audio.whisper.transcribe').length, 1, 'Fixture audio replayed.');
    assert.ok(!methods.includes('audio.whisper.install') || process.env.AGENC_WHISPER_TEST_ALLOW_INSTALL === '1');
    console.log('PASS: actual sandboxed preload -> trusted native IPC -> WhisperBridge -> isolated SDK -> Core -> local whisper.cpp.');
    console.log(JSON.stringify({ engine: status.engine, model: result.model, provider: result.provider, phraseMatched: true, textCharacters: result.text.length,
      advancedOptions: advanced,
      audioBytes: audio.length, seconds: (audio.length - 44) / 32_000, inferenceMs: Date.now() - started, connections: timeouts.length,
      microphoneRequests: permissionRequests, externalRequests: blockedRequests, modelDownloaded: methods.includes('audio.whisper.install'), audioReplay: false }));
    await finish(0);
  } catch (error) {
    // No raw IPC arguments, cookies, audio, transcript or daemon stderr printed.
    console.error('Native Whisper smoke failed:', error instanceof assert.AssertionError ? error.message : 'A local test prerequisite or operation failed.');
    await finish(1);
  }
}

module.exports = { canonicalFixtureWav, prepareNativeBundles, testHome, runNativeSmoke };
// Electron's app entry can have an internal require.main; argv identifies the
// directly launched script without auto-running this module when imported.
if (require.main === module || (process.versions.electron && process.argv[1] && resolve(process.argv[1]) === __filename)) {
  if (process.argv.includes('--prepare-only')) {
    void prepareNativeBundles().then(async bundles => {
      canonicalFixtureWav(await fs.readFile(FIXTURE));
      await fs.rm(bundles.directory, { recursive: true, force: true });
      console.log('PASS: real native bridge/preload bundles compile; static fixture canonicalizes in memory. No Core connection or Electron window.');
    }).catch(() => { console.error('Native Whisper preparation failed.'); process.exitCode = 1; });
  } else { void runNativeSmoke(); }
}
