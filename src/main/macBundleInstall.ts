/**
 * Installing a macOS update without Squirrel.Mac, the way the terminal
 * installer (get.agenc.ag/desktop.sh) does it: the release disk image is
 * mounted read-only, its app is copied with ditto into a staging folder next
 * to the installed bundle, and the copy is checked before anything is swapped.
 * Every system tool runs through MacBundleTools, so the rules are unit tested
 * on any platform with a fake.
 */
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, mkdir, mkdtemp, readdir, readFile, rm, rmdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { UpdateVerificationError } from "./updateManifest.js";

/** The running copy, as the updater needs to know it. */
export interface MacBundleInstall {
  /** The installed bundle, for example /Applications/AgenC.app. */
  readonly bundle: string;
  /** The running executable inside it, for example Contents/MacOS/AgenC. */
  readonly executable: string;
  /** CFBundleIdentifier of the running copy; an update must carry the same. */
  readonly identifier: string;
}

export interface BundleInfo {
  readonly identifier: string;
  readonly version: string;
  readonly executable: string;
}

/** The system tools the install uses; tests pass a fake. */
export interface MacBundleTools {
  /** hdiutil attach, read-only, hidden from Finder, nothing opened. */
  attach(diskImage: string, mountPoint: string): Promise<void>;
  detach(mountPoint: string): Promise<void>;
  /** ditto: the whole bundle with its signature, links and attributes. */
  copyBundle(source: string, destination: string): Promise<void>;
  /** codesign --verify --deep --strict: every sealed file is intact. */
  verifySignature(bundle: string, requirement?: string): Promise<void>;
  /** codesign's display output for the app on the read-only disk image. */
  signatureDetails(bundle: string): Promise<string>;
  readInfo(bundle: string): Promise<BundleInfo>;
  /** Whether Gatekeeper would treat the bundle as downloaded from the internet. */
  hasQuarantine(bundle: string): Promise<boolean>;
}

/** Why this copy cannot replace itself, in words its user can act on. */
export const MAC_BUNDLE_UNAVAILABLE = {
  notBundle: "This copy of AgenC is not an app bundle, so new versions are installed from agenc.ag.",
  inspectionFailed: "AgenC could not read the app details, so new versions are installed from agenc.ag.",
  translocated: "macOS is running this copy of AgenC from a temporary location. Move AgenC to your Applications folder to update it in the app.",
  notWritable: "AgenC cannot replace itself in the folder it is installed in, so new versions are installed from agenc.ag.",
} as const;

/**
 * Removes a folder the updater owns, bundles included. Electron's fs in the
 * main process reads .asar archives as folders, so a recursive fs.rm stops at
 * a bundle's app.asar; /bin/rm sees the file it is. Only paths inside an
 * update staging folder are accepted.
 */
export async function removeTree(target: string): Promise<void> {
  if (!isAbsolute(target) || !target.split(sep).slice(0, -1).some(part => part.endsWith("-update.noindex"))) {
    throw new Error(`Refusing to remove ${target}: it is not inside an update staging folder`);
  }
  const result = await run("/bin/rm", ["-rf", "--", target], 5 * 60_000);
  if (result.code !== 0) throw new Error(`rm failed (${result.code}): ${result.stderr.trim().slice(0, 400)}`);
}

/** The bundle and executable of a running macOS app, or null outside a bundle. */
export function locateBundle(execPath: string): { readonly bundle: string; readonly executable: string } | null {
  const macos = dirname(execPath);
  const contents = dirname(macos);
  const bundle = dirname(contents);
  if (basename(macos) !== "MacOS" || basename(contents) !== "Contents" || !bundle.endsWith(".app") || bundle === ".app") return null;
  return { bundle, executable: relative(bundle, execPath) };
}

/**
 * Staging lives next to the installed bundle, on the same volume, so moving a
 * staged copy into place is a rename. The name hides it from Finder and the
 * .noindex suffix keeps Spotlight from listing a second AgenC.
 */
export function stagingRoot(bundle: string): string {
  return join(dirname(bundle), `.${basename(bundle, ".app")}-update.noindex`);
}

/** Remove only an empty staging root. Never recurse or follow a root symlink. */
export async function removeEmptyStagingRoot(root: string): Promise<void> {
  if (!isAbsolute(root) || !basename(resolve(root)).endsWith("-update.noindex")) {
    throw new Error(`Refusing to remove ${root}: it is not an update staging folder`);
  }
  // Normalize away trailing separators before lstat so a link stays a link.
  const target = resolve(root);
  try {
    if (!(await lstat(target)).isDirectory()) return;
    // rmdir also refuses a link substituted after lstat, and content added meanwhile.
    await rmdir(target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTEMPTY") throw error;
  }
}

async function writable(path: string): Promise<boolean> {
  try {
    await access(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether the running copy can replace itself: a real app bundle, not run by
 * macOS from a translocated or read-only place, whose folder and bundle this
 * user may change. Returns the install, or the reason it is not possible.
 */
export async function inspectMacBundle(execPath: string, tools: Pick<MacBundleTools, "readInfo">):
Promise<{ readonly install: MacBundleInstall } | { readonly reason: string; readonly detail: string }> {
  const located = locateBundle(execPath);
  if (located === null) return { reason: MAC_BUNDLE_UNAVAILABLE.notBundle, detail: `not inside an app bundle: ${execPath}` };
  const { bundle, executable } = located;
  if (bundle.includes(`${sep}AppTranslocation${sep}`)) {
    return { reason: MAC_BUNDLE_UNAVAILABLE.translocated, detail: `translocated: ${bundle}` };
  }
  try {
    const details = await lstat(bundle);
    if (!details.isDirectory()) return { reason: MAC_BUNDLE_UNAVAILABLE.notBundle, detail: `not a directory: ${bundle}` };
  } catch (error) {
    return { reason: MAC_BUNDLE_UNAVAILABLE.inspectionFailed, detail: `unreadable bundle: ${describe(error)}` };
  }
  // Moving the bundle aside needs the folder, and the bundle's own entry for "..".
  if (!(await writable(dirname(bundle))) || !(await writable(bundle))) {
    return { reason: MAC_BUNDLE_UNAVAILABLE.notWritable, detail: `not writable by this user: ${bundle}` };
  }
  let info: BundleInfo;
  try {
    info = await tools.readInfo(bundle);
  } catch (error) {
    return { reason: MAC_BUNDLE_UNAVAILABLE.inspectionFailed, detail: `unreadable Info.plist: ${describe(error)}` };
  }
  if (info.executable !== basename(executable)) {
    return { reason: MAC_BUNDLE_UNAVAILABLE.notBundle, detail: `the bundle executable ${info.executable} is not the running one` };
  }
  return { install: { bundle, executable, identifier: info.identifier } };
}

/** The one app a release disk image carries at its root, never a link. */
async function diskImageApp(mountPoint: string): Promise<string> {
  const apps: string[] = [];
  for (const entry of await readdir(mountPoint)) {
    if (!entry.endsWith(".app")) continue;
    const details = await lstat(join(mountPoint, entry));
    if (details.isSymbolicLink() || !details.isDirectory()) throw new UpdateVerificationError(`The disk image entry ${entry} is not an app`);
    apps.push(entry);
  }
  if (apps.length !== 1) throw new UpdateVerificationError(`The disk image carries ${apps.length} apps instead of one`);
  return join(mountPoint, apps[0]!);
}

function checkBundleInfo(info: BundleInfo, expected: BundleInfo): void {
  if (info.identifier !== expected.identifier) {
    throw new UpdateVerificationError(`The update is ${info.identifier}, not ${expected.identifier}`);
  }
  if (info.version !== expected.version) {
    throw new UpdateVerificationError(`The update is version ${info.version}, not the offered ${expected.version}`);
  }
  if (info.executable !== basename(expected.executable)) {
    throw new UpdateVerificationError(`The update starts ${info.executable}, not ${basename(expected.executable)}`);
  }
}

/** Check the offered app, its executable and its full seal against the image pin. */
export async function verifyStagedBundle(staged: string, expected: BundleInfo,
  tools: MacBundleTools, requirement: string): Promise<void> {
  checkBundleInfo(await tools.readInfo(staged), expected);
  const executable = await stat(join(staged, expected.executable)).catch(() => null);
  if (executable === null || !executable.isFile() || (executable.mode & 0o111) === 0) {
    throw new UpdateVerificationError(`The update has no executable at ${expected.executable}`);
  }
  await tools.verifySignature(staged, requirement);
  if (await tools.hasQuarantine(staged)) {
    throw new UpdateVerificationError("The update carries a quarantine attribute, so macOS would refuse to open it");
  }
}

// Each release DMG contains one architecture. Pin its exact CodeDirectory,
// including for a team-signed build that reuses a previous version number.
function imageRequirement(info: BundleInfo, signature: string): string {
  const hash = /^CDHash=([a-f0-9]{40})$/im.exec(signature)?.[1];
  if (!hash) throw new UpdateVerificationError("The disk image app has no valid CDHash");
  const team = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(signature)?.[1];
  if (!team && !/^Signature=adhoc$/m.test(signature)) {
    throw new UpdateVerificationError("The disk image app has no signing team or ad-hoc signature");
  }
  const requirement = [
    `cdhash H"${hash}"`,
    `identifier ${JSON.stringify(info.identifier)}`,
    `info[CFBundleIdentifier] = ${JSON.stringify(info.identifier)}`,
    `info[CFBundleShortVersionString] = ${JSON.stringify(info.version)}`,
    `info[CFBundleExecutable] = ${JSON.stringify(info.executable)}`,
  ];
  if (team) requirement.push(`anchor apple generic and certificate leaf[subject.OU] = "${team}"`);
  return requirement.join(" and ");
}

/**
 * Mounts a verified disk image read-only, copies its app to `destination`
 * with ditto and detaches it again, whatever happens. The copy is checked
 * with verifyStagedBundle; a copy that fails is removed.
 */
export async function stageFromDiskImage(diskImage: string, destination: string, expected: BundleInfo,
  tools: MacBundleTools, log?: { readonly info: (message: string) => void; readonly warn: (message: string) => void }): Promise<string> {
  const mountPoint = await mkdtemp(join(tmpdir(), "agenc-update-mount-"));
  let mounted = false;
  let requirement: string;
  try {
    await tools.attach(diskImage, mountPoint);
    mounted = true;
    log?.info(`mounted ${basename(diskImage)} read-only`);
    const source = await diskImageApp(mountPoint);
    await tools.verifySignature(source);
    const info = await tools.readInfo(source);
    checkBundleInfo(info, expected);
    requirement = imageRequirement(info, await tools.signatureDetails(source));
    await removeTree(destination);
    await mkdir(dirname(destination), { recursive: true });
    await tools.copyBundle(source, destination);
    log?.info(`copied ${basename(source)} to ${destination}`);
  } finally {
    if (mounted) {
      try {
        await tools.detach(mountPoint);
      } catch (error) {
        log?.warn(`could not detach ${mountPoint}: ${describe(error)}`);
      }
    }
    // Empty once detached; a mount that would not detach stays and is not touched.
    await rmdir(mountPoint).catch(() => undefined);
  }
  try {
    await verifyStagedBundle(destination, expected, tools, requirement);
    return requirement;
  } catch (error) {
    await removeTree(destination).catch(() => undefined);
    throw error;
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function run(command: string, args: readonly string[], timeout: number): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(command, [...args], { timeout, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error !== null && typeof (error as { code?: unknown }).code !== "number") {
        reject(new Error(`${basename(command)} did not run: ${error.message}`));
        return;
      }
      resolve({ code: error === null ? 0 : (error as { code: number }).code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

async function runOrThrow(command: string, args: readonly string[], timeout: number): Promise<string> {
  const result = await run(command, args, timeout);
  if (result.code !== 0) {
    throw new Error(`${basename(command)} ${args[0] ?? ""} failed (${result.code}): ${`${result.stderr}${result.stdout}`.trim().slice(0, 400)}`);
  }
  return result.stdout;
}

async function readBundleInfo(bundle: string): Promise<BundleInfo> {
  // The installed 0.1.9 app observed a successful plutil exit with empty
  // stdout. Read an explicit output file instead of interpreting captured
  // stdout as bundle metadata. plutil handles both XML and binary plists.
  const root = await mkdtemp(join(tmpdir(), "agenc-bundle-info-"));
  try {
    const output = join(root, "Info.json");
    await runOrThrow("/usr/bin/plutil", ["-convert", "json", "-o", output, join(bundle, "Contents", "Info.plist")], 10_000);
    const info: unknown = JSON.parse(await readFile(output, "utf8"));
    const value = (key: string): string => {
      const field = info !== null && typeof info === "object" && !Array.isArray(info)
        ? (info as Record<string, unknown>)[key] : undefined;
      if (typeof field !== "string" || field.trim().length === 0) throw new Error(`Info.plist has no valid ${key}`);
      return field.trim();
    };
    return { identifier: value("CFBundleIdentifier"), version: value("CFBundleShortVersionString"), executable: value("CFBundleExecutable") };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** The real tools: the same system commands the terminal installer runs. */
export const MAC_SYSTEM_TOOLS: MacBundleTools = {
  attach: async (diskImage, mountPoint) => {
    await runOrThrow("/usr/bin/hdiutil", ["attach", "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", mountPoint, diskImage], 5 * 60_000);
  },
  detach: async (mountPoint) => {
    const quiet = await run("/usr/bin/hdiutil", ["detach", mountPoint], 60_000);
    if (quiet.code !== 0) await runOrThrow("/usr/bin/hdiutil", ["detach", "-force", mountPoint], 60_000);
  },
  copyBundle: async (source, destination) => {
    await runOrThrow("/usr/bin/ditto", [source, destination], 15 * 60_000);
  },
  verifySignature: async (bundle, requirement) => {
    await runOrThrow("/usr/bin/codesign", ["--verify", "--deep", "--strict", "--all-architectures",
      ...(requirement === undefined ? [] : [`-R=${requirement}`]), bundle], 10 * 60_000);
  },
  signatureDetails: async (bundle) => {
    const result = await run("/usr/bin/codesign", ["--display", "--verbose=4", bundle], 10_000);
    if (result.code !== 0) throw new UpdateVerificationError("Could not read the disk image app signature");
    return result.stderr;
  },
  readInfo: readBundleInfo,
  hasQuarantine: async (bundle) => (await run("/usr/bin/xattr", ["-p", "com.apple.quarantine", bundle], 10_000)).code === 0,
};

/** Reads a small JSON record the updater or its helper left in the staging folder. */
export async function readRecord<T>(file: string): Promise<T | null> {
  try {
    // A FIFO or device would block the read, and a large file is not ours.
    const info = await lstat(file);
    if (!info.isFile() || info.size > 64 * 1024) return null;
    const text = await readFile(file, "utf8");
    if (text.length > 64 * 1024) return null;
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as T : null;
  } catch {
    return null;
  }
}
