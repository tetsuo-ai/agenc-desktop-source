#!/usr/bin/env node

import { spawnSync } from "node:child_process";

const script = process.platform === "darwin"
  ? "dist:mac"
  : process.platform === "linux"
    ? "dist:linux"
    : process.platform === "win32"
      ? "dist:win"
      : null;

if (script === null) {
  throw new Error(`No AgenC Desktop distribution target is configured for ${process.platform}`);
}

const executable = process.platform === "win32" ? "npm.cmd" : "npm";
const result = spawnSync(executable, ["run", script], {
  cwd: process.cwd(),
  env: process.env,
  stdio: "inherit",
  shell: false,
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
