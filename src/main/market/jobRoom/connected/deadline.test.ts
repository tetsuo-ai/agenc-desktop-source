import { afterEach, expect, it, vi } from "vitest";
import { runJob } from "../job.js";
import { roomSelfTest } from "../probe.js";
import { runRoomAgent } from "./run.js";

vi.mock("../claimClock.js", () => ({monotonicMs:()=>42_000}));
vi.mock("../room.js", async original => ({
  ...await original<typeof import("../room.js")>(),
  readyRoomHost: async () => ({ kind: "kvm" }),
  loadRoomAssets: async () => ({}),
}));
vi.mock("../probe.js", () => ({ roomSelfTest: vi.fn(async () => ({ ok: true, ms: 1 })) }));
vi.mock("./run.js", () => ({ runRoomAgent: vi.fn(async () => ({ ok: true })) }));
afterEach(() => { vi.clearAllMocks(); vi.restoreAllMocks(); });

it.each([[60, 60], [1800, 780], [0, 0]])("holds a 13 minute executor to a claim with %i seconds left", async (remaining, expected) => {
  const now = 1_800_000_000_000;
  vi.spyOn(Date, "now").mockReturnValue(now);
  await runJob({ agencCommand: "room-agent", roomDir: "/test/agent_1", assetsDir: "/test",
    seconds: 780, monotonicDeadline: 42_000 + remaining * 1000, roomAgent: { token: "fake-job-only-token" },
    request: "Answer.", payCents: 10, outboxDir: null, filesPrefix: null, env: {}, log: () => {} });
  if (expected === 0) {
    expect(roomSelfTest).not.toHaveBeenCalled();
    expect(runRoomAgent).not.toHaveBeenCalled();
  } else {
    expect(vi.mocked(runRoomAgent).mock.calls[0]?.[4]).toBe(42_000 + expected * 1000);
  }
});
