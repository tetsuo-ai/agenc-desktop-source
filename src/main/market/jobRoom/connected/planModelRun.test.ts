import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { roomClaim } from "../../../../../tests/fixtures/room-agent/claim.js";
import { monotonicMs } from "../claimClock.js";
import { notRun, openJobRoom, runInRoom } from "../room.js";
import { createCodexProxy } from "./codex/responses.js";
import { runRoomAgent } from "./run.js";

vi.mock("../room.js", async original => {
  const real = await original<typeof import("../room.js")>();
  return { ...real, runInRoom: vi.fn(), openJobRoom: vi.fn(real.openJobRoom) };
});
vi.mock("./codex/responses.js", async original => {
  const real = await original<typeof import("./codex/responses.js")>();
  return { ...real, createCodexProxy: vi.fn(real.createCodexProxy) };
});
afterEach(() => vi.clearAllMocks());

async function planJob(model?: "gpt-6-luna") {
  const root = await mkdtemp(join(tmpdir(), "plan-model-run-"));
  const file = { file: "image", sha256: createHash("sha256").update("test").digest("hex"), bytes: 4 };
  await writeFile(join(root, file.file), "test");
  const assets = { dir: root, kernel: "", rootfs: "", version: 5, pin: { version: 5, arch: "x86_64" as const, kernel: file, rootfs: file } };
  vi.mocked(runInRoom).mockResolvedValue(notRun("Stopped."));
  try {
    return await runRoomAgent({ roomDir: join(root, "agent_1"), agencCommand: "room-agent", seconds: 30, assetsDir: root, env: {},
      request: "Write a haiku.", payCents: 78, claimSpend: roomClaim(join(root, "wallet"), 78, 78, "codex-plan"), outboxDir: null,
      filesPrefix: null, log: () => {}, roomAgent: { id: "codex-plan", token: "fake-only-plan-login", ...(model && { model }) } },
    "fake-only-plan-login", { kind: "kvm", qemu: "", bwrap: "" }, assets, monotonicMs() + 30_000);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it("starts no plan job without the model its check chose", async () => {
  expect(await planJob()).toEqual({ ok: false, reason: "This job has no ChatGPT plan model checked for it." });
  expect(openJobRoom).not.toHaveBeenCalled();
  expect(createCodexProxy).not.toHaveBeenCalled();
});

it("gives the plan job's proxy the model its check chose", async () => {
  await planJob("gpt-6-luna");
  expect(openJobRoom).toHaveBeenCalledOnce();
  expect(vi.mocked(createCodexProxy).mock.calls[0]?.[0]).toBe("codex-plan");
  expect(vi.mocked(createCodexProxy).mock.calls[0]?.[5]).toMatchObject({ model: "gpt-6-luna" });
});
