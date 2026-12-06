import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const core = vi.hoisted(() => ({ prompt: vi.fn(), request: vi.fn(async () => ({})), stopAgent: vi.fn(async () => {}) }));
vi.mock("../../../vendor/agenc-sdk/index.js", async original => ({
  ...await original<object>(),
  connect: async () => ({
    spawnAgent: async () => ({ agentId: "worker" }),
    attachAgent: async () => ({ session: { sessionId: "turn", prompt: core.prompt } }),
    agentLogs: async () => ({}), request: core.request, stopAgent: core.stopAgent, close: async () => {},
  }),
}));
vi.mock("./room.js", async original => ({
  ...await original<object>(),
  readyRoomHost: async () => ({ kind: "kvm" }), loadRoomAssets: async () => ({}),
  openJobRoom: async () => ({}), closeJobRoom: async () => {},
}));
vi.mock("./coreRecord.js", async original => ({
  ...await original<object>(),
  noteJob: async () => ({ file: "unused", record: {} }), noteAgent: async () => ({}),
  settleEarlierJobs: async () => [], keptInOwnFolder: () => true, settle: async () => true,
}));
vi.mock("./probe.js", () => ({ roomSelfTest: async () => ({ ok: true, ms: 1, checks: [] }) }));
vi.mock("./toolServer.js", () => ({ ROOM_SERVER_NAME: "room", ROOM_TOOL_DISPATCH_NAME: "tool",
  startRoomToolServer: async () => ({ endpoint: "http://localhost", token: "test", close: async () => {} }) }));

import { runJob } from "./job.js";

describe("chosen room shutdown", () => {
  it("cancels a running Core prompt and terminates the session and agent before returning", async () => {
    const dir = await mkdtemp(join(tmpdir(), "chosen-turn-"));
    const off = new AbortController();
    let started!: () => void;
    const inTurn = new Promise<void>(resolve => { started = resolve; });
    let cancelled = false;
    core.prompt.mockImplementation((_message, { signal }: { signal: AbortSignal }) => ({
      async *[Symbol.asyncIterator]() {
        started();
        await new Promise<void>(resolve => signal.addEventListener("abort", () => { cancelled = true; resolve(); }, { once: true }));
      },
      result: async () => ({ finalMessage: "discarded", stopReason: "completed", exitCode: 0 }),
    }));
    try {
      const work = runJob({ roomDir: dir, agencCommand: "/fake/agenc", assetsDir: dir, seconds: 60, request: "Answer",
        outboxDir: null, filesPrefix: null, payCents: 10, env: { AGENC_HOME: dir }, log() {}, signal: off.signal });
      await inTurn;
      off.abort();
      expect(await work).toMatchObject({ ok: false });
      expect(cancelled).toBe(true);
      expect(core.request).toHaveBeenCalledWith("session.terminate", { sessionId: "turn", reason: "job finished" });
      expect(core.stopAgent).toHaveBeenCalledWith("worker", "job finished");
    } finally { off.abort(); await rm(dir, { recursive: true, force: true }); }
  });
});
