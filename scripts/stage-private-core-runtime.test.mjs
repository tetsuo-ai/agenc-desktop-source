import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  selectRuntimeArtifact,
  stagePrivateCoreRuntime,
} from "./stage-private-core-runtime.mjs";
import { coreSourceTreeSha256 } from "./private-core-source-identity.mjs";
import { createPrivateCoreBuildAttestation } from "./attest-private-core-build.mjs";

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "agenc-private-core-test-"));
  const payload = join(root, "payload");
  const runtimeRoot = join(payload, "node_modules", "@tetsuo-ai", "runtime");
  const nodeRoot = join(payload, "node_modules", ".agenc-node");
  mkdirSync(join(runtimeRoot, "bin"), { recursive: true });
  mkdirSync(join(runtimeRoot, "dist", "bin"), { recursive: true });
  mkdirSync(join(nodeRoot, "bin"), { recursive: true });
  writeFileSync(join(runtimeRoot, "bin", "agenc"), "#!/usr/bin/env node\n", { mode: 0o755 });
  writeFileSync(join(runtimeRoot, "dist", "bin", "agenc.js"), "import './agenc-main.js';\n");
  writeFileSync(join(runtimeRoot, "dist", "bin", "agenc-main.js"), "export {};\n");
  writeFileSync(join(runtimeRoot, "dist", "VERSION"), `${JSON.stringify({
    commit: "76811dd598b1d6ccbcd17ad9492eaa68d3f8db48",
    shortCommit: "76811dd598b1",
    buildTime: "2026-01-01T00:00:00.000Z",
    runtimeVersion: "0.17.0",
  })}\n`);
  writeFileSync(
    join(runtimeRoot, "package.json"),
    `${JSON.stringify({ name: "@tetsuo-ai/runtime", version: "0.17.0" })}\n`,
  );
  writeFileSync(join(nodeRoot, "bin", "node"), "fixture-private-node\n", { mode: 0o755 });
  chmodSync(join(nodeRoot, "bin", "node"), 0o755);
  writeFileSync(
    join(nodeRoot, "identity.json"),
    `${JSON.stringify({ nodeVersion: "v26.5.0", nodeMajor: 26, nodeModuleAbi: "147" })}\n`,
  );
  const artifactName = "agenc-runtime-0.17.0-darwin-arm64-node26-abi147.tar.gz";
  const artifactPath = join(root, artifactName);
  const tar = spawnSync("/usr/bin/tar", ["-czf", artifactPath, "-C", payload, "node_modules"], {
    encoding: "utf8",
  });
  assert.equal(tar.status, 0, tar.stderr);
  const metadata = {
    platform: "darwin",
    arch: "arm64",
    runtimeVersion: "0.17.0",
    artifact: artifactName,
    sha256: sha256(artifactPath),
    bytes: statSync(artifactPath).size,
    sourceCommit: "76811dd598b1d6ccbcd17ad9492eaa68d3f8db48",
    nodeVersion: "v26.5.0",
    nodeMajor: 26,
    nodeModuleAbi: "147",
    bins: {
      agenc: "node_modules/@tetsuo-ai/runtime/bin/agenc",
      node: "node_modules/.agenc-node/bin/node",
    },
  };
  const metadataPath = `${artifactPath}.meta.json`;
  writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`);
  return { root, artifactPath, metadataPath, metadata };
}

async function sourceOverlayFixture(root, { dirty = false, tamperIgnoredDist = false } = {}) {
  const repository = join(root, "source");
  const runtime = join(repository, "runtime");
  mkdirSync(join(runtime, "bin"), { recursive: true });
  mkdirSync(join(runtime, "dist", "bin"), { recursive: true });
  writeFileSync(join(runtime, "bin", "agenc"), "#!/usr/bin/env node\n", { mode: 0o755 });
  writeFileSync(join(runtime, "dist", "bin", "agenc.js"), "import './agenc-main.js';\n");
  writeFileSync(join(runtime, "dist", "bin", "agenc-main.js"), "export const overlay = true;\n");
  writeFileSync(
    join(runtime, "package.json"),
    `${JSON.stringify({ name: "@tetsuo-ai/runtime", version: "0.17.0" })}\n`,
  );
  writeFileSync(join(repository, ".gitignore"), "runtime/dist/\n");
  for (const args of [
    ["init", "-q"],
    ["config", "user.email", "packaging-test@agenc.invalid"],
    ["config", "user.name", "AgenC packaging test"],
    ["add", ".gitignore", "runtime/bin", "runtime/package.json"],
    ["commit", "-qm", "fixture"],
  ]) {
    const result = spawnSync("/usr/bin/git", ["-C", repository, ...args], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  }
  const revision = spawnSync("/usr/bin/git", ["-C", repository, "rev-parse", "HEAD"], {
    encoding: "utf8",
  });
  assert.equal(revision.status, 0, revision.stderr);
  const sourceCommit = revision.stdout.trim();
  writeFileSync(join(runtime, "dist", "VERSION"), `${JSON.stringify({
    commit: sourceCommit,
    shortCommit: sourceCommit.slice(0, 12),
    buildTime: "2026-01-02T00:00:00.000Z",
    runtimeVersion: "0.17.0",
  })}\n`);
  const sourcePinPath = join(root, "private-core-source.json");
  writeFileSync(sourcePinPath, `${JSON.stringify({
    schemaVersion: 1,
    repository: "tetsuo-ai/agenc-core",
    sourceCommit,
    runtimeVersion: "0.17.0",
  })}\n`);
  const sourceAttestationPath = join(root, "private-core-source-attestation.json");
  await createPrivateCoreBuildAttestation({
    sourceRuntimePath: runtime,
    sourcePinPath,
    outputPath: sourceAttestationPath,
  });
  if (dirty) {
    writeFileSync(join(runtime, "bin", "agenc"), "#!/usr/bin/env node\n// dirty tracked source\n");
  }
  if (tamperIgnoredDist) {
    writeFileSync(join(runtime, "dist", "bin", "agenc-main.js"), "export const tampered = true;\n");
  }
  return { runtime, sourceCommit, sourcePinPath, sourceAttestationPath };
}

test("selects and stages the exact platform artifact with integrity metadata", async (context) => {
  const value = fixture();
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  const selected = selectRuntimeArtifact({
    artifactsDirectory: value.root,
    platform: "darwin",
    arch: "arm64",
    runtimeVersion: "0.17.0",
  });
  assert.equal(selected.artifactPath, value.artifactPath);
  const destination = join(value.root, "staged");
  await stagePrivateCoreRuntime({
    artifactPath: selected.artifactPath,
    metadataPath: selected.metadataPath,
    destination,
    expectedPlatform: "darwin",
    expectedArch: "arm64",
  });
  const manifest = JSON.parse(readFileSync(join(destination, "runtime-manifest.json"), "utf8"));
  assert.equal(statSync(destination).mode & 0o777, 0o755,
    "installed runtime must remain readable and traversable after root owns it");
  assert.equal(manifest.runtimeVersion, "0.17.0");
  assert.equal(manifest.sourceCommit, value.metadata.sourceCommit);
  assert.deepEqual(
    manifest.integrity.map((entry) => entry.path),
    [
      value.metadata.bins.agenc,
      "node_modules/@tetsuo-ai/runtime/package.json",
      "node_modules/@tetsuo-ai/runtime/dist/VERSION",
      "node_modules/@tetsuo-ai/runtime/dist/bin/agenc.js",
      "node_modules/@tetsuo-ai/runtime/dist/bin/agenc-main.js",
      "node_modules/.agenc-node/identity.json",
    ],
  );
});

test("rejects an archive whose bytes do not match signed metadata", async (context) => {
  const value = fixture();
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  writeFileSync(value.artifactPath, "tampered\n", { flag: "a" });
  await assert.rejects(
    stagePrivateCoreRuntime({
      artifactPath: value.artifactPath,
      metadataPath: value.metadataPath,
      destination: join(value.root, "staged"),
      expectedPlatform: "darwin",
      expectedArch: "arm64",
    }),
    /size mismatch/,
  );
});

test("rejects a runtime built for a different architecture", async (context) => {
  const value = fixture();
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  await assert.rejects(
    stagePrivateCoreRuntime({
      artifactPath: value.artifactPath,
      metadataPath: value.metadataPath,
      destination: join(value.root, "staged"),
      expectedPlatform: "darwin",
      expectedArch: "x64",
    }),
    /not darwin-x64/,
  );
});

test("overlays an attested runtime built from the exact pinned Core commit", async (context) => {
  const value = fixture();
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  const source = await sourceOverlayFixture(value.root);
  const destination = join(value.root, "staged");
  await stagePrivateCoreRuntime({
    artifactPath: value.artifactPath,
    metadataPath: value.metadataPath,
    destination,
    expectedPlatform: "darwin",
    expectedArch: "arm64",
    sourceRuntimePath: source.runtime,
    sourcePinPath: source.sourcePinPath,
    sourceAttestationPath: source.sourceAttestationPath,
  });

  const manifest = JSON.parse(readFileSync(join(destination, "runtime-manifest.json"), "utf8"));
  assert.equal(manifest.sourceCommit, source.sourceCommit);
  assert.deepEqual(manifest.sourceOverlay, {
    baseRuntimeVersion: value.metadata.runtimeVersion,
    baseSourceCommit: value.metadata.sourceCommit,
    sourceCommit: source.sourceCommit,
    buildAttestationSha256: manifest.sourceOverlay.buildAttestationSha256,
    inventorySha256: manifest.sourceOverlay.inventorySha256,
    files: manifest.sourceOverlay.files,
  });
  assert.match(manifest.sourceOverlay.buildAttestationSha256, /^[0-9a-f]{64}$/);
  assert.match(manifest.sourceOverlay.inventorySha256, /^[0-9a-f]{64}$/);
  assert.ok(manifest.sourceOverlay.files >= 5);
  assert.match(
    readFileSync(
      join(destination, "node_modules", "@tetsuo-ai", "runtime", "dist", "bin", "agenc-main.js"),
      "utf8",
    ),
    /overlay = true/,
  );
});

test("fails closed when a newer pinned Core has not been supplied", async (context) => {
  const value = fixture();
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  const source = await sourceOverlayFixture(value.root);
  await assert.rejects(
    stagePrivateCoreRuntime({
      artifactPath: value.artifactPath,
      metadataPath: value.metadataPath,
      destination: join(value.root, "staged"),
      expectedPlatform: "darwin",
      expectedArch: "arm64",
      sourcePinPath: source.sourcePinPath,
    }),
    /set AGENC_CORE_RUNTIME_SOURCE_DIR/,
  );
});

test("rejects a source overlay without a post-build attestation", async (context) => {
  const value = fixture();
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  const source = await sourceOverlayFixture(value.root);
  await assert.rejects(
    stagePrivateCoreRuntime({
      artifactPath: value.artifactPath,
      metadataPath: value.metadataPath,
      destination: join(value.root, "staged"),
      expectedPlatform: "darwin",
      expectedArch: "arm64",
      sourceRuntimePath: source.runtime,
      sourcePinPath: source.sourcePinPath,
    }),
    /requires a build attestation/,
  );
});

test("rejects ignored Core build output changed after attestation", async (context) => {
  const value = fixture();
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  const source = await sourceOverlayFixture(value.root, { tamperIgnoredDist: true });
  await assert.rejects(
    stagePrivateCoreRuntime({
      artifactPath: value.artifactPath,
      metadataPath: value.metadataPath,
      destination: join(value.root, "staged"),
      expectedPlatform: "darwin",
      expectedArch: "arm64",
      sourceRuntimePath: source.runtime,
      sourcePinPath: source.sourcePinPath,
      sourceAttestationPath: source.sourceAttestationPath,
    }),
    /build output changed after attestation/,
  );
});

test("rejects a dirty Core source checkout", async (context) => {
  const value = fixture();
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  const source = await sourceOverlayFixture(value.root, { dirty: true });
  await assert.rejects(
    stagePrivateCoreRuntime({
      artifactPath: value.artifactPath,
      metadataPath: value.metadataPath,
      destination: join(value.root, "staged"),
      expectedPlatform: "darwin",
      expectedArch: "arm64",
      sourceRuntimePath: source.runtime,
      sourcePinPath: source.sourcePinPath,
      sourceAttestationPath: source.sourceAttestationPath,
    }),
    /source checkout is dirty/,
  );
});


test("pins combined source content while attesting its real commit", async (context) => {
  const value = fixture();
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  const source = await sourceOverlayFixture(value.root);
  const pin = JSON.parse(readFileSync(source.sourcePinPath, "utf8"));
  pin.sourceTreeSha256 = coreSourceTreeSha256(join(source.runtime, ".."));
  pin.sourceCommit = "f".repeat(40);
  writeFileSync(source.sourcePinPath, JSON.stringify(pin));
  const result = await createPrivateCoreBuildAttestation({ sourceRuntimePath: source.runtime,
    sourcePinPath: source.sourcePinPath, outputPath: source.sourceAttestationPath });
  assert.equal(result.attestation.sourceCommit, source.sourceCommit);
  const destination = join(value.root, "snapshot-staged");
  await stagePrivateCoreRuntime({ artifactPath: value.artifactPath, metadataPath: value.metadataPath,
    destination, expectedPlatform: "darwin", expectedArch: "arm64", sourceRuntimePath: source.runtime,
    sourcePinPath: source.sourcePinPath, sourceAttestationPath: source.sourceAttestationPath });
  assert.equal(JSON.parse(readFileSync(join(destination, "runtime-manifest.json"))).sourceCommit, source.sourceCommit);
  pin.sourceTreeSha256 = "0".repeat(64);
  writeFileSync(source.sourcePinPath, JSON.stringify(pin));
  await assert.rejects(createPrivateCoreBuildAttestation({ sourceRuntimePath: source.runtime,
    sourcePinPath: source.sourcePinPath, outputPath: source.sourceAttestationPath }), /source tree differs/);
});
