import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import {
  parseSmokeArguments, isolatedDaemonEnv, assertCoreSourcePin, assertOwnedDaemon,
  canonicalFixtureWav, pinnedFixtureWav, runWhisperChecks, stopOwnedChild, publicFailurePhase,
  assertAudioInputEntitlement, verifyAudioInputEntitlements,
} from "./check-whisper-packaged.mjs";

const resources = "/example/AgenC.app/Contents/Resources";
const pin = { schemaVersion: 1, repository: "tetsuo-ai/agenc-core", sourceCommit: "a".repeat(40), runtimeVersion: "0.17.0" };
const core = { source: "packaged", sourceCommit: pin.sourceCommit, runtimeVersion: pin.runtimeVersion };
const status = (installed = false) => ({ engine: "whisper.cpp", available: true, optionsVersion: 1,
  models: [{ id: "base", bytes: 147951465, installed }, { id: "small", bytes: 487601967, installed: false }] });

function wav(samples = 8, metadata = false) {
  const data = Buffer.alloc(samples * 2, 1);
  const format = Buffer.alloc(24); format.write("fmt "); format.writeUInt32LE(16, 4);
  format.writeUInt16LE(1, 8); format.writeUInt16LE(1, 10); format.writeUInt32LE(16000, 12);
  format.writeUInt32LE(32000, 16); format.writeUInt16LE(2, 20); format.writeUInt16LE(16, 22);
  const body = Buffer.alloc(8 + data.length); body.write("data"); body.writeUInt32LE(data.length, 4); data.copy(body, 8);
  const extra = Buffer.from("LIST\x02\x00\x00\x00ok", "binary");
  const header = Buffer.alloc(12); header.write("RIFF"); header.write("WAVE", 8);
  const result = Buffer.concat([header, format, ...(metadata ? [extra] : []), body]);
  result.writeUInt32LE(result.length - 8, 4); return result;
}

test("default run is status-only; install and absolute fixture must both be explicit", () => {
  assert.equal(parseSmokeArguments(["--resources", resources]).installModel, false);
  assert.equal(parseSmokeArguments(["--resources", resources, "--install-model", "--fixture", "/fixtures/jfk.wav"]).installModel, true);
  for (const args of [[], ["--resources", "relative"], ["--resources", "/tmp/resources"],
    ["--resources", resources, "--install-model"], ["--resources", resources, "--fixture", "/fixture.wav"],
    ["--resources", resources, "--install-model", "--fixture", "relative"],
    ["--resources", resources, "--skip-signature"], ["--resources", resources, "--worker"],
    ["--resources", resources, "--source-pin", "relative"]]) assert.throws(() => parseSmokeArguments(args));
});

test("public failure phases never include raw native output or private paths", () => {
  assert.equal(publicFailurePhase({ phase: "install", message: "private native diagnostic" }), "install");
  assert.equal(publicFailurePhase({ phase: "/private/user/path", message: "audio transcript" }), "configuration");
  assert.equal(publicFailurePhase(new Error("private native diagnostic")), "configuration");
});

test("audio entitlement parser requires a literal boolean true in a valid dictionary", () => {
  assertAudioInputEntitlement('{"com.apple.security.device.audio-input":true}');
  for (const invalid of ['{"com.apple.security.device.audio-input":false}', '{}', 'null', '[]', 'malformed',
    '{"com.apple.security.device.audio-input":"true"}', '{"com.apple.security.device.audio-input":1}']) {
    assert.throws(() => assertAudioInputEntitlement(invalid));
  }
});

test("signed audio entitlements are checked only for main app and Electron renderer helper", () => {
  const calls = [];
  verifyAudioInputEntitlements(resources, (command, args, options) => {
    calls.push({ command, args, options });
    return { status: 0, stdout: command.endsWith("codesign") ? "signed plist fixture" : '{"com.apple.security.device.audio-input":true}' };
  });
  assert.deepEqual(calls.filter(call => call.command.endsWith("codesign")).map(call => call.args), [
    ["--display", "--entitlements", ":-", "/example/AgenC.app"],
    ["--display", "--entitlements", ":-", "/example/AgenC.app/Contents/Frameworks/AgenC Helper (Renderer).app"],
  ]);
  assert.ok(calls.every(call => call.options.shell === false && call.options.timeout === 30000 && call.options.maxBuffer === 65536));
  assert.deepEqual(calls[1].args, ["-convert", "json", "-o", "-", "--", "-"]);
  assert.equal(calls[1].options.input, "signed plist fixture");
});

test("missing, false and malformed signed entitlements fail with a fixed public phase", () => {
  for (const targetIndex of [0, 1]) {
    for (const kind of ["display-error", "empty", "malformed-plist", "malformed-json", "false", "missing"]) {
      let index = -1;
      assert.throws(() => verifyAudioInputEntitlements(resources, command => {
        if (command.endsWith("codesign")) {
          index++;
          if (index === targetIndex && kind === "display-error") return { status: 1, stderr: "private path" };
          return { status: 0, stdout: index === targetIndex && kind === "empty" ? "" : "signed plist fixture" };
        }
        if (index === targetIndex) {
          if (kind === "malformed-plist") return { status: 1, stderr: "private parser diagnostic" };
          if (kind === "malformed-json") return { status: 0, stdout: "malformed" };
          if (kind === "false") return { status: 0, stdout: '{"com.apple.security.device.audio-input":false}' };
          if (kind === "missing") return { status: 0, stdout: '{}' };
        }
        return { status: 0, stdout: '{"com.apple.security.device.audio-input":true}' };
      }), error => error.phase === "audio_entitlements" && !error.message.includes("private"));
    }
  }
});

test("test launch environment never forwards credentials, home, loader or socket overrides", () => {
  const env = isolatedDaemonEnv("/private/tmp/owned/core", "/private/tmp/owned", "/app/whisper-cli");
  assert.equal(env.PATH, "/usr/bin:/bin"); assert.equal(env.AGENC_WHISPER_CLI, "/app/whisper-cli");
  assert.equal(env.AGENC_HOME, "/private/tmp/owned/core");
  assert.equal(env.XDG_CACHE_HOME, "/private/tmp/owned/cache");
  assert.deepEqual(Object.keys(env).sort(), ["AGENC_HOME", "AGENC_WHISPER_CLI", "LANG", "PATH", "TMPDIR", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME"]);
  assert.equal(Object.hasOwn(env, "HOME"), false); assert.equal(Object.hasOwn(env, "OPENAI_API_KEY"), false);
  assert.throws(() => isolatedDaemonEnv("relative", "/tmp", "/app/whisper-cli"));
});

test("source pin cannot silently accept a different bundled Core", () => {
  assertCoreSourcePin(core, pin);
  for (const wrong of [{ ...core, source: "path" }, { ...core, sourceCommit: "b".repeat(40) }, { ...core, runtimeVersion: "0.16.0" }]) {
    assert.throws(() => assertCoreSourcePin(wrong, pin));
  }
  assert.throws(() => assertCoreSourcePin(core, { ...pin, repository: "other/repo" }));
});

test("authenticated daemon must be the retained, still-alive foreground child", () => {
  const child = { pid: 1001, exitCode: null, signalCode: null }, identity = { pid: 1001, instanceId: "isolated-instance" };
  assertOwnedDaemon(child, identity);
  for (const wrong of [undefined, { ...identity, pid: 1002 }, { ...identity, instanceId: "" }]) assert.throws(() => assertOwnedDaemon(child, wrong));
  for (const wrong of [{ ...child, exitCode: 0 }, { ...child, signalCode: "SIGTERM" }, { ...child, pid: undefined }]) assert.throws(() => assertOwnedDaemon(wrong, identity));
});

test("WAV canonicalization preserves only bounded PCM16 mono16k samples", () => {
  assert.deepEqual(canonicalFixtureWav(wav(8, true)), wav());
  assert.deepEqual(canonicalFixtureWav(wav()), wav());
  assert.throws(() => canonicalFixtureWav(wav(480001)));
  assert.throws(() => canonicalFixtureWav(wav(0)));
  const stereo = wav(); stereo.writeUInt16LE(2, 22); assert.throws(() => canonicalFixtureWav(stereo));
  const rate = wav(); rate.writeUInt32LE(48000, 24); assert.throws(() => canonicalFixtureWav(rate));
  const badLength = wav(); badLength.writeUInt32LE(9999, 4); assert.throws(() => canonicalFixtureWav(badLength));
  const truncated = wav().subarray(0, 42); assert.throws(() => canonicalFixtureWav(truncated));
  const duplicate = Buffer.concat([wav(), wav().subarray(12, 36)]); duplicate.writeUInt32LE(duplicate.length - 8, 4);
  assert.throws(() => canonicalFixtureWav(duplicate));
  assert.throws(() => pinnedFixtureWav(wav()), /pinned upstream/);
});

test("status-only smoke cannot install, transcribe, create a chat or invoke a provider", async () => {
  const calls = [];
  const result = await runWhisperChecks(async (...args) => { calls.push(args); return status(); });
  assert.deepEqual(calls, [["audio.whisper.status", {}, 10000]]);
  assert.deepEqual(result, { engineReady: true, initiallyEmpty: true, installed: false, transcribed: false });
});

test("explicit fixture smoke checks fresh status, installs Base, rechecks, transcribes locally", async () => {
  const calls = [], audio = wav();
  const result = await runWhisperChecks(async (method, params, timeout) => {
    calls.push([method, params, timeout]);
    if (method === "audio.whisper.transcribe") return { text: "Ask not what your country can do for you.", model: "base", provider: "local" };
    return status(calls.length > 1);
  }, { installModel: true, audio });
  assert.deepEqual(calls.map(call => call[0]), ["audio.whisper.status", "audio.whisper.install", "audio.whisper.status", "audio.whisper.transcribe"]);
  assert.deepEqual(calls[1], ["audio.whisper.install", { model: "base" }, 610000]);
  assert.equal(calls[3][1].audio.data, audio.toString("base64")); assert.equal(calls[3][1].audio.mimeType, "audio/wav");
  assert.equal(calls[3][2], 120000); assert.equal(result.transcribed, true);
});

test("preexisting models or unavailable engines fail before any installation", async () => {
  for (const initial of [status(true), { ...status(), available: false }, { ...status(), optionsVersion: undefined }]) {
    let count = 0;
    await assert.rejects(runWhisperChecks(async () => { count++; return initial; }, { installModel: true, audio: wav() }));
    assert.equal(count, 1);
  }
});

test("empty, cloud, wrong-model and wrong-content transcriptions are never counted as success", async () => {
  for (const result of [{ text: "", provider: "local", model: "base" }, { text: "Ask not what your country can do for you", provider: "cloud", model: "base" },
    { text: "Ask not what your country can do for you", provider: "local", model: "small" }, { text: "unrelated speech", provider: "local", model: "base" }]) {
    let calls = 0;
    await assert.rejects(runWhisperChecks(async method => {
      calls++; return method === "audio.whisper.transcribe" ? result : status(calls > 1);
    }, { installModel: true, audio: wav() }));
  }
});

function fakeChild(exitsOn = "SIGTERM") {
  const child = new EventEmitter(); Object.assign(child, { pid: 1001, exitCode: null, signalCode: null });
  child.signals = [];
  child.kill = signal => {
    child.signals.push(signal);
    if (signal === exitsOn) { child.signalCode = signal; queueMicrotask(() => child.emit("exit", null, signal)); }
    return true;
  };
  return child;
}

test("shutdown signals only the exact child capability and escalates only while it remains alive", async () => {
  const graceful = fakeChild(); await stopOwnedChild(graceful, 1); assert.deepEqual(graceful.signals, ["SIGTERM"]);
  const stubborn = fakeChild("SIGKILL"); await stopOwnedChild(stubborn, 1); assert.deepEqual(stubborn.signals, ["SIGTERM", "SIGKILL"]);
  await stopOwnedChild(stubborn, 1); assert.deepEqual(stubborn.signals, ["SIGTERM", "SIGKILL"]);
  const unkillable = fakeChild("never"); await assert.rejects(stopOwnedChild(unkillable, 1), /did not stop/);
  const unowned = fakeChild(); unowned.pid = undefined; await assert.rejects(stopOwnedChild(unowned, 1)); assert.deepEqual(unowned.signals, []);
});
