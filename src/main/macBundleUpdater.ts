/**
 * In-app updates for macOS copies that Squirrel.Mac cannot update: builds
 * signed ad hoc, without a Developer ID. It checks the same Ed25519-signed
 * channel file as every other target, downloads the release disk image that
 * file lists for this architecture, refuses anything whose SHA-512 or size
 * differs, and stages the app from it the way the terminal installer does.
 * "Relaunch to update" then hands over to a detached helper that swaps the
 * bundles after the app quits and starts the new version with the same
 * command line and environment. Any failure leaves the running copy as it
 * was; the controller then offers the download page instead.
 */
import { lstat, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { DownloadPageUpdater } from "./downloadPageUpdater.js";
import {
  inspectMacBundle,
  removeEmptyStagingRoot,
  removeTree,
  stageFromDiskImage,
  stagingRoot,
  verifyStagedBundle,
  readRecord,
  type MacBundleInstall,
  type MacBundleTools,
} from "./macBundleInstall.js";
import { relaunchFiles, startRelaunchHelper, type RelaunchParameters, type RollbackRecord } from "./macRelaunch.js";
import { fetchSignedChannelFiles, verifyChannelManifestBytes, type ManifestFetcher, type UpdateChannel } from "./updateChannelFiles.js";
import { downloadVerifiedFile, type DownloadFetcher } from "./updateDownload.js";
import { compareVersions, UpdateVerificationError, type UpdateManifest, type UpdateManifestFile } from "./updateManifest.js";
import { relaunchArgs, type LaunchSnapshot } from "./launchSnapshot.js";
import type { UpdaterLog } from "./updateLog.js";
import type { UpdateVersionStore } from "./updateVersionStore.js";

/** The folder or bundle changed since launch, so the copy cannot be swapped any more. */
const NO_LONGER_REPLACEABLE = "AgenC can no longer replace itself where it is installed.";

/** Nothing larger is downloaded, whatever a manifest says. */
const MAX_DISK_IMAGE_BYTES = 4 * 1024 * 1024 * 1024;

/**
 * A failure the person should read as it is; the controller shows the text
 * and offers the download page. Other failures get the controller's wording.
 */
export class MacUpdateFallback extends Error {
  readonly userMessage: string;
  constructor(userMessage: string, detail: string) {
    super(detail);
    this.name = "MacUpdateFallback";
    this.userMessage = userMessage;
  }
}

interface VerifiedStage {
  readonly version: string;
  readonly path: string;
  readonly sha512: string;
  readonly size: number;
  readonly requirement: string;
}

/** The release disk image the signed manifest lists for this Mac, and only that. */
export function selectDiskImage(manifest: UpdateManifest, arch: "arm64" | "x64"): UpdateManifestFile {
  const images = manifest.files.filter(file => file.url.endsWith(".dmg"));
  const own = images.filter(file => file.url.endsWith(`-${arch}.dmg`));
  if (own.length !== 1) throw new UpdateVerificationError(`The signed manifest lists ${own.length} disk images for ${arch} instead of one`);
  const image = own[0]!;
  if (image.size === null || image.size > MAX_DISK_IMAGE_BYTES) {
    throw new UpdateVerificationError("The signed manifest gives no usable size for the disk image");
  }
  return image;
}

export interface MacBundleUpdaterOptions {
  readonly channel: UpdateChannel;
  readonly currentVersion: string;
  readonly install: MacBundleInstall;
  readonly arch: "arm64" | "x64";
  /** Fetches channel files (Chromium's network stack, cache busted). */
  readonly fetcher: ManifestFetcher;
  /** Streams the disk image. */
  readonly download: DownloadFetcher;
  readonly tools: MacBundleTools;
  readonly log?: Pick<UpdaterLog, "info" | "warn" | "error">;
  readonly versionStore?: UpdateVersionStore;
  /** The command line and environment the relaunch reproduces. */
  readonly launch: LaunchSnapshot;
  readonly pid: number;
  /** Resolve the packaged standalone Node only when installing. */
  readonly helperRuntime: () => string;
  readonly inspector: string;
  readonly profile: string;
  /** updates.log, which the helper appends to. */
  readonly logFile: string;
  /** Quits the app once the helper is waiting for it. */
  readonly quit: () => void;
  /** Set when the last update could not start and the previous version was restored. */
  readonly rollback?: RollbackRecord | null;
  /** Called once the helper runs, just before the app quits for the update (Market bridges leave then). */
  readonly leaving?: () => void;
  readonly startHelper?: typeof startRelaunchHelper;
}

export class MacBundleUpdater extends DownloadPageUpdater {
  #readyToQuit = false;
  get waitingToQuit(): boolean { return !this.#readyToQuit; }

  #offer: UpdateManifest | null = null;
  #staged: VerifiedStage | null = null;

  constructor(private readonly mac: MacBundleUpdaterOptions) {
    super({ channel: mac.channel, currentVersion: mac.currentVersion, fetcher: mac.fetcher,
      ...(mac.log === undefined ? {} : { log: mac.log }), ...(mac.versionStore === undefined ? {} : { versionStore: mac.versionStore }) });
  }

  get #root(): string { return stagingRoot(this.mac.install.bundle); }

  protected override describeOffer(version: string): string {
    return `version ${version} is available to install in the app`;
  }

  override async checkForUpdates(): Promise<UpdateManifest> {
    const manifest = await super.checkForUpdates();
    this.#offer = compareVersions(manifest.version, this.mac.currentVersion) > 0 ? manifest : null;
    return manifest;
  }

  /**
   * Reads the signed channel again, downloads the disk image it lists for this
   * architecture, verifies it and stages its app. Emits update-downloaded only
   * for a staged copy that passed every check.
   */
  override async downloadUpdate(): Promise<void> {
    const cached = this.#staged;
    this.#staged = null;
    const offer = this.#offer;
    if (offer === null) throw new Error("No update has been offered");
    const { rollback } = this.mac;
    if (rollback !== null && rollback !== undefined && rollback.failedVersion === offer.version) {
      throw new MacUpdateFallback(
        `AgenC ${offer.version} did not start after the last update, so AgenC ${rollback.restoredVersion} was put back.`,
        `rolled back before: ${rollback.reason}`);
    }
    // Only what the signed channel lists now is downloaded.
    const { manifest, signature } = await fetchSignedChannelFiles(this.mac.channel, this.mac.fetcher);
    const current = verifyChannelManifestBytes(this.mac.channel, manifest, signature);
    if (current.version !== offer.version) throw new UpdateVerificationError("The update feed changed before the download");
    const image = selectDiskImage(current, this.mac.arch);
    const inspected = await inspectMacBundle(join(this.mac.install.bundle, this.mac.install.executable), this.mac.tools);
    if ("reason" in inspected) throw new MacUpdateFallback(NO_LONGER_REPLACEABLE, inspected.detail);
    const root = this.#root;
    const stagedPath = join(root, "staged", offer.version, basename(this.mac.install.bundle));
    const expected = { identifier: this.mac.install.identifier, version: offer.version, executable: this.mac.install.executable };
    await mkdir(root, { recursive: true, mode: 0o700 });
    if (await pendingSwap(root)) throw new Error("The previous update still needs its backup.");
    // Only this process can remember a pin obtained from an authenticated DMG.
    // staged.json from this or an older process is only a cleanup hint.
    if (cached?.version === offer.version && cached.path === stagedPath &&
        cached.sha512 === image.sha512 && cached.size === image.size) {
      try {
        await verifyStagedBundle(stagedPath, expected, this.mac.tools, cached.requirement);
        this.mac.log?.info(`reusing the staged ${offer.version}, already verified from ${image.url}`);
        return this.#ready(cached);
      } catch (error) {
        this.mac.log?.warn(`the staged ${offer.version} no longer verifies (${describe(error)}); downloading it again`);
      }
    }
    await Promise.all([removeTree(join(root, "staged")), removeTree(join(root, "download")), rm(join(root, "staged.json"), { force: true })]);
    // Keep the verified image outside writable staging until hdiutil has
    // mounted it read-only and we have captured the app's code requirement.
    const downloads = await mkdtemp(join(tmpdir(), "agenc-update-download-"));
    const diskImage = join(downloads, image.url);
    let requirement: string;
    this.mac.log?.info(`downloading ${image.url} (${image.size} bytes) for ${offer.version}`);
    try {
      await downloadVerifiedFile({
        url: new URL(image.url, this.mac.channel.url).href, destination: diskImage, size: image.size!, sha512: image.sha512,
        requireHttps: this.mac.channel.kind === "release",
      }, this.mac.download, progress => this.emit("download-progress", progress));
      this.mac.log?.info(`downloaded ${image.url}; its SHA-512 and size match the signed manifest`);
      requirement = await stageFromDiskImage(diskImage, stagedPath, expected, this.mac.tools, this.mac.log);
    } finally {
      await rm(downloads, { recursive: true, force: true });
    }
    await writeFile(join(root, "staged.json"), JSON.stringify({ version: offer.version }), { mode: 0o600, flag: "wx" });
    this.mac.log?.info(`staged ${offer.version} at ${stagedPath}: bundle ${expected.identifier}, version and signature checked`);
    this.#ready({ version: offer.version, path: stagedPath, sha512: image.sha512, size: image.size!, requirement });
  }

  #ready(staged: VerifiedStage): void {
    this.#staged = staged;
    this.emit("update-downloaded", { version: staged.version });
  }

  /**
   * Starts the helper that swaps the staged copy in once this process has
   * quit, then quits. The runtime is already stopped when this runs; a
   * failure throws before anything quits, and the controller restores it.
   */
  override async quitAndInstall(): Promise<void> {
    const staged = this.#staged;
    if (staged === null) throw new Error("No update is staged");
    const { install } = this.mac;
    const inspected = await inspectMacBundle(join(install.bundle, install.executable), this.mac.tools);
    if ("reason" in inspected) throw new MacUpdateFallback(NO_LONGER_REPLACEABLE, inspected.detail);
    await verifyStagedBundle(staged.path, { identifier: install.identifier, version: staged.version, executable: install.executable },
      this.mac.tools, staged.requirement);
    const root = this.#root;
    const files = relaunchFiles(root);
    if (await pendingSwap(root)) throw new Error("The previous update still needs its backup.");
    await Promise.all([files.startedFile, files.rollbackFile, files.heldFile].map(target => rm(target, { force: true })));
    const parameters: RelaunchParameters = {
      pid: this.mac.pid, bundle: install.bundle, staged: staged.path, requirement: staged.requirement,
      previous: join(files.previous, basename(install.bundle)), failed: join(files.failed, basename(install.bundle)),
      executable: install.executable, argv: relaunchArgs(this.mac.launch.argv.slice(1)), env: this.mac.launch.env, cwd: this.mac.launch.cwd,
      fromVersion: this.mac.currentVersion, toVersion: staged.version,
      swapFile: files.swapFile, startedFile: files.startedFile, rollbackFile: files.rollbackFile,
      cleanup: [join(root, "staged.json"), files.script],
      profile: this.mac.profile, inspector: this.mac.inspector,
      log: this.mac.logFile, waitExitMs: 120_000, confirmMs: 120_000, graceMs: 15_000, busyWaitMs: 30_000,
    };
    const helper = await (this.mac.startHelper ?? startRelaunchHelper)({ runtime: this.mac.helperRuntime(), parameters });
    this.mac.log?.info(`relaunching into ${staged.version}: helper ${helper} waits for pid ${this.mac.pid} to quit, ` +
      `then starts ${join(install.bundle, install.executable)} with the same ${parameters.argv.length} argument(s) and ` +
      `${Object.keys(parameters.env).length} environment variable(s)`);
    this.#readyToQuit = true;
    try { this.mac.leaving?.(); } catch (error) { this.mac.log?.warn(`could not tell Market bridges to leave: ${describe(error)}`); }
    this.mac.quit();
  }
}

async function pendingSwap(root: string): Promise<boolean> {
  const files = relaunchFiles(root);
  for (const file of [files.swapFile, files.previous, files.failed]) {
    try {
      const stat = await lstat(file);
      if (file === files.swapFile || !stat.isDirectory() || (await readdir(file)).length) return true;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  return false;
}

/** Removes what an interrupted download left, and staged copies that are no longer newer. */
export async function tidyStaging(root: string, currentVersion: string): Promise<void> {
  if (!(await lstat(resolve(root)).catch(() => null))?.isDirectory()) return;
  if (await pendingSwap(root)) return;
  await removeTree(join(root, "download")).catch(() => undefined);
  const record = await readRecord<{ version?: unknown }>(join(root, "staged.json"));
  const version = typeof record?.version === "string" ? record.version : null;
  let keep = false;
  try { keep = version !== null && compareVersions(version, currentVersion) > 0; } catch { keep = false; }
  if (keep) return;
  await Promise.all([rm(join(root, "staged.json"), { force: true }).catch(() => undefined),
    removeTree(join(root, "staged")).catch(() => undefined)]);
  await removeEmptyStagingRoot(root).catch(() => undefined);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
