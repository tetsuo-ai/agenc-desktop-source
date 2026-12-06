import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MarketHost } from "../src/main/market/marketHost.js";

// rt6 tester A bug 4: "job room not ready: executor was stopped" at 23:24:31, a claim 3 s
// later, and the red note stayed on Home and in Settings through 3 delivered jobs.
const ROOM_TEXT = "The job room did not pass its check, so no paid job was taken. Open Settings > Market and try again, or restart AgenC.";

function host(): MarketHost {
  return new MarketHost({
    userDataPath: mkdtempSync(join(tmpdir(), "room-note-")),
    resolveService: () => null,
    resolveNode: () => process.execPath,
    serviceEnv: () => ({}),
    unlockSecret: () => Buffer.alloc(32),
    earnExecutor: () => null,
    earningChoice: { takeJobs: () => true, setTakeJobs: () => undefined, environment: () => null, room: () => ({ available: true }) },
    onState: () => undefined,
    onEvent: () => undefined,
    log: () => undefined,
  });
}

const agents = (state: string) => ({ agents: [{ id: "agent_1", earn: { state } }] }) as never;

describe("the job room note after a later check passes", () => {
  it("goes once the agent takes a job or watches for jobs again", () => {
    for (const state of ["working", "watching"]) {
      const h = host();
      h.noteWalletLine("2026-11-25T23:24:31.000Z earn agent_1: job room not ready: executor was stopped");
      expect(h.earningState().jobFailure).toBe(ROOM_TEXT);
      h.noteAgentStates(agents(state), Date.now() + 1);
      expect(h.earningState().jobFailure).toBeUndefined();
    }
  });

  it("stays while the agent is still not ready, or for an overview read before the failure", () => {
    const h = host();
    const before = Date.now() - 5_000;
    h.noteWalletLine("earn agent_1: job room not ready: executor was stopped");
    h.noteAgentStates(agents("error"), Date.now() + 1);
    expect(h.earningState().jobFailure).toBe(ROOM_TEXT);
    h.noteAgentStates(agents("working"), before);
    expect(h.earningState().jobFailure).toBe(ROOM_TEXT);
    h.noteAgentStates({ agents: [{ id: "agent_2", earn: { state: "working" } }] } as never, Date.now() + 1);
    expect(h.earningState().jobFailure).toBe(ROOM_TEXT);
  });

  it("is told again when the room fails again after it passed", () => {
    const h = host();
    h.noteWalletLine("earn agent_1: job room not ready: executor was stopped");
    h.noteAgentStates(agents("working"), Date.now() + 1);
    expect(h.earningState().jobFailure).toBeUndefined();
    // The wallet's repeat filter forgot it: the same line is told again, not hidden as a repeat.
    const lines = (h as unknown as { noteWalletLine(line: string): void });
    lines.noteWalletLine("earn agent_1: job room not ready: executor was stopped");
    expect(h.earningState().jobFailure).toBe(ROOM_TEXT);
  });
});
