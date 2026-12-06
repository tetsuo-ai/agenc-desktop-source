#!/usr/bin/env node
/**
 * macOS release smoke; no microphone, chat session, host CLI or credentials.
 * node scripts/check-whisper-packaged.mjs --resources /absolute/AgenC.app/Contents/Resources
 * Add --install-model --fixture /absolute/pinned-whisper-source/samples/jfk.wav
 * to explicitly download Base into this invocation's disposable private home.
 *
 * The supervisor compiles the actual production resolvers/SDK, verifies the
 * signed bundle, then runs the smoke and foreground Core under bundled Node.
 * This verifies native distribution/RPC, not renderer microphone permission,
 * notarization, Gatekeeper acceptance, or the voice-to-chat UI.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const SCRIPT = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SCRIPT), "..");
export const JFK_SHA256 = "59dfb9a4acb36fe2a2affc14bacbee2920ff435cb13cc314a08c13f66ba7860e";
// ggml-org/whisper.cpp@306c88f4d1286aec1bf96e544632897886af5501/samples/jfk.wav
const LIMIT_MS = 12 * 60_000;
const MAX_OUTPUT_BYTES = 128 * 1024;
const delay = milliseconds => new Promise(done => setTimeout(done, milliseconds));
const PHASES = new Set(["configuration", "preparation", "bundle_validation", "audio_entitlements", "fixture_validation", "worker_startup", "core_startup", "status", "install", "transcribe", "cleanup", "timeout", "interrupted"]);
const failure = phase => Object.assign(new Error("Packaged Whisper smoke failed."), { phase });
export const publicFailurePhase = error => PHASES.has(error?.phase) ? error.phase : "configuration";

export function assertAudioInputEntitlement(json) {
  assert.ok(typeof json === "string" && json.length <= 64 * 1024, "Invalid entitlement output.");
  const entitlements = JSON.parse(json);
  assert.ok(entitlements !== null && typeof entitlements === "object" && !Array.isArray(entitlements), "Invalid entitlement dictionary.");
  assert.equal(entitlements["com.apple.security.device.audio-input"], true, "Required audio-input entitlement is absent.");
}

/** Display-only signing tools; main app and the actual Electron renderer helper. */
export function verifyAudioInputEntitlements(resourcesPath, execute = spawnSync) {
  const appRoot = dirname(dirname(resourcesPath));
  const renderer = join(appRoot, "Contents/Frameworks/AgenC Helper (Renderer).app");
  try {
    for (const target of [appRoot, renderer]) {
      const options = { encoding: "utf8", shell: false, timeout: 30_000, maxBuffer: 64 * 1024, env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" } };
      const signed = execute("/usr/bin/codesign", ["--display", "--entitlements", ":-", target], options);
      assert.ok(signed.status === 0 && !signed.error && typeof signed.stdout === "string" && signed.stdout.trim().length > 0, "Signed entitlements could not be read.");
      // Use Apple's real plist parser, not a regex that could accept malformed
      // XML or the string "true". Conversion only uses stdin/stdout, no writes.
      const parsed = execute("/usr/bin/plutil", ["-convert", "json", "-o", "-", "--", "-"], { ...options, input: signed.stdout });
      assert.ok(parsed.status === 0 && !parsed.error, "Signed entitlement plist is malformed.");
      assertAudioInputEntitlement(parsed.stdout);
    }
  } catch { throw failure("audio_entitlements"); }
}

export function parseSmokeArguments(argv) {
  const { values } = parseArgs({ args: argv, strict: true, allowPositionals: false, options: {
    resources: { type: "string" }, fixture: { type: "string" }, "install-model": { type: "boolean", default: false },
    "source-pin": { type: "string", default: join(ROOT, "packaging/private-core-source.json") },
  } });
  for (const value of [values.resources, values["source-pin"], ...(values.fixture ? [values.fixture] : [])]) {
    assert.ok(typeof value === "string" && isAbsolute(value) && !/[\x00-\x1f\x7f]/u.test(value), "Expected an explicit absolute path.");
  }
  assert.equal(Boolean(values.fixture), values["install-model"], "Supply --fixture and --install-model together; installation is explicit.");
  assert.equal(dirname(values.resources).endsWith(".app/Contents"), true, "Resources must be inside a macOS app bundle.");
  assert.equal(values.resources.endsWith("/Contents/Resources"), true, "Expected the app Resources directory.");
  return { resources: values.resources, fixture: values.fixture, installModel: values["install-model"], sourcePin: values["source-pin"] };
}

/** No inherited HOME, provider credentials, AGENC socket overrides, or loaders. */
export function isolatedDaemonEnv(home, temporary, executable) {
  for (const path of [home, temporary, executable]) assert.ok(isAbsolute(path), "Test paths must be absolute.");
  return {
    PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8", TMPDIR: temporary,
    AGENC_HOME: home, AGENC_WHISPER_CLI: executable,
    XDG_CONFIG_HOME: join(temporary, "config"),
    // Core's native-hardening resolver honors absolute XDG_CACHE_HOME on
    // macOS before considering ~/Library/Caches. Keep that build/cache local.
    XDG_CACHE_HOME: join(temporary, "cache"),
    XDG_DATA_HOME: join(temporary, "data"),
  };
}

export function assertCoreSourcePin(core, pin) {
  assert.equal(pin?.schemaVersion, 1, "Invalid Core source pin.");
  assert.equal(pin.repository, "tetsuo-ai/agenc-core", "Invalid Core source repository.");
  assert.match(pin.sourceCommit, /^[a-f0-9]{40}$/u, "Invalid Core source commit.");
  assert.equal(core?.source, "packaged", "Bundled Core is required.");
  assert.equal(core.sourceCommit, pin.sourceCommit, "Bundled Core does not match the source pin.");
  assert.equal(core.runtimeVersion, pin.runtimeVersion, "Bundled Core version does not match the source pin.");
}

export function assertOwnedDaemon(child, identity) {
  assert.ok(Number.isSafeInteger(child.pid) && child.pid > 0 && child.exitCode === null && child.signalCode === null, "Owned foreground Core is not alive.");
  assert.equal(identity?.pid, child.pid, "Connected Core is not the child started by this check.");
  assert.ok(typeof identity.instanceId === "string" && identity.instanceId.length > 0, "Core instance identity is missing.");
}

/** Strip optional RIFF metadata in memory; never write a fixture/audio copy. */
export function canonicalFixtureWav(bytes) {
  assert.ok(Buffer.isBuffer(bytes) && bytes.length > 44 && bytes.length <= 2_000_000, "Unexpected fixture size.");
  assert.equal(bytes.toString("ascii", 0, 4), "RIFF"); assert.equal(bytes.toString("ascii", 8, 12), "WAVE");
  assert.equal(bytes.readUInt32LE(4), bytes.length - 8, "Invalid RIFF length.");
  let format, audio, offset = 12;
  while (offset < bytes.length) {
    assert.ok(offset + 8 <= bytes.length, "Truncated WAV chunk.");
    const name = bytes.toString("ascii", offset, offset + 4), length = bytes.readUInt32LE(offset + 4), start = offset + 8;
    const end = start + length;
    assert.ok(end + length % 2 <= bytes.length, "Truncated WAV data.");
    if (name === "fmt ") { assert.equal(format, undefined, "Duplicate format."); format = bytes.subarray(start, end); }
    if (name === "data") { assert.equal(audio, undefined, "Duplicate audio."); audio = bytes.subarray(start, end); }
    offset = end + length % 2;
  }
  assert.ok(format?.length >= 16 && audio?.length > 0 && audio.length <= 960_000 && audio.length % 2 === 0, "Unsupported fixture format or duration.");
  assert.deepEqual([format.readUInt16LE(0), format.readUInt16LE(2), format.readUInt32LE(4), format.readUInt32LE(8), format.readUInt16LE(12), format.readUInt16LE(14)], [1, 1, 16000, 32000, 2, 16], "Fixture must be PCM16 mono 16 kHz.");
  const result = Buffer.alloc(44 + audio.length);
  result.write("RIFF", 0); result.writeUInt32LE(result.length - 8, 4); result.write("WAVEfmt ", 8); result.writeUInt32LE(16, 16);
  format.copy(result, 20, 0, 16); result.write("data", 36); result.writeUInt32LE(audio.length, 40); audio.copy(result, 44);
  return result;
}

export function pinnedFixtureWav(bytes) {
  assert.equal(createHash("sha256").update(bytes).digest("hex"), JFK_SHA256, "Fixture is not the pinned upstream JFK sample.");
  return canonicalFixtureWav(bytes);
}

function assertStatus(status, installed) {
  assert.equal(status?.engine, "whisper.cpp", "Unexpected speech engine.");
  assert.equal(status.available, true, "Bundled speech engine is not available.");
  assert.equal(status.optionsVersion, 1, "Bundled Core lacks Whisper options.");
  assert.equal(status.models?.length, 2, "Unexpected model catalog.");
  assert.deepEqual(status.models.map(model => model.id).sort(), ["base", "small"], "Unexpected model catalog.");
  for (const model of status.models) {
    assert.ok(Number.isSafeInteger(model.bytes) && model.bytes > 0, "Invalid model size.");
    assert.equal(model.installed, installed && model.id === "base", "Unexpected installed model state.");
  }
}

export async function runWhisperChecks(request, { installModel = false, audio } = {}) {
  assertStatus(await request("audio.whisper.status", {}, 10_000), false);
  if (!installModel) return { engineReady: true, initiallyEmpty: true, installed: false, transcribed: false };
  assert.ok(Buffer.isBuffer(audio), "Explicit install smoke requires a verified fixture.");
  assertStatus(await request("audio.whisper.install", { model: "base" }, 610_000), true);
  assertStatus(await request("audio.whisper.status", {}, 10_000), true);
  const result = await request("audio.whisper.transcribe", {
    audio: { data: audio.toString("base64"), mimeType: "audio/wav" }, model: "base", language: "en",
  }, 120_000);
  assert.equal(result?.provider, "local", "Transcription was not local.");
  assert.equal(result.model, "base", "Unexpected transcription model.");
  assert.ok(typeof result.text === "string" && /ask not what your country can do for you/iu.test(result.text), "Pinned fixture transcription did not match.");
  return { engineReady: true, initiallyEmpty: true, installed: true, transcribed: true };
}

/** Retain the exact ChildProcess capability; never signal a pid read from disk. */
export async function stopOwnedChild(child, waitMs = 4000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  assert.ok(Number.isSafeInteger(child.pid) && child.pid > 0, "Missing spawned child identity.");
  const wait = () => new Promise(done => {
    const finish = () => { clearTimeout(timeout); child.off("exit", finish); done(); };
    const timeout = setTimeout(finish, waitMs);
    child.once("exit", finish);
    if (child.exitCode !== null || child.signalCode !== null) finish();
  });
  child.kill("SIGTERM");
  await wait();
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL"); await wait();
  }
  assert.ok(child.exitCode !== null || child.signalCode !== null, "Owned child did not stop; temporary files were preserved.");
}

async function readPlain(path, maximumBytes) {
  const info = await lstat(path);
  assert.ok(info.isFile() && !info.isSymbolicLink() && info.size > 0 && info.size <= maximumBytes, "Unsafe or oversized input file.");
  return readFile(path);
}

async function productionContract(options, harness) {
  const signature = { resourcesPath: options.resources, verifyBundleSignature: true };
  const core = harness.resolvePrivateCoreRuntime(signature);
  assertCoreSourcePin(core, JSON.parse(await readPlain(options.sourcePin, 64 * 1024)));
  const engine = harness.resolvePackagedWhisperEngine(signature);
  verifyAudioInputEntitlements(options.resources);
  return { core, engine };
}

async function worker(options) {
  let child, client, outputBytes = 0, failed = false, phase = "bundle_validation";
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once("SIGTERM", abort); process.once("SIGINT", abort); process.once("disconnect", abort);
  const deadline = setTimeout(abort, LIMIT_MS);
  const harness = createRequire(import.meta.url)(options.harness);
  try {
    const { core, engine } = await productionContract(options, harness);
    assert.equal(await realpath(process.execPath), await realpath(core.nodeCommand), "Smoke worker is not using bundled Node.");
    const env = isolatedDaemonEnv(options.home, options.temporary, engine.executable);
    phase = "fixture_validation";
    const audio = options.installModel ? pinnedFixtureWav(await readPlain(options.fixture, 2_000_000)) : undefined;
    phase = "core_startup";
    child = spawn(core.nodeCommand, [core.agencCommand, "daemon", "start", "--foreground"], {
      cwd: options.temporary, env, shell: false, detached: false, stdio: ["ignore", "pipe", "pipe"],
    });
    child.once("error", () => { failed = true; abort(); });
    for (const output of [child.stdout, child.stderr]) output.on("data", bytes => {
      outputBytes += bytes.length;
      if (outputBytes > MAX_OUTPUT_BYTES) { failed = true; abort(); }
    });
    const connectOptions = { env, socketPath: join(options.home, "daemon.sock"), cookiePath: join(options.home, "daemon.cookie"),
      autostart: false, readyTimeoutMs: 1000, requestTimeoutMs: 10_000, clientName: "agenc-packaged-whisper-smoke" };
    const readyUntil = Date.now() + 60_000;
    while (!client) {
      assert.ok(!controller.signal.aborted && !failed && child.exitCode === null && child.signalCode === null, "Packaged Core failed during startup.");
      try { client = await harness.connect(connectOptions); }
      catch { assert.ok(Date.now() < readyUntil, "Packaged Core did not become ready."); await delay(150); }
    }
    assertOwnedDaemon(child, client.daemonIdentity);
    const aborted = new Promise((_, reject) => {
      if (controller.signal.aborted) reject(new Error("Packaged smoke interrupted."));
      else controller.signal.addEventListener("abort", () => reject(new Error("Packaged smoke interrupted.")), { once: true });
    });
    const request = async (method, params, timeout) => {
      phase = method.slice("audio.whisper.".length);
      await client.close();
      client = await harness.connect({ ...connectOptions, requestTimeoutMs: timeout });
      assertOwnedDaemon(child, client.daemonIdentity);
      return client.request(method, params);
    };
    return await Promise.race([runWhisperChecks(request, { installModel: options.installModel, audio }), aborted]);
  } catch (error) {
    throw failure(PHASES.has(error?.phase) ? error.phase : phase);
  } finally {
    clearTimeout(deadline);
    try { try { await client?.close(); } finally { await stopOwnedChild(child); } }
    catch { throw failure("cleanup"); }
    process.off("SIGTERM", abort); process.off("SIGINT", abort); process.off("disconnect", abort);
  }
}

export async function runPackagedSmoke(options) {
  assert.equal(process.platform, "darwin", "This signed distribution smoke requires macOS.");
  // /private/tmp keeps AF_UNIX paths short; this directory is invocation-owned.
  const temporary = await mkdtemp("/private/tmp/agenc-whisper-package-");
  let child, stopped = true, cleanupProven = false, phase = "preparation";
  try {
    const home = join(temporary, "core"); await mkdir(home, { mode: 0o700 });
    const harness = join(temporary, "production.cjs");
    const { build } = await import("esbuild");
    await build({ stdin: { contents: [
      'export { resolvePrivateCoreRuntime } from "./src/main/privateCoreRuntime.ts";',
      'export { resolvePackagedWhisperEngine } from "./src/main/whisperEngine.ts";',
      'export { connect } from "./src/vendor/agenc-sdk/index.ts";',
    ].join("\n"), resolveDir: ROOT, sourcefile: "packaged-whisper-smoke.ts", loader: "ts" },
      outfile: harness, bundle: true, platform: "node", format: "cjs", logLevel: "silent" });
    const native = createRequire(import.meta.url)(harness);
    phase = "bundle_validation";
    const { core } = await productionContract(options, native);
    phase = "worker_startup";
    child = spawn(core.nodeCommand, [SCRIPT, "--worker"], { cwd: temporary, shell: false,
      env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8", TMPDIR: temporary }, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    stopped = false;
    const result = await new Promise((accept, reject) => {
      const interrupted = () => { finish(); reject(failure("interrupted")); };
      process.once("SIGINT", interrupted); process.once("SIGTERM", interrupted);
      const timeout = setTimeout(() => { finish(); reject(failure("timeout")); }, LIMIT_MS + 20_000);
      const finish = () => { clearTimeout(timeout); process.off("SIGINT", interrupted); process.off("SIGTERM", interrupted); };
      child.once("error", () => { finish(); reject(new Error("Bundled Node could not start.")); });
      child.once("exit", () => { finish(); reject(new Error("Packaged smoke worker exited before completing.")); });
      child.once("message", message => {
        finish();
        if (message?.ok === true) { cleanupProven = true; accept(message.result); }
        else reject(failure(publicFailurePhase(message)));
      });
      child.send({ ...options, home, temporary, harness });
    });
    phase = "cleanup"; await stopOwnedChild(child, 10_000); stopped = true;
    return result;
  } catch (error) {
    throw failure(PHASES.has(error?.phase) ? error.phase : phase);
  } finally {
    if (!stopped) {
      try { await stopOwnedChild(child, 10_000); stopped = true; }
      catch { throw failure("cleanup"); }
    }
    // A failed/timed-out worker may not have proved its Core child has exited.
    // Preserve that private home instead of deleting a potentially live socket.
    if (stopped && (cleanupProven || !child)) await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === SCRIPT) {
  if (process.argv[2] === "--worker" && typeof process.send === "function") {
    // Only a parent-created IPC channel can enter the private worker seam.
    process.once("message", options => {
      worker(options).then(result => process.send({ ok: true, result }, () => process.disconnect()))
        .catch(error => { if (process.connected) process.send({ ok: false, phase: publicFailurePhase(error) }, () => process.disconnect()); });
    });
  } else {
    Promise.resolve().then(() => runPackagedSmoke(parseSmokeArguments(process.argv.slice(2))))
      .then(result => process.stdout.write(`${JSON.stringify({ ok: true, ...result })}\n`))
      .catch(error => { process.stderr.write(`Packaged Whisper smoke failed: ${publicFailurePhase(error)}. No private paths or native output were printed.\n`); process.exitCode = 1; });
  }
}
