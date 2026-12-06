#!/usr/bin/env node

import { assertPinnedCoreSource } from "./private-core-source-identity.mjs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyPrivateCoreBuildAttestation } from "./attest-private-core-build.mjs";

export const PRIVATE_CORE_DIRECTORY = "agenc-core";
export const PRIVATE_CORE_MANIFEST = "runtime-manifest.json";
export const MAX_RUNTIME_ARCHIVE_BYTES = 256 * 1024 * 1024;

function platformSlug(platform) {
  return platform === "win32" ? "win" : platform;
}

function canonicalRelativePath(value, label) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    isAbsolute(value) ||
    value.split(/[\\/]/).some((part) => part.length === 0 || part === "." || part === "..")
  ) {
    throw new Error(`${label} must be a canonical relative path`);
  }
  return value;
}

function safeDestination(root, relativePath, label) {
  const destination = resolve(root, relativePath);
  const within = relative(resolve(root), destination);
  if (
    within.length === 0 ||
    within === ".." ||
    within.startsWith(`..${sep}`) ||
    isAbsolute(within)
  ) {
    throw new Error(`${label} escapes the private runtime root`);
  }
  return destination;
}

function requireRegularFile(path, label) {
  if (!existsSync(path)) throw new Error(`${label} is missing: ${path}`);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
    throw new Error(`${label} must be a plain single-link regular file: ${path}`);
  }
  return realpathSync(path);
}

function requireContainedRegularFile(root, relativePath, label) {
  const destination = safeDestination(root, relativePath, label);
  let cursor = root;
  for (const part of relativePath.split(/[\\/]/)) {
    cursor = join(cursor, part);
    const stat = lstatSync(cursor);
    if (stat.isSymbolicLink()) throw new Error(`${label} traverses a symbolic link`);
  }
  if (!lstatSync(destination).isFile()) throw new Error(`${label} is not a regular file`);
  return destination;
}

export async function sha256File(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function readMetadata(path) {
  const source = readFileSync(requireRegularFile(path, "runtime metadata"), "utf8");
  let metadata;
  try {
    metadata = JSON.parse(source);
  } catch (error) {
    throw new Error("runtime metadata is not valid JSON", { cause: error });
  }
  if (
    metadata === null ||
    typeof metadata !== "object" ||
    Array.isArray(metadata) ||
    typeof metadata.platform !== "string" ||
    typeof metadata.arch !== "string" ||
    typeof metadata.runtimeVersion !== "string" ||
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(metadata.runtimeVersion) ||
    typeof metadata.artifact !== "string" ||
    basename(metadata.artifact) !== metadata.artifact ||
    typeof metadata.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(metadata.sha256) ||
    !Number.isSafeInteger(metadata.bytes) ||
    metadata.bytes <= 0 ||
    metadata.bytes > MAX_RUNTIME_ARCHIVE_BYTES ||
    metadata.bins === null ||
    typeof metadata.bins !== "object"
  ) {
    throw new Error("runtime metadata does not satisfy the private Core artifact contract");
  }
  metadata.bins.agenc = canonicalRelativePath(metadata.bins.agenc, "AgenC CLI path");
  metadata.bins.node = canonicalRelativePath(metadata.bins.node, "private Node path");
  if (metadata.bins.nodeLibrary !== undefined) {
    metadata.bins.nodeLibrary = canonicalRelativePath(
      metadata.bins.nodeLibrary,
      "private Node library path",
    );
  }
  return metadata;
}

function readJsonObject(path, label) {
  let value;
  try {
    value = JSON.parse(readFileSync(requireRegularFile(resolve(path), label), "utf8"));
  } catch (error) {
    throw new Error(`${label} is not valid JSON`, { cause: error });
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return value;
}

function captureGit(sourceRuntimePath, args, label) {
  const result = spawnSync("/usr/bin/git", ["-C", sourceRuntimePath, ...args], {
    encoding: "utf8",
    shell: false,
  });
  if (result.status !== 0) {
    throw new Error(`${label}: ${result.stderr || result.error || "git failed"}`);
  }
  return result.stdout.trim();
}

function assertDependencySubset(base, overlay, field) {
  const baseDependencies = base[field] ?? {};
  const overlayDependencies = overlay[field] ?? {};
  if (
    baseDependencies === null || typeof baseDependencies !== "object" || Array.isArray(baseDependencies) ||
    overlayDependencies === null || typeof overlayDependencies !== "object" || Array.isArray(overlayDependencies)
  ) {
    throw new Error(`private Core ${field} must be objects`);
  }
  for (const [name, version] of Object.entries(overlayDependencies)) {
    if (baseDependencies[name] !== version) {
      throw new Error(
        `private Core source changes ${field}.${name}; a new signed base runtime release is required`,
      );
    }
  }
}

/** Whether a runtime version is the base's or newer, by its three numbers. */
export function runtimeVersionAtLeast(candidate, base) {
  const parts = (value) => {
    const match = /^(\d+)\.(\d+)\.(\d+)/.exec(value);
    return match === null ? undefined : [Number(match[1]), Number(match[2]), Number(match[3])];
  };
  const left = parts(candidate);
  const right = parts(base);
  if (left === undefined || right === undefined) return false;
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] > right[index];
  }
  return true;
}

async function overlayRuntimePackage({
  staging,
  metadata,
  sourceRuntimePath,
  sourcePinPath,
  sourceAttestationPath,
}) {
  const sourcePin = readJsonObject(sourcePinPath, "private Core source pin");
  if (
    sourcePin.schemaVersion !== 1 ||
    sourcePin.repository !== "tetsuo-ai/agenc-core" ||
    typeof sourcePin.runtimeVersion !== "string" ||
    typeof sourcePin.sourceCommit !== "string" ||
    !/^[0-9a-f]{40}$/.test(sourcePin.sourceCommit)
  ) {
    throw new Error("private Core source pin is invalid");
  }
  // The overlay is Core's own code and it moves faster than the signed runtime
  // archives are published, so the version it carries may be ahead of the base
  // it lies on. It may never be behind: that would quietly ship older code than
  // the archive already contains. Compatibility is not assumed from the
  // version, it is proved below by the dependency check against the base.
  if (!runtimeVersionAtLeast(sourcePin.runtimeVersion, metadata.runtimeVersion)) {
    throw new Error(
      `private Core source pin ${sourcePin.runtimeVersion} is older than the base runtime ` +
        `${metadata.runtimeVersion}`,
    );
  }

  if (sourcePin.sourceTreeSha256 === undefined && metadata.sourceCommit === sourcePin.sourceCommit && sourceRuntimePath === undefined) {
    return { sourceCommit: sourcePin.sourceCommit, overlaid: false };
  }
  if (typeof sourceRuntimePath !== "string" || sourceRuntimePath.length === 0) {
    throw new Error(
      `private Core release ${metadata.sourceCommit ?? "unknown"} is older than the required ` +
        `${sourcePin.sourceCommit}; set AGENC_CORE_RUNTIME_SOURCE_DIR to a clean, built checkout`,
    );
  }

  if (typeof sourceAttestationPath !== "string" || sourceAttestationPath.length === 0) {
    throw new Error(
      "private Core source overlay requires a build attestation generated after the controlled build",
    );
  }

  const sourceRoot = realpathSync(resolve(sourceRuntimePath));
  const sourceCommit = captureGit(sourceRoot, ["rev-parse", "HEAD"], "private Core source commit");
  const repositoryRoot = captureGit(sourceRoot, ["rev-parse", "--show-toplevel"], "private Core repository root");
  assertPinnedCoreSource(repositoryRoot, sourceCommit, sourcePin);
  const dirty = captureGit(
    sourceRoot,
    ["status", "--porcelain=v1", "--untracked-files=no"],
    "private Core source status",
  );
  if (dirty.length > 0) throw new Error("private Core source checkout is dirty");

  const buildAttestation = await verifyPrivateCoreBuildAttestation({
    sourceRuntimePath: sourceRoot,
    sourcePinPath,
    attestationPath: sourceAttestationPath,
  });

  const sourcePackage = readJsonObject(join(sourceRoot, "package.json"), "private Core source package");
  const packageRoot = join(staging, "node_modules", "@tetsuo-ai", "runtime");
  const basePackage = readJsonObject(join(packageRoot, "package.json"), "private Core base package");
  if (
    sourcePackage.name !== "@tetsuo-ai/runtime" ||
    sourcePackage.version !== sourcePin.runtimeVersion ||
    JSON.stringify(sourcePackage.bin) !== JSON.stringify(basePackage.bin)
  ) {
    throw new Error("private Core source package does not match the signed base runtime contract");
  }
  assertDependencySubset(basePackage, sourcePackage, "dependencies");
  assertDependencySubset(basePackage, sourcePackage, "optionalDependencies");

  for (const required of ["bin", "dist"]) {
    if (!lstatSync(join(sourceRoot, required)).isDirectory()) {
      throw new Error(`private Core source is not built: missing ${required}`);
    }
  }
  rmSync(packageRoot, { recursive: true, force: true });
  mkdirSync(packageRoot, { recursive: true, mode: 0o755 });
  for (const name of ["bin", "dist", "plugins", "README.md", "package.json"]) {
    const source = join(sourceRoot, name);
    if (!existsSync(source)) {
      if (name === "plugins" || name === "README.md") continue;
      throw new Error(`private Core source package is missing ${name}`);
    }
    cpSync(source, join(packageRoot, name), {
      recursive: true,
      dereference: false,
      force: false,
      errorOnExist: true,
      preserveTimestamps: false,
    });
  }
  return {
    sourceCommit,
    overlaid: true,
    baseSourceCommit: metadata.sourceCommit,
    runtimeVersion: sourcePin.runtimeVersion,
    baseRuntimeVersion: metadata.runtimeVersion,
    buildAttestation,
  };
}

function trustedTar(platform = process.platform) {
  const candidates = platform === "win32"
    ? [join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")]
    : ["/usr/bin/tar", "/bin/tar"];
  const selected = candidates.find((candidate) => {
    try {
      return statSync(candidate).isFile();
    } catch {
      return false;
    }
  });
  if (selected === undefined) throw new Error(`trusted system tar is unavailable on ${platform}`);
  return realpathSync(selected);
}

function validateArchiveEntries(archive, tarPath) {
  const result = spawnSync(tarPath, ["-tzf", archive], {
    encoding: "utf8",
    shell: false,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`could not inspect private Core archive: ${result.stderr || result.error}`);
  }
  const entries = result.stdout.split(/\r?\n/).filter(Boolean);
  if (entries.length === 0) throw new Error("private Core archive is empty");
  for (const entry of entries) {
    const normalized = entry.endsWith("/") ? entry.slice(0, -1) : entry;
    if (
      normalized.length === 0 ||
      isAbsolute(normalized) ||
      normalized.includes("\\") ||
      normalized.split("/").some((part) => part.length === 0 || part === "." || part === "..")
    ) {
      throw new Error(`private Core archive contains an unsafe entry: ${entry}`);
    }
  }
  return entries;
}

function extractArchive(archive, destination) {
  // The archive is a gzip tarball whatever the target; the extractor is the
  // build host's trusted tar, so a Windows runtime can be staged from Linux
  // or macOS the same way a macOS runtime is staged on macOS.
  const tarPath = trustedTar(process.platform);
  validateArchiveEntries(archive, tarPath);
  mkdirSync(destination, { recursive: true, mode: 0o755 });
  const result = spawnSync(tarPath, ["-xzf", archive, "-C", destination], {
    encoding: "utf8",
    shell: false,
    env: process.platform === "win32"
      ? process.env
      : { PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C" },
  });
  if (result.status !== 0) {
    throw new Error(`could not extract private Core archive: ${result.stderr || result.error}`);
  }
}

export function selectRuntimeArtifact({ artifactsDirectory, platform, arch, runtimeVersion }) {
  const directory = resolve(artifactsDirectory);
  const candidates = [];
  for (const name of existsSync(directory)
    ? readdirSync(directory)
    : []) {
    if (!name.endsWith(".tar.gz.meta.json")) continue;
    const metadataPath = join(directory, name);
    const metadata = readMetadata(metadataPath);
    if (
      metadata.platform === platformSlug(platform) &&
      metadata.arch === arch &&
      (runtimeVersion === undefined || metadata.runtimeVersion === runtimeVersion)
    ) {
      candidates.push({ metadataPath, metadata });
    }
  }
  if (candidates.length !== 1) {
    throw new Error(
      `expected exactly one private Core artifact for ${platformSlug(platform)}-${arch}` +
        (runtimeVersion === undefined ? "" : ` runtime ${runtimeVersion}`) +
        ` in ${directory}; found ${candidates.length}`,
    );
  }
  const [{ metadataPath, metadata }] = candidates;
  return {
    metadataPath,
    artifactPath: join(directory, metadata.artifact),
    metadata,
  };
}

export async function stagePrivateCoreRuntime({
  artifactPath,
  metadataPath,
  destination,
  expectedPlatform,
  expectedArch,
  sourceRuntimePath,
  sourcePinPath,
  sourceAttestationPath,
}) {
  const archive = requireRegularFile(resolve(artifactPath), "runtime archive");
  const metadata = readMetadata(resolve(metadataPath));
  if (basename(archive) !== metadata.artifact) {
    throw new Error(`runtime archive name does not match metadata: ${basename(archive)}`);
  }
  if (metadata.platform !== platformSlug(expectedPlatform) || metadata.arch !== expectedArch) {
    throw new Error(
      `runtime artifact targets ${metadata.platform}-${metadata.arch}, ` +
        `not ${platformSlug(expectedPlatform)}-${expectedArch}`,
    );
  }
  const archiveStat = statSync(archive);
  if (archiveStat.size !== metadata.bytes) {
    throw new Error(`runtime archive size mismatch: expected ${metadata.bytes}, got ${archiveStat.size}`);
  }
  const actualSha256 = await sha256File(archive);
  if (actualSha256 !== metadata.sha256) {
    throw new Error(
      `runtime archive checksum mismatch: expected ${metadata.sha256}, got ${actualSha256}`,
    );
  }

  const finalDestination = resolve(destination);
  const parent = dirname(finalDestination);
  mkdirSync(parent, { recursive: true });
  const staging = mkdtempSync(join(parent, `.${basename(finalDestination)}.stage-`));
  let manifest;
  try {
    extractArchive(archive, staging);
    let sourceIdentity = {
      sourceCommit: metadata.sourceCommit,
      overlaid: false,
    };
    if (sourcePinPath !== undefined) {
      sourceIdentity = await overlayRuntimePackage({
        staging,
        metadata,
        sourceRuntimePath,
        sourcePinPath,
        sourceAttestationPath,
      });
    }
    const agenc = requireContainedRegularFile(staging, metadata.bins.agenc, "AgenC CLI");
    const node = requireContainedRegularFile(staging, metadata.bins.node, "private Node executable");
    if (metadata.platform !== "win") {
      chmodSync(agenc, 0o755);
      chmodSync(node, 0o755);
    }

    const runtimePackagePath = requireContainedRegularFile(
      staging,
      "node_modules/@tetsuo-ai/runtime/package.json",
      "runtime package manifest",
    );
    const runtimePackage = JSON.parse(readFileSync(runtimePackagePath, "utf8"));
    // After an overlay the staged package is the overlay's, which may be newer
    // than the archive it lies on; the overlay step has already proved it
    // carries the same binaries and no dependency the archive lacks.
    const stagedVersion = sourceIdentity.runtimeVersion ?? metadata.runtimeVersion;
    if (runtimePackage.version !== stagedVersion) {
      throw new Error(
        `runtime package version ${String(runtimePackage.version)} does not match ` +
          `staged version ${stagedVersion}`,
      );
    }
    const nodeIdentityPath = requireContainedRegularFile(
      staging,
      "node_modules/.agenc-node/identity.json",
      "private Node identity",
    );
    const nodeIdentity = JSON.parse(readFileSync(nodeIdentityPath, "utf8"));
    if (
      nodeIdentity.nodeVersion !== metadata.nodeVersion ||
      nodeIdentity.nodeMajor !== metadata.nodeMajor ||
      nodeIdentity.nodeModuleAbi !== String(metadata.nodeModuleAbi)
    ) {
      throw new Error("private Node identity does not match runtime artifact metadata");
    }

    if (metadata.bins.nodeLibrary !== undefined) {
      const nodeLibrary = safeDestination(staging, metadata.bins.nodeLibrary, "Node library path");
      if (!lstatSync(nodeLibrary).isDirectory() || lstatSync(nodeLibrary).isSymbolicLink()) {
        throw new Error("private Node library path is not a plain directory");
      }
    }

    // Do not persist a pre-signing hash for Mach-O files. electron-builder
    // signs private Node and native addons after this hook, which intentionally
    // changes their bytes; the outer app signature seals those files instead.
    const integrityPaths = [
      metadata.bins.agenc,
      "node_modules/@tetsuo-ai/runtime/package.json",
      "node_modules/@tetsuo-ai/runtime/dist/VERSION",
      "node_modules/@tetsuo-ai/runtime/dist/bin/agenc.js",
      "node_modules/@tetsuo-ai/runtime/dist/bin/agenc-main.js",
      "node_modules/.agenc-node/identity.json",
    ];
    const integrity = [];
    for (const path of integrityPaths) {
      const absolute = requireContainedRegularFile(staging, path, "integrity target");
      integrity.push({
        path,
        sha256: await sha256File(absolute),
        bytes: statSync(absolute).size,
      });
    }
    manifest = {
      schemaVersion: 1,
      // What the app runs is the overlay when there is one, so that is the
      // version it reports. The archive it lies on is recorded beside it.
      runtimeVersion: sourceIdentity.runtimeVersion ?? metadata.runtimeVersion,
      platform: metadata.platform,
      arch: metadata.arch,
      sha256: metadata.sha256,
      ...(typeof sourceIdentity.sourceCommit === "string"
        ? { sourceCommit: sourceIdentity.sourceCommit }
        : {}),
      ...(sourceIdentity.overlaid === true
        ? {
            sourceOverlay: {
              baseRuntimeVersion: sourceIdentity.baseRuntimeVersion,
              baseSourceCommit: sourceIdentity.baseSourceCommit,
              sourceCommit: sourceIdentity.sourceCommit,
              buildAttestationSha256: sourceIdentity.buildAttestation.attestationSha256,
              inventorySha256: sourceIdentity.buildAttestation.inventorySha256,
              files: sourceIdentity.buildAttestation.fileCount,
            },
          }
        : {}),
      bins: metadata.bins,
      integrity,
    };
    writeFileSync(join(staging, PRIVATE_CORE_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, {
      mode: 0o644,
    });
    writeFileSync(
      join(staging, "artifact-metadata.json"),
      `${JSON.stringify(metadata, null, 2)}\n`,
      { mode: 0o644 },
    );

    // mkdtemp keeps staging private (0700). Installed resources are owned by
    // root, so publish a traversable runtime for the unprivileged desktop user.
    chmodSync(staging, 0o755);
    rmSync(finalDestination, { recursive: true, force: true });
    renameSync(staging, finalDestination);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  return { destination: finalDestination, metadata, manifest };
}

function parseArguments(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith("--") || index + 1 >= argv.length) {
      throw new Error(`invalid argument: ${key}`);
    }
    values[key.slice(2)] = argv[index + 1];
    index += 1;
  }
  return values;
}

async function cli(argv) {
  const values = parseArguments(argv);
  const expectedPlatform = platformSlug(values.platform ?? process.platform);
  const expectedArch = values.arch ?? process.arch;
  const destination = values.destination;
  if (destination === undefined) throw new Error("--destination is required");

  let artifactPath = values.artifact;
  let metadataPath = values.metadata;
  if (artifactPath === undefined || metadataPath === undefined) {
    if (values["artifacts-dir"] === undefined) {
      throw new Error("provide --artifact and --metadata, or --artifacts-dir");
    }
    const selected = selectRuntimeArtifact({
      artifactsDirectory: values["artifacts-dir"],
      platform: expectedPlatform,
      arch: expectedArch,
      runtimeVersion: values.version,
    });
    artifactPath = selected.artifactPath;
    metadataPath = selected.metadataPath;
  }
  const staged = await stagePrivateCoreRuntime({
    artifactPath,
    metadataPath,
    destination,
    expectedPlatform,
    expectedArch,
    sourceRuntimePath: values["source-runtime"],
    sourcePinPath: values["source-pin"],
    sourceAttestationPath: values["source-attestation"],
  });
  process.stdout.write(`${JSON.stringify(staged.metadata)}\n`);
}

if (process.argv[1] !== undefined && import.meta.url === `file://${resolve(process.argv[1])}`) {
  cli(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
