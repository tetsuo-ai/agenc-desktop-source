import { describe, expect, it } from "vitest";
import type { IpcEvent, PendingPermission, StateSnapshot } from "../src/shared/types.js";
import { reduceAskHistory, type TimelineAsk } from "../src/renderer/src/components/timeline/askHistory.js";
import { createRendererState, rendererReducer, sessionIsBusy, type RendererState } from "../src/renderer/src/store.js";

// An outside chat (the person's own Claude Code or Codex) runs in Desktop's main process, never in Core.
// Core's daemon going away or coming back must not end its asks or its running turn.
const OUTSIDE = "oa-0b6f6a0e-7d55-4a49-9d0f-5f1c2b9e4a10";
const CORE = "session-core-1";
const NOW = Date.parse("2026-11-18T20:00:00.000Z");

function permission(sessionId: string): PendingPermission {
  return { pendingId: `p-${sessionId}`, requestId: "r1", sessionId, turnId: "turn-1", operationId: "op-1", clientMessageId: "cm-1",
    toolName: "Write", permissions: [], input: { file_path: "/work/hello.txt", content: "hi" } };
}
function pending(sessionId: string): TimelineAsk {
  return { id: `p-${sessionId}`, type: "permission", request: permission(sessionId), state: "pending" };
}
const down: IpcEvent = { kind: "daemon-status", status: "disconnected", detail: "Reconnecting to the daemon.", uptimeMs: null };
const connecting: IpcEvent = { kind: "daemon-status", status: "connecting", detail: null, uptimeMs: null };
const up: IpcEvent = { kind: "daemon-status", status: "connected", detail: null, uptimeMs: 3 };

describe("Core's connection and outside chats", () => {
  it("keeps an outside agent's ask open while Core is down, and still expires Core's own", () => {
    for (const event of [down, connecting]) {
      const asks = reduceAskHistory([pending(OUTSIDE), pending(CORE)], event);
      expect(asks.find(ask => ask.request.sessionId === OUTSIDE)?.state).toBe("pending");
      expect(asks.find(ask => ask.request.sessionId === CORE)).toMatchObject({ state: "expired", reason: "The connection ended." });
    }
    // The outside ask is still answered normally after Core came and went.
    const after = reduceAskHistory(reduceAskHistory([pending(OUTSIDE)], down), { kind: "permission-resolved", pendingId: `p-${OUTSIDE}`,
      decision: { behavior: "allow", scope: "once" } });
    expect(after[0]).toMatchObject({ state: "answered", answer: "Allowed once" });
  });

  it("keeps an outside chat's running turn when Core reconnects, and still ends Core's", () => {
    const snapshot = (status: StateSnapshot["status"]): StateSnapshot => ({ status, statusDetail: null, agencHome: "/tmp/agenc", homeDir: "/tmp",
      socketPath: "/tmp/agenc.sock", appVersion: "test", sessions: [], agents: [], uptimeMs: 1, providers: [], defaultProvider: null,
      defaultModel: null, activeTurns: [], pendingPermissions: [], pendingElicitations: [] });
    let state: RendererState = createRendererState({ snapshot: snapshot("connected"), activeSessionId: OUTSIDE });
    for (const sessionId of [OUTSIDE, CORE]) {
      state = rendererReducer(state, { type: "ipc", receivedAt: NOW, event: { kind: "turn-state", turn: {
        sessionId, operationId: "op-1", clientMessageId: "cm-1", turnId: "turn-1", phase: "awaiting_user",
        startedAt: new Date(NOW).toISOString(), permissionRequestIds: [`p-${sessionId}`], elicitationRequestIds: [] } } });
    }
    expect(sessionIsBusy(state, OUTSIDE)).toBe(true);
    expect(sessionIsBusy(state, CORE)).toBe(true);
    state = rendererReducer(state, { type: "ipc", receivedAt: NOW + 1, event: down });
    state = rendererReducer(state, { type: "ipc", receivedAt: NOW + 2, event: up });
    expect(sessionIsBusy(state, OUTSIDE)).toBe(true);
    expect(state.sessions[OUTSIDE]?.turn.phase).toBe("awaiting_user");
    // Core's own turn cannot be followed across a reconnect: it is ended and re-read, as before.
    expect(sessionIsBusy(state, CORE)).toBe(false);
    expect(state.sessions[CORE]?.hydration.status).toBe("unloaded");
  });
});
