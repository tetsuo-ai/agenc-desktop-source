#!/usr/bin/env node

/**
 * Bind the ignored Core build output to the exact pinned source revision.
 *
 * Core deliberately ignores runtime/dist, so a clean Git checkout alone does
 * not prove which JavaScript bytes are about to be overlaid on the signed base
 * runtime. A controlled build writes this deterministic inventory immediately
 * after `npm run build`; staging recomputes it and fails closed on any change.
 */

import { assertPinnedCoreSource } from "./private-core-source-identity.mjs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";

export const PRIVATE_CORE_BUILD_ATTESTATION_SCHEMA = 1;
export const PRIVATE_CORE_OVERLAY_ENTRIES = Object.freeze([
  "README.md",
  "bin",
  "dist",
  "package.json",
  "plugins",
]);

function fail(message) {
  throw new Error(message);
}

function requirePlainFile(path, label) {
  const absolute = resolve(path);
  if (!existsSync(absolute)) fail(`${label} is missing: ${absolute}`);
  const stats = lstatSync(absolute);
  if (!stats.isFile() || stats.isSymbolicLink() || stats.nlink !== 1) {
    fail(`${label} must be a plain single-link regular file: ${absolute}`);
  }
  return realpathSync(absolute);
}

function readJsonObject(path, label) {
  let value;
  try {
    value = JSON.parse(readFileSync(requirePlainFile(path, label), "utf8"));
  } catch (error) {
    throw new Error(`${label} is not valid JSON`, { cause: error });
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail(`${label} must be a JSON object`);
  }
  return value;
}

function captureGit(sourceRuntimePath, args, label) {
  const result = spawnSync("/usr/bin/git", ["-C", sourceRuntimePath, ...args], {
    encoding: "utf8",
    shell: false,
  });
  if (result.status !== 0) {
    fail(`${label}: ${result.stderr || result.error || "git failed"}`);
  }
  return result.stdout.trim();
}

function validateSourcePin(sourcePinPath) {
  const pin = readJsonObject(sourcePinPath, "private Core source pin");
  if (
    pin.schemaVersion !== 1 ||
    pin.repository !== "tetsuo-ai/agenc-core" ||
    typeof pin.sourceCommit !== "string" ||
    !/^[0-9a-f]{40}$/.test(pin.sourceCommit) ||
    typeof pin.runtimeVersion !== "string" ||
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pin.runtimeVersion)
  ) {
    fail("private Core source pin is invalid");
  }
  return pin;
}

function validateSourceCheckout(sourceRuntimePath, pin) {
  const sourceRoot = realpathSync(resolve(sourceRuntimePath));
  const repositoryRoot = realpathSync(
    captureGit(sourceRoot, ["rev-parse", "--show-toplevel"], "private Core repository root"),
  );
  const expectedRuntimeRoot = realpathSync(join(repositoryRoot, "runtime"));
  if (sourceRoot !== expectedRuntimeRoot) {
    fail("private Core source must be the runtime/ directory of its Git checkout");
  }
  const sourceCommit = captureGit(sourceRoot, ["rev-parse", "HEAD"], "private Core source commit");
  assertPinnedCoreSource(repositoryRoot, sourceCommit, pin);
  const dirty = captureGit(
    sourceRoot,
    ["status", "--porcelain=v1", "--untracked-files=no"],
    "private Core source status",
  );
  if (dirty.length > 0) fail("private Core source checkout is dirty");

  const runtimePackage = readJsonObject(join(sourceRoot, "package.json"), "private Core source package");
  if (
    runtimePackage.name !== "@tetsuo-ai/runtime" ||
    runtimePackage.version !== pin.runtimeVersion
  ) {
    fail("private Core source package does not match the pinned runtime version");
  }
  return { sourceRoot, repositoryRoot, sourceCommit, runtimePackage };
}

function portableRelativePath(sourceRoot, absolutePath) {
  const value = relative(sourceRoot, absolutePath).split(sep).join("/");
  if (
    value.length === 0 ||
    isAbsolute(value) ||
    value.split("/").some((part) => part.length === 0 || part === "." || part === "..")
  ) {
    fail(`private Core inventory contains an unsafe path: ${value}`);
  }
  return value;
}

function collectFiles(sourceRoot) {
  const files = [];
  const visit = (absolutePath) => {
    const stats = lstatSync(absolutePath);
    if (stats.isSymbolicLink()) {
      fail(`private Core overlay contains a symbolic link: ${portableRelativePath(sourceRoot, absolutePath)}`);
    }
    if (stats.isDirectory()) {
      for (const entry of readdirSync(absolutePath, { withFileTypes: true })
        .sort((left, right) => left.name.localeCompare(right.name, "en"))) {
        visit(join(absolutePath, entry.name));
      }
      return;
    }
    if (!stats.isFile() || stats.nlink !== 1) {
      fail(`private Core overlay contains a non-regular file: ${portableRelativePath(sourceRoot, absolutePath)}`);
    }
    files.push({ absolutePath, stats });
  };

  for (const name of PRIVATE_CORE_OVERLAY_ENTRIES) {
    const path = join(sourceRoot, name);
    if (!existsSync(path)) {
      if (name === "README.md" || name === "plugins") continue;
      fail(`private Core source package is missing ${name}`);
    }
    visit(path);
  }
  return files.sort((left, right) =>
    portableRelativePath(sourceRoot, left.absolutePath)
      .localeCompare(portableRelativePath(sourceRoot, right.absolutePath), "en"));
}

async function sha256File(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function inventoryDigest({ repository, sourceCommit, runtimeVersion, files }) {
  const hash = createHash("sha256");
  hash.update("agenc-private-core-build-attestation-v1\0");
  hash.update(`${repository}\0${sourceCommit}\0${runtimeVersion}\0`);
  for (const file of files) {
    hash.update(`${file.path}\0${file.bytes}\0${file.mode}\0${file.sha256}\n`);
  }
  return hash.digest("hex");
}

async function inventoryRuntime(sourceRoot) {
  const files = [];
  for (const { absolutePath, stats } of collectFiles(sourceRoot)) {
    files.push({
      path: portableRelativePath(sourceRoot, absolutePath),
      sha256: await sha256File(absolutePath),
      bytes: stats.size,
      mode: stats.mode & 0o777,
    });
  }
  return files;
}

function validateVersionFile(sourceRoot, pin) {
  const version = readJsonObject(join(sourceRoot, "dist", "VERSION"), "private Core build VERSION");
  if (
    version.commit !== pin.sourceCommit ||
    version.shortCommit !== pin.sourceCommit.slice(0, 12) ||
    version.runtimeVersion !== pin.runtimeVersion ||
    typeof version.buildTime !== "string" ||
    !Number.isFinite(Date.parse(version.buildTime))
  ) {
    fail("private Core dist/VERSION is not bound to the pinned source commit");
  }
  return {
    commit: version.commit,
    shortCommit: version.shortCommit,
    buildTime: version.buildTime,
    runtimeVersion: version.runtimeVersion,
  };
}

function validateAttestationShape(attestation) {
  const keys = Object.keys(attestation).sort().join("\0");
  const expected = [
    "files",
    "inventorySha256",
    "repository",
    "runtimeVersion",
    "schemaVersion",
    "sourceCommit",
    "versionFile",
  ].sort().join("\0");
  if (
    keys !== expected ||
    attestation.schemaVersion !== PRIVATE_CORE_BUILD_ATTESTATION_SCHEMA ||
    attestation.repository !== "tetsuo-ai/agenc-core" ||
    typeof attestation.sourceCommit !== "string" ||
    !/^[0-9a-f]{40}$/.test(attestation.sourceCommit) ||
    typeof attestation.runtimeVersion !== "string" ||
    typeof attestation.inventorySha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(attestation.inventorySha256) ||
    !Array.isArray(attestation.files) ||
    attestation.files.length === 0 ||
    attestation.versionFile === null ||
    typeof attestation.versionFile !== "object" ||
    Array.isArray(attestation.versionFile)
  ) {
    fail("private Core build attestation is invalid");
  }

  let previous = "";
  for (const file of attestation.files) {
    const fileKeys = file !== null && typeof file === "object" && !Array.isArray(file)
      ? Object.keys(file).sort().join("\0")
      : "";
    if (
      fileKeys !== ["bytes", "mode", "path", "sha256"].sort().join("\0") ||
      typeof file.path !== "string" ||
      file.path.length === 0 ||
      isAbsolute(file.path) ||
      file.path.includes("\\") ||
      file.path.split("/").some((part) => part.length === 0 || part === "." || part === "..") ||
      !PRIVATE_CORE_OVERLAY_ENTRIES.includes(file.path.split("/")[0]) ||
      typeof file.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(file.sha256) ||
      !Number.isSafeInteger(file.bytes) ||
      file.bytes < 0 ||
      !Number.isSafeInteger(file.mode) ||
      file.mode < 0 ||
      file.mode > 0o777 ||
      (previous.length > 0 && previous.localeCompare(file.path, "en") >= 0)
    ) {
      fail("private Core build attestation file inventory is invalid");
    }
    previous = file.path;
  }
  const digest = inventoryDigest(attestation);
  if (digest !== attestation.inventorySha256) {
    fail("private Core build attestation inventory digest is invalid");
  }
}

export async function createPrivateCoreBuildAttestation({
  sourceRuntimePath,
  sourcePinPath,
  outputPath,
}) {
  const pin = validateSourcePin(sourcePinPath);
  const { sourceRoot, sourceCommit } = validateSourceCheckout(sourceRuntimePath, pin);
  const output = resolve(outputPath);
  const withinSource = relative(sourceRoot, output);
  if (withinSource.length === 0 || (!withinSource.startsWith(`..${sep}`) && withinSource !== "..")) {
    fail("private Core build attestation must be written outside the runtime source directory");
  }
  const versionFile = validateVersionFile(sourceRoot, { ...pin, sourceCommit });
  const files = await inventoryRuntime(sourceRoot);
  const attestation = {
    schemaVersion: PRIVATE_CORE_BUILD_ATTESTATION_SCHEMA,
    repository: pin.repository,
    sourceCommit,
    runtimeVersion: pin.runtimeVersion,
    versionFile,
    files,
    inventorySha256: "",
  };
  attestation.inventorySha256 = inventoryDigest(attestation);
  mkdirSync(dirname(output), { recursive: true, mode: 0o755 });
  writeFileSync(output, `${JSON.stringify(attestation, null, 2)}\n`, { mode: 0o644 });
  return { output, attestation };
}

export async function verifyPrivateCoreBuildAttestation({
  sourceRuntimePath,
  sourcePinPath,
  attestationPath,
}) {
  const pin = validateSourcePin(sourcePinPath);
  const { sourceRoot, sourceCommit } = validateSourceCheckout(sourceRuntimePath, pin);
  const absoluteAttestation = requirePlainFile(attestationPath, "private Core build attestation");
  const attestation = readJsonObject(absoluteAttestation, "private Core build attestation");
  validateAttestationShape(attestation);
  if (
    attestation.repository !== pin.repository ||
    attestation.sourceCommit !== sourceCommit ||
    attestation.runtimeVersion !== pin.runtimeVersion
  ) {
    fail("private Core build attestation does not match the source pin");
  }
  const versionFile = validateVersionFile(sourceRoot, { ...pin, sourceCommit });
  if (!isDeepStrictEqual(attestation.versionFile, versionFile)) {
    fail("private Core build VERSION changed after attestation");
  }
  const files = await inventoryRuntime(sourceRoot);
  if (!isDeepStrictEqual(attestation.files, files)) {
    fail("private Core build output changed after attestation");
  }
  const inventorySha256 = inventoryDigest({ ...attestation, files });
  if (inventorySha256 !== attestation.inventorySha256) {
    fail("private Core build inventory does not match its attestation");
  }
  return {
    sourceCommit,
    runtimeVersion: pin.runtimeVersion,
    inventorySha256,
    attestationSha256: await sha256File(absoluteAttestation),
    fileCount: files.length,
  };
}

function parseArguments(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith("--") || index + 1 >= argv.length) fail(`invalid argument: ${key}`);
    values[key.slice(2)] = argv[index + 1];
    index += 1;
  }
  return values;
}

async function cli(argv) {
  const values = parseArguments(argv);
  const sourceRuntimePath = values["source-runtime"] ?? process.env.AGENC_CORE_RUNTIME_SOURCE_DIR;
  if (typeof sourceRuntimePath !== "string" || sourceRuntimePath.length === 0) {
    fail("--source-runtime or AGENC_CORE_RUNTIME_SOURCE_DIR is required");
  }
  const sourcePinPath = values["source-pin"] ?? resolve("packaging/private-core-source.json");
  const outputPath = values.output ?? process.env.AGENC_CORE_RUNTIME_ATTESTATION ??
    resolve("build/private-core-source-attestation.json");
  const result = await createPrivateCoreBuildAttestation({
    sourceRuntimePath,
    sourcePinPath,
    outputPath,
  });
  process.stdout.write(
    `${JSON.stringify({
      output: result.output,
      sourceCommit: result.attestation.sourceCommit,
      inventorySha256: result.attestation.inventorySha256,
      files: result.attestation.files.length,
    })}\n`,
  );
}

if (process.argv[1] !== undefined && import.meta.url === `file://${resolve(process.argv[1])}`) {
  cli(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
