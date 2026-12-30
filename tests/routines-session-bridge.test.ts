import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { IpcEvent, UiTurnEvent } from "../src/shared/types.js";
import type { JsonObject } from "../src/vendor/agenc-sdk/protocol.js";
import { executeDesktopUiCommand } from "../src/renderer/src/desktopControl.js";
import { desktopUiResult } from "../src/main/desktopTools.js";
import { BrowserMcpServer } from "../src/main/browserMcp.js";
import type { BrowserPane } from "../src/main/browserPane.js";
import type { TerminalHost } from "../src/main/terminal.js";
import type { DesktopControl } from "../src/main/desktopControl.js";
import { establishRoutineOwner, markRoutineOwnersEnded, reconcileRoutineOwners, ROUTINE_OWNER_LIMIT, routineOwnedSessions, type RoutineOwnerRecord } from "../src/renderer/src/routineOwner.js";

const mocks = vi.hoisted(() => ({
  request: vi.fn(), attach: vi.fn(), resume: vi.fn(), connect: vi.fn(),
  connections: [] as Array<{ id: number; clientName: string; capabilities: Record<string, boolean>;
    attached: Set<string>; connected: boolean; disconnect: () => void }>,
  sentBy: [] as Array<[string, string]>,
  sentRequests: [] as Array<{ connectionId: number; clientName: string; method: string; params: JsonObject }>,
  listeners: new Map<string, (message: JsonObject) => void>(),
  status: "waiting_permission", provider: "actual-provider", mode: "plan",
  deleted: false, turnSessionAuthority: true, mainSessionAuthority: true,
  rawListener: null as ((message: JsonObject) => void) | null,
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test" }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => { throw new Error("Unexpected credential access"); }, listProviderKeys: () => [] }));
vi.mock("../src/main/daemon/cli.js", () => ({
  packagedWhisperEngineError: () => undefined,
  agencSpawnEnv: () => ({}), resolveAgencCommand: () => "/never-executed-core",
  createCliBridgeFields: () => ({}), providerStatus: async () => [],
  runAgencCli: () => { throw new Error("Unexpected CLI execution"); },
  resolveAgencCliCwd: () => "/unused/routines-session", spawnPathEnv: () => ({}),
}));
vi.mock("../src/main/daemon/plugins.js", () => ({
  createPluginBridgeFields: () => ({ mcpAuthRuns: new Map() }), pluginStatus: async () => ({ errors: [] }),
}));
vi.mock("../src/vendor/agenc-sdk/index.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/vendor/agenc-sdk/index.js")>(),
  resolveAgencHome: () => "/unused/routines-session", resolveDaemonSocketPath: () => "/unused/routines-session/socket",
  connect: mocks.connect,
}));
import { DaemonBridge } from "../src/main/daemon.js";
import { sessionRowTitle } from "../src/renderer/src/components/SessionMenu.js";
import { RoutineRejectedError } from "../src/main/daemon/routines.js";

const time = "2026-09-06T10:00:00.000Z";
const chat = (which: "one" | "two") => ({ routineId: `routine_${which}`, runId: `routine_run_${which}`,
  desktopId: which === "one" ? "conv_routine_agent" : "conv_routine_agent_two",
  liveId: which === "one" ? "session_routine_live" : "session_routine_live_two" });
const run = (which: "one" | "two" = "one") => ({ id: chat(which).runId, routineId: chat(which).routineId, status: mocks.status, trigger: "manual",
  startedAt: time, finishedAt: mocks.status === "completed" ? time : null, agentId: chat(which).desktopId,
  sessionId: chat(which).liveId, coreRunId: chat(which).desktopId, error: null });
const routine = (which: "one" | "two" = "one") => ({ id: chat(which).routineId, name: "Review", description: "", instructions: "Review", cwd: "/tmp",
  // Configuration was edited since the run started; these are not run authority.
  permissionMode: "default", provider: "edited-provider", model: "edited-model", schedule: { kind: "manual" },
  enabled: true, notifyOnCompletion: true, createdAt: time, updatedAt: time, nextRunAt: null, lastRun: run(which) });
let bridge: DaemonBridge;
let events: IpcEvent[];
beforeEach(async () => {
  mocks.listeners.clear(); mocks.request.mockReset(); mocks.attach.mockReset(); mocks.resume.mockReset(); mocks.connect.mockReset();
  mocks.sentBy.length = 0; mocks.sentRequests.length = 0;
  mocks.rawListener = null;
  mocks.status = "waiting_permission"; mocks.provider = "actual-provider"; mocks.mode = "plan"; mocks.deleted = false;
  mocks.turnSessionAuthority = true; mocks.mainSessionAuthority = true;
  mocks.request.mockImplementation(async (method: string, params: { sessionId?: string; id?: string }) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: [] };
    if (method === "routine.get" || method === "routine.runs") {
      if (mocks.deleted) throw new Error("Routine not found");
      const which = params.id === "routine_two" ? "two" : "one";
      return method === "routine.get" ? { routine: routine(which) } : { runs: [run(which)] };
    }
    if (method === "session.transcript.v2") return { schemaVersion: 2, sessionId: params.sessionId, runId: "conv_routine_agent", historyEpoch: "one", asOfSequence: 0, messages: [] };
    if (method === "tool.approve" || method === "tool.deny" || method === "elicitation.respond") return {};
    throw new Error(`Unexpected test RPC ${method}`);
  });
  mocks.attach.mockImplementation(async (agentId: string) => ({ attach: { agentId, sessionIds: [agentId === chat("two").desktopId ? chat("two").liveId : chat("one").liveId],
    runtimeSettings: { permissionMode: mocks.mode, provider: mocks.provider, model: "actual-model" },
    sessions: [{ sessionId: agentId === chat("two").desktopId ? chat("two").liveId : chat("one").liveId, cwd: "/original/run/workspace" }],
  }, session: {} }));
  mocks.resume.mockResolvedValue({});
  mocks.connections.length = 0;
  mocks.connect.mockImplementation(async (options: { clientName?: string; capabilities?: Record<string, boolean>;
    onDisconnect?: () => void; onNotification?: (message: JsonObject) => void }) => {
    const connection = { id: mocks.connections.length + 1, clientName: options.clientName ?? "", capabilities: options.capabilities ?? {},
      attached: new Set<string>(), connected: true,
      disconnect: () => { connection.connected = false; connection.attached.clear(); options.onDisconnect?.(); } };
    mocks.connections.push(connection);
    if (options.clientName === "agenc-desktop") mocks.rawListener = options.onNotification ?? null;
    return {
    serverCapabilities: options.clientName === "agenc-desktop-turn"
      ? (mocks.turnSessionAuthority ? { "routine.sessionAuthority.v1": true } : {})
      : (mocks.mainSessionAuthority ? { "routine.sessionAuthority.v1": true } : {}),
    request: (method: string, params: JsonObject) => {
      mocks.sentBy.push([connection.clientName, method]);
      mocks.sentRequests.push({ connectionId: connection.id, clientName: connection.clientName, method, params });
      if (!connection.connected) throw new Error("Connection closed");
      if ((method === "routine.create" || method === "routine.update") &&
        (params.permissionAuthority as { kind?: string; sessionId?: string } | undefined)?.kind === "session" &&
        !connection.attached.has((params.permissionAuthority as { sessionId: string }).sessionId)) {
        throw new Error("Core refused: session not attached on this connection");
      }
      return mocks.request(method, params);
    },
    close: async () => { connection.connected = false; connection.attached.clear(); }, listAgents: async () => ({ agents: [] }),
    // Core sends routine.session.prepare to the chat connection, which advertises it.
    onNotification: (listener: (message: JsonObject) => void) => {
      if (options.clientName !== "agenc-desktop") return () => {};
      if (!options.onNotification) mocks.rawListener = listener;
      return () => { if (mocks.rawListener === listener) mocks.rawListener = null; };
    },
    onSessionNotification: (id: string, listener: (message: JsonObject) => void) => { mocks.listeners.set(id, listener); return () => { mocks.listeners.delete(id); }; },
    resumeSession: mocks.resume, attachAgent: async (agentId: string) => {
      if (!connection.connected) throw new Error("Connection closed");
      const result = await mocks.attach(agentId);
      for (const id of result.attach.sessionIds) connection.attached.add(id);
      return result;
    },
    };
  });
  bridge = new DaemonBridge(); events = []; bridge.setPush(event => { events.push(event); });
  if ("setRoutineOwnerRegistrar" in bridge) bridge.setRoutineOwnerRegistrar(async () => {});
  await bridge.start();
});
afterEach(async () => { await bridge.stop(); });

it("opens only an owned run and uses actual attached permission/model/workspace authority", async () => {
  await expect(bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_other" })).rejects.toThrow("no session");
  expect(mocks.attach).not.toHaveBeenCalled();
  const session = await bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_one" });
  expect(session).toMatchObject({ sessionId: "conv_routine_agent", permissionMode: "plan", provider: "actual-provider", model: "actual-model", cwd: "/original/run/workspace" });
  expect(mocks.attach).toHaveBeenCalledExactlyOnceWith("conv_routine_agent");
  expect(bridge.snapshot.sessions).toContainEqual(session);
  await bridge.refresh();
  expect(bridge.snapshot.sessions).toContainEqual(session);
  await bridge.transcript(session.sessionId);
  expect(mocks.resume).not.toHaveBeenCalled();
  expect(mocks.request.mock.calls.some(([method]) => method === "agent.create" || method === "message.send")).toBe(false);
});

it("shows and deduplicates a routine permission request, then responds on its attached live session", async () => {
  const session = await bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_one" });
  const notify = mocks.listeners.get("session_routine_live")!;
  const permission = { method: "event.permission_request", params: { sessionId: "session_routine_live", requestId: "permission_one", eventId: "permission_one", callId: "same_tool_call", toolName: "Bash", permissions: ["shell"], input: { command: "pwd" } } };
  notify(permission); notify(permission);
  const requests = events.filter((event): event is Extract<IpcEvent, { kind: "permission-request" }> => event.kind === "permission-request");
  expect(requests).toHaveLength(1);
  expect(requests[0].permission.sessionId).toBe(session.sessionId);
  expect(requests[0].permission.callId).toBe("same_tool_call");
  expect(mocks.request.mock.calls.some(([method]) => method === "tool.approve")).toBe(false);
  expect(bridge.respondPermission(requests[0].permission.pendingId, { behavior: "allow", scope: "once" })).toBe(true);
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("tool.approve", { sessionId: "session_routine_live", requestId: "permission_one", scope: "once" }));
  const second = { ...permission, params: { ...permission.params,
    requestId: "permission_two", eventId: "permission_two", input: { command: "new scope" },
  } };
  notify(permission); notify(second); notify(second);
  const allRequests = events.filter((event): event is Extract<IpcEvent, { kind: "permission-request" }> => event.kind === "permission-request");
  expect(allRequests).toHaveLength(2);
  expect(allRequests[1].permission).toMatchObject({ requestId: "permission_two", callId: "same_tool_call", input: { command: "new scope" } });
  expect(bridge.respondPermission(requests[0].permission.pendingId, { behavior: "allow" })).toBe(false);
  expect(bridge.respondPermission(allRequests[1].permission.pendingId, { behavior: "deny" })).toBe(true);
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("tool.deny", { sessionId: "session_routine_live", requestId: "permission_two" }));
});

it("reads terminal routine history without attaching, cold-resuming or claiming edited settings", async () => {
  mocks.status = "completed";
  const session = await bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_one" });
  expect(session.status).toBe("closed");
  expect(session).not.toHaveProperty("permissionMode");
  expect(session).not.toHaveProperty("provider");
  await bridge.resumeSession(session.sessionId);
  await bridge.transcript(session.sessionId);
  await bridge.transcript(session.sessionId);
  expect(mocks.attach).not.toHaveBeenCalled(); expect(mocks.resume).not.toHaveBeenCalled();
  expect(mocks.connect).toHaveBeenCalledTimes(2); // Control plus routine RPCs; no turn connection.
  expect(mocks.request.mock.calls.some(([method]) => method === "agent.create" || method === "message.send")).toBe(false);
});

it("opens a finished run's history as a chat that takes no message, and a running one as a live chat", async () => {
  const live = await bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_one" });
  expect(await bridge.transcript(live.sessionId)).not.toHaveProperty("notContinuable");
  mocks.status = "completed";
  const finished = await bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_one" });
  // Core keeps no agent for a finished run: its usage read failed with AGENT_NOT_FOUND and the chat said it could not open.
  expect(await bridge.transcript(finished.sessionId)).toMatchObject({ notContinuable: true });
  mocks.deleted = true;
  const retained = await bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_one", sessionId: "conv_routine_agent" });
  expect(await bridge.transcript(retained.sessionId)).toMatchObject({ notContinuable: true });
});

it("publishes completed routine session status immediately while ignoring the initial deferred idle event", async () => {
  const session = await bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_one" });
  const notify = mocks.listeners.get("session_routine_live")!;
  notify({ method: "event.agent_status", params: { sessionId: "session_routine_live", agentId: "conv_routine_agent", status: "idle" } });
  expect(bridge.snapshot.sessions.find(value => value.sessionId === session.sessionId)?.status).toBe("active");
  notify({ method: "event.agent_status", params: { sessionId: "session_routine_live", agentId: "conv_routine_agent", status: "idle", runStatus: "completed" } });
  expect(bridge.snapshot.sessions.find(value => value.sessionId === session.sessionId)?.status).toBe("closed");
  expect(events.filter(value => value.kind === "sessions-updated").at(-1)).toMatchObject({ kind: "sessions-updated", sessions: [expect.objectContaining({ sessionId: session.sessionId, status: "closed" })] });
  expect(events.filter(value => value.kind === "turn-result")).toHaveLength(0);
});

it("opens retained transcript after routine deletion only by a validated read-only fallback", async () => {
  mocks.deleted = true;
  const session = await bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_one", sessionId: "conv_routine_agent" });
  expect(session).toMatchObject({ sessionId: "conv_routine_agent", status: "closed" });
  await bridge.transcript(session.sessionId);
  expect(mocks.request).toHaveBeenCalledWith("session.transcript.v2", { sessionId: "conv_routine_agent" });
  expect(mocks.attach).not.toHaveBeenCalled(); expect(mocks.resume).not.toHaveBeenCalled();
  expect(bridge.snapshot.sessions).toContainEqual(session);
  await expect(bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_one", sessionId: "../invalid" })).rejects.toThrow("Invalid routine request");
});

it("opens saved history when Core has pruned the run record", async () => {
  const original = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation((method: string, params: any) =>
    method === "routine.runs" ? Promise.resolve({ runs: [] }) : original(method, params));
  const session = await bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_one", sessionId: "conv_routine_agent" });
  expect(session).toMatchObject({ sessionId: "conv_routine_agent", status: "closed" });
  await bridge.transcript(session.sessionId);
  expect(mocks.request).toHaveBeenCalledWith("session.transcript.v2", { sessionId: "conv_routine_agent" });
  expect(mocks.attach).not.toHaveBeenCalled();
});

it.each([
  ["a completed run", false],
  ["a deleted routine's retained history", true],
])("reads display attachments in %s opened read-only", async (_label, deleted) => {
  mocks.status = "completed";
  mocks.deleted = deleted;
  const bytes = Buffer.from("name,value\nA,1\n");
  const id = createHash("sha256").update(bytes).digest("hex");
  const request = { id, kind: "file" as const, mimeType: "text/csv", size: bytes.length, title: "report.csv" };
  const original = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method: string, params: JsonObject) => {
    if (method === "session.transcript.v2") return { schemaVersion: 2, sessionId: params.sessionId, runId: "conv_routine_agent", historyEpoch: "one", asOfSequence: 2, messages: [],
      events: [{ type: "tool_call_completed", eventId: "done", committedSequence: 2, payload: { callId: "c", toolName: "report", displayAttachments: [{ ...request, digest: id }] } }] };
    if (method === "session.artifact.read") return { sessionId: params.sessionId, id, encoding: "base64", data: bytes.toString("base64"), size: bytes.length, offset: 0, nextOffset: null };
    return original(method, params);
  });
  const session = await bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_one", ...(deleted ? { sessionId: "conv_routine_agent" } : {}) });
  expect(session.status).toBe("closed");
  await bridge.transcript(session.sessionId);
  await expect(bridge.readDisplayArtifact(session.sessionId, request)).resolves.toMatchObject({ data: bytes.toString("base64"), kind: "file", title: "report.csv" });
  expect(mocks.request).toHaveBeenCalledWith("session.artifact.read", expect.objectContaining({ sessionId: "conv_routine_agent", id }));
  await expect(bridge.readDisplayArtifact("conv_never_opened", request)).rejects.toThrow("unavailable");
  expect(mocks.attach).not.toHaveBeenCalled(); expect(mocks.resume).not.toHaveBeenCalled();
});

it("does not overwrite a terminal event replayed before the routine attachment reply", async () => {
  const original = mocks.attach.getMockImplementation()!;
  mocks.attach.mockImplementationOnce(async () => {
    mocks.listeners.get("session_routine_live")!({ method: "event.agent_status", params: { sessionId: "session_routine_live", agentId: "conv_routine_agent", status: "idle", runStatus: "completed" } });
    return original();
  });
  const session = await bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_one" });
  expect(session.status).toBe("closed");
  expect(bridge.snapshot.sessions.find(value => value.sessionId === session.sessionId)?.status).toBe("closed");
});

it("sends a teammate's spawn prompt once per tool call, and again after the renderer hydrates", async () => {
  const session = await bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_one" });
  const notify = mocks.listeners.get("session_routine_live")!;
  const prompt = "Review the change and report back with every verified fact.";
  const status = (toolUses: number) => ({ method: "event.session_event", params: { sessionId: "session_routine_live",
    eventId: `status_${toolUses}`, type: "collab_agent_status", payload: { callId: "spawn_one", status: "running", toolUseCount: toolUses, prompt } } });
  const statuses = () => events
    .filter((event): event is Extract<IpcEvent, { kind: "turn-event" }> => event.kind === "turn-event" && event.event.type === "agent_status")
    .map(event => event.event as Extract<UiTurnEvent, { type: "agent_status" }>);
  // Before the owning tool call went out, nothing is trimmed: the renderer has no item to merge into yet.
  notify(status(0));
  notify({ method: "event.session_event", params: { sessionId: "session_routine_live", eventId: "call_one",
    type: "tool_call_started", payload: { callId: "spawn_one", toolName: "Task", args: "{}" } } });
  notify(status(1)); notify(status(2)); notify(status(3));
  expect(statuses().map(value => [value.toolUses, value.prompt])).toEqual([[0, prompt], [1, prompt], [2, undefined], [3, undefined]]);
  expect(statuses().at(-1)).toMatchObject({ requestId: "spawn_one", status: "running", toolUses: 3 });
  await bridge.transcript(session.sessionId);
  notify(status(4)); notify(status(5));
  expect(statuses().slice(-2).map(value => [value.toolUses, value.prompt])).toEqual([[4, prompt], [5, undefined]]);
});

const modeChanged = (permissionMode: string) => ({ params: { event: { type: "run_runtime_settings_changed",
  payload: { runId: "conv_routine_agent", epoch: 1, reason: "permission_mode_changed", permissionMode, changedAt: new Date().toISOString() } } } });
const routineMode = (sessionId: string) => bridge.snapshot.sessions.find(value => value.sessionId === sessionId)?.permissionMode;

it("keeps the mode Core reports for a routine run across listing refreshes (Codex review P3)", async () => {
  const session = await bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_one" });
  expect(session.permissionMode).toBe("plan");
  mocks.listeners.get("session_routine_live")!(modeChanged("default"));
  expect(routineMode(session.sessionId)).toBe("default");
  await bridge.refresh();
  expect(routineMode(session.sessionId)).toBe("default");
});

it("does not let a routine attachment overwrite a mode reported while it attached", async () => {
  let release!: () => void;
  const attach = mocks.attach.getMockImplementation()!;
  mocks.attach.mockImplementationOnce((agentId: string) => new Promise(resolve => { release = () => resolve(attach(agentId)); }));
  const opening = bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_one" });
  await vi.waitFor(() => expect(release).toBeDefined());
  mocks.listeners.get("session_routine_live")!(modeChanged("acceptEdits"));
  release();
  const session = await opening;
  expect(session.permissionMode).toBe("acceptEdits");
  await bridge.refresh();
  expect(routineMode(session.sessionId)).toBe("acceptEdits");
});

it("names the chat's live daemon session when it speaks for a routine", async () => {
  // Opening an active run records its durable-to-live session pairing.
  await bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_one" });
  const sent: JsonObject[] = [];
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method: string, params: JsonObject) => {
    if (method === "routine.create" || method === "routine.update") { sent.push(params); return { routine: routine() }; }
    if (method === "routine.capabilities") return { version: 1, available: true, scheduleKinds: ["manual", "cron"], permissionModes: ["default", "plan", "acceptEdits", "bypassPermissions"], timezone: "UTC", executionMode: "local", maxRoutines: 100, maxRunsPerRoutine: 50 };
    return base(method, params);
  });
  const fields = { name: "Tick", instructions: "Append the time.", cwd: "/tmp", schedule: { kind: "manual" as const } };
  await bridge.routineCreate({ ...fields, permissionAuthority: { kind: "session", sessionId: "conv_routine_agent", toolCallId: "call-fixture" } });
  await bridge.routineUpdate({ id: "routine_one", patch: { name: "Tick" }, permissionAuthority: { kind: "session", sessionId: "conv_routine_agent", toolCallId: "call-fixture" } });
  // A live id that no Desktop connection holds has nobody to speak for it.
  await expect(bridge.routineCreate({ ...fields, permissionAuthority: { kind: "session", sessionId: "session_already_live", toolCallId: "call-fixture" } }))
    .rejects.toThrow("could not confirm this chat's permission mode");
  await bridge.routineCreate({ ...fields, permissionAuthority: { kind: "operator" } });
  expect(sent.map(params => params.permissionAuthority)).toEqual([
    { kind: "session", sessionId: "session_routine_live", toolCallId: "call-fixture" },
    { kind: "session", sessionId: "session_routine_live", toolCallId: "call-fixture" },
    { kind: "operator" },
  ]);
});

it("speaks for a chat only on the connection that holds it, and for the Routines screen only on its own", async () => {
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method: string, params: JsonObject) => {
    if (method === "routine.create" || method === "routine.update") return { routine: routine() };
    if (method === "routine.capabilities") return { version: 1, available: true, scheduleKinds: ["manual", "cron"], permissionModes: ["default", "plan", "acceptEdits", "bypassPermissions"], timezone: "UTC", executionMode: "local", maxRoutines: 100, maxRunsPerRoutine: 50 };
    return base(method, params);
  });
  const fields = { name: "Tick", instructions: "Append the time.", cwd: "/tmp", schedule: { kind: "manual" as const } };
  // The chat is attached on its own turn connection, not the main one.
  const session = await bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_one" });
  mocks.sentBy.length = 0;
  await bridge.routineCreate({ ...fields, permissionAuthority: { kind: "session", sessionId: session.sessionId, toolCallId: "call-fixture" } });
  await bridge.routineUpdate({ id: "routine_one", patch: { name: "Tick" }, permissionAuthority: { kind: "session", sessionId: session.sessionId, toolCallId: "call-fixture" } });
  await bridge.routineCreate({ ...fields, permissionAuthority: { kind: "operator" } });
  const mutations = mocks.sentBy.filter(([, method]) => method === "routine.create" || method === "routine.update");
  expect(mutations).toEqual([
    ["agenc-desktop-turn", "routine.create"],
    ["agenc-desktop-turn", "routine.update"],
    ["agenc-desktop-routines", "routine.create"],
  ]);
  // The connection holding the chat negotiates the wider contract, or Core
  // would refuse the authority as an unknown field; the Routines connection
  // also declares the operator role, and never attaches a session.
  expect(mocks.connections.find(({ clientName }) => clientName === "agenc-desktop-turn")?.capabilities)
    .toMatchObject({ "routine.permissionModes.v2": true });
  expect(mocks.connections.find(({ clientName }) => clientName === "agenc-desktop")?.capabilities)
    .toMatchObject({ "routine.updated.v1": true, "routine.permissionModes.v2": true });
  expect(mocks.connections.find(({ clientName }) => clientName === "agenc-desktop-routines")?.capabilities)
    .toEqual({ "routine.permissionModes.v2": true, "routine.operator.v1": true });
  expect(mocks.sentBy.filter(([client, method]) => client === "agenc-desktop-routines" && /attach/u.test(method))).toEqual([]);
});

it("keeps the tool call id when mapping a chat to its live turn connection", async () => {
  const session = await bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_one" });
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method: string, params: JsonObject) => {
    if (method === "routine.capabilities") return { version: 1, available: true, scheduleKinds: ["manual", "cron"],
      permissionModes: ["default", "plan", "acceptEdits", "bypassPermissions"], timezone: "UTC", executionMode: "local", maxRoutines: 10, maxRunsPerRoutine: 10 };
    if (method === "routine.create" || method === "routine.update") return { routine: routine() };
    return base(method, params);
  });
  const authority = { kind: "session" as const, sessionId: session.sessionId, toolCallId: "call-create" };
  await bridge.routineCreate({ name: "Tick", instructions: "Tick", cwd: "/tmp", schedule: { kind: "manual" }, permissionAuthority: authority });
  await bridge.routineUpdate({ id: "routine_one", patch: { enabled: false }, permissionAuthority: { ...authority, toolCallId: "call-update" } });
  expect(mocks.sentRequests.filter(request => request.method === "routine.create" || request.method === "routine.update"))
    .toEqual(["call-create", "call-update"].map((toolCallId, index) => ({
      connectionId: mocks.connections.find(connection => connection.clientName === "agenc-desktop-turn")!.id,
      clientName: "agenc-desktop-turn", method: index === 0 ? "routine.create" : "routine.update",
      params: expect.objectContaining({ permissionAuthority: { kind: "session", sessionId: "session_routine_live", toolCallId } }),
    })));
});

it("routes create and update for two chats by Desktop and live id to each attached turn connection", async () => {
  const first = await bridge.routineOpenSession({ id: chat("one").routineId, runId: chat("one").runId });
  const second = await bridge.routineOpenSession({ id: chat("two").routineId, runId: chat("two").runId });
  const turns = mocks.connections.filter(connection => connection.clientName === "agenc-desktop-turn");
  expect(turns).toHaveLength(2);
  expect(turns[0].attached).toEqual(new Set([chat("one").liveId]));
  expect(turns[1].attached).toEqual(new Set([chat("two").liveId]));
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method: string, params: JsonObject) => {
    if (method === "routine.capabilities") return { version: 1, available: true, scheduleKinds: ["manual", "cron"],
      permissionModes: ["default", "plan", "acceptEdits", "bypassPermissions"], timezone: "UTC", executionMode: "local", maxRoutines: 10, maxRunsPerRoutine: 10 };
    if (method === "routine.create" || method === "routine.update") return { routine: routine() };
    return base(method, params);
  });
  const input = { name: "Ticks", description: "", instructions: "Append the time", cwd: "/tmp", schedule: { kind: "manual" as const } };
  mocks.sentRequests.length = 0;
  for (const [session, expected] of [[second, turns[1]], [first, turns[0]]] as const) {
    for (const id of [session.sessionId, chat(session === first ? "one" : "two").liveId]) {
      await bridge.routineCreate({ ...input, permissionAuthority: { kind: "session", sessionId: id, toolCallId: "call-fixture" } });
      await bridge.routineUpdate({ id: "routine_one", patch: { name: "Ticks 2" }, permissionAuthority: { kind: "session", sessionId: id, toolCallId: "call-fixture" } });
    }
    expect(mocks.sentRequests.filter(request => request.method === "routine.create" || request.method === "routine.update").slice(-4))
      .toEqual(["routine.create", "routine.update", "routine.create", "routine.update"].map(method => ({
        connectionId: expected.id, clientName: "agenc-desktop-turn", method,
        params: expect.objectContaining({ permissionAuthority: { kind: "session", sessionId: chat(session === first ? "one" : "two").liveId, toolCallId: "call-fixture" } }),
      })));
  }
  expect(mocks.sentRequests.filter(request => request.method === "routine.create" || request.method === "routine.update")
    .map(request => request.connectionId)).toEqual([turns[1].id, turns[1].id, turns[1].id, turns[1].id,
      turns[0].id, turns[0].id, turns[0].id, turns[0].id]);
});

it("refuses a disconnected chat without sending to another chat or the main connection", async () => {
  await bridge.routineOpenSession({ id: chat("one").routineId, runId: chat("one").runId });
  await bridge.routineOpenSession({ id: chat("two").routineId, runId: chat("two").runId });
  const firstTurn = mocks.connections.filter(connection => connection.clientName === "agenc-desktop-turn")[0];
  firstTurn.disconnect();
  mocks.sentRequests.length = 0;
  const input = { name: "Tick", instructions: "Append the time", cwd: "/tmp", schedule: { kind: "manual" as const } };
  for (const id of [chat("one").desktopId, chat("one").liveId]) {
    await expect(bridge.routineCreate({ ...input, permissionAuthority: { kind: "session", sessionId: id, toolCallId: "call-fixture" } }))
      .rejects.toBeInstanceOf(RoutineRejectedError);
    await expect(bridge.routineUpdate({ id: "routine_one", patch: { name: "Tick" }, permissionAuthority: { kind: "session", sessionId: id, toolCallId: "call-fixture" } }))
      .rejects.toBeInstanceOf(RoutineRejectedError);
  }
  expect(mocks.sentRequests).toEqual([]);
});

it("refuses a replaced chat when its new turn connection lacks session authority", async () => {
  await bridge.routineOpenSession({ id: chat("one").routineId, runId: chat("one").runId });
  await bridge.routineOpenSession({ id: chat("two").routineId, runId: chat("two").runId });
  const firstTurn = mocks.connections.filter(connection => connection.clientName === "agenc-desktop-turn")[0];
  firstTurn.disconnect();
  mocks.turnSessionAuthority = false;
  await bridge.routineOpenSession({ id: chat("one").routineId, runId: chat("one").runId });
  const replacement = mocks.connections.filter(connection => connection.clientName === "agenc-desktop-turn").at(-1)!;
  expect(replacement.id).not.toBe(firstTurn.id);
  expect(replacement.attached).toEqual(new Set([chat("one").liveId]));
  mocks.sentRequests.length = 0;
  const input = { name: "Tick", instructions: "Append the time", cwd: "/tmp", schedule: { kind: "manual" as const } };
  for (const id of [chat("one").desktopId, chat("one").liveId]) {
    await expect(bridge.routineCreate({ ...input, permissionAuthority: { kind: "session", sessionId: id, toolCallId: "call-fixture" } }))
      .rejects.toBeInstanceOf(RoutineRejectedError);
    await expect(bridge.routineUpdate({ id: "routine_one", patch: { name: "Tick" }, permissionAuthority: { kind: "session", sessionId: id, toolCallId: "call-fixture" } }))
      .rejects.toBeInstanceOf(RoutineRejectedError);
  }
  expect(mocks.sentRequests).toEqual([]);
});

it("refuses a request if its holder is replaced while capabilities are pending", async () => {
  await bridge.routineOpenSession({ id: chat("one").routineId, runId: chat("one").runId });
  await bridge.routineOpenSession({ id: chat("two").routineId, runId: chat("two").runId });
  const firstTurn = mocks.connections.filter(connection => connection.clientName === "agenc-desktop-turn")[0];
  let releaseCapabilities!: () => void;
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method: string, params: JsonObject) => {
    if (method === "routine.capabilities") {
      await new Promise<void>(resolve => { releaseCapabilities = resolve; });
      return { version: 1, available: true, scheduleKinds: ["manual", "cron"],
        permissionModes: ["default", "plan", "acceptEdits", "bypassPermissions"], timezone: "UTC",
        executionMode: "local", maxRoutines: 10, maxRunsPerRoutine: 10 };
    }
    return base(method, params);
  });
  const input = { name: "Tick", instructions: "Append the time", cwd: "/tmp", schedule: { kind: "manual" as const },
    permissionAuthority: { kind: "session" as const, sessionId: chat("one").desktopId, toolCallId: "call-fixture" } };
  const pending = bridge.routineCreate(input);
  await vi.waitFor(() => expect(releaseCapabilities).toBeDefined());
  firstTurn.disconnect();
  mocks.turnSessionAuthority = false;
  await bridge.routineOpenSession({ id: chat("one").routineId, runId: chat("one").runId });
  mocks.sentRequests.length = 0;
  releaseCapabilities();
  const result = await pending.catch(error => error);
  expect(mocks.sentRequests).toEqual([]);
  expect(result).toBeInstanceOf(RoutineRejectedError);
});

it("refuses chat create and update without the turn connection's session authority capability before any RPC", async () => {
  mocks.turnSessionAuthority = false;
  const session = await bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_one" });
  mocks.sentBy.length = 0;
  const fields = { name: "Ticks", instructions: "Append the time", cwd: "/tmp", schedule: { kind: "manual" as const } };
  for (const request of [
    () => bridge.routineCreate({ ...fields, permissionAuthority: { kind: "session", sessionId: session.sessionId, toolCallId: "call-fixture" } }),
    () => bridge.routineUpdate({ id: "routine_one", patch: { name: "Ticks 2" }, permissionAuthority: { kind: "session", sessionId: session.sessionId, toolCallId: "call-fixture" } }),
  ]) {
    const error = await request().catch(value => value);
    expect(error).toBeInstanceOf(RoutineRejectedError);
    expect(error.message).toBe("This AgenC Core cannot let a chat create or change routines. Update Core, or create the routine in Routines.");
  }
  expect(mocks.sentBy).toEqual([]);
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method: string, params: JsonObject) => {
    if (method === "routine.capabilities") return { version: 1, available: true, scheduleKinds: ["manual", "cron"],
      permissionModes: ["default", "plan", "acceptEdits", "bypassPermissions"], timezone: "UTC", executionMode: "local", maxRoutines: 10, maxRunsPerRoutine: 10 };
    if (method === "routine.create") return { routine: routine() };
    return base(method, params);
  });
  await bridge.routineCreate({ ...fields, permissionAuthority: { kind: "operator" } });
  expect(mocks.sentBy).toEqual([
    ["agenc-desktop-routines", "routine.capabilities"],
    ["agenc-desktop-routines", "routine.create"],
  ]);
});

it("refuses a chat authority that no Desktop connection holds, before anything is sent", async () => {
  mocks.sentBy.length = 0;
  const input = { name: "Ticks", description: "", instructions: "Append the time", cwd: "/tmp", schedule: { kind: "manual" as const } };
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "routine.capabilities") return { version: 1, available: true, scheduleKinds: ["manual", "cron"],
      permissionModes: ["default", "plan", "acceptEdits", "bypassPermissions"], timezone: "UTC", executionMode: "local", maxRoutines: 10, maxRunsPerRoutine: 10 };
    throw new Error(`Unexpected test RPC ${method}`);
  });
  await expect(bridge.routineCreate({ ...input, permissionAuthority: { kind: "session", sessionId: "conv_not_open_here", toolCallId: "call-fixture" } }))
    .rejects.toThrow("could not confirm this chat's permission mode");
  expect(mocks.sentBy).toEqual([]);
});

it("keeps owner reconciliation reads off preparation's Routines connection", async () => {
  mocks.sentBy.length = 0;
  bridge.setDesktopToolConfig(() => ({ name: "agenc-desktop-control", transport: "http", endpoint: "http://127.0.0.1:43117/mcp", localOnly: true, required: true }));
  let releaseOwnerRead!: () => void;
  let ownerReadStarted = false;
  const ownerRead = new Promise<{ runs: ReturnType<typeof run>[] }>(resolve => {
    releaseOwnerRead = () => resolve({ runs: [run()] });
  });
  const baseConnect = mocks.connect.getMockImplementation()!;
  mocks.connect.mockImplementation(async (options: any) => {
    const client = await baseConnect(options);
    if (options.clientName !== "agenc-desktop-routine-owners") return client;
    return { ...client, request: (method: string, params: JsonObject) =>
      method === "routine.runs" ? (ownerReadStarted = true, ownerRead) : client.request(method, params) };
  });
  const checking = bridge.routineOwnerRuns({ id: "routine_one", limit: 50 });
  const settled = vi.fn();
  void checking.then(settled);
  await vi.waitFor(() => expect(ownerReadStarted).toBe(true));
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method: string, params: JsonObject) => {
    if (method === "session.mcp.addServer") return { success: true, sessionId: params.sessionId, serverName: "agenc-desktop-control", toolCount: 1 };
    if (method === "routine.session.prepare.respond") return { accepted: true };
    return base(method, params);
  });
  mocks.rawListener!(preparation);
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("routine.session.prepare.respond", {
    requestId: preparation.params.requestId, status: "attached",
  }));
  expect(settled).not.toHaveBeenCalled();
  expect(mocks.sentBy).toContainEqual(["agenc-desktop-routines", "routine.runs"]);
  releaseOwnerRead();
  await expect(checking).resolves.toMatchObject({ runs: [expect.objectContaining({ id: "routine_run_one" })] });
});

const preparation = { method: "routine.session.prepare", params: { requestId: "123e4567-e89b-12d3-a456-426614174000", sessionId: "session_routine_live", routineId: "routine_one", runId: "routine_run_one", cwd: "/original/run/workspace" } };
it("advertises preparation and waits for Core attachment acknowledgement before answering attached", async () => {
  expect(mocks.connect.mock.calls[0]?.[0]).toMatchObject({ capabilities: { "routine.session.prepare.v1": true } });
  let acknowledge!: (value: unknown) => void;
  const pending = new Promise(resolve => { acknowledge = resolve; });
  bridge.setDesktopToolConfig(() => ({ name: "agenc-desktop-control", transport: "http", endpoint: "http://127.0.0.1:43117/mcp", localOnly: true, required: true }));
  mocks.request.mockImplementation(async (method: string, params: any) => {
    if (method === "routine.get") return { routine: routine() };
    if (method === "routine.runs") return { runs: [run()] };
    if (method === "session.mcp.addServer") return pending;
    if (method === "routine.session.prepare.respond") return { accepted: true };
    return { uptimeMs: 1 };
  });
  mocks.rawListener!(preparation);
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("session.mcp.addServer", expect.objectContaining({ sessionId: preparation.params.sessionId, replace: true })));
  expect(mocks.request.mock.calls.some(([method]) => method === "routine.session.prepare.respond")).toBe(false);
  acknowledge({ success: true, sessionId: preparation.params.sessionId, serverName: "agenc-desktop-control", toolCount: 1 });
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("routine.session.prepare.respond", { requestId: preparation.params.requestId, status: "attached" }));
});
it("calls the chat of a run by its routine's name before anybody opens it", async () => {
  const saved = (sessionId: string): JsonObject => ({ sessionId, agentId: "agent_default", status: "waiting", createdAt: time, cwd: "/tmp/agenc", metadata: { recovered: true } });
  let listed: JsonObject[] = [{ ...saved("session_routine_live_two"), agentId: "conv_routine_agent_two",
    metadata: { routineId: "routine_two", routineRunId: "routine_run_two", objective: "Morning notes" } }, saved("conv_other")];
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method: string, params: JsonObject) => {
    if (method === "session.list") return { sessions: listed };
    if (method === "session.mcp.addServer") return { success: true, sessionId: params.sessionId, serverName: "agenc-desktop-control", toolCount: 1 };
    if (method === "routine.session.prepare.respond") return { accepted: true };
    return base(method, params);
  });
  const names = () => Object.fromEntries(bridge.snapshot.sessions.map(session => [session.sessionId, sessionRowTitle(session, undefined, true).label]));
  await bridge.refresh();
  expect(names()).toEqual({ conv_routine_agent_two: "Morning notes", conv_other: "agenc" });
  // This run is over before the list is read again. Its preparation says the name.
  bridge.setDesktopToolConfig(() => ({ name: "agenc-desktop-control", transport: "http", endpoint: "http://127.0.0.1:43117/mcp", localOnly: true, required: true }));
  mocks.rawListener!(preparation);
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("routine.session.prepare.respond", expect.objectContaining({ status: "attached" })));
  // Once a run is over, Core lists the saved chat alone, without a word of the routine.
  listed = [saved("conv_routine_agent"), saved("conv_routine_agent_two"), saved("conv_other")];
  await bridge.refresh();
  expect(names()).toEqual({ conv_routine_agent: "Review", conv_routine_agent_two: "Morning notes", conv_other: "agenc" });
});
it("keeps the routine's name when the chat of a finished run is opened, and after a restart of the app", async () => {
  const saved = (sessionId: string): JsonObject => ({ sessionId, agentId: "agent_default", status: "waiting", createdAt: time, cwd: "/tmp/agenc", metadata: { recovered: true } });
  const live = (objective: string, source: string): JsonObject => ({ ...saved("session_routine_live"), agentId: "conv_routine_agent",
    metadata: { routineId: "routine_one", routineRunId: "routine_run_one", objective, source } });
  let listed: JsonObject[] = [live("Review", "agent.start")];
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method: string, params: JsonObject) => {
    if (method === "session.list") return { sessions: listed };
    if (method === "routine.list") return { routines: [routine("one"), { ...routine("two"), name: "Morning notes" }] };
    return base(method, params);
  });
  const names = () => Object.fromEntries(bridge.snapshot.sessions.map(session => [session.sessionId, sessionRowTitle(session, undefined, true).label]));
  await bridge.refresh();
  expect(names()).toEqual({ conv_routine_agent: "Review" });
  // Core resumes the chat for the person who opens it and lists it with the instruction it began with.
  listed = [live("Say good morning in one short line.", "agent.resume")];
  await bridge.refresh();
  expect(names()).toEqual({ conv_routine_agent: "Review" });
  await bridge.stop();
  listed.push(saved("conv_routine_agent_two"), saved("conv_other"));
  bridge = new DaemonBridge();
  await bridge.start();
  await vi.waitFor(() => expect(names()).toEqual({ conv_routine_agent: "Review", conv_routine_agent_two: "Morning notes", conv_other: "agenc" }));
});
it.each(["completed", "pruned"] as const)("releases only Core-verified %s main bindings", async ending => {
  const released = vi.fn();
  let pruned = false;
  bridge.setRoutineBindingReleaser(released);
  bridge.setDesktopToolConfig(() => ({ name: "agenc-desktop-control", transport: "http", endpoint: "http://127.0.0.1:43117/mcp", localOnly: true, required: true }));
  mocks.request.mockImplementation(async (method: string, params: any) => {
    if (method === "routine.get") return { routine: routine() };
    if (method === "routine.runs") return { runs: pruned ? [] : [run()] };
    if (method === "session.mcp.addServer") return { success: true, sessionId: params.sessionId, serverName: "agenc-desktop-control", toolCount: 1 };
    if (method === "routine.session.prepare.respond") return { accepted: true };
    return { uptimeMs: 1 };
  });
  mocks.rawListener!(preparation);
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("routine.session.prepare.respond", expect.objectContaining({ status: "attached" })));
  await bridge.routineOwnerRuns({ id: "routine_one", limit: 50 });
  expect(released).not.toHaveBeenCalled();
  if (ending === "completed") mocks.status = "completed";
  else pruned = true;
  await bridge.routineOwnerRuns({ id: "routine_one", limit: 50 });
  expect(released).toHaveBeenCalledExactlyOnceWith("routine_one", "routine_run_one", "conv_routine_agent");
  await bridge.routineOwnerRuns({ id: "routine_one", limit: 50 });
  expect(released).toHaveBeenCalledTimes(1);
});
it("does not release a run attached while an owner status read was in flight", async () => {
  const released = vi.fn();
  bridge.setRoutineBindingReleaser(released);
  bridge.setDesktopToolConfig(() => ({ name: "agenc-desktop-control", transport: "http", endpoint: "http://127.0.0.1:43117/mcp", localOnly: true, required: true }));
  const newer = { ...run(), id: "routine_run_new", agentId: "conv_new", coreRunId: "conv_new", sessionId: "session_new" };
  let currentRuns = [run()];
  mocks.request.mockImplementation(async (method: string, params: any) => {
    if (method === "routine.get") return { routine: routine() };
    if (method === "routine.runs") return { runs: currentRuns };
    if (method === "session.mcp.addServer") return { success: true, sessionId: params.sessionId, serverName: "agenc-desktop-control", toolCount: 1 };
    if (method === "routine.session.prepare.respond") return { accepted: true };
    return { uptimeMs: 1 };
  });
  mocks.rawListener!(preparation);
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("routine.session.prepare.respond", { requestId: preparation.params.requestId, status: "attached" }));
  let finishRead!: () => void;
  const delayed = new Promise<{ runs: typeof currentRuns }>(resolve => { finishRead = () => resolve({ runs: [] }); });
  const originalRequest = mocks.request.getMockImplementation()!;
  let readStarted = false;
  mocks.request.mockImplementation((method: string, params: any) => {
    if (method === "routine.runs" && !readStarted) { readStarted = true; return delayed; }
    return originalRequest(method, params);
  });
  const checking = bridge.routineOwnerRuns({ id: "routine_one", limit: 50 });
  await vi.waitFor(() => expect(readStarted).toBe(true));
  currentRuns = [run(), newer];
  mocks.rawListener!({ ...preparation, params: { ...preparation.params, requestId: "123e4567-e89b-12d3-a456-426614174001", sessionId: newer.sessionId, runId: newer.id } });
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("routine.session.prepare.respond", { requestId: "123e4567-e89b-12d3-a456-426614174001", status: "attached" }));
  finishRead(); await checking;
  expect(released).toHaveBeenCalledExactlyOnceWith("routine_one", "routine_run_one", "conv_routine_agent");
});

it.each(["completed", "pruned"] as const)("releases retained %s bearer after reconnect and keeps an active run", async ending => {
  const server = new BrowserMcpServer({} as BrowserPane, {} as TerminalHost, async () => "", {} as DesktopControl);
  Object.defineProperty(server, "url", { get: () => "http://127.0.0.1:43117/mcp" });
  const active = { ...run(), id: "routine_run_active", agentId: "conv_active", coreRunId: "conv_active", sessionId: "session_active" };
  let rows = [run(), active];
  bridge.setRoutineBindingReleaser((routineId, runId, sessionId) => server.revokeRoutineRun(routineId, runId, sessionId));
  bridge.setDesktopToolConfig((sessionId, cwd, routineRun) => server.sessionConfig({ sessionId, cwd, windowId: 1, routineRun }));
  mocks.request.mockImplementation(async (method: string, params: any) => {
    if (method === "routine.get") return { routine: routine() };
    if (method === "routine.runs") return { runs: rows };
    if (method === "session.mcp.addServer") return { success: true, sessionId: params.sessionId, serverName: "agenc-desktop-control", toolCount: 1 };
    if (method === "routine.session.prepare.respond") return { accepted: true };
    return { uptimeMs: 1 };
  });
  mocks.rawListener!(preparation);
  mocks.rawListener!({ ...preparation, params: { ...preparation.params, requestId: "123e4567-e89b-12d3-a456-426614174002", sessionId: active.sessionId, runId: active.id } });
  await vi.waitFor(() => expect(server.ownerCount).toBe(2));
  const activeBearer = server.sessionConfig({ sessionId: active.agentId, cwd: preparation.params.cwd, windowId: 1, routineRun: { routineId: "routine_one", runId: active.id } }).headers?.Authorization;
  await bridge.reconnect();
  rows = ending === "completed" ? [{ ...run(), status: "completed" }, active] : [active];
  await bridge.routineOwnerRuns({ id: "routine_one", limit: 50 });
  expect(server.ownerCount).toBe(1);
  expect(server.sessionConfig({ sessionId: active.agentId, cwd: preparation.params.cwd, windowId: 1, routineRun: { routineId: "routine_one", runId: active.id } }).headers?.Authorization).toBe(activeBearer);
});
it("revokes a bearer issued for a preparation that Core declines", async () => {
  const released = vi.fn();
  bridge.setRoutineBindingReleaser(released);
  bridge.setDesktopToolConfig(() => ({ name: "agenc-desktop-control", transport: "http", endpoint: "http://127.0.0.1:43117/mcp", localOnly: true, required: true }));
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "routine.get") return { routine: routine() };
    if (method === "routine.runs") return { runs: [run()] };
    if (method === "session.mcp.addServer") throw Error("attachment rejected");
    if (method === "routine.session.prepare.respond") return { accepted: true };
    return { uptimeMs: 1 };
  });
  mocks.rawListener!(preparation);
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("routine.session.prepare.respond", expect.objectContaining({ status: "declined" })));
  expect(released).toHaveBeenCalledExactlyOnceWith("routine_one", "routine_run_one", "conv_routine_agent");
});
it("declines preparation without a usable window and on Windows", async () => {
  mocks.rawListener!(preparation);
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("routine.session.prepare.respond", { requestId: preparation.params.requestId, status: "declined", reason: "Desktop window is not open." }));
  bridge.setDesktopToolConfig(() => { throw new Error("Desktop window is not open."); });
  mocks.rawListener!({ ...preparation, params: { ...preparation.params, requestId: "123e4567-e89b-12d3-a456-426614174001" } });
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("routine.session.prepare.respond", { requestId: "123e4567-e89b-12d3-a456-426614174001", status: "declined", reason: "Desktop window is not open." }));
  const platform = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
  try {
    mocks.rawListener!({ ...preparation, params: { ...preparation.params, requestId: "123e4567-e89b-12d3-a456-426614174002" } });
    await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("routine.session.prepare.respond", { requestId: "123e4567-e89b-12d3-a456-426614174002", status: "declined", reason: "Desktop controls are unavailable on Windows." }));
  } finally { platform.mockRestore(); }
});

it("authorizes renderer-backed tools for an unopened scheduled run, using its durable identity only", async () => {
  const owners = new Map<string, RoutineOwnerRecord>();
  const ownedIds = new Set<string>();
  const registered = vi.fn(async (owner: RoutineOwnerRecord) => {
    establishRoutineOwner(owner, owner.liveSessionId, owners);
  });
  if ("setRoutineOwnerRegistrar" in bridge) bridge.setRoutineOwnerRegistrar(registered);
  const bindings: Array<{ sessionId: string; routineRun: unknown }> = [];
  bridge.setDesktopToolConfig((sessionId, _cwd, routineRun) => {
    bindings.push({ sessionId, routineRun });
    return { name: "agenc-desktop-control", transport: "http", endpoint: "http://127.0.0.1:43117/mcp", localOnly: true, required: true };
  });
  mocks.request.mockImplementation(async (method: string, params: any) => {
    if (method === "routine.get") return { routine: routine() };
    if (method === "routine.runs") return { runs: [run()] };
    if (method === "session.mcp.addServer") return { success: true, sessionId: params.sessionId, serverName: "agenc-desktop-control", toolCount: 9 };
    if (method === "routine.session.prepare.respond") return { accepted: true };
    return { uptimeMs: 1 };
  });
  mocks.rawListener!(preparation);
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("routine.session.prepare.respond", { requestId: preparation.params.requestId, status: "attached" }));
  expect(bindings).toEqual([{ sessionId: "conv_routine_agent", routineRun: { routineId: "routine_one", runId: "routine_run_one" } }]);
  expect(registered).toHaveBeenCalledWith(expect.objectContaining({ liveSessionId: "session_routine_live", durableSessionId: "conv_routine_agent", routineId: "routine_one", runId: "routine_run_one" }));
  // Ownership stays in memory: a scheduled run never becomes a sidebar row.
  expect(ownedIds.size).toBe(0);
  expect(owners.get("session_routine_live")?.durableSessionId).toBe("conv_routine_agent");
  expect(registered.mock.invocationCallOrder[0]).toBeLessThan(mocks.request.mock.invocationCallOrder[mocks.request.mock.calls.findIndex(([method]) => method === "session.mcp.addServer")]);
  const invoke = (caller: string, command: object) => {
    const sessions = routineOwnedSessions([], ownedIds, {}, owners, caller);
    return executeDesktopUiCommand(command, { settings: { defaultCwd: "/original/run/workspace", defaultProjectMode: "project" } as any,
      sessions, meta: {}, activeSessionId: null, projects: ["/original/run/workspace"],
      changeSettings: () => true, changeSession: () => true, openSession: () => {}, openSettings: () => {}, openRoutines: () => {}, selectProject: () => true });
  };
  expect((invoke("session_routine_live", { action: "state" }) as any).sessions).toEqual([expect.objectContaining({ sessionId: "conv_routine_agent" })]);
  expect((invoke("conv_routine_agent", { action: "state" }) as any).sessions).toEqual([expect.objectContaining({ sessionId: "conv_routine_agent" })]);
  expect(invoke("session_routine_live", { action: "settings.open", section: "providers" })).toEqual({ opened: "providers" });
  expect(invoke("session_routine_live", { action: "session.update", sessionId: "conv_routine_agent", patch: { pinned: true } })).toMatchObject({ sessionId: "conv_routine_agent" });
  expect(invoke("session_routine_live", { action: "project.select", cwd: "/original/run/workspace" })).toMatchObject({ selectedProject: "/original/run/workspace" });
  expect(invoke("session_routine_live", { action: "routines.open" })).toEqual({ opened: "routines" });
  expect(() => invoke("foreign_session", { action: "state" })).toThrow("Caller is not owned");
  const control = { ui: async (_windowId: number, caller: string, command: object) => invoke(caller, command) };
  const owner = { windowId: 71, sessionId: "conv_routine_agent", cwd: "/original/run/workspace" };
  const extra = { signal: new AbortController().signal };
  for (const [name, command] of [
    ["desktop_state", { action: "state" }],
    ["desktop_settings_open", { action: "settings.open", section: "providers" }],
    ["desktop_session_update", { action: "session.update", sessionId: "conv_routine_agent", patch: { pinned: true } }],
    ["desktop_project_select", { action: "project.select", cwd: "/original/run/workspace" }],
    ["desktop_routines_open", { action: "routines.open" }],
  ] as const) {
    const result = await desktopUiResult(control as any, owner, command, name, extra);
    expect(result).not.toHaveProperty("isError", true);
  }
  const foreign = await desktopUiResult(control as any, { ...owner, sessionId: "foreign_session" }, { action: "state" }, "desktop_state", extra);
  expect(foreign).toHaveProperty("isError", true);
  expect(() => establishRoutineOwner(owners.get("session_routine_live")!, "foreign_session", owners)).toThrow("identity did not match");
});

it("keeps active routine owners and bounds ended owners", () => {
  const owners = new Map<string, RoutineOwnerRecord>();
  const record = (n: number): RoutineOwnerRecord => ({ liveSessionId: `live_${n}`, durableSessionId: `conv_${n}`, routineId: "routine_one", runId: `run_${n}`,
    session: { sessionId: `conv_${n}`, cwd: "/workspace", status: "active" } as any });
  for (let n = 0; n <= ROUTINE_OWNER_LIMIT; n += 1) establishRoutineOwner(record(n), `live_${n}`, owners);
  expect(owners.has("live_0")).toBe(true);
  expect(owners.has("conv_0")).toBe(true);
  expect(owners.size).toBe((ROUTINE_OWNER_LIMIT + 1) * 2);
  expect(routineOwnedSessions([], new Set(), {}, owners, "live_0")).toEqual([expect.objectContaining({ sessionId: "conv_0" })]);
  markRoutineOwnersEnded(owners, "routine_one", [{ id: "run_0", status: "waiting_permission" }]);
  expect(owners.has("live_0")).toBe(true);
  markRoutineOwnersEnded(owners, "routine_one", [{ id: "run_0", status: "completed" }]);
  expect(owners.has("live_0")).toBe(false);
  expect(owners.has("conv_0")).toBe(false);
  expect(owners.has("live_1")).toBe(true);
  for (let n = 1; n <= ROUTINE_OWNER_LIMIT; n += 1) {
    markRoutineOwnersEnded(owners, "routine_one", [{ id: `run_${n}`, status: "failed" }]);
  }
  expect(owners.size).toBeLessThanOrEqual(ROUTINE_OWNER_LIMIT);
  establishRoutineOwner(record(ROUTINE_OWNER_LIMIT + 1), `live_${ROUTINE_OWNER_LIMIT + 1}`, owners);
  expect(owners.has(`live_${ROUTINE_OWNER_LIMIT + 1}`)).toBe(true);
});

it("reconciles retained owners after reconnect, retries a failed read, and releases missing runs", async () => {
  const owners = new Map<string, RoutineOwnerRecord>();
  const record = (n: number, routineId = "routine_one"): RoutineOwnerRecord => ({
    liveSessionId: `live_${n}`, durableSessionId: `conv_${n}`, routineId, runId: `run_${n}`,
    session: { sessionId: `conv_${n}`, cwd: "/workspace", status: "active" } as any,
  });
  for (let n = 0; n < 260; n += 1) establishRoutineOwner(record(n), `live_${n}`, owners);
  establishRoutineOwner(record(260, "deleted_routine"), "live_260", owners);
  expect(owners.size).toBeGreaterThan(ROUTINE_OWNER_LIMIT);
  const reads = vi.fn(async ({ id }: { id: string; limit: number }) => {
    if (id === "deleted_routine") throw Error("This routine or run no longer exists. Refresh the list.");
    if (reads.mock.calls.filter(([args]) => args.id === id).length === 1) throw Error("Core is busy. Try again in a moment.");
    return { runs: [{ id: "run_0", status: "running" }, { id: "run_1", status: "interrupted" }] };
  });
  await reconcileRoutineOwners(owners, reads, { retryDelayMs: 0 });
  expect(reads.mock.calls.filter(([args]) => args.id === "routine_one")).toHaveLength(2);
  expect(owners.get("live_0")).toBe(owners.get("conv_0"));
  expect(owners.has("live_1")).toBe(false);
  expect(owners.has("live_2")).toBe(false);
  expect(owners.has("live_260")).toBe(false);
  expect(owners.size).toBeLessThanOrEqual(ROUTINE_OWNER_LIMIT);
});

it("bounds failed owner status reads without guessing that a run ended", async () => {
  const owners = new Map<string, RoutineOwnerRecord>();
  const owner: RoutineOwnerRecord = { liveSessionId: "live", durableSessionId: "conv", routineId: "routine_one", runId: "run_one",
    session: { sessionId: "conv", cwd: "/workspace", status: "active" } as any };
  establishRoutineOwner(owner, "live", owners);
  const read = vi.fn(async () => { throw Error("Core is busy. Try again in a moment."); });
  await reconcileRoutineOwners(owners, read, { retryDelayMs: 0 });
  expect(read).toHaveBeenCalledTimes(3);
  expect(owners.get("live")).toBe(owner);
  expect(owners.get("conv")).toBe(owner);
});

it("declines a preparation whose live session does not match Core's run", async () => {
  const registrar = vi.fn(async () => {});
  bridge.setRoutineOwnerRegistrar(registrar);
  bridge.setDesktopToolConfig(() => ({ name: "agenc-desktop-control", transport: "http", endpoint: "http://127.0.0.1:43117/mcp", localOnly: true, required: true }));
  mocks.rawListener!({ ...preparation, params: { ...preparation.params, sessionId: "foreign_session" } });
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("routine.session.prepare.respond", expect.objectContaining({ requestId: preparation.params.requestId, status: "declined" })));
  expect(registrar).not.toHaveBeenCalled();
  expect(mocks.request.mock.calls.some(([method]) => method === "session.mcp.addServer")).toBe(false);
});

it("receives preparation sent during connection initialization", async () => {
  await bridge.stop();
  mocks.request.mockClear();
  const original = mocks.connect.getMockImplementation()!;
  mocks.connect.mockImplementation(async (options: any) => {
    options.onNotification?.(preparation);
    return original(options);
  });
  bridge = new DaemonBridge();
  bridge.setPush(event => { events.push(event); });
  if ("setRoutineOwnerRegistrar" in bridge) bridge.setRoutineOwnerRegistrar(async () => {});
  bridge.setDesktopToolConfig(() => ({ name: "agenc-desktop-control", transport: "http", endpoint: "http://127.0.0.1:43117/mcp", localOnly: true, required: true }));
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method: string, params: any) => {
    if (method === "session.mcp.addServer") return { success: true, sessionId: params.sessionId, serverName: "agenc-desktop-control", toolCount: 1 };
    if (method === "routine.session.prepare.respond") return { accepted: true };
    return base(method, params);
  });
  await bridge.start();
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("routine.session.prepare.respond", { requestId: preparation.params.requestId, status: "attached" }));
});

it("carries a wallet mark through a routine and refuses unsafe Messages scheduling", async () => {
  const {chatWallet} = await import("../src/main/chatWallet.js");
  const source = await bridge.routineOpenSession({ id: "routine_one", runId: "routine_run_one" });
  chatWallet.mark(source.sessionId,"wallet");
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method: string, params: JsonObject) => {
    if (method === "routine.capabilities") return { version: 1, available: true, scheduleKinds: ["manual", "cron"],
      permissionModes: ["default","plan","acceptEdits","bypassPermissions"], timezone:"UTC", executionMode:"local",
      maxRoutines:10, maxRunsPerRoutine:10 };
    if (method === "routine.create") return { routine: routine("two") };
    return base(method, params);
  });
  const create = (sessionId: string) => bridge.routineCreate({
    name:"Tick", instructions:"Tick", cwd:process.cwd(), schedule:{kind:"manual"},
    permissionAuthority:{kind:"session", sessionId, toolCallId:"call-create"},
  });
  await create(chat("one").liveId);
  const target = await bridge.routineOpenSession({ id: "routine_two", runId: "routine_run_two" });
  expect(chatWallet.state(target.sessionId)).toBe("wallet");
  chatWallet.mark("inbox","messages");
  await expect(create("inbox")).rejects.toThrow(/Goals and routines/);
  expect(mocks.sentRequests.filter(r => r.method === "routine.create")).toHaveLength(1);
});
