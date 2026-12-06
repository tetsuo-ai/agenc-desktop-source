import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync, utimesSync, openSync, closeSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { buildSync } from "esbuild";
import { expect, it } from "vitest";
import { reclaimAbandonedChecks } from "../../earnReadiness.js";

it("reclaims a killed executor's private disks while preserving a live owner's room", async () => {
  const dir = mkdtempSync(join(tmpdir(), "job-owner-"));
  const script = join(dir, "runner.cjs");
  buildSync({ stdin: { contents: `
    import { openJobRoom } from "./src/main/market/jobRoom/room.ts";
    import { writeFileSync } from "node:fs";
    const dir = process.argv[2];
    const file = { file: "base", bytes: 4, sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08" };
    openJobRoom({kind:"kvm"}, {dir, pin:{kernel:file,rootfs:file}}, dir+"/agent_1").then(room => {
      writeFileSync(room.dir+"/model.raw", "stand-in traffic");
      process.send(room.dir);
      setInterval(()=>{}, 1000);
    });`, resolveDir: process.cwd() }, outfile: script, platform: "node", bundle: true });
  writeFileSync(join(dir, "base"), "test");
  const child = spawn(process.execPath, [script, dir], {stdio: ["ignore","ignore","inherit","ipc"]});
  try {
    const [run] = await once(child, "message") as [string];
    expect(reclaimAbandonedChecks(dir)).not.toContain(basename(run));
    expect(readFileSync(join(run, "model.raw"), "utf8")).toBe("stand-in traffic");
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
    expect(reclaimAbandonedChecks(dir)).toContain(basename(run));
    expect(existsSync(run)).toBe(false);
    const older = join(dir, "agent_1-run-Legacy");
    mkdirSync(older);
    expect(reclaimAbandonedChecks(dir)).toEqual([]);
    const disk = join(older, "work.img");
    writeFileSync(disk, "stand-in");
    const fd = openSync(disk, "r");
    const old = new Date(1000);
    utimesSync(older, old, old);
    try { expect(reclaimAbandonedChecks(dir)).toEqual([]); }
    finally { closeSync(fd); }
    expect(reclaimAbandonedChecks(dir)).toEqual([basename(older)]);
    mkdirSync(older);
    utimesSync(older, 1, 1);
    expect(reclaimAbandonedChecks(dir)).toEqual([basename(older)]);
  } finally { child.kill(); rmSync(dir, { recursive: true, force: true }); }
});
