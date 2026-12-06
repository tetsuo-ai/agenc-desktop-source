import { execFileSync } from "node:child_process";
import { appendFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { locateBundle, stagingRoot } from "./macBundleInstall.js";
import { alive, bundleProcesses, lockOwner } from "./macRelaunchHelper.mjs";

interface LaunchOptions {
  readonly executable: string;
  readonly version: string;
  readonly profile: string;
  readonly parentPid: number;
  readonly requestLock: () => boolean;
  readonly inspector: string;
}

function readSwap(root: string) {
  try {
    if (!lstatSync(root).isDirectory()) return null;
    return JSON.parse(readFileSync(join(root, "swap.json"), "utf8")) as {
      bundle: string; to: string; phase?: string; helperPid?: number; profile?: string;
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function executes(inspector: string, pid: number, executable: string): boolean {
  const located = locateBundle(executable);
  return !!located && realpathSync(executable) === join(realpathSync(located.bundle), located.executable) &&
    bundleProcesses(inspector, [executable], pid).includes(pid);
}

/** This runs before whenReady or updater inspection. Old helpers need the marker within 15 seconds. */
export function startMacInstance(options: LaunchOptions): boolean {
  const { executable, version, profile, parentPid, inspector } = options;
  const located = locateBundle(executable);
  const root = located && stagingRoot(located.bundle);
  try { mkdirSync(profile, { recursive: true, mode: 0o700 }); } catch { /* Electron also attempts to create its profile. */ }
  const log = (message: string): void => {
    try {
      appendFileSync(join(profile, "updates.log"), new Date().toISOString() + " info launch: " + message.replace(/\s+/g, " ") + "\n");
    } catch { /* Diagnostics cannot block startup. */ }
  };
  let parent = "unknown";
  try {
    parent = basename(execFileSync("/bin/ps", ["-p", String(parentPid), "-o", "comm="], { encoding: "utf8", timeout: 500 }).trim()) || parent;
  } catch { /* The parent might already have exited. */ }

  let swap: ReturnType<typeof readSwap> = null;
  try { if (root) swap = readSwap(root); } catch { /* Ordinary launch. */ }
  const launchdAppJob = parentPid === 1 && process.env.XPC_SERVICE_NAME?.startsWith("application.");
  const source = swap?.helperPid === parentPid ? "update helper" : launchdAppJob ? "launchd application job" : parent;
  const debug = process.argv.filter(arg => /^--remote-debugging-(port|pipe)(=|$)/.test(arg)).map(arg => arg.split("=")[0]);
  log(`version=${version} pid=${process.pid} ppid=${parentPid} source=${source} parent=${parent} bundle=${located?.bundle ?? "unknown"} debug=${debug.join(",") || "none"}`);
  const matchesSwap = () => {
    const current = root && readSwap(root);
    return !!current && current.bundle === located?.bundle && current.to === version &&
      (current.profile === undefined || current.profile === profile) && executes(inspector, process.pid, executable);
  };
  // An executable opened just before an exchange may now live in previous.
  // Consult the installed bundle's swap in either slot.
  const backupRoot = located && basename(dirname(located.bundle)) === "previous" ? dirname(dirname(located.bundle)) : null;
  const deferred = () => {
    try {
      const current = backupRoot && basename(backupRoot).endsWith("-update.noindex") ? readSwap(backupRoot) : root && readSwap(root);
      if (!current || current.profile !== profile || !current.helperPid || !Number.isSafeInteger(current.helperPid) ||
          current.helperPid <= 0 || current.helperPid > 0x7fffffff) return false;
      return (current.phase === "rollingBack" || (current.phase === "restored" && current.to === version)) && alive(current.helperPid);
    } catch { return !!swap; }
  };
  if (deferred()) return false;
  if (swap && root && located) {
    try {
      const owner = lockOwner(profile);
      const old = join(root, "previous", basename(located.bundle));
      // The old helper also runs from previous. Only its app can own the profile.
      if (owner > 0 && matchesSwap() && lstatSync(join(root, "previous")).isDirectory() && lstatSync(old).isDirectory()) {
        const stillPrevious = () => executes(inspector, owner, join(old, located.executable));
        if (stillPrevious() && lockOwner(profile) === owner) {
          process.kill(owner, "SIGTERM");
          log(`stopping previous bundle lock owner pid=${owner}`);
          const pause = new Int32Array(new SharedArrayBuffer(4));
          const wait = (ms: number) => {
            const deadline = Date.now() + ms;
            while (Date.now() < deadline && (lockOwner(profile) === owner || stillPrevious())) {
              Atomics.wait(pause, 0, 0, 50);
            }
          };
          wait(1500);
          // The old app can release its lock before it finishes tearing down.
          if (matchesSwap() && stillPrevious()) { process.kill(owner, "SIGKILL"); wait(500); }
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") log(`could not check previous lock owner: ${String(error)}`);
    }
  }
  if (deferred()) return false;
  const won = options.requestLock();
  if (won && root) {
    try {
      // A legacy helper moves the app first and writes swap.json second.
      // An independent open may already own the lock between those operations.
      const report = (): boolean => {
        if (!matchesSwap()) return false;
        const file = join(root, "started.json");
        const temp = file + "." + process.pid + ".tmp";
        writeFileSync(temp, JSON.stringify({ version, pid: process.pid }) + "\n", { mode: 0o600 });
        renameSync(temp, file);
        return true;
      };
      if (swap || lstatSync(join(root, "previous")).isDirectory()) {
        if (!report() && !swap) {
          const until = Date.now() + 120_000;
          const retry = setInterval(() => {
            if (Date.now() >= until || lockOwner(profile) !== process.pid) { clearInterval(retry); return; }
            try { if (report()) clearInterval(retry); }
            catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "ENOENT") { clearInterval(retry); log(String(error)); }
            }
          }, 100);
          retry.unref();
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") log(`could not report startup: ${String(error)}`);
    }
  }
  log(`pid=${process.pid} lock=${won ? "won" : "lost"}`);
  return won;
}
