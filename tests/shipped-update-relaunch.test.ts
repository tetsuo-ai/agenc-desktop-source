import { spawnSync } from "node:child_process";
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { buildSync } from "esbuild";
import { expect, it } from "vitest";

// These helpers are the embedded Node programs from Desktop 63e11bc0.
it.each(["mac", "deb"])("checks the 0.1.25 %s relaunch with both launch modes", async platform => {
  const root = mkdtempSync(join(tmpdir(), "shipped-relaunch-"));
  try {
    const boot = join(root, "boot.cjs");
    buildSync({ platform: "node", bundle: true, outfile: boot, stdin: { resolveDir: process.cwd(), contents: `
      import { rejectsDebugLaunch } from "./src/main/launchSnapshot";
      import { writeFileSync } from "node:fs";
      const [, , marker, started] = process.argv;
      const rejected = rejectsDebugLaunch(true, process.argv.slice(2), () => false);
      writeFileSync(marker, rejected ? "rejected" : "started");
      if (rejected) process.exit(1);
      writeFileSync(started, JSON.stringify({ version: "0.1.26", pid: process.pid }));
    ` } });
    for (const debug of [false, true]) {
      const folder = join(root, String(debug)), bundle = join(folder, "AgenC.app"), stage = join(folder, ".AgenC-update.noindex");
      const staged = join(stage, "staged/AgenC.app"), marker = join(folder, "guard"), startedFile = join(stage, "started.json");
      const executable = "Contents/MacOS/AgenC";
      for (const app of [bundle, staged]) {
        mkdirSync(dirname(join(app, executable)), { recursive: true });
        copyFileSync(process.execPath, join(app, executable), constants.COPYFILE_FICLONE);
      }
      const params = {
        bundle, staged, pid: 2147483647, version: "0.1.26", cwd: folder, env: {}, log: join(folder, "updates.log"),
        argv: [boot, marker, startedFile, ...(debug ? ["--remote-debugging-port=0"] : [])],
        executable: platform === "mac" ? executable : process.execPath, fromVersion: "0.1.25", toVersion: "0.1.26",
        previous: join(stage, "previous/AgenC.app"), failed: join(stage, "failed/AgenC.app"),
        swapFile: join(stage, "swap.json"), startedFile, rollbackFile: join(stage, "rollback.json"),
        cleanup: [], waitExitMs: 2000, confirmMs: 3000, graceMs: 100,
      };
      const run = spawnSync(process.execPath, [resolve("tests/fixtures/shipped-025", platform + "-relaunch.cjs")],
        { input: JSON.stringify(params), env: {}, timeout: 8000 });
      expect(run.status).toBe(platform === "mac" && debug ? 1 : 0);
      await expect.poll(() => existsSync(marker) && readFileSync(marker, "utf8")).toBe(debug ? "rejected" : "started");
      if (platform === "mac") expect(existsSync(params.rollbackFile)).toBe(debug);
    }
    // The runbook is private and is not in the public source.
    const runbook = resolve("docs/installer-release-runbook.md");
    if (existsSync(runbook)) expect(readFileSync(runbook, "utf8")).toContain("Launch 0.1.25 normally before updating.");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
