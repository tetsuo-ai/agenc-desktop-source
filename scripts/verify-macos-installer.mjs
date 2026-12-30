#!/usr/bin/env node

/**
 * Mount a macOS DMG, copy its app as a user would, and run the hermetic
 * distribution verifier against that installed copy. This catches packaging
 * mistakes that an in-place app-directory smoke cannot see.
 */

import { verifyMessagesHelper } from "./stage-messages-helper.mjs";
import { assertReleaseAppSwitches, checkPackedPlanSwitch } from "./plan-paid-jobs.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function fail(message) {
  throw new Error(message);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 180_000,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    fail(
      `${basename(command)} ${args.join(" ")} failed (${result.status})\n` +
        `${result.stdout ?? ""}${result.stderr ?? ""}`,
    );
  }
  return result;
}

function parseArguments(argv) {
  let dmgPath = "";
  let allowAdhoc = false;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--allow-adhoc") {
      allowAdhoc = true;
      continue;
    }
    if (argv[index] !== "--dmg" || index + 1 >= argv.length) {
      fail(`Unknown argument: ${argv[index]}`);
    }
    dmgPath = argv[index + 1];
    index += 1;
  }
  return { dmgPath, allowAdhoc };
}

function defaultDmg() {
  const dist = resolve("dist");
  if (!existsSync(dist)) return "";
  const candidates = readdirSync(dist)
    .filter((name) => name.endsWith(".dmg") && !name.endsWith("-test.dmg"))
    .map((name) => join(dist, name));
  const architecture = process.arch === "arm64" ? "arm64" : "x64";
  return candidates.find((path) => path.toLowerCase().includes(architecture)) ?? candidates[0] ?? "";
}

if (process.platform !== "darwin") {
  fail("The macOS installer verifier must run on macOS");
}

const arguments_ = parseArguments(process.argv.slice(2));
const dmgPath = resolve(arguments_.dmgPath || defaultDmg());
if (!dmgPath.endsWith(".dmg") || !existsSync(dmgPath)) {
  fail(`A DMG was not found${dmgPath ? ` at ${dmgPath}` : " under dist/"}`);
}

// Keep both the mount point and installed copy short enough that the clean
// HOME created by the nested verifier can still host a Unix daemon socket.
const root = mkdtempSync("/tmp/agenc-installer-smoke-");
const mountPath = join(root, "mount");
const installPath = join(root, "Applications");
mkdirSync(mountPath);
mkdirSync(installPath);
let mounted = false;

try {
  run("/usr/bin/hdiutil", ["verify", dmgPath]);
  run("/usr/bin/hdiutil", [
    "attach",
    "-nobrowse",
    "-readonly",
    "-mountpoint",
    mountPath,
    dmgPath,
  ]);
  mounted = true;

  const applications = readdirSync(mountPath, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.endsWith(".app"));
  if (applications.length !== 1) {
    fail(`Expected one .app in ${dmgPath}; found ${applications.length}`);
  }
  const sourceApp = join(mountPath, applications[0].name);
  const resources = join(sourceApp, "Contents", "Resources");
  verifyMessagesHelper({ resourcesDirectory: resources, target: `darwin-${process.arch}` });
  if (basename(dmgPath).endsWith("-test.dmg")) {
    if (process.env.AGENC_ALLOW_NON_MAIN_BUILD !== "1") fail("Choose a release installer.");
    checkPackedPlanSwitch(resources);
  } else assertReleaseAppSwitches(resources);
  const installedApp = join(installPath, applications[0].name);
  run("/usr/bin/ditto", [sourceApp, installedApp]);

  const verifier = fileURLToPath(new URL("./verify-macos-distribution.mjs", import.meta.url));
  const verifierEnvironment = { ...process.env };
  if (arguments_.allowAdhoc) {
    delete verifierEnvironment.REQUIRE_DEVELOPER_ID;
    delete verifierEnvironment.REQUIRE_NOTARIZED;
  } else {
    verifierEnvironment.REQUIRE_DEVELOPER_ID = "1";
    verifierEnvironment.REQUIRE_NOTARIZED = "1";
  }
  run(process.execPath, [verifier, "--app", installedApp], {
    cwd: process.cwd(),
    env: verifierEnvironment,
    stdio: "inherit",
  });
  console.log(
    `${arguments_.allowAdhoc ? "Local ad-hoc" : "Developer ID + notarized"} ` +
      `macOS installer verification passed: ${dmgPath}`,
  );
} finally {
  if (mounted) {
    const detached = spawnSync("/usr/bin/hdiutil", ["detach", mountPath], {
      encoding: "utf8",
      timeout: 30_000,
    });
    if (detached.status !== 0) {
      spawnSync("/usr/bin/hdiutil", ["detach", "-force", mountPath], {
        encoding: "utf8",
        timeout: 30_000,
      });
    }
  }
  rmSync(root, { recursive: true, force: true });
}
