import {
  existsSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const SUPPORTED_ARCHITECTURES = new Set(["arm64", "x64"]);

export function parsePackageRelaunchArguments(argv, environment = process.env) {
  const values = {
    arch: process.arch,
    target: "",
    keepStaging: false,
    adhocSign: environment.CSC_IDENTITY_AUTO_DISCOVERY === "false",
    appArguments: [],
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--app-args") {
      values.appArguments = argv.slice(index + 1);
      break;
    }
    if (argument === "--arch" || argument === "--target") {
      const value = argv[index + 1];
      if (!value) throw new Error(`${argument} requires a value`);
      values[argument === "--arch" ? "arch" : "target"] = value;
      index += 1;
      continue;
    }
    if (argument === "--keep-staging") {
      values.keepStaging = true;
      continue;
    }
    if (argument === "--adhoc-sign") {
      values.adhocSign = true;
      continue;
    }
    throw new Error(`Unknown argument: ${argument}`);
  }

  if (!SUPPORTED_ARCHITECTURES.has(values.arch)) {
    throw new Error(`Unsupported macOS architecture: ${values.arch}`);
  }
  return values;
}

export async function runPackageRelaunchWorkflow(operations) {
  await operations.buildRenderer();
  await operations.packageApp();
  const stagedApp = await operations.locateStagedApp();
  await operations.signStagedApp(stagedApp);
  await operations.verifyStagedApp(stagedApp);
  const stoppedProcesses = await operations.stopTargetApp();
  const promotion = await operations.promoteStagedApp(stagedApp);
  let launchedPid;
  try {
    launchedPid = await operations.launchTargetApp();
  } catch (error) {
    promotion.rollback();
    throw error;
  }
  promotion.commit();
  return { stagedApp, stoppedProcesses, launchedPid };
}

export function defaultMacAppPath(projectRoot, arch) {
  if (!SUPPORTED_ARCHITECTURES.has(arch)) {
    throw new Error(`Unsupported macOS architecture: ${arch}`);
  }
  const outputDirectory = arch === "arm64" ? "mac-arm64" : "mac";
  return join(resolve(projectRoot), "dist", outputDirectory, "AgenC.app");
}

function collectAppBundles(root, depth, result) {
  if (depth < 0 || !existsSync(root)) return;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const entryPath = join(root, entry.name);
    if (entry.name.endsWith(".app")) {
      result.push(entryPath);
      continue;
    }
    collectAppBundles(entryPath, depth - 1, result);
  }
}

export function findSingleStagedApp(stagingOutput) {
  const candidates = [];
  collectAppBundles(resolve(stagingOutput), 2, candidates);
  if (candidates.length !== 1) {
    throw new Error(
      `Expected one staged .app under ${stagingOutput}, found ${candidates.length}`,
    );
  }
  return candidates[0];
}

export function parseProcessListing(output) {
  const processes = [];
  for (const line of output.split("\n")) {
    const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    processes.push({ pid: Number(match[1]), command: match[2] });
  }
  return processes;
}

export function parseLsofTextPaths(output) {
  return output
    .split("\n")
    .filter((line) => line.startsWith("n") && line.length > 1)
    .map((line) => line.slice(1));
}

export function executableMarker(appPath) {
  const productName = basename(appPath, ".app");
  return `${basename(appPath)}/Contents/MacOS/${productName}`;
}

export function createAppPromotion(stagedApp, targetApp, options = {}) {
  const source = resolve(stagedApp);
  const target = resolve(targetApp);
  if (!source.endsWith(".app") || !target.endsWith(".app")) {
    throw new Error("Both staged and target paths must be .app bundles");
  }
  if (!existsSync(source) || !statSync(source).isDirectory()) {
    throw new Error(`Staged app does not exist: ${source}`);
  }
  if (basename(source) !== basename(target)) {
    throw new Error("The staged and target app bundle names do not match");
  }
  if (!existsSync(dirname(target)) || !statSync(dirname(target)).isDirectory()) {
    throw new Error(`Target directory does not exist: ${dirname(target)}`);
  }
  if (statSync(source).dev !== statSync(dirname(target)).dev) {
    throw new Error("Staged and target apps must be on the same filesystem");
  }

  const rename = options.rename ?? renameSync;
  const remove = options.remove ?? ((path) => rmSync(path, { recursive: true, force: true }));
  const suffix = options.suffix ?? `${process.pid}-${randomUUID()}`;
  const backup = existsSync(target)
    ? join(dirname(target), `.${basename(target)}.previous-${suffix}`)
    : "";

  if (backup) rename(target, backup);
  try {
    // The complete, already verified bundle becomes visible at its stable path
    // in one same-filesystem rename. No process can observe a partially copied
    // node_modules tree.
    rename(source, target);
  } catch (error) {
    if (backup) rename(backup, target);
    throw error;
  }

  let settled = false;
  return {
    target,
    backup,
    commit() {
      if (settled) return;
      if (backup) remove(backup);
      settled = true;
    },
    rollback() {
      if (settled) return;
      if (backup) {
        rename(target, source);
        rename(backup, target);
      } else {
        rename(target, source);
      }
      settled = true;
    },
  };
}
