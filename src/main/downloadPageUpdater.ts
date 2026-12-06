/**
 * The updater for an install that cannot replace itself, such as a macOS app
 * without a Developer ID signature (Squirrel.Mac only installs over a bundle
 * signed with a stable identity). It checks the same signed channel file as
 * the in-app updater, so a forged or unsigned offer is never shown, and it
 * never downloads or installs anything: the controller opens the download
 * page instead.
 */
import { EventEmitter } from "node:events";
import type { UpdateDriver } from "./appUpdateController.js";
import {
  fetchSignedChannelFiles,
  verifyChannelManifestBytes,
  type ManifestFetcher,
  type UpdateChannel,
} from "./updateChannelFiles.js";
import { compareVersions, isValidVersion, type UpdateManifest } from "./updateManifest.js";
import type { UpdaterLog } from "./updateLog.js";
import type { UpdateVersionStore } from "./updateVersionStore.js";

const NOTHING_TO_INSTALL = "This installation is updated from its download page; it has nothing to download or install.";

export class DownloadPageUpdater extends EventEmitter implements UpdateDriver {
  // The controller sets these for electron-updater; they mean nothing here.
  autoDownload = false;
  autoInstallOnAppQuit = false;
  allowPrerelease = false;
  allowDowngrade = false;

  constructor(private readonly options: {
    readonly channel: UpdateChannel;
    readonly currentVersion: string;
    /** Fetches a feed URL; the app passes Chromium's network stack. */
    readonly fetcher: ManifestFetcher;
    readonly log?: Pick<UpdaterLog, "info" | "warn">;
    readonly versionStore?: UpdateVersionStore;
  }) {
    super();
  }

  /**
   * Announces the signed version when it is newer than the running app, or
   * that the app is up to date. Rejects when the feed cannot be reached, has
   * no channel file for this computer, or fails verification.
   */
  async checkForUpdates(): Promise<UpdateManifest> {
    const { channel, currentVersion, log } = this.options;
    if (!isValidVersion(currentVersion)) throw new Error(`The running version ${currentVersion} cannot be compared`);
    log?.info(`Checking for update at ${channel.url} (download page ${channel.downloadPage ?? "none"})`);
    const { manifest, signature } = await fetchSignedChannelFiles(channel, this.options.fetcher);
    let verified: UpdateManifest;
    try {
      verified = verifyChannelManifestBytes(channel, manifest, signature);
    } catch (error) {
      log?.warn(`offer refused: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
    const accepted = await this.options.versionStore?.accept(verified.version, currentVersion) ?? true;
    if (accepted && compareVersions(verified.version, currentVersion) > 0) {
      log?.info(`signed manifest verified: ${this.describeOffer(verified.version)}`);
      this.emit("update-available", {
        version: verified.version,
        ...(verified.releaseDate === null ? {} : { releaseDate: verified.releaseDate }),
        ...(verified.releaseNotes === null ? {} : { releaseNotes: verified.releaseNotes }),
      });
    } else {
      log?.info(`signed manifest verified: version ${verified.version} was not offered`);
      this.emit("update-not-available", { version: verified.version });
    }
    return verified;
  }

  /** How the log names an offer; a copy that installs in the app says so. */
  protected describeOffer(version: string): string {
    return `version ${version} is available from the download page`;
  }

  async downloadUpdate(): Promise<void> {
    throw new Error(NOTHING_TO_INSTALL);
  }

  quitAndInstall(): void | Promise<void> {
    throw new Error(NOTHING_TO_INSTALL);
  }
}
