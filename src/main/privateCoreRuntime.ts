import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const PRIVATE_CORE_RESOURCE_DIRECTORY = "agenc-core";
export const PRIVATE_CORE_MANIFEST = "runtime-manifest.json";

export interface PrivateCoreRuntimeManifest {
  schemaVersion: 1;
  runtimeVersion: string;
  platform: string;
  arch: string;
  sha256: string;
  sourceCommit?: string;
  sourceOverlay?: {
    baseSourceCommit: string;
    sourceCommit: string;
    buildAttestationSha256: string;
    inventorySha256: string;
    files: number;
  };
  bins: {
    agenc: string;
    node: string;
    nodeLibrary?: string;
  };
  integrity: readonly {
    path: string;
    sha256: string;
    bytes: number;
  }[];
}

export interface PrivateCoreLaunchContract {
  source: "packaged";
  root: string;
  runtimeVersion: string;
  sourceCommit?: string;
  agencCommand: string;
  nodeCommand: string;
  nodeLibraryPath?: string;
  /** Prepend these entries to PATH before spawning the shebang-based CLI. */
  pathEntries: readonly string[];
}

/**
 * Keep a packaged Desktop install isolated from any CLI/runtime already using
 * ~/.agenc. An explicit AGENC_HOME remains authoritative for hermetic tests,
 * enterprise launchers and development diagnostics.
 */
export function resolvePackagedAgencHome(options: {
  readonly isPackaged: boolean;
  readonly userDataPath: string;
  readonly configuredHome?: string;
}): string | undefined {
  if (!options.isPackaged) return undefined;
  if (
    typeof options.configuredHome === "string" &&
    options.configuredHome.trim().length > 0
  ) {
    return options.configuredHome;
  }
  return join(options.userDataPath, "core");
}

function platformSlug(platform: NodeJS.Platform | string): string {
  return platform === "win32" ? "win" : platform;
}

function requireCanonicalRelativePath(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    isAbsolute(value) ||
    value.split(/[\\/]/).some((part) => part.length === 0 || part === "." || part === "..")
  ) {
    throw new Error(`Packaged AgenC Core ${label} is not a canonical relative path`);
  }
  return value;
}

function requireContainedRegularFile(root: string, relativePath: string, label: string): string {
  const destination = resolve(root, relativePath);
  const within = relative(resolve(root), destination);
  if (
    within.length === 0 ||
    within === ".." ||
    within.startsWith(`..${sep}`) ||
    isAbsolute(within)
  ) {
    throw new Error(`Packaged AgenC Core ${label} escapes the runtime root`);
  }

  let cursor = root;
  for (const part of relativePath.split(/[\\/]/)) {
    cursor = join(cursor, part);
    const stat = lstatSync(cursor);
    if (stat.isSymbolicLink()) {
      throw new Error(`Packaged AgenC Core ${label} traverses a symbolic link`);
    }
  }
  if (!lstatSync(destination).isFile()) {
    throw new Error(`Packaged AgenC Core ${label} is not a regular file`);
  }
  return destination;
}

function parseManifest(source: string): PrivateCoreRuntimeManifest {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch (error) {
    throw new Error("Packaged AgenC Core manifest is not valid JSON", { cause: error });
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Packaged AgenC Core manifest must be an object");
  }
  const manifest = value as Partial<PrivateCoreRuntimeManifest>;
  if (
    manifest.schemaVersion !== 1 ||
    typeof manifest.runtimeVersion !== "string" ||
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.runtimeVersion) ||
    typeof manifest.platform !== "string" ||
    typeof manifest.arch !== "string" ||
    typeof manifest.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(manifest.sha256) ||
    (manifest.sourceCommit !== undefined && !/^[0-9a-f]{40}$/.test(manifest.sourceCommit)) ||
    (manifest.sourceOverlay !== undefined && (
      manifest.sourceOverlay === null ||
      typeof manifest.sourceOverlay !== "object" ||
      !/^[0-9a-f]{40}$/.test(manifest.sourceOverlay.baseSourceCommit) ||
      !/^[0-9a-f]{40}$/.test(manifest.sourceOverlay.sourceCommit) ||
      manifest.sourceOverlay.sourceCommit !== manifest.sourceCommit ||
      !/^[0-9a-f]{64}$/.test(manifest.sourceOverlay.buildAttestationSha256) ||
      !/^[0-9a-f]{64}$/.test(manifest.sourceOverlay.inventorySha256) ||
      !Number.isSafeInteger(manifest.sourceOverlay.files) ||
      manifest.sourceOverlay.files <= 0
    )) ||
    manifest.bins === null ||
    typeof manifest.bins !== "object" ||
    !Array.isArray(manifest.integrity) ||
    manifest.integrity.length < 3 ||
    manifest.integrity.some((entry) =>
      entry === null ||
      typeof entry !== "object" ||
      typeof entry.path !== "string" ||
      typeof entry.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(entry.sha256) ||
      !Number.isSafeInteger(entry.bytes) ||
      entry.bytes <= 0
    )
  ) {
    throw new Error("Packaged AgenC Core manifest does not satisfy schema version 1");
  }
  return manifest as PrivateCoreRuntimeManifest;
}

function sha256FileSync(path: string): { sha256: string; bytes: number } {
  const descriptor = openSync(path, "r");
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  let bytes = 0;
  try {
    for (;;) {
      const count = readSync(descriptor, buffer, 0, buffer.byteLength, null);
      if (count === 0) break;
      hash.update(buffer.subarray(0, count));
      bytes += count;
    }
  } finally {
    closeSync(descriptor);
  }
  return { sha256: hash.digest("hex"), bytes };
}

function verifyContainingMacAppSignature(resourcesPath: string): void {
  const appRoot = dirname(dirname(resourcesPath));
  if (!appRoot.endsWith(".app")) {
    throw new Error("Packaged AgenC Core is not inside a macOS app bundle");
  }
  const verification = spawnSync(
    "/usr/bin/codesign",
    ["--verify", "--deep", "--strict", appRoot],
    { encoding: "utf8", shell: false, timeout: 30_000 },
  );
  if (verification.status !== 0) {
    throw new Error(
      `Packaged AgenC app signature is invalid: ${verification.stderr || verification.error || "codesign failed"}`,
    );
  }
}

/**
 * Resolve the immutable Core runtime shipped next to app.asar.
 *
 * A missing bundle is not an error so development can fall back to PATH. Once
 * a bundle marker exists, however, every mismatch fails closed: a damaged or
 * wrong-architecture private runtime must never silently select a global CLI.
 */
export function resolvePrivateCoreRuntime(options: {
  resourcesPath?: string;
  platform?: NodeJS.Platform | string;
  arch?: string;
  verifyBundleSignature?: boolean;
} = {}): PrivateCoreLaunchContract | undefined {
  const resourcesPath = options.resourcesPath ?? process.resourcesPath;
  const platform = platformSlug(options.platform ?? process.platform);
  const arch = options.arch ?? process.arch;
  const root = join(resourcesPath, PRIVATE_CORE_RESOURCE_DIRECTORY);
  const manifestPath = join(root, PRIVATE_CORE_MANIFEST);
  if (!existsSync(manifestPath)) return undefined;

  const manifestStat = lstatSync(manifestPath);
  if (!manifestStat.isFile() || manifestStat.isSymbolicLink()) {
    throw new Error("Packaged AgenC Core manifest is not a regular file");
  }
  const manifest = parseManifest(readFileSync(manifestPath, "utf8"));
  if (manifest.platform !== platform || manifest.arch !== arch) {
    throw new Error(
      `Packaged AgenC Core targets ${manifest.platform}-${manifest.arch}, ` +
        `not ${platform}-${arch}`,
    );
  }
  if (
    platform === "darwin" &&
    (options.verifyBundleSignature ?? options.resourcesPath === undefined)
  ) {
    verifyContainingMacAppSignature(resourcesPath);
  }

  const agencRelative = requireCanonicalRelativePath(manifest.bins.agenc, "CLI path");
  const nodeRelative = requireCanonicalRelativePath(manifest.bins.node, "Node path");
  const nodeLibraryRelative = manifest.bins.nodeLibrary === undefined
    ? undefined
    : requireCanonicalRelativePath(manifest.bins.nodeLibrary, "Node library path");
  const agencCommand = requireContainedRegularFile(root, agencRelative, "CLI");
  const nodeCommand = requireContainedRegularFile(root, nodeRelative, "Node executable");

  const integrityPaths = new Set<string>();
  for (const entry of manifest.integrity) {
    const relativePath = requireCanonicalRelativePath(entry.path, "integrity path");
    if (integrityPaths.has(relativePath)) {
      throw new Error(`Packaged AgenC Core integrity path is duplicated: ${relativePath}`);
    }
    integrityPaths.add(relativePath);
    const path = requireContainedRegularFile(root, relativePath, "integrity target");
    const actual = sha256FileSync(path);
    if (actual.bytes !== entry.bytes || actual.sha256 !== entry.sha256) {
      throw new Error(`Packaged AgenC Core integrity check failed: ${relativePath}`);
    }
  }
  for (const required of [
    // Mach-O Node is verified by the containing app's code signature because
    // signing occurs after this manifest is generated and changes its bytes.
    agencRelative,
    "node_modules/@tetsuo-ai/runtime/package.json",
    "node_modules/@tetsuo-ai/runtime/dist/VERSION",
    "node_modules/@tetsuo-ai/runtime/dist/bin/agenc.js",
    "node_modules/@tetsuo-ai/runtime/dist/bin/agenc-main.js",
    "node_modules/.agenc-node/identity.json",
  ]) {
    if (!integrityPaths.has(required)) {
      throw new Error(`Packaged AgenC Core manifest omits integrity for ${required}`);
    }
  }

  if (manifest.sourceCommit !== undefined) {
    const versionPath = requireContainedRegularFile(
      root,
      "node_modules/@tetsuo-ai/runtime/dist/VERSION",
      "build VERSION",
    );
    let version: unknown;
    try {
      version = JSON.parse(readFileSync(versionPath, "utf8"));
    } catch (error) {
      throw new Error("Packaged AgenC Core build VERSION is invalid", { cause: error });
    }
    if (
      version === null ||
      typeof version !== "object" ||
      Array.isArray(version) ||
      (version as { commit?: unknown }).commit !== manifest.sourceCommit ||
      (version as { runtimeVersion?: unknown }).runtimeVersion !== manifest.runtimeVersion
    ) {
      throw new Error("Packaged AgenC Core build VERSION does not match its manifest");
    }
  }

  if (platform !== "win" && (lstatSync(nodeCommand).mode & 0o111) === 0) {
    throw new Error("Packaged AgenC Core Node executable is not executable");
  }

  let nodeLibraryPath: string | undefined;
  if (nodeLibraryRelative !== undefined) {
    nodeLibraryPath = resolve(root, nodeLibraryRelative);
    const canonicalRoot = realpathSync(root);
    const canonicalLibrary = realpathSync(nodeLibraryPath);
    const within = relative(canonicalRoot, canonicalLibrary);
    if (
      within.length === 0 ||
      within === ".." ||
      within.startsWith(`..${sep}`) ||
      isAbsolute(within) ||
      !lstatSync(canonicalLibrary).isDirectory()
    ) {
      throw new Error("Packaged AgenC Core Node library path is invalid");
    }
    nodeLibraryPath = canonicalLibrary;
  }

  return {
    source: "packaged",
    root: realpathSync(root),
    runtimeVersion: manifest.runtimeVersion,
    ...(manifest.sourceCommit === undefined ? {} : { sourceCommit: manifest.sourceCommit }),
    agencCommand,
    nodeCommand,
    ...(nodeLibraryPath === undefined ? {} : { nodeLibraryPath }),
    pathEntries: [dirname(nodeCommand)],
  };
}
