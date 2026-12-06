/**
 * The job room downloaded while the app runs: a wallet started before is
 * told how to run jobs only at its start, and practice money cannot start
 * again without losing its marketplace. So the way to run practice jobs (and
 * this wallet's own) it gets at start must already be the room's, aimed at the
 * folder the download fills: the room's self-test refuses every claim until
 * the files arrive, and the first job after the download runs in the room,
 * with no restart (a tester's Mac real test 3, 2026-11-25, item 1).
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: {}, net: {}, Notification: class {}, safeStorage: {}, ipcMain: { handle: () => undefined } }));

import { comingJobRoom, coreEarnExecutor, earnExecutorFor, jobRoomAvailability } from "./marketBoot.js";
import { downloadRoomFiles, pinnedRoomFiles } from "./jobRoomFiles.js";
import type { EarnExecutorConfig } from "./marketHost.js";
import { recordRoomProgram } from "./roomProgramRecord.fixture.js";

const made: string[] = [];
const servers: Array<ReturnType<typeof createServer>> = [];
afterEach(async () => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

async function computer() {
  const profile = mkdtempSync(join(tmpdir(), "agenc-room-later-"));
  made.push(profile);
  const bytes = Buffer.from("a local room fixture");
  const files = createServer((_req, res) => res.end(bytes));
  servers.push(files);
  await new Promise<void>((resolve) => files.listen(0, "127.0.0.1", resolve));
  const env = { AGENC_JOB_ROOM_FILES_URL: `http://127.0.0.1:${(files.address() as AddressInfo).port}/` };
  const entry = (file: string) => ({ file, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  const pin = pinnedRoomFiles("x64", env, { x86_64: { version: 3, arch: "x86_64", kernel: entry("vmlinuz"), rootfs: entry("rootfs.squashfs") }, aarch64: null })!;
  mkdirSync(join(profile, "vendor"));
  // The room program, as far as this test needs it: its self-test holds only with the system files in place.
  writeFileSync(join(profile, "vendor", "agenc-job-room.mjs"), [
    'import { existsSync } from "node:fs";',
    'import { join } from "node:path";',
    "const [mode, ...rest] = process.argv.slice(2);",
    'if (mode === "self-test") process.exit(existsSync(join(rest[0], "manifest.json")) ? 0 : 1);',
    'if (mode === "job") { if (!existsSync(join(rest[3], "manifest.json"))) process.exit(1); process.stdout.write("done in the room\\n"); process.exit(0); }',
    "process.exit(64);",
  ].join("\n"));
  recordRoomProgram(join(profile, "vendor", "agenc-job-room.mjs"));
  const options = {
    platform: "linux" as const, arch: "x64", appPath: profile, resourcesPath: profile, isPackaged: false, userDataPath: profile, env, pin,
    managedSettings: () => null, findHost: () => undefined,
  };
  const rooms = join(profile, "market-jobs");
  mkdirSync(rooms, { mode: 0o700 });
  /** How the app builds a job's way to run now (marketBoot's `earnExecutor`). */
  const executorNow = (strangers: boolean): EarnExecutorConfig | null => {
    const room = jobRoomAvailability(options);
    return earnExecutorFor({ strangers }, room.available ? room.place : null,
      (place) => coreEarnExecutor(process.execPath, rooms, process.execPath, "linux", place), comingJobRoom(options, room));
  };
  const download = () => downloadRoomFiles({ pin, userDataPath: profile, fetch, onProgress: () => undefined });
  return { profile, options, executorNow, download, rooms };
}

const run = (argv: readonly string[]) => spawnSync(argv[0]!, argv.slice(1), { encoding: "utf8" });
const fill = (argv: readonly string[], rooms: string) => argv.map((part) => part
  .replaceAll("{agent}", "agent_1").replaceAll("{outbox}", "").replaceAll("{files}", "").replaceAll("{pay}", "")
  .replaceAll("{requestSource}", "external").replaceAll("{prompt}", "Write a haiku about the sea").replaceAll("{rooms}", rooms));

describe("the job room downloaded while the app runs", () => {
  it("gives a wallet started before the download the room's way to run jobs, which works once the files arrive", async () => {
    const { options, executorNow, download, rooms } = await computer();
    expect(jobRoomAvailability(options)).toMatchObject({ available: false, canDownload: true });
    // What practice money is started with, before the room is here.
    const atStart = executorNow(false)!;
    expect(atStart).toMatchObject({ jobRoom: true, isolatedJobRoom: true, argv: expect.arrayContaining(["job"]) });
    // No job is taken yet: the room's own check refuses.
    expect(run(atStart.readiness!.argv).status).toBe(1);
    // Strangers' jobs still get no way to run at all without the room.
    expect(executorNow(true)).toBeNull();

    await download();
    expect(jobRoomAvailability(options)).toMatchObject({ available: true });
    // The same way to run jobs as a wallet started now: nothing needs to start again.
    expect(executorNow(false)).toEqual(atStart);
    expect(executorNow(true)).toEqual(atStart);
    expect(run(atStart.readiness!.argv).status).toBe(0);
    const job = run(fill(atStart.argv, rooms));
    expect(job.status).toBe(0);
    expect(job.stdout).toBe("done in the room\n");
  });

  it("keeps the way to run practice jobs without a room where the room cannot be downloaded", async () => {
    const { options, rooms } = await computer();
    const fixed = { ...options, pin: null };
    const room = jobRoomAvailability(fixed);
    expect(room).toMatchObject({ available: false });
    expect(comingJobRoom(fixed, room)).toBeNull();
    const executor = earnExecutorFor({ strangers: false }, null,
      (place) => coreEarnExecutor(process.execPath, rooms, process.execPath, "linux", place), comingJobRoom(fixed, room))!;
    expect(executor.jobRoom).toBeUndefined();
    expect(executor.argv).toContain("-e");
  });
});
