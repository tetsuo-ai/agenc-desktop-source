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
  /** How long to wait for programs of either bundle to quit after the app did. Default 30 seconds. */
  readonly busyWaitMs?: number;
  /** Where the helper writes what held the update. Default: held.json in the staging folder. */
  readonly heldFile?: string;
  /** Reads a process's parent and executable. Default /bin/ps; a lab can name a fake. */
  readonly ps?: string;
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

/** One program that still ran from a bundle when the helper gave up. Never arguments or environment. */
export interface HeldProgram {
  readonly pid: number;
  readonly ppid: number;
  /** The executable's path relative to its bundle. */
  readonly executable: string;
  /** The parent's kernel program name. */
  readonly parent: string;
  readonly kind: "agent" | "other";
}

/** Written when the update stayed staged because a program still ran from the bundle. */
export interface HeldRecord {
  readonly version: string;
  readonly from: string;
  readonly kinds: readonly ("agent" | "other" | "unknown")[];
  readonly holders: readonly HeldProgram[];
  readonly at: string;
}

const HELD_KINDS = ["agent", "other", "unknown"] as const;
const MAX_HOLDERS = 20;

function safeText(value: unknown, max = 64): string {
  return typeof value === "string" ? value.replace(/[^A-Za-z0-9 ._()/-]/g, "").slice(0, max) : "";
}

function pidField(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 0x7fffffff ? value : 0;
}

/** Reads what the helper left, whatever is in the file: known kinds, at most 20 short holders, plain strings. */
export function cleanHeldRecord(value: unknown): HeldRecord | null {
  if (value === null || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.version !== "string" || !isValidVersion(raw.version)) return null;
  const kinds = Array.isArray(raw.kinds) ? HELD_KINDS.filter(kind => (raw.kinds as unknown[]).includes(kind)) : [];
  const holders = (Array.isArray(raw.holders) ? raw.holders.slice(0, MAX_HOLDERS) : []).flatMap((entry: unknown): HeldProgram[] => {
    if (entry === null || typeof entry !== "object") return [];
    const item = entry as Record<string, unknown>;
    const pid = pidField(item.pid);
    if (pid === 0 && item.pid !== 0) return [];
    return [{ pid, ppid: pidField(item.ppid), executable: safeText(item.executable) || "unknown", parent: safeText(item.parent) || "unknown",
      kind: item.kind === "agent" ? "agent" : "other" }];
  });
  return { version: raw.version, from: typeof raw.from === "string" && isValidVersion(raw.from) ? raw.from : "", kinds, holders,
    at: typeof raw.at === "string" ? raw.at.replace(/[^0-9TZ:.-]/g, "").slice(0, 40) : "" };
}

/** The one plain line the app shows after an update stayed staged. */
export function heldMessage(held: Pick<HeldRecord, "kinds">): string {
  if (held.kinds.length === 1 && held.kinds[0] === "agent") {
    return "The update did not install because an agent connected to Market was still using AgenC. " +
      "Close that agent's session, then relaunch to try again.";
  }
  if (held.kinds.length === 1 && held.kinds[0] === "unknown") {
    return "The update did not install because AgenC could not check which programs were still using it. Relaunch to try again.";
  }
  return "The update did not install because a program was still using AgenC. Relaunch to try again.";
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
  readonly swapFile: string; readonly startedFile: string; readonly rollbackFile: string; readonly heldFile: string;
  readonly previous: string; readonly failed: string; readonly script: string;
} {
  return {
    swapFile: join(root, "swap.json"),
    startedFile: join(root, "started.json"),
    rollbackFile: join(root, "rollback.json"),
    heldFile: join(root, "held.json"),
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
}): Promise<{ readonly rollback: RollbackRecord | null; readonly held: HeldRecord | null }> {
  if (!(await lstat(resolve(options.root)).catch(() => null))?.isDirectory()) return { rollback: null, held: null };
  const files = relaunchFiles(options.root);
  // Read once, then removed: the line shows for this launch, and a later install starts clean.
  const heldRecord = await readRecord<HeldRecord>(files.heldFile);
  await rm(files.heldFile, { force: true }).catch(() => undefined);
  const cleaned = cleanHeldRecord(heldRecord);
  const held = cleaned !== null && isValidVersion(options.version) && compareVersions(cleaned.version, options.version) > 0 ? cleaned : null;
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
  return { rollback, held };
}
