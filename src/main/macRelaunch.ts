/** The detached Node helper receives the launch arguments and environment by pipe. */
import { spawn as spawnProcess, type ChildProcess } from "node:child_process";
import helperSource from "./macRelaunchHelper.mjs?raw";
import { alive, bundleProcesses, lockOwner, retireBackups } from "./macRelaunchHelper.mjs";
import { constants } from "node:fs";
import { copyFile, lstat, mkdtemp, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { compareVersions, isValidVersion } from "./updateManifest.js";
import { readRecord, removeEmptyStagingRoot } from "./macBundleInstall.js";

/** Everything the helper needs; the app writes it to the helper's stdin. */
export interface RelaunchParameters {
  /** The app process to wait for. */
  readonly pid: number;
  readonly bundle: string;
  readonly staged: string;
  /** Code requirement captured from the verified read-only release image. */
  readonly requirement: string;
  /** Where the running copy waits while the new one starts. */
  readonly previous: string;
  /** The failed bundle slot used by earlier helpers. */
  readonly failed: string;
  /** The executable inside either bundle, for example Contents/MacOS/AgenC. */
  readonly executable: string;
  /** Arguments after the executable, exactly as the running copy got them. */
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly swapFile: string;
  readonly startedFile: string;
  readonly rollbackFile: string;
  /** Removed once the new version has started. */
  readonly cleanup: readonly string[];
  /** The app's updates.log, so one file tells the whole story. */
  readonly log: string;
  readonly waitExitMs: number;
  readonly confirmMs: number;
  /**
   * Grace after a crash and between TERM and KILL. Clean exits get the full confirmation deadline.
   */
  readonly graceMs: number;
  readonly profile: string;
  /** Reads kernel executable paths. It runs from outside both bundles during the swap. */
  readonly inspector: string;
}

/** What the helper leaves when the new version could not start. */
export interface RollbackRecord {
  readonly failedVersion: string;
  readonly restoredVersion: string;
  readonly reason: string;
  readonly at: string;
}

/** Written by the helper just before it starts the new version. */
export interface SwapRecord {
  readonly from: string;
  readonly to: string;
  readonly bundle: string;
  readonly at: string;
  readonly helperPid?: number;
  readonly profile?: string;
}

/** Files the updater and its helper keep in the staging folder. */
export function relaunchFiles(root: string): {
  readonly swapFile: string; readonly startedFile: string; readonly rollbackFile: string;
  readonly previous: string; readonly failed: string; readonly script: string;
} {
  return {
    swapFile: join(root, "swap.json"),
    startedFile: join(root, "started.json"),
    rollbackFile: join(root, "rollback.json"),
    previous: join(root, "previous"),
    failed: join(root, "failed"),
    script: join(root, "relaunch-helper.mjs"), // Only cleaned up for older updaters.
  };
}

export const RELAUNCH_HELPER_SOURCE = helperSource + "\nawait runRelaunchHelper();\n";

/**
 * Starts the packaged helper source in a detached Node process, in its own
 * session so the app's quit does not take it along. Resolves once the helper
 * has read its parameters; the caller may then quit.
 */
export async function startRelaunchHelper(options: {
  /** The standalone Node in the signed Core runtime. */
  readonly runtime: string;
  readonly parameters: RelaunchParameters;
  readonly timeoutMs?: number;
  readonly spawn?: typeof spawnProcess;
}): Promise<number> {
  if (!(await lstat(dirname(options.parameters.swapFile))).isDirectory()) {
    throw new Error("The update staging folder is not a directory");
  }
  const spawn = options.spawn ?? spawnProcess;
  // Keep the runtime, inspector and activation copy outside writable staging,
  // on the install volume. Neither running bundle can host the helper.
  const tools = await mkdtemp(join(dirname(options.parameters.bundle), ".agenc-relaunch-"));
  const runtime = join(tools, "node");
  const inspector = join(tools, "bundle-processes");
  let helper: ChildProcess;
  try {
    await copyFile(options.runtime, runtime, constants.COPYFILE_FICLONE);
    await copyFile(options.parameters.inspector, inspector, constants.COPYFILE_FICLONE);
    helper = spawn(runtime, ["--input-type=module", "-e", RELAUNCH_HELPER_SOURCE], {
      env: {}, cwd: "/", detached: true, stdio: ["pipe", "pipe", "ignore"],
    });
  } catch (error) {
    await rm(tools, { recursive: true, force: true });
    throw error;
  }
  const kill = (): void => { try { helper.kill("SIGKILL"); } catch { /* already gone */ } };
  try {
    await new Promise<void>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error("The relaunch helper did not start")), options.timeoutMs ?? 10_000);
      const fail = (error: Error) => { clearTimeout(timer); reject(error); };
      helper.once("error", fail);
      helper.stdin!.once("error", fail);
      helper.once("exit", code => fail(new Error(`The relaunch helper stopped early (${String(code)})`)));
      helper.stdout!.setEncoding("utf8");
      helper.stdout!.on("data", (chunk: string) => {
        output += chunk;
        if (output.includes("ready\n")) { clearTimeout(timer); resolve(); }
      });
      helper.stdin!.end(JSON.stringify({ ...options.parameters, inspector, tools }));
    });
  } catch (error) {
    kill();
    await rm(tools, { recursive: true, force: true });
    throw error;
  }
  helper.stdout!.destroy();
  helper.unref();
  return helper.pid ?? 0;
}

/** Cleanup of bundles and startup evidence belongs to the helper that owns the swap. */
export async function settleRelaunch(options: {
  readonly root: string;
  readonly version: string;
  readonly install?: { readonly bundle: string; readonly executable: string; readonly profile: string; readonly inspector: string };
  readonly log?: { warn(message: string): void };
}): Promise<{ readonly rollback: RollbackRecord | null }> {
  if (!(await lstat(resolve(options.root)).catch(() => null))?.isDirectory()) return { rollback: null };
  const files = relaunchFiles(options.root);
  const swap = await readRecord<SwapRecord>(files.swapFile);
  const install = options.install;
  // A slow winner may report after its outgoing helper timed out. A live
  // helper always owns its evidence. A legacy helper maps the previous bundle.
  if (swap && install && swap.to === options.version && swap.bundle === install.bundle &&
      (swap.profile === undefined || swap.profile === install.profile) &&
      (swap.helperPid === undefined || (Number.isSafeInteger(swap.helperPid) && swap.helperPid > 0 && swap.helperPid <= 0x7fffffff && !alive(swap.helperPid)))) {
    try {
      const report = await readRecord<{ pid: number; version: string }>(files.startedFile);
      if (report?.pid === process.pid && report.version === options.version && lockOwner(install.profile) === process.pid &&
          bundleProcesses(install.inspector, [join(install.bundle, install.executable)], process.pid).includes(process.pid) &&
          await retireBackups(options.root, install.inspector)) {
        for (const file of [files.startedFile, files.swapFile, files.script, join(options.root, "staged.json")]) {
          await rm(file, { force: true });
        }
      }
    } catch (error) { options.log?.warn(`kept update backup: ${String(error)}`); }
  }
  let rollback = await readRecord<RollbackRecord>(files.rollbackFile);
  if (rollback !== null && (!isValidVersion(rollback.failedVersion) || !isValidVersion(options.version) ||
    compareVersions(options.version, rollback.failedVersion) >= 0)) {
    await rm(files.rollbackFile, { force: true }).catch(() => undefined);
    rollback = null;
  }
  await removeEmptyStagingRoot(options.root).catch(() => undefined);
  return { rollback };
}
