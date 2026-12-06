import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { closeSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const WHISPER_ENGINE_DIRECTORY = "agenc-whisper";
export const WHISPER_ENGINE_MANIFEST = "engine-manifest.json";
export const WHISPER_ENGINE_EXECUTABLE = "bin/whisper-cli";
/** Windows executables carry the .exe suffix; every other target keeps the bare name. */
export const packagedWhisperExecutable = (platform: string): string =>
  platform === "win32" ? `${WHISPER_ENGINE_EXECUTABLE}.exe` : WHISPER_ENGINE_EXECUTABLE;
// A configured, non-absolute value makes Core reject this candidate without
// trying Homebrew/PATH. Never pass a corrupt bundle path to the child process.
export const DISABLED_PACKAGED_WHISPER_ENGINE = "disabled:invalid-packaged-whisper";
export const PACKAGED_WHISPER_ENGINE_REPAIR = "The included Whisper engine is missing or could not be verified. Reinstall AgenC Desktop to repair it.";

const SOURCE = {
  repository: "ggml-org/whisper.cpp",
  commit: "306c88f4d1286aec1bf96e544632897886af5501",
  archiveSha256: "f3585ebf64df3e41b26c45d93bdb38b423ca1de0bf40cc4b6d320254867a75df",
} as const;
const NOTICES = ["licenses/whisper.cpp-LICENSE", "licenses/THIRD-PARTY-NOTICES.txt"] as const;
const MAX_ENGINE_BYTES = 64 * 1024 * 1024;
const TARGETS = ["darwin-arm64", "darwin-x64", "linux-x64", "win32-x64"] as const;

interface EngineFile { path: string; type: "file"; bytes: number; sha256: string; mode: number }
interface EngineManifest {
  schemaVersion: 1;
  engine: "whisper.cpp";
  version: "1.9.2";
  source: typeof SOURCE;
  platform: "darwin" | "linux" | "win32";
  arch: "arm64" | "x64";
  executable: string;
  digestPhase: "pre-sign";
  files: EngineFile[];
}
export interface PackagedWhisperEngine {
  readonly executable: string;
  readonly version: string;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function canonicalPath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !isAbsolute(value)
    && !value.includes("\\") && !value.includes("\0")
    && !value.split("/").some(part => part === "" || part === "." || part === "..");
}

function parseManifest(value: unknown, platform: string): EngineManifest {
  const executable = packagedWhisperExecutable(platform);
  const files: readonly string[] = [executable, ...NOTICES];
  const source = object(value) && object(value.source) ? value.source : {};
  if (!object(value) || value.schemaVersion !== 1 || value.engine !== "whisper.cpp"
    || value.version !== "1.9.2" || value.executable !== executable
    || value.digestPhase !== "pre-sign" || !object(value.source)
    || Object.entries(SOURCE).some(([key, expected]) => source[key] !== expected)
    || !(TARGETS as readonly string[]).includes(String(value.platform) + "-" + String(value.arch))
    || !Array.isArray(value.files) || value.files.length !== files.length
    || value.files.some(entry => !object(entry) || !canonicalPath(entry.path) || !files.includes(entry.path) || entry.type !== "file"
      || !Number.isSafeInteger(entry.bytes) || Number(entry.bytes) <= 0
      || Number(entry.bytes) > (entry.path === executable ? MAX_ENGINE_BYTES : 100_000)
      || typeof entry.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(entry.sha256)
      || entry.mode !== (entry.path === executable ? 0o755 : 0o644))) {
    throw new Error("Packaged Whisper manifest does not satisfy schema version 1");
  }
  const manifest = value as unknown as EngineManifest;
  const paths = new Set(manifest.files.map(entry => entry.path));
  if (paths.size !== manifest.files.length || files.some(path => !paths.has(path))) {
    throw new Error("Packaged Whisper manifest has duplicate or missing required files");
  }
  return manifest;
}

// POSIX mode bits and link counts guard the bundle on macOS and Linux. NTFS
// reports neither meaningfully, so on Windows the digests and the containment
// checks below carry the verification alone.
function safeDirectory(path: string, posix: boolean): void {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (posix && (stat.mode & 0o7022) !== 0)) {
    throw new Error("Packaged Whisper resources directory is unsafe");
  }
}

function samePath(left: string, right: string, posix: boolean): boolean {
  return posix ? left === right : left.toLowerCase() === right.toLowerCase();
}

function containedFile(root: string, path: string, posix: boolean): string {
  const destination = resolve(root, path);
  const within = relative(root, destination);
  if (within === "" || within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within)) {
    throw new Error("Packaged Whisper file escapes the resources root");
  }
  const parts = path.split("/");
  let cursor = root;
  for (const part of parts.slice(0, -1)) { cursor = join(cursor, part); safeDirectory(cursor, posix); }
  const stat = lstatSync(destination);
  if (!stat.isFile() || stat.isSymbolicLink() || (posix && (stat.nlink !== 1 || (stat.mode & 0o7022) !== 0))) {
    throw new Error("Packaged Whisper resource is not a safe regular file");
  }
  if (!samePath(realpathSync(destination), destination, posix)) throw new Error("Packaged Whisper resource traverses a symbolic link");
  return destination;
}

function digest(path: string): string {
  const fd = openSync(path, "r");
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  let bytes = 0;
  try {
    for (;;) {
      const count = readSync(fd, buffer, 0, buffer.length, null);
      if (count === 0) break;
      bytes += count;
      if (bytes > MAX_ENGINE_BYTES) throw new Error("Packaged Whisper file exceeds its size limit");
      hash.update(buffer.subarray(0, count));
    }
  } finally { closeSync(fd); }
  return hash.digest("hex");
}

function verifyNativeTarget(path: string, platform: string, arch: string): void {
  const header = Buffer.alloc(4096);
  const fd = openSync(path, "r");
  let count: number;
  try { count = readSync(fd, header, 0, header.length, 0); }
  finally { closeSync(fd); }
  let valid = count >= 64;
  if (!valid) {
    // fall through to the failure below
  } else if (platform === "darwin") {
    valid = header.readUInt32LE(0) === 0xfeedfacf && header.readUInt32LE(4) === (arch === "arm64" ? 0x0100000c : 0x01000007)
      && header.readUInt32LE(12) === 2; // thin 64-bit Mach-O executable, not a script or dylib
  } else if (platform === "win32") {
    // PE32+ image for AMD64, flagged executable and not a DLL.
    const pe = header.readUInt16LE(0) === 0x5a4d ? header.readUInt32LE(0x3c) : -1;
    valid = pe >= 0x40 && pe + 26 <= count && header.readUInt32LE(pe) === 0x4550
      && header.readUInt16LE(pe + 4) === 0x8664 && arch === "x64"
      && (header.readUInt16LE(pe + 22) & 0x2) !== 0 && (header.readUInt16LE(pe + 22) & 0x2000) === 0
      && header.readUInt16LE(pe + 24) === 0x20b;
  } else {
    valid = header.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) && header[4] === 2 && header[5] === 1
      && [2, 3].includes(header.readUInt16LE(16)) && header.readUInt16LE(18) === (arch === "arm64" ? 183 : 62);
  }
  if (!valid) throw new Error("Packaged Whisper executable does not match its native target");
}

function verifyMacSignatures(resourcesPath: string, executable: string): void {
  const contents = dirname(resourcesPath);
  const appRoot = dirname(contents);
  if (!appRoot.endsWith(".app") || !contents.endsWith(`${sep}Contents`)) {
    throw new Error("Packaged Whisper engine is not inside a macOS app bundle");
  }
  for (const args of [["--verify", "--deep", "--strict", appRoot], ["--verify", "--strict", executable]]) {
    const result = spawnSync("/usr/bin/codesign", args, { encoding: "utf8", shell: false, timeout: 30_000, maxBuffer: 64 * 1024 });
    if (result.status !== 0 || result.error) throw new Error("Packaged Whisper code signature is invalid");
  }
}

/** Only the trusted app resources root supplies executable paths, never renderer input or inherited env. */
export function resolvePackagedWhisperEngine(options: {
  readonly resourcesPath?: string;
  readonly platform?: NodeJS.Platform | string;
  readonly arch?: string;
  /** Explicit unsigned fixture/staging verification only. Production calls omit this. */
  readonly verifyBundleSignature?: boolean;
} = {}): PackagedWhisperEngine {
  const resourcesPath = options.resourcesPath ?? process.resourcesPath;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const posix = platform !== "win32";
  safeDirectory(resourcesPath, posix);
  const canonicalResources = realpathSync(resourcesPath);
  const root = join(canonicalResources, WHISPER_ENGINE_DIRECTORY);
  safeDirectory(root, posix);
  const manifestPath = containedFile(root, WHISPER_ENGINE_MANIFEST, posix);
  const manifestStat = lstatSync(manifestPath);
  if ((posix && (manifestStat.mode & 0o7777) !== 0o644) || manifestStat.size > 16_384) throw new Error("Packaged Whisper manifest is unsafe or too large");
  const manifest = parseManifest(JSON.parse(readFileSync(manifestPath, "utf8")), platform);
  if (manifest.platform !== platform || manifest.arch !== arch) throw new Error(`Packaged Whisper targets ${manifest.platform}-${manifest.arch}, not ${platform}-${arch}`);
  const signedMac = platform === "darwin" && options.verifyBundleSignature !== false;
  const executable = containedFile(root, packagedWhisperExecutable(platform), posix);
  verifyNativeTarget(executable, platform, arch);
  for (const entry of manifest.files) {
    const path = containedFile(root, entry.path, posix);
    const stat = lstatSync(path);
    if ((posix && (stat.mode & 0o7777) !== entry.mode) || stat.size <= 0 || stat.size > MAX_ENGINE_BYTES) throw new Error("Packaged Whisper file permissions or size are invalid");
    // Signing rewrites native bytes after staging. The containing app seals
    // those bytes and this manifest; notices still use their pinned digests.
    if (!(signedMac && entry.path === packagedWhisperExecutable(platform))
      && (stat.size !== entry.bytes || digest(path) !== entry.sha256)) throw new Error("Packaged Whisper file integrity check failed");
  }
  if (signedMac) verifyMacSignatures(canonicalResources, executable);
  return { executable, version: manifest.version };
}
