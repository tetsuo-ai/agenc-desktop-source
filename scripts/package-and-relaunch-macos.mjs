#!/usr/bin/env node

/**
 * Build and relaunch a local macOS app without mutating the bundle that is
 * currently executing. The package is assembled and verified in a unique
 * directory next to dist/, then promoted with a same-filesystem rename.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  createAppPromotion,
  defaultMacAppPath,
  executableMarker,
  findSingleStagedApp,
  parseLsofTextPaths,
  parsePackageRelaunchArguments,
  parseProcessListing,
  runPackageRelaunchWorkflow,
} from "./macos-package-relaunch-lib.mjs";

const PROJECT_ROOT = resolve(import.meta.dirname, "..");
const COMMAND_TIMEOUT_MS = 10 * 60_000;
const EXIT_TIMEOUT_MS = 10_000;
const LAUNCH_SETTLE_MS = 750;

function fail(message) {
  throw new Error(message);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: PROJECT_ROOT,
    env: process.env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: COMMAND_TIMEOUT_MS,
    stdio: "inherit",
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    fail(`${basename(command)} ${args.join(" ")} failed (${result.status})`);
  }
  return result;
}

function commandResult(command, args) {
  const result = spawnSync(command, args, {
    cwd: PROJECT_ROOT,
    env: process.env,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    timeout: 15_000,
  });
  if (result.error) throw result.error;
  return result;
}

function requiredCommandOutput(command, args) {
  const result = commandResult(command, args);
  if (result.status !== 0) {
    fail(
      `${basename(command)} ${args.join(" ")} failed (${result.status})\n${result.stderr ?? ""}`,
    );
  }
  return result.stdout ?? "";
}

function processExecutesTarget(pid, targetExecutable) {
  const result = commandResult("/usr/sbin/lsof", [
    "-a",
    "-p",
    String(pid),
    "-d",
    "txt",
    "-Fn",
  ]);
  // lsof exits 1 if the PID disappeared between ps and inspection, or if it
  // has no matching text descriptor. Either case means it is not proven to be
  // the target and therefore must not be signalled.
  if (result.status === 1) return false;
  if (result.status !== 0) {
    fail(`Could not inspect process ${pid} with lsof (${result.status})`);
  }
  return parseLsofTextPaths(result.stdout ?? "")
    .some((path) => resolve(path) === targetExecutable);
}

function findTargetProcesses(targetApp) {
  if (!existsSync(targetApp)) return [];
  const productName = basename(targetApp, ".app");
  const executable = resolve(targetApp, "Contents", "MacOS", productName);
  if (!existsSync(executable)) return [];
  const marker = executableMarker(targetApp);
  const listing = parseProcessListing(
    requiredCommandOutput("/bin/ps", ["-axo", "pid=,command="]),
  );
  return listing
    .filter(({ pid, command }) => pid !== process.pid && command.includes(marker))
    .filter(({ pid }) => processExecutesTarget(pid, executable))
    .map(({ pid }) => pid);
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error?.code === "ESRCH") return false;
    throw error;
  }
}

async function waitForExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await new Promise((accept) => setTimeout(accept, 100));
  }
  return !isAlive(pid);
}

async function stopTargetProcesses(targetApp) {
  const productName = basename(targetApp, ".app");
  const targetExecutable = resolve(targetApp, "Contents", "MacOS", productName);
  const pids = findTargetProcesses(targetApp);
  for (const pid of pids) {
    if (processExecutesTarget(pid, targetExecutable)) process.kill(pid, "SIGTERM");
  }
  for (const pid of pids) {
    if (await waitForExit(pid, EXIT_TIMEOUT_MS)) continue;
    // Revalidate the executable immediately before escalating. This prevents a
    // recycled PID or another AgenC checkout from ever being killed.
    if (processExecutesTarget(pid, targetExecutable)) process.kill(pid, "SIGKILL");
    if (!await waitForExit(pid, 2_000) && processExecutesTarget(pid, targetExecutable)) {
      fail(`Target app process ${pid} did not exit`);
    }
  }
  return pids;
}

function launchApp(targetApp, appArguments) {
  const productName = basename(targetApp, ".app");
  const executable = resolve(targetApp, "Contents", "MacOS", productName);
  if (!existsSync(executable)) fail(`Packaged app executable is missing: ${executable}`);
  return new Promise((accept, reject) => {
    const child = spawn(executable, appArguments, {
      cwd: PROJECT_ROOT,
      env: process.env,
      detached: true,
      stdio: "ignore",
    });
    child.once("error", reject);
    child.once("spawn", () => {
      const earlyExit = (code, signal) => {
        reject(new Error(`Relaunched app exited immediately (${code ?? signal})`));
      };
      child.once("exit", earlyExit);
      setTimeout(() => {
        child.removeListener("exit", earlyExit);
        child.unref();
        accept(child.pid);
      }, LAUNCH_SETTLE_MS);
    });
  });
}

if (process.platform !== "darwin") fail("Safe package and relaunch requires macOS");
const arguments_ = parsePackageRelaunchArguments(process.argv.slice(2));
if (arguments_.arch !== process.arch) {
  fail(`Cannot relaunch a ${arguments_.arch} build from a ${process.arch} Node process`);
}

const targetApp = resolve(
  arguments_.target || defaultMacAppPath(PROJECT_ROOT, arguments_.arch),
);
if (!targetApp.endsWith(".app")) fail(`Target must be an .app bundle: ${targetApp}`);

const distRoot = resolve(PROJECT_ROOT, "dist");
const targetWithinDist = relative(distRoot, targetApp);
if (
  targetWithinDist === "" ||
  targetWithinDist === ".." ||
  targetWithinDist.startsWith(`..${sep}`) ||
  isAbsolute(targetWithinDist)
) {
  fail(`Target must stay inside ${distRoot}`);
}
mkdirSync(distRoot, { recursive: true });
mkdirSync(dirname(targetApp), { recursive: true });
const stagingOutput = mkdtempSync(join(distRoot, ".agenc-package-stage-"));

try {
  const result = await runPackageRelaunchWorkflow({
    buildRenderer() {
      run(resolve(PROJECT_ROOT, "node_modules", ".bin", "electron-vite"), ["build"]);
    },
    packageApp() {
      run(resolve(PROJECT_ROOT, "node_modules", ".bin", "electron-builder"), [
        "--mac",
        `--${arguments_.arch}`,
        "--dir",
        `--config.directories.output=${stagingOutput}`,
      ], {
        // This command builds a local app to relaunch, never a release artifact.
        env: {
          ...process.env,
          AGENC_ALLOW_NON_MAIN_BUILD: "1",
          ...(arguments_.adhocSign ? { CSC_IDENTITY_AUTO_DISCOVERY: "false" } : {}),
        },
      });
    },
    locateStagedApp() {
      return findSingleStagedApp(stagingOutput);
    },
    signStagedApp(stagedApp) {
      if (!arguments_.adhocSign) return;
      console.log(`[package-relaunch] ad-hoc signing staged app: ${stagedApp}`);
      run("/usr/bin/codesign", [
        "--force",
        "--deep",
        "--sign",
        "-",
        "--timestamp=none",
        "--options",
        "runtime",
        "--entitlements",
        resolve(PROJECT_ROOT, "build", "entitlements.mac.plist"),
        stagedApp,
      ]);
    },
    verifyStagedApp(stagedApp) {
      console.log(`[package-relaunch] verifying staged app: ${stagedApp}`);
      run(process.execPath, [
        resolve(PROJECT_ROOT, "scripts", "verify-macos-distribution.mjs"),
        "--app",
        stagedApp,
      ]);
    },
    async stopTargetApp() {
      const stopped = await stopTargetProcesses(targetApp);
      if (stopped.length > 0) {
        console.log(`[package-relaunch] stopped target process${stopped.length === 1 ? "" : "es"}: ${stopped.join(", ")}`);
      }
      return stopped;
    },
    promoteStagedApp(stagedApp) {
      return createAppPromotion(stagedApp, targetApp);
    },
    launchTargetApp() {
      return launchApp(targetApp, arguments_.appArguments);
    },
  });
  console.log(`[package-relaunch] launched ${targetApp} (pid ${result.launchedPid})`);
} finally {
  if (arguments_.keepStaging) {
    console.log(`[package-relaunch] staging retained: ${stagingOutput}`);
  } else if (existsSync(stagingOutput)) {
    rmSync(stagingOutput, { recursive: true, force: true });
  }
}
