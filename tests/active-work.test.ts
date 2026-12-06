import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { StateSnapshot } from "../src/shared/types.js";
import { DESKTOP_CONTROL_WAITS_FOR, hasWorkInFlight, UPDATE_BLOCKED, workBlocker, type WorkSnapshot } from "../src/main/activeWork.js";

const quiet = { pendingOperations: 0, goalRuns: false, openTerminals: false };
const state = (patch: Partial<WorkSnapshot> = {}): WorkSnapshot => ({
  status: "connected", activeTurns: [], agents: [], sessions: [], pendingPermissions: [], pendingElicitations: [], ...patch,
});
// What Core reports for an open session waiting for its next prompt.
const openSession = { sessionId: "conv-open", status: "idle", cwd: "/work" };
const itsAgent = { agentId: "conv-open", status: "running", createdAt: "2026-09-25T00:00:00.000Z" };
const turn = (sessionId: string) => ({ sessionId, operationId: "op", clientMessageId: "m", phase: "streaming" as const,
  startedAt: "2026-09-25T00:00:00.000Z", permissionRequestIds: [], elicitationRequestIds: [] });

describe("active work", () => {
  it("lets the app close or restart while an open session waits for its next prompt", () => {
    expect(workBlocker(state({ sessions: [openSession], agents: [itsAgent] }), quiet)).toBeNull();
    // The agent may answer under its own id for a session that names it.
    expect(workBlocker(state({ sessions: [{ ...openSession, agentId: "agent-7" }], agents: [{ ...itsAgent, agentId: "agent-7" }] }), quiet)).toBeNull();
    // Recovered sessions Core has not loaded yet.
    expect(workBlocker(state({ sessions: [{ ...openSession, status: "waiting" }], agents: [{ ...itsAgent, status: "idle" }] }), quiet)).toBeNull();
  });

  it("waits for a turn, a question to the person, a goal run or an operation in progress", () => {
    const open = { sessions: [openSession], agents: [itsAgent] };
    expect(workBlocker(state({ ...open, activeTurns: [turn("conv-open")] }), quiet)).toBe("active-work");
    expect(workBlocker(state({ ...open,
      pendingPermissions: [{ pendingId: "p", sessionId: "conv-open", requestId: "r" }] as StateSnapshot["pendingPermissions"] }), quiet)).toBe("active-work");
    expect(workBlocker(state({ ...open,
      pendingElicitations: [{ pendingId: "e", sessionId: "conv-open", kind: "mcp" }] as StateSnapshot["pendingElicitations"] }), quiet)).toBe("active-work");
    expect(workBlocker(state(open), { ...quiet, goalRuns: true })).toBe("active-work");
    expect(workBlocker(state(open), { ...quiet, pendingOperations: 1 })).toBe("active-work");
  });

  it("still counts every running agent this app cannot see into", () => {
    const child = { sessionId: "conv-child", parentThreadId: "conv-open", status: "idle" };
    // A spawned child, a routine run in progress, an agent with no session of this app, one stopping.
    expect(hasWorkInFlight(state({ sessions: [openSession, child], agents: [itsAgent, { ...itsAgent, agentId: "conv-child" }] }), quiet)).toBe(true);
    expect(hasWorkInFlight(state({ sessions: [{ ...openSession, status: "active" }], agents: [itsAgent] }), quiet)).toBe(true);
    expect(hasWorkInFlight(state({ sessions: [openSession], agents: [itsAgent, { ...itsAgent, agentId: "elsewhere" }] }), quiet)).toBe(true);
    expect(hasWorkInFlight(state({ sessions: [openSession], agents: [{ ...itsAgent, status: "stopping" }] }), quiet)).toBe(true);
    // A turn of the session makes its own agent count again.
    expect(hasWorkInFlight(state({ sessions: [openSession], agents: [itsAgent], activeTurns: [turn("conv-open")] }), quiet)).toBe(true);
  });

  it("reports the reasons in the order the gates always had them", () => {
    expect(workBlocker(state({ status: "disconnected" }), { ...quiet, openTerminals: true })).toBe("disconnected");
    expect(workBlocker(state({ activeTurns: [turn("conv-open")] }), { ...quiet, openTerminals: true })).toBe("active-work");
    expect(workBlocker(state(), { ...quiet, openTerminals: true })).toBe("open-terminals");
    for (const status of ["idle", "completed", "error", "stopped", "cancelled", "terminated"]) {
      expect(workBlocker(state({ agents: [{ ...itsAgent, agentId: "elsewhere", status }] }), quiet)).toBeNull();
    }
  });

  it("keeps each gate's words, and both gates in index.ts ask the same rule", () => {
    expect(UPDATE_BLOCKED).toEqual({
      disconnected: "Reconnect Core before installing so active work can be checked.",
      "active-work": "Finish or stop active tasks before restarting to install the update.",
      "open-terminals": "Close terminal tabs before restarting so their processes are not interrupted.",
    });
    expect(DESKTOP_CONTROL_WAITS_FOR).toEqual({
      disconnected: "Core connection required to verify active work",
      "active-work": "active tasks",
      "open-terminals": "open terminal tabs",
    });
    const emDash = String.fromCodePoint(0x2014);
    for (const text of [...Object.values(UPDATE_BLOCKED), ...Object.values(DESKTOP_CONTROL_WAITS_FOR)]) expect(text).not.toContain(emDash);
    const main = readFileSync(new URL("../src/main/index.ts", import.meta.url), "utf8");
    // No second copy of the rule: the old inline agent-status list is gone from both gates.
    expect(main).not.toMatch(/\["idle", "completed", "error", "stopped", "cancelled", "terminated"\]/);
    expect(main.match(/(?<!function )currentWorkBlocker\(\)/g)?.length).toBe(2);
    expect(main).toMatch(/new DesktopControl\(\(\) => \{\s*const blocker = currentWorkBlocker\(\);\s*return blocker === null \? null : DESKTOP_CONTROL_WAITS_FOR\[blocker\];/);
    expect(main).toMatch(/function updateInstallationBlocked\(\): string \| null \{\s*const blocker = currentWorkBlocker\(\);\s*return blocker === null \? null : UPDATE_BLOCKED\[blocker\];/);
  });
});
