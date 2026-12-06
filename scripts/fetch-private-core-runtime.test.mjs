import assert from "node:assert/strict";
import test from "node:test";
import { platformSlug, selectArtifact } from "./fetch-private-core-runtime.mjs";

const pin = {
  schemaVersion: 1, runtimeVersion: "0.17.0", releaseRepository: "tetsuo-ai/agenc-releases", releaseTag: "agenc-v0.17.0",
  sourceCommit: "76811dd598b1d6ccbcd17ad9492eaa68d3f8db48", manifestUrl: "https://example.invalid/manifest", manifestSha256: "0".repeat(64), manifestBytes: 1,
};
const asset = (name) => `https://github.com/${pin.releaseRepository}/releases/download/${pin.releaseTag}/${name}`;
const artifact = (platform, arch) => {
  const name = `agenc-runtime-0.17.0-${platform}-${arch}-node26-abi147.tar.gz`;
  return {
    platform, arch, runtimeVersion: "0.17.0", url: asset(name), sha256: "a".repeat(64), bytes: 1024, metadataSha256: "b".repeat(64),
    attestationUrl: asset(`${name}.sigstore.json`), attestationSha256: "c".repeat(64), attestationBytes: 1,
    buildProvenanceUrl: asset(`${name}.build.sigstore.json`), buildProvenanceSha256: "d".repeat(64), buildProvenanceBytes: 1,
    bins: { agenc: "node_modules/@tetsuo-ai/runtime/bin/agenc", node: "node_modules/.agenc-node/node" },
  };
};
const manifest = { runtimeVersion: "0.17.0", artifacts: [artifact("darwin", "arm64"), artifact("linux", "x64"), artifact("win", "x64")] };

test("release artifacts call Windows win while Electron and Node call it win32", () => {
  assert.equal(platformSlug("win32"), "win");
  assert.equal(platformSlug("darwin"), "darwin");
  assert.equal(platformSlug("linux"), "linux");
});

test("selectArtifact accepts the Electron platform name for Windows and stays exact elsewhere", () => {
  assert.equal(selectArtifact(manifest, "win32", "x64", pin).name, "agenc-runtime-0.17.0-win-x64-node26-abi147.tar.gz");
  assert.equal(selectArtifact(manifest, "win", "x64", pin).name, "agenc-runtime-0.17.0-win-x64-node26-abi147.tar.gz");
  assert.equal(selectArtifact(manifest, "darwin", "arm64", pin).name, "agenc-runtime-0.17.0-darwin-arm64-node26-abi147.tar.gz");
  assert.throws(() => selectArtifact(manifest, "win32", "arm64", pin), /expected one official artifact for win-arm64/);
  assert.throws(() => selectArtifact(manifest, "linux", "arm64", pin), /expected one official artifact for linux-arm64/);
});
