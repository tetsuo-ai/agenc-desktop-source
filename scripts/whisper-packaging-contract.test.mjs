import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("release hooks stage speech outside ASAR before native signing", () => {
  const config = read("electron-builder.yml");
  assert.match(config, /beforePack: scripts\/electron-builder-before-pack\.cjs/u);
  assert.match(config, /extends: \.\/scripts\/electron-builder-artifact-hooks\.cjs/u);
  const lifecycle = read("scripts/electron-builder-artifact-hooks.cjs");
  assert.match(lifecycle, /require\("\.\/electron-builder-after-pack\.cjs"\)/u);
  assert.match(lifecycle, /await stageAfterPack\(context\)/u);
  const hook = read("scripts/electron-builder-after-pack.cjs");
  assert.match(hook, /await whisper\.stageWhisperEngine\(/u);
  assert.match(hook, /AGENC_WHISPER_ENGINE_ARTIFACTS_DIR/u);
  assert.match(hook, /resourcesDirectory: resourcesDirectory\(context\)/u);
  assert.ok(hook.indexOf("await runtime.stagePrivateCoreRuntime(") < hook.indexOf("await whisper.stageWhisperEngine("));
  assert.match(config, /NSMicrophoneUsageDescription/u);
});

test("both hardened macOS processes can request microphone consent", () => {
  for (const path of ["build/entitlements.mac.plist", "build/entitlements.mac.inherit.plist"]) {
    assert.match(read(path), /<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\/>/u);
  }
});

test("distribution builds ensure their native engine artifact and preserve release gates", () => {
  const pkg = JSON.parse(read("package.json"));
  for (const key of ["dist:mac", "dist:mac:arm64", "dist:linux"]) {
    assert.match(pkg.scripts[key], /npm run whisper-engine:ensure/u);
    assert.match(pkg.scripts[key], /build-update-artifacts/u);
  }
  assert.match(pkg.scripts["dist:mac"], /release:preflight:mac/u);
  assert.match(pkg.scripts["whisper-engine:ensure"], /build-whisper-engine\.mjs --reuse/u);
  // Windows has no update feed yet, but it ships the cross-built engine like the others.
  assert.match(pkg.scripts["dist:win"], /npm run whisper-engine:ensure:win/u);
  assert.match(pkg.scripts["whisper-engine:ensure:win"], /build-whisper-engine\.mjs --reuse --platform win32 --arch x64/u);
});

test("the standalone macOS verifier also checks included speech without an implicit download", () => {
  const verifier = read("scripts/verify-macos-distribution.mjs");
  assert.match(verifier, /await runPackagedSmoke\(parseSmokeArguments\(\[/u);
  assert.match(verifier, /"--resources", join\(appPath, "Contents", "Resources"\)/u);
  assert.doesNotMatch(verifier, /"--install-model"/u);
});
