#!/usr/bin/env node

/**
 * Create a DMG from an already signed .app for local installer smoke tests.
 * Release DMGs still come from electron-builder after Developer ID signing
 * and notarization; this helper never pretends an ad-hoc build is releasable.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { basename, resolve } from "node:path";

function fail(message) {
  throw new Error(message);
}

function run(command, args) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 180_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    fail(
      `${basename(command)} ${args.join(" ")} failed (${result.status})\n` +
        `${result.stdout ?? ""}${result.stderr ?? ""}`,
    );
  }
}

function parseArguments(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if ((key !== "--app" && key !== "--output") || index + 1 >= argv.length) {
      fail(`Unknown argument: ${key}`);
    }
    values[key.slice(2)] = argv[index + 1];
    index += 1;
  }
  return values;
}

if (process.platform !== "darwin") fail("DMG creation requires macOS");
const values = parseArguments(process.argv.slice(2));
const appPath = resolve(values.app ?? "dist/mac-arm64/AgenC.app");
const outputPath = resolve(values.output ?? "dist/AgenC-0.1.0-arm64-local.dmg");
if (!appPath.endsWith(".app") || !existsSync(appPath)) fail(`App not found: ${appPath}`);
if (!outputPath.endsWith(".dmg")) fail(`Output must be a DMG: ${outputPath}`);

run("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath]);
const staging = mkdtempSync("/tmp/agenc-dmg-stage-");
try {
  const stagedApp = resolve(staging, basename(appPath));
  run("/usr/bin/ditto", [appPath, stagedApp]);
  symlinkSync("/Applications", resolve(staging, "Applications"));
  run("/usr/bin/hdiutil", [
    "create",
    "-volname",
    `AgenC ${JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version}`,
    "-srcfolder",
    staging,
    "-ov",
    "-format",
    "UDZO",
    outputPath,
  ]);
} finally {
  rmSync(staging, { recursive: true, force: true });
}

console.log(`local macOS DMG created: ${outputPath}`);
