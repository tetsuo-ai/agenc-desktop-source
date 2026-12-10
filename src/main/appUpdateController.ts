import { EventEmitter } from "node:events";
import type { AppUpdateProgress, AppUpdateState } from "../shared/appUpdates.js";
import { UPDATE_VERIFICATION_ERROR } from "./updateManifest.js";

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
}

function isVerificationError(error: unknown): boolean {
  return errorCode(error) === UPDATE_VERIFICATION_ERROR;
}

/** electron-updater's code for a feed that answered 404 for this target's channel file. */
const CHANNEL_FILE_NOT_FOUND = "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND";

const AUTOMATIC_FIRST_CHECK_MS = 20_000;
const AUTOMATIC_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** Small adapter boundary so update lifecycle tests never replace a real app. */
export interface UpdateDriver extends EventEmitter {
  /** Package installers keep the progress window until their relaunch helper is ready. */
  readonly waitingToQuit?: boolean;
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  /**
   * NSIS and AppImage honour silent + run-after; Squirrel.Mac ignores both.
   * A driver that has work to do before the app quits returns a promise and
   * throws, without quitting, when that work fails.
   */
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void | Promise<void>;
}

/** A driver failure that carries the words the person should read. */
function userMessage(error: unknown): string | null {
  const message = typeof error === "object" && error !== null ? (error as { userMessage?: unknown }).userMessage : undefined;
  return typeof message === "string" && message.trim().length > 0 ? message : null;
}

/**
 * What a failed install offers next, when its driver says (the .deb's
 * installer, UpdateInstallError): "retry" keeps the download ready,
 * "download-again" asks for a new download, "download-page" continues from
 * the download page. A driver that does not say gets the download page when
 * this install has one (macOS), otherwise the ready download.
 */
function installNextStep(error: unknown): "retry" | "download-page" | "download-again" | null {
  const next = typeof error === "object" && error !== null ? (error as { next?: unknown }).next : undefined;
  return next === "retry" || next === "download-page" || next === "download-again" ? next : null;
}

interface ReleaseInfo {
  readonly version: string;
  readonly releaseDate?: string;
  readonly releaseNotes?: string | readonly { readonly version: string; readonly note: string }[];
}

/** What an install's preparation is given (`prepareInstall`). */
export interface InstallPreparation {
  /** Aborts when this install is called off: a recovery ran, or the controller was disposed. */
  readonly signal: AbortSignal;
  /** Shows a line on the update while the preparation waits; ignored once the install was called off. */
  readonly say: (message: string) => void;
}

export class AppUpdateController {
  #state: AppUpdateState;
  #operation: Promise<AppUpdateState> | null = null;
  #recovery: Promise<AppUpdateState> | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #started = false;
  #preference: Promise<unknown> = Promise.resolve();
  #disposed = false;
  #installGeneration = 0;
  /** Called off when the install under way is: `#recover` and `dispose` abort it. */
  #installAbort: AbortController | null = null;
  readonly #listeners: Array<[string, (...args: any[]) => void]> = [];

  constructor(private readonly options: {
    currentVersion: string;
    driver: UpdateDriver | null;
    unavailableReason?: string;
    channelKind?: "release" | "test" | null;
    /** Whether to check on a schedule; the person's saved choice, true by default. */
    automaticChecks?: boolean;
    /** Persists a change of that choice before it takes effect. */
    saveAutomaticChecks?: (enabled: boolean) => Promise<void>;
    /** "download-page": nothing is downloaded or installed; the action opens the page. */
    installMode?: "in-app" | "download-page";
    /**
     * Download a verified update as soon as a check finds it, while automatic
     * checks are on and the install happens in the app. Off unless the app
     * asks for it; relaunching still takes a click.
     */
    backgroundDownloads?: boolean;
    /**
     * An in-app install that can still send the person to the download page
     * (macOS): when downloading, staging or relaunching fails, the update is
     * offered from the download page instead of ending in an error.
     */
    downloadPageFallback?: boolean;
    /** Why this copy installs from its download page, when it does. */
    installNote?: string | null;
    /** Why the last update did not install, shown where updates are shown. */
    lastAttemptNote?: string | null;
    /** Opens the page a download-page install gets the new version from. */
    openDownloadPage?: () => Promise<void>;
    /** Diagnostics sink; every failure is recorded with its underlying error. */
    log?: { readonly info: (message: string) => void; readonly warn: (message: string) => void; readonly error: (message: string) => void };
    emit: (state: AppUpdateState) => void;
    installationBlocked: () => string | null;
    /**
     * Gets the app ready to quit for the install. `signal` aborts when the install is called off meanwhile (a
     * recovery, or the controller disposed), and `say` shows a line while it waits (review 30, MAJOR 3).
     */
    prepareInstall: (context: InstallPreparation) => Promise<void>;
    recoverInstall: () => Promise<void>;
  }) {
    this.#state = {
      revision: 0, status: options.driver === null ? "unavailable" : "idle",
      currentVersion: options.currentVersion, availableVersion: null,
      releaseNotes: null, releaseDate: null, checkedAt: null, progress: null,
      message: options.unavailableReason ?? null,
      canCheck: options.driver !== null, canDownload: false, canInstall: false,
      channelKind: options.channelKind ?? null,
      automaticChecks: options.driver !== null && (options.automaticChecks ?? true),
      installMode: options.installMode ?? "in-app",
      downloadsAutomatically: false,
      ...(options.installNote === undefined ? {} : { installNote: options.installNote }),
      ...(options.lastAttemptNote == null ? {} : { lastAttemptNote: options.lastAttemptNote }),
    };
    this.#state = { ...this.#state, downloadsAutomatically: this.#downloadsAutomatically(this.#state) };
    const driver = options.driver;
    if (driver === null) return;
    driver.autoDownload = false;
    driver.autoInstallOnAppQuit = false;
    driver.allowPrerelease = false;
    driver.allowDowngrade = false;
    this.#listen("update-available", (info: ReleaseInfo) => {
      this.options.log?.info(`available ${info.version}`);
      if (this.#state.status !== "checking") return;
      this.#set({ status: "available", availableVersion: info.version,
        releaseDate: info.releaseDate ?? null,
        releaseNotes: typeof info.releaseNotes === "string" ? info.releaseNotes.slice(0, 12000)
          : info.releaseNotes?.map(entry => `${entry.version}\n${entry.note}`).join("\n\n").slice(0, 12000) ?? null,
        checkedAt: new Date().toISOString(), message: null, progress: null });
    });
    this.#listen("update-not-available", () => {
      if (this.#state.status !== "checking") return;
      this.#set({ status: "current", availableVersion: null, releaseNotes: null,
        releaseDate: null, progress: null, checkedAt: new Date().toISOString(), message: null });
    });
    this.#listen("download-progress", (progress: AppUpdateProgress) => {
      if (this.#state.status !== "downloading") return;
      const finite = (n: number): number => Number.isFinite(n) ? Math.max(0, n) : 0;
      this.#set({ progress: { percent: Math.min(100, finite(progress.percent)),
        transferred: finite(progress.transferred), total: finite(progress.total),
        bytesPerSecond: finite(progress.bytesPerSecond) } });
    });
    this.#listen("update-downloaded", (info: ReleaseInfo) => {
      this.options.log?.info(`downloaded ${info.version}`);
      if (this.#state.status !== "downloading" || info.version !== this.#state.availableVersion) return;
      this.#set({ status: "downloaded", message: null,
        progress: this.#state.progress === null ? null : { ...this.#state.progress, percent: 100 } });
    });
    // An installer that waits on the person (the .deb's administrator prompt) says what it is waiting for.
    this.#listen("install-status", (message: unknown) => {
      if (this.#state.status === "installing" && this.#recovery === null && typeof message === "string" && message.trim().length > 0) {
        this.#set({ message: message.slice(0, 500) });
      }
    });
    this.#listen("error", (error: unknown) => {
      const installing = this.#state.status === "installing";
      if (installing) { this.options.log?.error(`install failed: ${error instanceof Error ? error.message : String(error)}`); void this.#recover(); }
      else this.#fail("The update could not be completed. Check your connection and try again.", error);
    });
  }

  keepInstallWindow(runtimeReady: boolean): boolean {
    return this.#state.status === "installing" && (!runtimeReady || this.options.driver?.waitingToQuit === true);
  }

  get state(): AppUpdateState { return this.#state; }

  #listen(event: string, listener: (...args: any[]) => void): void {
    this.#listeners.push([event, listener]);
    this.options.driver?.on(event, listener);
  }

  #set(patch: Partial<AppUpdateState>): void {
    if (this.#disposed) return;
    const next = { ...this.#state, ...patch, revision: this.#state.revision + 1 };
    const available = next.availableVersion !== null;
    this.#state = { ...next,
      canCheck: this.options.driver !== null && ["idle", "current", "available", "error"].includes(next.status),
      canDownload: available && ["available", "error"].includes(next.status),
      canInstall: next.status === "downloaded",
      downloadsAutomatically: this.#downloadsAutomatically(next),
    };
    this.options.emit(this.#state);
  }

  #downloadsAutomatically(state: AppUpdateState): boolean {
    return this.options.backgroundDownloads === true && this.options.driver !== null &&
      state.automaticChecks === true && state.installMode !== "download-page";
  }

  /**
   * After a check that found a verified update, download it without waiting
   * for a click, so the relaunch card appears on its own. A download page
   * install has nothing to download; turning automatic checks off stops this.
   */
  #downloadInBackground(): void {
    const state = this.#state;
    if (this.#disposed || state.downloadsAutomatically !== true || state.status !== "available" || !state.canDownload) return;
    this.options.log?.info(`downloading ${state.availableVersion} in the background`);
    void this.download();
  }

  #fail(message: string, cause?: unknown): void {
    this.options.log?.error(`${message}${cause === undefined ? "" : ` (${cause instanceof Error ? cause.message : String(cause)})`}`);
    this.#set({ status: "error", message });
  }

  /** Restores the runtime after an install that did not quit; the installer's words, when it has some, say why. */
  #recover(message: string | null = null): Promise<AppUpdateState> {
    if (this.#recovery !== null) return this.#recovery;
    this.#installGeneration += 1;
    // A preparation still waiting (Market's hand-over) stops and puts back what it did.
    this.#installAbort?.abort();
    this.#set({ status: "installing", message: message === null
      ? "Restart could not complete. Restoring the app connection…"
      : "The update was not installed. Restoring the app connection…" });
    this.#recovery = Promise.resolve().then(async () => {
      if (this.#disposed) return this.#state;
      try { await this.options.recoverInstall(); } catch { /* UI reconnect remains available. */ }
      this.#set({ status: "downloaded", message: message ?? "Could not safely restart AgenC. Check active work and try again." });
      return this.#state;
    }).finally(() => { this.#recovery = null; });
    return this.#recovery;
  }

  #run(action: () => Promise<void>, immediate = false): Promise<AppUpdateState> {
    if (this.#operation !== null) return this.#operation;
    // Reserve before notifying observers. Installation takes the wallet hold in this turn.
    let begin!: (work: Promise<void>) => void;
    const completion = new Promise<void>(resolve => { begin = resolve; });
    this.#operation = completion.then(() => this.#state).finally(() => { this.#operation = null; });
    begin(immediate ? action() : Promise.resolve().then(() => { if (!this.#disposed) return action(); }));
    return this.#operation;
  }

  check(): Promise<AppUpdateState> {
    if (this.#recovery !== null) return this.#recovery;
    if (this.#operation !== null) return this.#operation;
    if (!this.#state.canCheck || this.#disposed) return Promise.resolve(this.#state);
    const operation = this.#run(async () => {
      this.#set({ status: "checking", message: null });
      try {
        await this.options.driver!.checkForUpdates();
        if (this.#state.status === "checking") this.#fail("No update information was returned. Try again later.");
      } catch (error) {
        this.#fail(isVerificationError(error)
          ? "Could not check for updates. The release feed could not be verified against the AgenC release key. Try again later."
          : errorCode(error) === CHANNEL_FILE_NOT_FOUND
            // The feed answered, so this is not a connection problem: the
            // latest release carries no channel file for this computer.
            ? "No update has been published for this computer yet. Try again later."
            : "Could not check for updates. Check your connection and try again.", error);
      }
    });
    // Runs once the check has released the operation slot, so the download
    // is its own operation and the check's caller is not kept waiting on it.
    void operation.then(() => this.#downloadInBackground(), () => undefined);
    return operation;
  }

  download(): Promise<AppUpdateState> {
    if (this.#recovery !== null) return this.#recovery;
    if (this.#operation !== null) return this.#operation;
    if (!this.#state.canDownload || this.#disposed) return Promise.resolve(this.#state);
    if (this.#state.installMode === "download-page") return this.#run(() => this.#openDownloadPage());
    return this.#run(async () => {
      this.#set({ status: "downloading", message: null, progress: null });
      try {
        await this.options.driver!.downloadUpdate();
        // Only the verified update-downloaded event may enable installation.
        if (this.#state.status === "downloading") {
          if (!this.#fallBackToDownloadPage("AgenC could not finish this update by itself.", "the download ended without a verified update")) {
            this.#fail("The downloaded update could not be verified. Download it again.");
          }
        }
      } catch (error) {
        const verification = isVerificationError(error);
        if (this.#fallBackToDownloadPage(userMessage(error) ?? (verification
          ? "The downloaded update did not match the signed release and was discarded."
          : "AgenC could not download and install this update by itself."), error)) return;
        this.#fail(verification
          ? "The downloaded update did not match the signed release manifest and was discarded."
          : "The download failed or could not be verified. Download the update again.", error);
      }
    });
  }

  /**
   * Offers the update from its download page after an in-app step failed, for
   * installs that can. The rest of this session then works like a download
   * page install. Returns false when this install has no such fallback.
   */
  #fallBackToDownloadPage(reason: string, cause: unknown, asked = false): boolean {
    if ((this.options.downloadPageFallback !== true && !asked) || this.options.openDownloadPage === undefined || this.#disposed) return false;
    const version = this.#state.availableVersion;
    this.options.log?.error(`in-app update failed (${cause instanceof Error ? cause.message : String(cause)}); offering the download page instead`);
    this.#set({ status: "available", installMode: "download-page", progress: null,
      message: `${reason} Download AgenC ${version ?? "the new version"} from agenc.ag instead.` });
    return true;
  }

  /** The new version is installed by hand; the app only opens its download page. */
  async #openDownloadPage(): Promise<void> {
    const version = this.#state.availableVersion;
    try {
      if (this.options.openDownloadPage === undefined) throw new Error("No download page is configured");
      await this.options.openDownloadPage();
      this.options.log?.info(`opened the download page for ${version}`);
      this.#set({ status: "available", message: `The download page for AgenC ${version} is open in your browser.` });
    } catch (error) {
      this.#fail(`Could not open the download page. Go to agenc.ag to download AgenC ${version}.`, error);
    }
  }

  install(): Promise<AppUpdateState> {
    if (this.#recovery !== null) return this.#recovery;
    if (this.#operation !== null) return this.#operation;
    if (!this.#state.canInstall || this.#disposed) return Promise.resolve(this.#state);
    return this.#run(async () => {
      const blocked = this.options.installationBlocked();
      if (blocked !== null) { this.#set({ message: blocked }); return; }
      this.#set({ status: "installing", message: null });
      const generation = ++this.#installGeneration;
      const abort = new AbortController();
      this.#installAbort = abort;
      const current = (): boolean => !abort.signal.aborted && !this.#disposed && generation === this.#installGeneration;
      const say = (message: string): void => {
        if (current() && this.#state.status === "installing") this.#set({ message });
      };
      try {
        await this.options.prepareInstall({ signal: abort.signal, say });
      } catch (error) {
        this.options.log?.error("install preparation did not finish");
        // Called off meanwhile: the recovery that called it off already put the app back.
        if (!current()) return;
        // A step that says why in the person's words (Market waiting for a paid job) is shown as it is.
        await this.#recover(userMessage(error));
        return;
      } finally {
        if (this.#installAbort === abort) this.#installAbort = null;
      }
      if (this.#state.status !== "installing" || this.#disposed || this.#recovery !== null || generation !== this.#installGeneration) return;
      // "Restart and install" means exactly that: no installer wizard to click
      // through, and the new version comes back up on its own.
      this.options.log?.info("installing: quitting for a silent install with relaunch");
      try {
        await this.options.driver!.quitAndInstall(true, true);
      } catch (error) {
        if (this.#disposed) return;
        const words = userMessage(error);
        const next = installNextStep(error);
        this.options.log?.error(`install failed: ${error instanceof Error ? error.message : String(error)}`);
        // Only an installer that names the next step has words for the recovery itself.
        await this.#recover(next === null ? null : words);
        // A closed password prompt or a busy package manager: the download stays ready to try again.
        if (next === "retry") return;
        // The downloaded file is no longer the verified update: it was discarded, and downloading replaces it.
        if (next === "download-again") { this.#set({ status: "available", progress: null, message: words }); return; }
        this.#fallBackToDownloadPage(words ?? "AgenC could not relaunch into this update.", error, next === "download-page");
      }
    }, true);
  }

  /**
   * Starts the schedule: a check 20 seconds after launch, then every six
   * hours, while automatic checks are on. With background downloads a
   * verified update then downloads by itself; relaunching always takes a click.
   */
  start(): void {
    if (this.options.driver === null || this.#disposed) return;
    this.#started = true;
    if (this.#state.automaticChecks === true) this.#schedule(AUTOMATIC_FIRST_CHECK_MS);
  }

  #schedule(delay: number): void {
    if (this.#timer !== undefined || this.#disposed) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.#poll();
    }, delay);
    this.#timer.unref?.();
  }

  async #poll(): Promise<void> {
    await this.check();
    // The next check is scheduled only after this one ends, and only while
    // the person still wants automatic checks.
    if (!this.#disposed && this.#state.automaticChecks === true) this.#schedule(AUTOMATIC_CHECK_INTERVAL_MS);
  }

  /**
   * Turns the schedule on or off. The choice is saved first, so a failed
   * save leaves the previous behaviour in place and says so. Turning it on
   * checks soon, the way a launch does. Manual checks always work.
   */
  setAutomaticChecks(enabled: boolean): Promise<AppUpdateState> {
    const change = this.#preference.then(async () => {
      if (this.options.driver === null || this.#disposed || this.#state.automaticChecks === enabled) return this.#state;
      try {
        await this.options.saveAutomaticChecks?.(enabled);
      } catch (error) {
        this.options.log?.error(`automatic check preference not saved (${error instanceof Error ? error.message : String(error)})`);
        throw new Error("The update preference could not be saved. Try again.");
      }
      if (this.#disposed) return this.#state;
      this.#set({ automaticChecks: enabled });
      this.options.log?.info(`automatic checks ${enabled ? "on" : "off"}`);
      if (!enabled) {
        clearTimeout(this.#timer);
        this.#timer = undefined;
      } else if (this.#started) {
        this.#schedule(AUTOMATIC_FIRST_CHECK_MS);
      }
      return this.#state;
    });
    this.#preference = change.catch(() => undefined);
    return change;
  }

  dispose(): void {
    this.#disposed = true;
    this.#installAbort?.abort();
    clearTimeout(this.#timer);
    for (const [event, listener] of this.#listeners) this.options.driver?.removeListener(event, listener);
    // In-flight native/network work can still emit an error after shutdown.
    this.options.driver?.on("error", () => {});
  }
}
