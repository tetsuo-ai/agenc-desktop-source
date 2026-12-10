import { app, BrowserWindow, ipcMain, net, shell, type IpcMainInvokeEvent } from "electron";
import { constants } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, join, resolve } from "node:path";
import electronUpdater from "electron-updater";
import type { TrustedConnectionsSender } from "./trustedSender.js";
import { AppUpdateController, type UpdateDriver } from "./appUpdateController.js";
import { createUpdaterLog, type UpdaterLog } from "./updateLog.js";
import { readUpdatePreferences, writeUpdatePreferences } from "./updatePreferences.js";
import {
  channelFileName,
  compareVersions,
  decodeBase64Exact,
  isUpdateTarget,
  isValidChannelName,
  isValidVersion,
  manifestRejectsUpdateInfo,
  parseUpdateManifest,
  UPDATE_CHANNEL_KINDS,
  UPDATE_SIGNATURE_SUFFIX,
  UPDATE_TARGETS,
  UpdateVerificationError,
  verifyManifestSignature,
  type OfferedUpdateInfo,
  type UpdateChannelKind,
  type UpdateManifest,
  type UpdateTarget,
} from "./updateManifest.js";
import type { AppUpdateState } from "../shared/appUpdates.js";
import { createDebPackageUpdater, debManifestProof, DEB_UPDATE_HELPER, PKEXEC, type ManifestProof } from "./debPackageUpdater.js";
import { DownloadPageUpdater } from "./downloadPageUpdater.js";
import { UpdateVersionStore } from "./updateVersionStore.js";
import { inspectMacBundle, MAC_SYSTEM_TOOLS, stagingRoot, type MacBundleInstall } from "./macBundleInstall.js";
import { MacBundleUpdater, tidyStaging } from "./macBundleUpdater.js";
import { resolvePrivateCoreRuntime } from "./privateCoreRuntime.js";
import { heldMessage, settleRelaunch } from "./macRelaunch.js";
import { announceLeaving, clearLeaving } from "./outsideAgents/connect/leaving.js";
import { LAUNCH_SNAPSHOT, type LaunchSnapshot } from "./launchSnapshot.js";
import type { DownloadResponse } from "./updateDownload.js";
import {
  CHANNEL_FILE_NOT_FOUND,
  fetchSignedChannelFiles,
  verifyChannelManifestBytes,
  type FetchedBytes,
  type ManifestFetcher,
  type UpdateChannel,
} from "./updateChannelFiles.js";

export {
  CHANNEL_FILE_NOT_FOUND,
  fetchSignedChannelFiles,
  verifyChannelManifestBytes,
  type FetchedBytes,
  type ManifestFetcher,
  type UpdateChannel,
};

const execFileAsync = promisify(execFile);


/** Test channels may live on this machine or the lab network over plain HTTP. */
export function isLocalTestHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host === "::1") return true;
  const parts = host.split(".");
  if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return false;
  const [a, b] = parts.map(Number);
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

function feedUrl(candidate: unknown, kind: UpdateChannelKind): string {
  if (typeof candidate !== "string" || candidate.trim() !== candidate || /[\s\\?#]/u.test(candidate)) {
    throw Error("Invalid update feed");
  }
  const url = new URL(candidate);
  if (!url.hostname || url.username || url.password || url.search || url.hash) throw Error("Invalid update feed");
  const secure = url.protocol === "https:";
  const localTest = url.protocol === "http:" && kind === "test" && isLocalTestHost(url.hostname);
  if (!secure && !localTest) throw Error("Invalid update feed");
  return url.href.endsWith("/") ? url.href : `${url.href}/`;
}

/** HTTPS (or plain HTTP to a lab address on a test channel), no credentials or fragment; a query is kept. */
function downloadPageUrl(candidate: unknown, kind: UpdateChannelKind): string {
  if (typeof candidate !== "string" || candidate.trim() !== candidate || /[\s\\]/u.test(candidate)) {
    throw Error("Invalid update download page");
  }
  const url = new URL(candidate);
  if (!url.hostname || url.username || url.password || url.hash) throw Error("Invalid update download page");
  const secure = url.protocol === "https:";
  const localTest = url.protocol === "http:" && kind === "test" && isLocalTestHost(url.hostname);
  if (!secure && !localTest) throw Error("Invalid update download page");
  return url.href;
}

/**
 * The bundled, signed release configuration. Renderer processes and the
 * environment never supply update URLs; another target's feed is never a
 * fallback. Throws on anything unexpected so a tampered or malformed file
 * disables updates instead of relaxing them.
 */
export function configuredUpdateChannel(value: unknown, target: string): UpdateChannel | null {
  if (!isUpdateTarget(target)) return null;
  const source = value as {
    schemaVersion?: unknown; kind?: unknown; signingPublicKey?: unknown; feeds?: Record<string, unknown>;
  } | null;
  if (source === null || typeof source !== "object" || Array.isArray(source) || source.schemaVersion !== 2 ||
    typeof source.kind !== "string" || !(UPDATE_CHANNEL_KINDS as readonly string[]).includes(source.kind) ||
    !source.feeds || typeof source.feeds !== "object" || Array.isArray(source.feeds) ||
    Object.keys(source).some(key => !["schemaVersion", "kind", "signingPublicKey", "feeds"].includes(key)) ||
    Object.keys(source.feeds).some(key => !isUpdateTarget(key)) ||
    UPDATE_TARGETS.some(key => !(key in source.feeds!))) throw Error("Invalid update configuration");
  const kind = source.kind as UpdateChannelKind;
  let selected: UpdateChannel | null = null;
  const channelFiles = new Set<string>();
  let publicKey: Uint8Array | null = null;
  if (source.signingPublicKey !== null && source.signingPublicKey !== undefined) {
    if (typeof source.signingPublicKey !== "string") throw Error("Invalid update signing key");
    try { publicKey = decodeBase64Exact(source.signingPublicKey, 32); } catch { throw Error("Invalid update signing key"); }
  }
  for (const key of UPDATE_TARGETS) {
    const feed = source.feeds[key];
    if (feed === null) continue;
    if (feed === undefined || typeof feed !== "object" || Array.isArray(feed) ||
      Object.keys(feed).some(field => !["url", "channel", "downloadPage", "fallbackPage"].includes(field))) throw Error("Invalid update feed");
    const { url: rawUrl, channel: rawChannel, downloadPage: rawPage, fallbackPage: rawFallback } =
      feed as { url?: unknown; channel?: unknown; downloadPage?: unknown; fallbackPage?: unknown };
    const url = feedUrl(rawUrl, kind);
    const downloadPage = rawPage === undefined ? null : downloadPageUrl(rawPage, kind);
    const fallbackPage = rawFallback === undefined ? null : downloadPageUrl(rawFallback, kind);
    const channel = rawChannel === undefined ? "latest" : rawChannel;
    if (typeof channel !== "string" || !isValidChannelName(channel)) throw Error("Invalid update channel");
    const file = `${url}${channelFileName(key, channel)}`;
    if (channelFiles.has(file)) throw Error("Update channels must not share a manifest");
    channelFiles.add(file);
    if (publicKey === null) throw Error("Update channels require the release signing key");
    if (key === target) selected = { target: key, url, channel, kind, publicKey, downloadPage, fallbackPage };
  }
  return selected;
}


/**
 * Every fetch goes to the server: a cache-busting query defeats Chromium's
 * heuristic HTTP cache (a feed served without Cache-Control would otherwise
 * hand back a signature fetched minutes earlier), and the headers ask any
 * intermediary to revalidate. The configured feed itself never carries a query.
 */
export function cacheBustedUrl(url: string, now: number = Date.now()): string {
  const target = new URL(url);
  target.searchParams.set("nocache", now.toString(36));
  return target.href;
}

/** Streams an update file through Chromium's network stack, following redirects. */
export async function streamWithChromium(url: string): Promise<DownloadResponse> {
  return net.fetch(url, { redirect: "follow", headers: { "Cache-Control": "no-cache", Pragma: "no-cache" } });
}

export async function fetchWithChromium(url: string, maxBytes: number): Promise<FetchedBytes> {
  const response = await net.fetch(cacheBustedUrl(url), {
    redirect: "follow",
    headers: { "Cache-Control": "no-cache, no-store", Pragma: "no-cache" },
  });
  const bytes = new Uint8Array(maxBytes);
  let length = 0;
  const reader = response.body?.getReader();
  if (reader) {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.byteLength > maxBytes - length) {
          await reader.cancel();
          throw new UpdateVerificationError("The update manifest is too large");
        }
        bytes.set(value, length);
        length += value.byteLength;
      }
    } finally { reader.releaseLock(); }
  }
  return { status: response.status, finalUrl: response.url || url, bytes: bytes.subarray(0, length) };
}

/**
 * Fetches the channel manifest and its detached signature straight from the
 * configured feed, verifies the Ed25519 signature with the bundled key, and
 * returns the strictly parsed manifest. Every failure is a verification error:
 * electron-updater has just fetched the same file, so a failure here is not a
 * reason to trust its copy.
 */
export async function verifySignedChannelManifest(
  channel: UpdateChannel,
  fetcher: ManifestFetcher = fetchWithChromium,
): Promise<UpdateManifest & { debProof?: ManifestProof }> {
  let fetched: { readonly manifest: FetchedBytes; readonly signature: FetchedBytes };
  try {
    fetched = await fetchSignedChannelFiles(channel, fetcher);
  } catch (error) {
    if (error instanceof UpdateVerificationError) throw error;
    throw new UpdateVerificationError(`The signed update manifest could not be fetched (${error instanceof Error ? error.message : String(error)})`);
  }
  const manifest = verifyChannelManifestBytes(channel, fetched.manifest, fetched.signature);
  if (channel.target !== "linux-x64-deb") return manifest;
  return { ...manifest, debProof: {
    manifestBase64: Buffer.from(fetched.manifest.bytes).toString("base64"),
    signatureBase64: Buffer.from(fetched.signature.bytes).toString("utf8").trim(),
  } };
}

/** Verify before electron-updater can return early for an equal version. */
export async function checkSignedNativeFeed<Result extends { updateInfo: { version: string } } | null>(
  channel: UpdateChannel,
  currentVersion: string,
  fetcher: ManifestFetcher,
  versionStore: UpdateVersionStore | undefined,
  nativeCheck: () => Promise<Result>,
): Promise<Result> {
  // Keep missing-channel and network errors distinct from a bad signature.
  const files = await fetchSignedChannelFiles(channel, fetcher);
  const manifest = verifyChannelManifestBytes(channel, files.manifest, files.signature);
  await versionStore?.accept(manifest.version, currentVersion);
  const result = await nativeCheck();
  if (result !== null && result.updateInfo.version !== manifest.version) {
    // A release published between the two reads is not an attack: read the
    // signed channel once more and accept the native result only if the
    // signed manifest now names the same version.
    const again = await fetchSignedChannelFiles(channel, fetcher);
    const current = verifyChannelManifestBytes(channel, again.manifest, again.signature);
    if (current.version !== result.updateInfo.version) {
      throw new UpdateVerificationError("The update feed changed during the check");
    }
    await versionStore?.accept(current.version, currentVersion);
  }
  return result;
}

/**
 * electron-updater asks this before it offers what it fetched. The signed
 * manifest decides: a newer release it describes exactly is returned and may
 * be offered; a correctly signed release that is not newer than the running
 * app is no update at all (null), which electron-updater then reports as
 * "up to date" instead of an alarming verification failure (a feed rolled back
 * to an earlier release looks like this). Anything unsigned, forged or
 * mismatched throws a verification error whatever its version.
 */
export async function verifyOfferedUpdate(
  channel: UpdateChannel,
  info: OfferedUpdateInfo,
  currentVersion: string,
  fetcher: ManifestFetcher = fetchWithChromium,
  versionStore?: UpdateVersionStore,
): Promise<UpdateManifest | null> {
  const manifest = await verifySignedChannelManifest(channel, fetcher);
  if (versionStore && !(await versionStore.accept(manifest.version, currentVersion))) return null;
  if (info.version === manifest.version && isValidVersion(currentVersion) &&
    compareVersions(manifest.version, currentVersion) <= 0) return null;
  const rejection = manifestRejectsUpdateInfo(manifest, info, currentVersion);
  if (rejection !== null) throw new UpdateVerificationError(`The update was refused because ${rejection}`);
  if (manifest.debProof) Object.assign(info, { [debManifestProof]: manifest.debProof });
  return manifest;
}

async function requireSignedBundle(kind: UpdateChannelKind): Promise<void> {
  const bundle = resolve(dirname(app.getPath("exe")), "..", "..");
  await execFileAsync("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle], { timeout: 5000 });
  const signature = await execFileAsync("/usr/bin/codesign", ["-dv", "--verbose=4", bundle], { timeout: 5000 });
  // Squirrel.Mac only replaces an app whose running copy is signed; releases
  // additionally have to carry the Developer ID identity that ships to users.
  const authority = kind === "release"
    ? /^Authority=Developer ID Application:/m
    : /^Authority=(?:Developer ID Application|Apple Development|Apple Distribution):/m;
  if (!authority.test(signature.stderr) || !/^TeamIdentifier=[A-Z0-9]{10}$/m.test(signature.stderr)) {
    throw Error("Release signature required");
  }
}

export interface CreateAppUpdaterOptions {
  installationBlocked: () => string | null;
  prepareInstall: (context: import("./appUpdateController.js").InstallPreparation) => Promise<void>;
  recoverInstall: () => Promise<void>;
  /** Observes every published state (notifications); tests pass a spy. */
  observe?: (state: AppUpdateState) => void;
  fetchManifest?: ManifestFetcher;
  /** Where updater diagnostics go; defaults to updates.log in the user data directory. */
  log?: UpdaterLog;
  /** Where the automatic check choice is kept; defaults to update-preferences.json in the user data directory. */
  preferencesFile?: string;
  versionFile?: string;
  /** What a relaunch into an update (macOS, the Linux .deb) starts again; defaults to how this process started. */
  launch?: LaunchSnapshot;
  /** Tests replace the checks of how this Linux copy was installed. */
  linuxInstall?: {
    readonly packageType: () => Promise<string | null>;
    readonly verifyDebInstall: () => Promise<void>;
    readonly debInstallerMissing: () => Promise<string | null>;
  };
}

/** The package the .deb installs as (package.json name, electron-builder's linuxPackageName). */
export const DEB_PACKAGE = "agenc-desktop";

/** electron-builder writes resources/package-type ("deb") into the .deb; other builds have none. */
async function readPackageType(): Promise<string | null> {
  try {
    return (await readFile(join(process.resourcesPath, "package-type"), "utf8")).trim();
  } catch {
    return null;
  }
}

/** dpkg must list the running executable as a file of the installed agenc-desktop package. */
async function verifyDebInstall(): Promise<void> {
  const { stdout } = await execFileAsync("/usr/bin/dpkg-query", ["-S", process.execPath], { timeout: 5000 });
  const owner = stdout.split("\n")[0]?.split(":")[0]?.trim();
  if (owner !== DEB_PACKAGE) throw Error(`dpkg lists ${process.execPath} under ${owner || "no package"}`);
}

/** What the .deb's in-place install needs and this computer lacks, or null when both are there. */
export async function debInstallerMissing(files: readonly string[] = [PKEXEC, DEB_UPDATE_HELPER]): Promise<string | null> {
  for (const file of files) {
    try { await access(file, constants.X_OK); } catch { return `${file} is missing`; }
  }
  return null;
}

/** Why a .deb installs from the download page, when it does: no administrator prompt it can use. */
export const DEB_DOWNLOAD_PAGE_NOTE =
  "This computer cannot show the administrator password prompt that installing AgenC needs, so new versions are installed from agenc.ag.";

/**
 * Why an installed copy cannot update itself, in words its user can act on.
 * Shown in Settings > General under the Updates heading.
 */
export const UPDATE_UNAVAILABLE = {
  development: "Automatic updates are available in the installed release build.",
  unsupportedTarget: "This installation does not support in-app updates.",
  noChannel: "No Desktop update channel has been published for this build yet.",
  // The AppImage updates its own file (APPIMAGE names it) and the .deb updates
  // through the package manager that lists it. A copy unpacked from either one
  // is neither, so there is nothing the app can replace in place. A launcher
  // that keeps the AppImage file and exports APPIMAGE still updates in the app.
  linuxPackage: "This copy of AgenC was not installed from the .deb or started from the AppImage, so it cannot update itself. " +
    "To update, install the latest version from agenc.ag.",
  // The .deb installs through pkexec; without it (or without the helper the
  // package ships) and without a configured page, there is no way to offer.
  linuxPrompt: "This computer has no administrator password prompt that AgenC can use to install updates. " +
    "To update, install the latest version from agenc.ag.",
  // Squirrel.Mac installs only an update whose signature satisfies the running
  // app's designated requirement; an ad-hoc signed app can never satisfy that.
  macSignature: "This copy of AgenC is not signed for in-app updates. To update, install the latest version from agenc.ag.",
  invalid: "Updates require a configured channel and a verified release build. This local build cannot install updates.",
} as const;

export interface UpdateEnvironment {
  readonly isPackaged: boolean;
  readonly platform: string;
  readonly arch: string;
  /** Set by the AppImage runtime to the AppImage file the app runs from. */
  readonly appImage: string | undefined;
  /** What electron-builder wrote to resources/package-type ("deb" in the .deb), or null. */
  readonly packageType?: string | null;
  /** Resolves when the system package manager lists the running executable as part of an installed package. */
  readonly verifyDebInstall?: () => Promise<void>;
  readonly readSource: () => Promise<unknown>;
  /** Resolves when the running macOS bundle carries a signature Squirrel.Mac can update. */
  readonly verifyBundle: (kind: UpdateChannelKind) => Promise<void>;
  /**
   * macOS copies whose feed names a download page: whether the running bundle
   * can replace itself (a real bundle in a folder this user may change).
   */
  readonly inspectMacBundle?: () => Promise<{ readonly install: MacBundleInstall } | { readonly reason: string; readonly detail: string }>;
}

export type UpdateAvailability =
  | {
    readonly channel: UpdateChannel;
    /** Set when a Mac copy installs in the app by replacing its own bundle. */
    readonly macBundle?: MacBundleInstall;
    /** Why a Mac copy with a download page cannot replace itself. */
    readonly installNote?: string;
    readonly detail?: string;
  }
  | { readonly reason: string; readonly detail?: string };

const describeError = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** Decides whether this installation can update itself, and if not, why. */
export async function resolveUpdateAvailability(environment: UpdateEnvironment): Promise<UpdateAvailability> {
  if (!environment.isPackaged) return { reason: UPDATE_UNAVAILABLE.development };
  // The AppImage runtime sets APPIMAGE even though the AppImage carries the
  // same resources as the .deb, so the AppImage file always updates itself.
  const deb = environment.platform === "linux" && !environment.appImage && environment.packageType === "deb";
  const target = `${environment.platform}-${environment.arch}${deb ? "-deb" : ""}`;
  if (!isUpdateTarget(target)) return { reason: UPDATE_UNAVAILABLE.unsupportedTarget };
  let channel: UpdateChannel | null;
  try {
    channel = configuredUpdateChannel(await environment.readSource(), target);
  } catch (error) {
    return { reason: UPDATE_UNAVAILABLE.invalid, detail: describeError(error) };
  }
  if (channel === null) return { reason: UPDATE_UNAVAILABLE.noChannel };
  if (channel.downloadPage !== null) {
    // A Mac copy without a Developer ID replaces its own bundle, the way the
    // terminal installer installs it, when it may; otherwise, and on other
    // targets, it is installed by hand from the download page. Neither needs
    // an AppImage or a signature Squirrel.Mac accepts.
    if (environment.platform === "darwin" && environment.inspectMacBundle !== undefined) {
      const inspected = await environment.inspectMacBundle();
      if ("install" in inspected) return { channel, macBundle: inspected.install };
      return { channel, installNote: inspected.reason, detail: inspected.detail };
    }
    return { channel };
  }
  if (deb) {
    // Only a package the package manager installed is updated through it; a copy
    // unpacked from the .deb carries the same package-type file.
    try {
      if (environment.verifyDebInstall === undefined) throw Error("No package manager check");
      await environment.verifyDebInstall();
    } catch (error) {
      return { reason: UPDATE_UNAVAILABLE.linuxPackage, detail: describeError(error) };
    }
    return { channel };
  }
  if (environment.platform === "linux" && !environment.appImage) return { reason: UPDATE_UNAVAILABLE.linuxPackage };
  if (environment.platform === "darwin") {
    try {
      await environment.verifyBundle(channel.kind);
    } catch (error) {
      return { reason: UPDATE_UNAVAILABLE.macSignature, detail: describeError(error) };
    }
  }
  return { channel };
}

/** One value for every install: the updater's staging id identifies nobody. */
export const UPDATE_REQUEST_HEADERS: Readonly<Record<string, string>> = { "x-user-staging-id": "00000000-0000-0000-0000-000000000000" };

export async function createAppUpdater(options: CreateAppUpdaterOptions): Promise<AppUpdateController> {
  let driver: UpdateDriver | null = null;
  let unavailableReason: string | undefined;
  let channelKind: UpdateChannelKind | null = null;
  let installMode: "in-app" | "download-page" = "in-app";
  let openDownloadPage: (() => Promise<void>) | undefined;
  let downloadPageFallback = false;
  let installNote: string | undefined;
  let lastAttemptNote: string | undefined;
  const log = options.log ?? createUpdaterLog(join(app.getPath("userData"), "updates.log"));
  const versionStore = new UpdateVersionStore(options.versionFile ?? join(app.getPath("userData"), "update-highest-version.json"), log);
  const linux = options.linuxInstall ?? { packageType: readPackageType, verifyDebInstall, debInstallerMissing: () => debInstallerMissing() };
  try {
    const target = `${process.platform}-${process.arch}`;
    const availability = await resolveUpdateAvailability({
      isPackaged: app.isPackaged, platform: process.platform, arch: process.arch, appImage: process.env.APPIMAGE,
      packageType: process.platform === "linux" ? await linux.packageType() : null,
      verifyDebInstall: linux.verifyDebInstall,
      readSource: async () => JSON.parse(await readFile(join(process.resourcesPath, "desktop-update-source.json"), "utf8")) as unknown,
      verifyBundle: requireSignedBundle,
      inspectMacBundle: () => inspectMacBundle(process.execPath, MAC_SYSTEM_TOOLS),
    });
    // The .deb installs in place only through pkexec and the helper the package ships.
    const debMissing = "channel" in availability && availability.channel.target === "linux-x64-deb" &&
      availability.channel.downloadPage === null ? await linux.debInstallerMissing() : null;
    if (debMissing !== null) log.warn(`the .deb cannot install updates in place: ${debMissing}`);
    if ("reason" in availability) {
      unavailableReason = availability.reason;
      if (availability.detail !== undefined) log.warn(`updater unavailable: ${availability.detail}`);
    } else if (debMissing !== null) {
      // No prompt to install behind: the signed feed is still checked, and the
      // update action opens the deb feed's fallback page.
      const { channel } = availability;
      const page = channel.fallbackPage ?? null;
      if (page === null) {
        unavailableReason = UPDATE_UNAVAILABLE.linuxPrompt;
      } else {
        channelKind = channel.kind;
        installMode = "download-page";
        installNote = DEB_DOWNLOAD_PAGE_NOTE;
        driver = new DownloadPageUpdater({ channel: { ...channel, downloadPage: page }, currentVersion: app.getVersion(),
          fetcher: options.fetchManifest ?? fetchWithChromium, log, versionStore });
        openDownloadPage = async () => {
          log.info(`opening download page ${page}`);
          await shell.openExternal(page);
        };
        log.info(`updater armed: ${channel.target}, ${channel.kind} channel ${channel.channel} at ${channel.url}, installs from ${page}, app ${app.getVersion()}`);
      }
    } else if (availability.channel.downloadPage !== null && availability.macBundle !== undefined) {
      const { channel, macBundle } = availability;
      const page = channel.downloadPage!;
      channelKind = channel.kind;
      // The app replaces its own bundle from the release disk image, and falls
      // back to the download page when any step of that fails.
      downloadPageFallback = true;
      openDownloadPage = async () => {
        log.info(`opening download page ${page}`);
        await shell.openExternal(page);
      };
      const root = stagingRoot(macBundle.bundle);
      const profile = app.getPath("userData");
      const inspector = join(process.resourcesPath, "bundle-processes");
      const { rollback, held } = await settleRelaunch({ root, version: app.getVersion(), log, install: { ...macBundle, profile, inspector } });
      if (rollback !== null) log.warn(`the update to ${rollback.failedVersion} was undone and ${rollback.restoredVersion} restored: ${rollback.reason}`);
      if (held !== null) {
        lastAttemptNote = heldMessage(held);
        try {
          log.warn(`the update to ${held.version} stayed staged because a program still ran from the app: ${held.holders.map(h => `pid ${h.pid} (${h.kind}, ${h.executable}, parent ${h.parent})`).join("; ") || "unknown"}`);
        } catch { /* a log line never stops the updater */ }
      }
      // An announcement from the Desktop that just quit is over. Bridges started now must stay.
      try { clearLeaving(join(profile, "market-connect")); } catch { /* the new Desktop clears it again when it publishes */ }
      await tidyStaging(root, app.getVersion());
      driver = new MacBundleUpdater({
        channel, currentVersion: app.getVersion(), install: macBundle, arch: process.arch === "x64" ? "x64" : "arm64",
        fetcher: options.fetchManifest ?? fetchWithChromium, download: streamWithChromium, tools: MAC_SYSTEM_TOOLS, log, versionStore,
        launch: options.launch ?? LAUNCH_SNAPSHOT, pid: process.pid,
        profile, inspector,
        helperRuntime: () => {
          const runtime = resolvePrivateCoreRuntime();
          if (!runtime) throw new Error("The update helper needs the bundled Node runtime.");
          return runtime.nodeCommand;
        },
        logFile: join(profile, "updates.log"), quit: () => app.quit(), rollback,
        leaving: () => announceLeaving(app.getPath("userData")),
      });
      log.info(`updater armed: ${target}, ${channel.kind} channel ${channel.channel} at ${channel.url}, installs in the app over ` +
        `${macBundle.bundle} (falls back to ${page}), app ${app.getVersion()}`);
    } else if (availability.channel.downloadPage !== null) {
      const { channel } = availability;
      const page = channel.downloadPage!;
      channelKind = channel.kind;
      installMode = "download-page";
      installNote = availability.installNote;
      if (availability.detail !== undefined) log.info(`installs from the download page: ${availability.detail}`);
      // Nothing is replaced in place: the signed feed says a newer version
      // exists, and the update action opens the bundled download page.
      driver = new DownloadPageUpdater({ channel, currentVersion: app.getVersion(), fetcher: options.fetchManifest ?? fetchWithChromium, log, versionStore });
      openDownloadPage = async () => {
        log.info(`opening download page ${page}`);
        await shell.openExternal(page);
      };
      log.info(`updater armed: ${target}, ${channel.kind} channel ${channel.channel} at ${channel.url}, installs from ${page}, app ${app.getVersion()}`);
    } else {
      const { channel } = availability;
      channelKind = channel.kind;
      // One byte range per request: multi-range requests are answered with the
      // whole file by object stores (GitHub release assets included) and the
      // reassembled download would then fail its digest check.
      const config = { provider: "generic" as const, url: channel.url, channel: channel.channel, useMultipleRangeRequest: false };
      const deb = channel.target === "linux-x64-deb";
      const native = process.platform === "darwin" ? new electronUpdater.MacUpdater(config)
        : process.platform === "win32" ? new electronUpdater.NsisUpdater(config)
          : deb ? createDebPackageUpdater(config, { log, launch: options.launch ?? LAUNCH_SNAPSHOT, quit: () => app.quit(),
            logFile: join(app.getPath("userData"), "updates.log") })
            : new electronUpdater.AppImageUpdater(config);
      if (deb && channel.fallbackPage) {
        // A desktop that cannot show the administrator prompt continues from
        // this page; the installer says when (UpdateInstallError "download-page").
        const page = channel.fallbackPage;
        installNote = DEB_DOWNLOAD_PAGE_NOTE;
        openDownloadPage = async () => {
          log.info(`opening download page ${page}`);
          await shell.openExternal(page);
        };
      }
      native.logger = log;
      native.autoRunAppAfterInstall = true;
      // electron-updater sends a per-install id from <userData>/.updaterId with
      // every request for staged rollouts, which this app does not use; its
      // headers are put over that id, so every install sends the same value.
      native.requestHeaders = { ...native.requestHeaders, ...UPDATE_REQUEST_HEADERS };
      log.info(`updater armed: ${channel.target}, ${channel.kind} channel ${channel.channel} at ${channel.url}, app ${app.getVersion()}`);
      const nativeCheck = native.checkForUpdates.bind(native);
      native.checkForUpdates = () => checkSignedNativeFeed(channel, app.getVersion(), options.fetchManifest ?? fetchWithChromium, versionStore, nativeCheck);
      const supported = native.isUpdateSupported.bind(native);
      native.isUpdateSupported = async info => {
        // electron-updater verifies SHA-512 of what it downloads against this
        // info; the signed manifest decides whether this info may be trusted.
        try {
          const manifest = await verifyOfferedUpdate(channel, info, app.getVersion(), options.fetchManifest, versionStore);
          if (manifest === null) {
            log.info(`signed manifest verified: version ${String(info.version)} was not offered`);
            return false;
          }
          log.info(`signed manifest verified: version ${manifest.version}, ${manifest.files.length} file(s)`);
        } catch (error) {
          log.warn(`offer refused: ${describeError(error)}`);
          throw error;
        }
        return supported(info);
      };
      driver = native;
    }
  } catch (error) {
    log.warn(`updater unavailable: ${describeError(error)}`);
    unavailableReason = UPDATE_UNAVAILABLE.invalid;
    driver = null;
    channelKind = null;
    installMode = "in-app";
    openDownloadPage = undefined;
    downloadPageFallback = false;
    installNote = undefined;
  }
  if (driver === null) log.info(`updater not armed: ${unavailableReason ?? "no reason"}`);
  const preferencesFile = options.preferencesFile ?? join(app.getPath("userData"), "update-preferences.json");
  const { automaticChecks } = await readUpdatePreferences(preferencesFile);
  if (driver !== null && !automaticChecks) log.info("automatic checks are off; checking only when asked");
  const recoverInstall = options.recoverInstall;
  return new AppUpdateController({ ...options, driver,
    // An update quit that is called off ends the announcement to Market bridges.
    recoverInstall: async () => {
      try { clearLeaving(join(app.getPath("userData"), "market-connect")); } catch { /* the next start clears it */ }
      await recoverInstall();
    }, currentVersion: app.getVersion(), unavailableReason, channelKind, log,
    installMode, openDownloadPage, backgroundDownloads: true, downloadPageFallback,
    ...(installNote === undefined ? {} : { installNote }),
    ...(lastAttemptNote === undefined ? {} : { lastAttemptNote }),
    automaticChecks, saveAutomaticChecks: enabled => writeUpdatePreferences(preferencesFile, { automaticChecks: enabled }),
    emit: (state: AppUpdateState) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send("agenc:appUpdateState", state);
      }
      options.observe?.(state);
    },
  });
}

export function registerAppUpdateIpc(
  controller: Promise<AppUpdateController>,
  isTrustedSender: TrustedConnectionsSender,
): void {
  // Once Settings has read the available update, a click can take the hold in the IPC turn.
  let ready: AppUpdateController | undefined;
  void controller.then(value => { ready = value; }, () => {});
  const handlers: Record<string, (updater: AppUpdateController, ...args: unknown[]) => unknown> = {
    "agenc:appUpdateState": updater => updater.state,
    "agenc:checkForAppUpdates": updater => updater.check(),
    "agenc:downloadAppUpdate": updater => updater.download(),
    "agenc:installAppUpdate": updater => updater.install(),
    "agenc:setAppUpdateAutomaticChecks": (updater, enabled) => {
      if (typeof enabled !== "boolean") throw Error("Invalid update preference");
      return updater.setAutomaticChecks(enabled);
    },
  };
  for (const [channel, action] of Object.entries(handlers)) {
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      if (!isTrustedSender(event)) throw Error("Untrusted update request");
      return action(ready ?? await controller, ...args);
    });
  }
}
