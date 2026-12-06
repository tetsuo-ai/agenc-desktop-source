/**
 * The 8 s listing refresh reaches the renderer as sessions-updated,
 * agents-updated and providers-updated events. An event that repeats what the
 * store already holds must not produce a new state (every consumer of the
 * snapshot re-renders on a new object), and a partial change must keep the
 * unchanged rows' objects so memoized rows can skip.
 */
import { describe, expect, it } from "vitest";

import type { StateSnapshot } from "../src/shared/types.js";
import { createRendererState, rendererReducer } from "../src/renderer/src/store.js";

const snapshot: StateSnapshot = {
  status: "connected", statusDetail: null, agencHome: "/home/agenc", homeDir: "/home", socketPath: "/home/agenc/socket",
  appVersion: "test", uptimeMs: 1,
  sessions: [
    { sessionId: "s1", cwd: "/work/a", status: "idle", createdAt: "2026-09-01T00:00:00.000Z" },
    { sessionId: "s2", cwd: "/work/b", status: "active", createdAt: "2026-09-02T00:00:00.000Z", permissionMode: "plan" },
  ],
  agents: [{ agentId: "a1", status: "running", createdAt: "2026-09-01T00:00:00.000Z", cwd: "/work/a" }],
  providers: [{ name: "xai", defaultModel: "grok-4.6" }],
  defaultProvider: "xai", defaultModel: "grok-4.6",
  activeTurns: [], pendingPermissions: [], pendingElicitations: [],
};
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const initial = rendererReducer(createRendererState(), { type: "state", snapshot });
const ipc = (event: Parameters<typeof rendererReducer>[1] extends infer A ? Extract<A, { type: "ipc" }>["event"] : never) =>
  rendererReducer(initial, { type: "ipc", event, receivedAt: 1 });

describe("listing events that repeat the current snapshot", () => {
  it("returns the same state for an identical sessions listing sent as fresh objects", () => {
    expect(ipc({ kind: "sessions-updated", sessions: clone(snapshot.sessions) })).toBe(initial);
  });

  it("returns the same state for identical agents and providers payloads", () => {
    expect(ipc({ kind: "agents-updated", agents: clone(snapshot.agents) })).toBe(initial);
    expect(ipc({ kind: "providers-updated", providers: clone(snapshot.providers),
      defaultProvider: "xai", defaultModel: "grok-4.6" })).toBe(initial);
  });

  it("treats a missing optional field as a change, not as equal", () => {
    const [first, second] = snapshot.sessions;
    const { permissionMode: _mode, ...withoutMode } = second!;
    const next = ipc({ kind: "sessions-updated", sessions: [first!, withoutMode] });
    expect(next).not.toBe(initial);
    expect(next.snapshot?.sessions[1]).not.toHaveProperty("permissionMode");
  });
});

describe("listing events that change one row", () => {
  it("keeps the unchanged session objects and replaces only the changed one", () => {
    const next = ipc({ kind: "sessions-updated", sessions: [
      clone(snapshot.sessions[0]!), { ...clone(snapshot.sessions[1]!), status: "closed" },
    ] });
    expect(next).not.toBe(initial);
    expect(next.snapshot?.sessions[0]).toBe(initial.snapshot?.sessions[0]);
    expect(next.snapshot?.sessions[1]).toMatchObject({ sessionId: "s2", status: "closed" });
    expect(next.snapshot?.sessions[1]).not.toBe(initial.snapshot?.sessions[1]);
  });

  it("reflects reordering, additions and removals", () => {
    const [first, second] = snapshot.sessions;
    expect(ipc({ kind: "sessions-updated", sessions: [clone(second!), clone(first!)] }).snapshot?.sessions.map(s => s.sessionId)).toEqual(["s2", "s1"]);
    expect(ipc({ kind: "sessions-updated", sessions: [clone(first!)] }).snapshot?.sessions).toHaveLength(1);
    const added = ipc({ kind: "sessions-updated", sessions: [...clone(snapshot.sessions), { sessionId: "s3" }] });
    expect(added.snapshot?.sessions).toHaveLength(3);
    expect(added.snapshot?.sessions[0]).toBe(initial.snapshot?.sessions[0]);
  });

  it("applies provider and default changes while keeping equal parts", () => {
    const next = ipc({ kind: "providers-updated", providers: clone(snapshot.providers),
      defaultProvider: "xai", defaultModel: "grok-4.6-fast" });
    expect(next).not.toBe(initial);
    expect(next.snapshot?.defaultModel).toBe("grok-4.6-fast");
    expect(next.snapshot?.providers).toBe(initial.snapshot?.providers);
    const cleared = ipc({ kind: "providers-updated", providers: [], defaultProvider: null, defaultModel: null });
    expect(cleared.snapshot).toMatchObject({ providers: [], defaultProvider: null, defaultModel: null });
    expect(cleared.snapshot).not.toHaveProperty("account");
  });

  it("ignores listing events before the first snapshot", () => {
    const empty = createRendererState();
    expect(rendererReducer(empty, { type: "ipc", event: { kind: "sessions-updated", sessions: [] }, receivedAt: 1 })).toBe(empty);
  });
});
