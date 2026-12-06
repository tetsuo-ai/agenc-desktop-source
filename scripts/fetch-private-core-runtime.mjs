#!/usr/bin/env node

import { createWriteStream, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { sha256File } from "./stage-private-core-runtime.mjs";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const defaultPin = join(projectRoot, "packaging", "private-core-release.json");
const defaultOutput = join(projectRoot, "build", "private-core-artifacts");

/** Runtime artifacts use `win`; Electron and Node call the platform `win32`. */
export const platformSlug = (platform) => platform === "win32" ? "win" : platform;

function readJson(path, label) {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch (error) {
    throw new Error(`${label} is not a JSON object`, { cause: error });
  }
}

export function validatePin(pin) {
  if (
    pin.schemaVersion !== 1 ||
    typeof pin.runtimeVersion !== "string" ||
    pin.releaseRepository !== "tetsuo-ai/agenc-releases" ||
    pin.releaseTag !== `agenc-v${pin.runtimeVersion}` ||
    !/^[0-9a-f]{40}$/.test(pin.sourceCommit ?? "") ||
    pin.manifestUrl !==
      `https://github.com/${pin.releaseRepository}/releases/download/` +
        `${pin.releaseTag}/agenc-runtime-manifest-v2.json` ||
    !/^[0-9a-f]{64}$/.test(pin.manifestSha256 ?? "") ||
    !Number.isSafeInteger(pin.manifestBytes) ||
    pin.manifestBytes <= 0 ||
    pin.manifestBytes > 1024 * 1024
  ) throw new Error("private Core release pin is invalid");
  return pin;
}

function releaseAssetUrl(pin, name) {
  if (basename(name) !== name) throw new Error(`unsafe release asset name: ${name}`);
  return `https://github.com/${pin.releaseRepository}/releases/download/${pin.releaseTag}/${name}`;
}

async function download(url, destination, bytes, sha256) {
  const temporary = `${destination}.download-${process.pid}`;
  rmSync(temporary, { force: true });
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || response.body === null) throw new Error(`download failed (${response.status}): ${url}`);
  const length = Number(response.headers.get("content-length"));
  if (Number.isSafeInteger(length) && length > 0 && length !== bytes) {
    throw new Error(`Content-Length mismatch: ${url}`);
  }
  mkdirSync(dirname(destination), { recursive: true });
  try {
    await pipeline(response.body, createWriteStream(temporary, { flags: "wx", mode: 0o600 }));
    const stat = lstatSync(temporary);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== bytes) {
      throw new Error(`download byte count mismatch: ${url}`);
    }
    const digest = await sha256File(temporary);
    if (digest !== sha256) throw new Error(`download checksum mismatch: ${url}`);
    rmSync(destination, { force: true });
    renameSync(temporary, destination);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

async function ensureFile({ path, url, bytes, sha256 }) {
  if (
    !existsSync(path) ||
    statSync(path).size !== bytes ||
    (await sha256File(path)) !== sha256
  ) await download(url, path, bytes, sha256);
}

export function validateManifest(manifest, pin) {
  const candidate = manifest.build?.releaseCandidate;
  if (
    manifest.manifestVersion !== 2 ||
    manifest.runtimeVersion !== pin.runtimeVersion ||
    manifest.releaseRepository !== pin.releaseRepository ||
    manifest.releaseTag !== pin.releaseTag ||
    manifest.build?.sourceCommit !== pin.sourceCommit ||
    manifest.build?.sourceRef !== `refs/tags/${pin.releaseTag}` ||
    manifest.build?.artifactProfile !== "release" ||
    candidate?.workflow !== "release-runtime.yml" ||
    !Number.isSafeInteger(candidate?.runId) ||
    candidate.runId <= 0 ||
    candidate?.runUrl !== `https://github.com/tetsuo-ai/agenc-core/actions/runs/${candidate.runId}` ||
    candidate?.phase !== "candidate" ||
    candidate?.sourceRef !== "refs/heads/main" ||
    !/^[0-9a-f]{64}$/.test(candidate?.evidenceSha256 ?? "") ||
    !Array.isArray(manifest.artifacts)
  ) throw new Error("official runtime manifest does not match the pinned release");
  return manifest;
}

export function selectArtifact(manifest, platform, arch, pin) {
  const slug = platformSlug(platform);
  const matches = manifest.artifacts.filter((entry) => entry.platform === slug && entry.arch === arch);
  if (matches.length !== 1) throw new Error(`expected one official artifact for ${slug}-${arch}`);
  const artifact = matches[0];
  const name = basename(new URL(artifact.url).pathname);
  if (
    artifact.runtimeVersion !== manifest.runtimeVersion ||
    artifact.url !== releaseAssetUrl(pin, name) ||
    !/^[0-9a-f]{64}$/.test(artifact.sha256 ?? "") ||
    !Number.isSafeInteger(artifact.bytes) ||
    artifact.bytes <= 0 ||
    artifact.bytes > 256 * 1024 * 1024 ||
    !/^[0-9a-f]{64}$/.test(artifact.metadataSha256 ?? "") ||
    artifact.attestationUrl !== releaseAssetUrl(pin, `${name}.sigstore.json`) ||
    !/^[0-9a-f]{64}$/.test(artifact.attestationSha256 ?? "") ||
    !Number.isSafeInteger(artifact.attestationBytes) ||
    artifact.attestationBytes <= 0 ||
    artifact.buildProvenanceUrl !== releaseAssetUrl(pin, `${name}.build.sigstore.json`) ||
    !/^[0-9a-f]{64}$/.test(artifact.buildProvenanceSha256 ?? "") ||
    !Number.isSafeInteger(artifact.buildProvenanceBytes) ||
    artifact.buildProvenanceBytes <= 0 ||
    typeof artifact.bins?.agenc !== "string" ||
    typeof artifact.bins?.node !== "string"
  ) throw new Error("official runtime artifact contract is invalid");
  return { artifact, name };
}

async function downloadBoundedMetadata(url, destination, expectedSha256) {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) throw new Error(`metadata download failed (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > 1024 * 1024) throw new Error("runtime metadata exceeds limit");
  const temporary = `${destination}.download-${process.pid}`;
  writeFileSync(temporary, bytes, { mode: 0o600 });
  try {
    if ((await sha256File(temporary)) !== expectedSha256) throw new Error("runtime metadata checksum mismatch");
    rmSync(destination, { force: true });
    renameSync(temporary, destination);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

export async function fetchPrivateCoreRuntime({
  releasePinPath = defaultPin,
  outputDirectory = defaultOutput,
  platform = platformSlug(process.platform),
  arch = process.arch,
} = {}) {
  const pin = validatePin(readJson(resolve(releasePinPath), "private Core release pin"));
  const output = resolve(outputDirectory);
  mkdirSync(output, { recursive: true });
  const manifestPath = join(output, "agenc-runtime-manifest-v2.json");
  await ensureFile({
    path: manifestPath,
    url: pin.manifestUrl,
    bytes: pin.manifestBytes,
    sha256: pin.manifestSha256,
  });
  const manifest = validateManifest(readJson(manifestPath, "official runtime manifest"), pin);
  const { artifact, name } = selectArtifact(manifest, platformSlug(platform), arch, pin);
  const metadataName = `${name}.meta.json`;
  const metadataPath = join(output, metadataName);
  if (!existsSync(metadataPath) || (await sha256File(metadataPath)) !== artifact.metadataSha256) {
    await downloadBoundedMetadata(releaseAssetUrl(pin, metadataName), metadataPath, artifact.metadataSha256);
  }
  const metadata = readJson(metadataPath, "runtime artifact metadata");
  if (
    metadata.platform !== artifact.platform || metadata.arch !== artifact.arch ||
    metadata.runtimeVersion !== manifest.runtimeVersion || metadata.artifact !== name ||
    metadata.sha256 !== artifact.sha256 || metadata.bytes !== artifact.bytes ||
    metadata.sourceCommit !== pin.sourceCommit ||
    JSON.stringify(metadata.releaseCandidate) !== JSON.stringify(manifest.build.releaseCandidate) ||
    JSON.stringify(metadata.bins) !== JSON.stringify(artifact.bins)
  ) throw new Error("runtime metadata does not match the pinned official manifest");
  const artifactPath = join(output, name);
  await ensureFile({ path: artifactPath, url: artifact.url, bytes: artifact.bytes, sha256: artifact.sha256 });
  writeFileSync(
    join(output, `selected-${platformSlug(platform)}-${arch}.json`),
    `${JSON.stringify({ pin, artifact, metadataName }, null, 2)}\n`,
    { mode: 0o644 },
  );
  return { artifactPath, metadataPath, manifestPath, artifact };
}

function parseArguments(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 2) {
    if (!argv[index]?.startsWith("--") || argv[index + 1] === undefined) throw new Error("invalid arguments");
    values[argv[index].slice(2)] = argv[index + 1];
  }
  return values;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const values = parseArguments(process.argv.slice(2));
  fetchPrivateCoreRuntime({
    releasePinPath: values.pin ?? defaultPin,
    outputDirectory: values.output ?? defaultOutput,
    platform: values.platform ?? platformSlug(process.platform),
    arch: values.arch ?? process.arch,
  }).then((result) => process.stdout.write(`${JSON.stringify(result)}\n`)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
