/**
 * In-app updates for the .deb. The system package manager owns /opt/AgenC, so
 * this copy cannot replace its own files. It downloads the new package like any
 * other update (electron-updater's DebUpdater, after the signed channel file
 * latest-deb-linux.yml was verified, and with the SHA-512 it lists), then asks
 * the system's administrator prompt (pkexec and the desktop's polkit agent) to
 * run a root helper that the package itself installed at DEB_UPDATE_HELPER. The
 * helper authenticates the signed channel with its installed public key, copies
 * the package out of the user's reach, checks its size, SHA-512,
 * name, architecture and version again as root, installs it with apt-get and
 * exits; a relaunch helper then starts the new version once this process has
 * quit (startDebRelaunchHelper says why Electron's own relaunch cannot).
 *
 * electron-updater's own DebUpdater installs through a synchronous pkexec call:
 * the main process (and with it the window) freezes while the password prompt
 * is up, a dismissed prompt is followed by a second one for apt-get -f, and
 * dpkg -i leaves new dependencies unresolved. This runs the prompt without
 * blocking and turns every outcome into words the person can act on.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { EventEmitter, once } from "node:events";
import { basename } from "node:path";
import electronUpdater, { type UpdateDownloadedEvent } from "electron-updater";
import { relaunchArgs, type LaunchSnapshot } from "./launchSnapshot.js";
import { UpdateInstallError } from "./updateInstallError.js";
import type { UpdaterLog } from "./updateLog.js";

/** Installed by the .deb (electron-builder.yml, deb.fpm); root-owned like the rest of the package. */
export const DEB_UPDATE_HELPER = "/usr/lib/agenc-desktop/install-update";
export const PKEXEC = "/usr/bin/pkexec";
/** A prompt nobody answers must not leave the app stopped for good. */
export const PROMPT_TIMEOUT_MS = 10 * 60 * 1000;
const OUTPUT_LIMIT = 16 * 1024;

/** Kept on the verified offer. electron-updater spreads it into the download event,
 * including on cache hits. A network response cannot supply a symbol property. */
export const debManifestProof = Symbol("signed Debian update manifest");

export interface ManifestProof {
  readonly manifestBase64: string;
  readonly signatureBase64: string;
}

export interface DebInstallRequest {
  readonly packageFile: string;
  /** Display only. The helper reads the version from the signed manifest. */
  readonly version: string;
  readonly proof: ManifestProof;
}

export function debInstallArguments(request: DebInstallRequest, helper = DEB_UPDATE_HELPER): string[] {
  if (!request.packageFile.startsWith("/") || /[\r\n]/.test(request.packageFile)) throw new Error("The downloaded package path is not usable");
  // Base64 preserves the exact signed bytes in one bounded argument, even for multiline YAML.
  return ["--disable-internal-agent", helper, request.packageFile, request.proof.manifestBase64, request.proof.signatureBase64];
}

export type DebInstallFailure = "prompt-dismissed" | "prompt-unanswered" | "no-prompt" | "not-authorized" |
  "package-mismatch" | "package-manager" | "failed";

/** Maps how pkexec and the helper ended to a failure kind. */
export function debInstallFailure(code: number | null, stderr: string, promptTimedOut: boolean): DebInstallFailure {
  if (promptTimedOut) return "prompt-unanswered";
  if (code === 126) return "prompt-dismissed";
  if (code === 127) {
    // pkexec's own reasons for not asking at all; LC_ALL=C keeps these words stable.
    return /No authentication agent found|must be setuid root|Cannot run program|pkexec: not found/i.test(stderr)
      ? "no-prompt" : "not-authorized";
  }
  if (code === 11 || code === 12) return "package-mismatch";
  if (code === 14 || code === 15) return "package-manager";
  return "failed";
}

export function debInstallError(kind: DebInstallFailure, version: string, detail: string): UpdateInstallError {
  switch (kind) {
    case "prompt-dismissed":
      return new UpdateInstallError(detail, "The update was not installed because the password prompt was closed. " +
        "Try again when you are ready to enter the password.", "retry");
    case "prompt-unanswered":
      return new UpdateInstallError(detail, "The password prompt was not answered, so the update was not installed. " +
        "Try again when you are ready to enter the password.", "retry");
    case "no-prompt":
      // The controller adds where to get it: "Download AgenC <version> from agenc.ag instead."
      return new UpdateInstallError(detail, "This desktop cannot show the administrator password prompt that installing needs, " +
        "so AgenC cannot install the update itself.", "download-page");
    case "not-authorized":
      return new UpdateInstallError(detail, "The update was not installed because the password was not accepted. " +
        "Try again with the password of an administrator of this computer.", "retry");
    case "package-mismatch":
      return new UpdateInstallError(detail, "The downloaded update no longer matched the verified release, so it was " +
        "discarded and nothing was installed. Download the update again.", "download-again");
    case "package-manager":
      return new UpdateInstallError(detail, `The system package manager could not install AgenC ${version}. ` +
        "Try again in a few minutes, or install it from agenc.ag.", "retry");
    default:
      return new UpdateInstallError(detail, `AgenC ${version} could not be installed. Try again, or install it from agenc.ag.`, "retry");
  }
}

export interface RunDebInstallOptions {
  readonly spawnProcess?: typeof spawn;
  readonly pkexec?: string;
  readonly helper?: string;
  readonly log?: Pick<UpdaterLog, "info" | "warn">;
  /** The helper started as root: the password was accepted. */
  readonly onAuthorized?: () => void;
  readonly promptTimeoutMs?: number;
}

/**
 * Runs the helper through pkexec. Resolves when the new version is installed;
 * rejects with an UpdateInstallError that says what the person can do.
 */
export function runDebInstall(request: DebInstallRequest, options: RunDebInstallOptions = {}): Promise<void> {
  const { spawnProcess = spawn, pkexec = PKEXEC, log } = options;
  return new Promise((resolve, reject) => {
    let args: string[];
    try {
      args = debInstallArguments(request, options.helper);
    } catch (error) {
      reject(debInstallError("failed", request.version, error instanceof Error ? error.message : String(error)));
      return;
    }
    let settled = false;
    let authorized = false;
    let promptTimedOut = false;
    let partialLine = "";
    let stderr = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (error: UpdateInstallError | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error === null) resolve(); else reject(error);
    };
    log?.info(`asking for the administrator password to install ${request.version} (${pkexec} ${args.slice(1, 2).join(" ")})`);
    let child: ReturnType<typeof spawn>;
    try {
      // LC_ALL=C: pkexec's own messages are how a missing prompt is told apart from a refusal.
      child = spawnProcess(pkexec, args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, LC_ALL: "C", LANGUAGE: "" } });
    } catch (error) {
      const detail = `pkexec could not start: ${error instanceof Error ? error.message : String(error)}`;
      settle(debInstallError("no-prompt", request.version, detail));
      return;
    }
    timer = setTimeout(() => {
      if (authorized || settled) return;
      promptTimedOut = true;
      log?.warn("the administrator prompt was not answered; closing it");
      child.kill("SIGTERM");
    }, options.promptTimeoutMs ?? PROMPT_TIMEOUT_MS);
    timer.unref?.();
    child.stdout?.on("data", (chunk: Buffer) => {
      const lines = `${partialLine}${chunk.toString("utf8")}`.split("\n");
      partialLine = (lines.pop() ?? "").slice(-OUTPUT_LIMIT);
      for (const line of lines) {
        // Only the helper prints these, and it runs only once pkexec has authorized it.
        if (!line.startsWith("agenc-update: ")) continue;
        log?.info(`helper: ${line.slice("agenc-update: ".length, 500)}`);
        if (!authorized) {
          authorized = true;
          options.onAuthorized?.();
        }
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => { stderr = `${stderr}${chunk.toString("utf8")}`.slice(-OUTPUT_LIMIT); });
    child.on("error", (error: NodeJS.ErrnoException) => {
      const kind = error.code === "ENOENT" || error.code === "EACCES" ? "no-prompt" : "failed";
      settle(debInstallError(kind, request.version, `pkexec failed to run: ${error.message}`));
    });
    child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
      if (code === 0) {
        settle(null);
        return;
      }
      const reason = stderr.trim().split("\n").slice(-3).join(" | ").slice(0, 600);
      const detail = `pkexec ${code === null ? `ended by ${signal ?? "a signal"}` : `exited ${code}`}${reason ? `: ${reason}` : ""}`;
      settle(debInstallError(debInstallFailure(code, stderr, promptTimedOut), request.version, detail));
    });
  });
}

/**
 * Starts the newly installed version once this process has quit. Electron's
 * app.relaunch() cannot do it on Linux: its relauncher runs with
 * no_new_privs, which the new process inherits, and Chromium's setuid sandbox
 * (what the .deb uses where unprivileged user namespaces are restricted, as
 * on Ubuntu 24.04) then aborts at start ("The setuid sandbox is not running
 * as root"). This helper is started by the main process, which has no
 * no_new_privs, as plain Node through the app's own executable
 * (ELECTRON_RUN_AS_NODE), like the macOS relaunch helper. Its parameters,
 * which include the environment and may hold credentials, travel over a pipe.
 * It starts with only standard input, output and error (CLEAN_START_SCRIPT),
 * so the new version does not inherit the old one's connections.
 */
export interface DebRelaunchParameters {
  /** The app process to wait for. */
  readonly pid: number;
  /** The executable and arguments this process started with. */
  readonly executable: string;
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
  readonly version: string;
  /** The app's updates.log. */
  readonly log: string;
  readonly waitExitMs: number;
}

export const DEB_RELAUNCH_HELPER_SOURCE = String.raw`'use strict';
// AgenC relaunch helper: starts the updated AgenC once the old one has quit.
const fs = require('node:fs');
const { spawn } = require('node:child_process');
let params = null;
function log(level, message) {
  if (params === null || typeof params.log !== 'string') return;
  const line = new Date().toISOString() + ' ' + level + ' relaunch helper: ' + String(message).replace(/\s+/g, ' ').slice(0, 2000) + '\n';
  try { fs.appendFileSync(params.log, line); } catch (error) { /* the log is best effort */ }
}
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function start(cwd) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(params.executable, params.argv, { env: params.env, cwd, detached: true, stdio: 'ignore' });
    } catch (error) { reject(error); return; }
    child.once('error', reject);
    child.once('spawn', () => { child.removeListener('error', reject); child.unref(); resolve(child.pid); });
  });
}
async function main() {
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) input += chunk;
  params = JSON.parse(input);
  process.stdout.write('ready\n');
  const deadline = Date.now() + params.waitExitMs;
  while (alive(params.pid)) {
    // Never a second copy next to one that did not quit.
    if (Date.now() > deadline) { log('warn', 'AgenC (pid ' + params.pid + ') did not quit; not starting ' + params.version); return 1; }
    await sleep(100);
  }
  let pid;
  try { pid = await start(params.cwd); } catch (error) {
    // A working directory removed since launch must not stop the relaunch.
    if (params.cwd === '/' || fs.existsSync(params.cwd)) throw error;
    pid = await start('/');
  }
  log('info', 'started AgenC ' + params.version + ' (pid ' + pid + ') with the arguments and environment it was opened with');
  return 0;
}
main().then((code) => { process.exitCode = code; }, (error) => {
  log('error', 'could not start AgenC ' + (params && params.version) + ': ' + (error && error.message ? error.message : String(error)));
  process.exitCode = 1;
});
`;

/**
 * Closes every descriptor but standard input, output and error, then runs its
 * arguments. Node's spawn hands a child every descriptor the parent opened
 * without close-on-exec, and Chromium opens its sockets that way (the DevTools
 * port, the display and D-Bus connections); a Node child marks what it
 * inherited close-on-exec only up to the first gap after fd 15 (libuv's
 * uv_disable_stdio_inheritance). So through the relaunch helper they would
 * reach the new version: it would hold the old copy's session bus connection
 * open (so the bus still counts the old copy as running) and could not open
 * its own DevTools port. bash, because dash cannot close descriptors above 9;
 * bash is essential on Debian and Ubuntu.
 */
export const CLEAN_START_SHELL = "/bin/bash";
export const CLEAN_START_SCRIPT = 'exec 2>/dev/null; for fd in /proc/$$/fd/*; do n=${fd##*/}; ' +
  'case $n in 0|1|2) ;; *) eval "exec $n>&-" ;; esac; done; exec "$@"';

/** Starts the helper detached, in its own session so the app's quit does not take it along; resolves once it read its parameters. */
export async function startDebRelaunchHelper(options: {
  /** An executable that runs the helper as Node: the app's own, in Node mode. */
  readonly runtime: string;
  readonly parameters: DebRelaunchParameters;
  readonly timeoutMs?: number;
  readonly spawnProcess?: typeof spawn;
  /** Starts the helper through CLEAN_START_SCRIPT; null starts it directly (no bash, or not Linux). */
  readonly cleanStartShell?: string | null;
}): Promise<number> {
  const shell = options.cleanStartShell !== undefined ? options.cleanStartShell
    : process.platform === "linux" && existsSync(CLEAN_START_SHELL) ? CLEAN_START_SHELL : null;
  const [file, args] = shell === null ? [options.runtime, ["-e", DEB_RELAUNCH_HELPER_SOURCE]]
    : [shell, ["-c", CLEAN_START_SCRIPT, "agenc-relaunch", options.runtime, "-e", DEB_RELAUNCH_HELPER_SOURCE]];
  const helper = (options.spawnProcess ?? spawn)(file, args, {
    env: { ELECTRON_RUN_AS_NODE: "1" }, cwd: "/", detached: true, stdio: ["pipe", "pipe", "ignore"],
  });
  const kill = (): void => { try { helper.kill("SIGKILL"); } catch { /* already gone */ } };
  try {
    await Promise.race([once(helper, "spawn"), once(helper, "error").then(([error]) => { throw error; })]);
    helper.stdin!.end(JSON.stringify(options.parameters));
    await new Promise<void>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error("The relaunch helper did not start")), options.timeoutMs ?? 10_000);
      helper.stdout!.setEncoding("utf8");
      helper.stdout!.on("data", (chunk: string) => {
        output += chunk;
        if (output.includes("ready\n")) { clearTimeout(timer); resolve(); }
      });
      helper.once("exit", code => { clearTimeout(timer); reject(new Error(`The relaunch helper stopped early (${String(code)})`)); });
    });
  } catch (error) {
    kill();
    throw error;
  }
  helper.stdout!.destroy();
  helper.unref();
  return helper.pid ?? 0;
}

export interface DebPackageUpdaterOptions {
  readonly log: Pick<UpdaterLog, "info" | "warn">;
  /** How this process started: the relaunch starts the new version the same way. */
  readonly launch: LaunchSnapshot;
  readonly quit: () => void;
  /** The app's updates.log, for the relaunch helper. */
  readonly logFile?: string;
  readonly pid?: number;
  /** The executable that runs the relaunch helper as Node; the app's own. */
  readonly helperRuntime?: string;
  readonly run?: typeof runDebInstall;
  readonly runOptions?: Omit<RunDebInstallOptions, "log" | "onAuthorized">;
  readonly startRelaunch?: typeof startDebRelaunchHelper;
}

/** The installable package electron-updater reported, with the verified size and digest it was checked against. */
export function downloadedPackage(event: Pick<UpdateDownloadedEvent, "version" | "files" | "downloadedFile"> & {
  [debManifestProof]?: ManifestProof;
}): DebInstallRequest | null {
  const name = basename(event.downloadedFile ?? "");
  const file = event.files?.find(entry => entry.url === name || basename(entry.url) === name);
  if (!name.endsWith(".deb") || file === undefined || typeof file.sha512 !== "string" || typeof file.size !== "number") return null;
  const proof = event[debManifestProof];
  return proof ? { packageFile: event.downloadedFile, version: event.version, proof } : null;
}

/**
 * electron-updater's DebUpdater for the check and the verified download, with
 * the install replaced: asynchronous, through DEB_UPDATE_HELPER, and never on
 * quit. The controller hands over with quitAndInstall, which resolves once the
 * new version is installed and the app is quitting into it, and rejects,
 * without quitting, with an UpdateInstallError that says what happened and
 * what comes next. "install-status" events say what the prompt waits for.
 */
export function createDebPackageUpdater(config: ConstructorParameters<typeof electronUpdater.DebUpdater>[0],
  options: DebPackageUpdaterOptions): InstanceType<typeof electronUpdater.DebUpdater> {
  const run = options.run ?? runDebInstall;
  const startRelaunch = options.startRelaunch ?? startDebRelaunchHelper;
  class DebPackageUpdater extends electronUpdater.DebUpdater {
    #readyToQuit = false;
    get waitingToQuit(): boolean { return !this.#readyToQuit; }

    #downloaded: DebInstallRequest | null = null;
    #installing = false;

    protected override dispatchUpdateDownloaded(event: UpdateDownloadedEvent): void {
      this.#downloaded = downloadedPackage(event);
      super.dispatchUpdateDownloaded(event);
    }

    /** electron-updater would install on quit, behind a synchronous prompt. The .deb installs only when asked. */
    override install(): boolean {
      options.log.info("the .deb is installed only from Restart and install, never on quit");
      return false;
    }

    protected override doInstall(): boolean {
      return false;
    }

    /** What the prompt is waiting for; the controller shows it while installing. Not one of electron-updater's events. */
    #status(message: string): void {
      EventEmitter.prototype.emit.call(this, "install-status", message);
    }

    override async quitAndInstall(): Promise<void> {
      const request = this.#downloaded;
      if (request === null) throw debInstallError("failed", "the update", "no downloaded package to install");
      if (this.#installing) throw debInstallError("failed", request.version, "an install is already running");
      this.#installing = true;
      try {
        this.#status("Waiting for the administrator password. Enter it in the prompt to install the update.");
        await run(request, {
          ...options.runOptions,
          log: options.log,
          onAuthorized: () => this.#status(`Installing AgenC ${request.version}.`),
        });
      } catch (error) {
        if (error instanceof UpdateInstallError && error.next === "download-again") {
          this.#downloaded = null;
          // Drop the cached file so the next download fetches the release again.
          await this.downloadedUpdateHelper?.clear().catch(() => undefined);
        }
        throw error;
      } finally {
        this.#installing = false;
      }
      // Installed: the files under /opt belong to the new version now, so this
      // process only starts it and quits, whatever happens with the relaunch.
      const { launch } = options;
      try {
        const helper = await startRelaunch({ runtime: options.helperRuntime ?? process.execPath, parameters: {
          pid: options.pid ?? process.pid, executable: launch.argv[0] ?? process.execPath, argv: relaunchArgs(launch.argv.slice(1)),
          env: launch.env, cwd: launch.cwd, version: request.version, log: options.logFile ?? "", waitExitMs: 120_000,
        } });
        options.log.info(`installed ${request.version}; relaunch helper ${helper} starts it with the same ` +
          `${Math.max(0, launch.argv.length - 1)} argument(s) once this process has quit`);
      } catch (error) {
        options.log.warn(`installed ${request.version}, but the relaunch helper did not start ` +
          `(${error instanceof Error ? error.message : String(error)}); it starts the next time AgenC is opened`);
      }
      this.#readyToQuit = true;
      options.quit();
    }
  }
  return new DebPackageUpdater(config);
}
