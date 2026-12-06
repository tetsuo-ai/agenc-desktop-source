import { monotonicMs } from "../claimClock.js";
import { roomClaim } from "../../../../../tests/fixtures/room-agent/claim.js";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { runRoomAgent } from "./run.js";
import { notRun, runInRoom } from "../room.js";

vi.mock("../room.js", async original => ({ ...await original<typeof import("../room.js")>(), runInRoom: vi.fn() }));

it("keeps simultaneous real-money and practice executions for agent_1 on distinct disks", async () => {
  const root = await mkdtemp(join(tmpdir(), "room-overlap-"));
  const runs: string[] = [];
  const jobs: Promise<unknown>[] = [];
  const stops = [new AbortController(), new AbortController()];
  try {
    const file = { file: "image", sha256: createHash("sha256").update("test").digest("hex"), bytes: 4 };
    await writeFile(join(root, file.file), "test");
    const assets = { dir: root, kernel: "", rootfs: "", version: 5, pin: { version: 5, arch: "x86_64" as const, kernel: file, rootfs: file } };
    vi.mocked(runInRoom).mockImplementation(async (room, _cmd, _secs, _inbox, signal) => {
      runs.push(room.dir);
      await new Promise<void>(resolve => signal!.addEventListener("abort", () => resolve(), { once: true }));
      return notRun("Stopped.");
    });
    for (const [index, stop] of stops.entries()) {
      jobs.push(runRoomAgent({ roomDir: join(root, "agent_1"), agencCommand: "room-agent", seconds: 30,
        assetsDir: root, env: {}, request: "Job " + index, payCents: 10, claimSpend: roomClaim(join(root, String(index)), 10), outboxDir: null, filesPrefix: null,
        log: () => {}, signal: stop.signal }, "fake-only-test-login", { kind: "kvm", qemu: "", bwrap: "" }, assets, monotonicMs() + 30_000));
      await vi.waitFor(() => expect(runs.length).toBe(index + 1));
    }
    expect(runs[0]).not.toBe(runs[1]);
    await writeFile(join(runs[1]!, "own-result"), "practice");
    stops[0]!.abort();
    await jobs[0];
    expect(await readdir(runs[1]!)).toEqual(expect.arrayContaining(["work.img", "model.raw", "own-result"]));
    expect(await readFile(join(runs[1]!, "own-result"), "utf8")).toBe("practice");
    expect(await readdir(root)).not.toContain(runs[0]!.split("/").at(-1));
  } finally {
    for (const stop of stops) stop.abort();
    await Promise.allSettled(jobs);
    await rm(root, { recursive: true, force: true });
  }
});
