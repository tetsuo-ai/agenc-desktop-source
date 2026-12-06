import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcEvent } from "../src/shared/types.js";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { normalizeTranscriptV2 } from "../src/main/transcript-snapshot.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { materializeTranscript } from "../src/renderer/src/sessionProjection.js";
import { createRendererState, rendererReducer } from "../src/renderer/src/store.js";
import { reduceAskHistory, type AskHistory } from "../src/renderer/src/components/timeline/askHistory.js";

// A spawned sub-agent's approval is forwarded by Core on the parent's session
// under the child's own turn id. In Ask mode the child blocks until someone
// answers it, and the parent blocks in wait_agent on the child. No Electron
// process, real daemon or model is involved: the daemon is a fixture.
const mocks = vi.hoisted(() => ({
  request: vi.fn(), spawn: vi.fn(), attach: vi.fn(), resume: vi.fn(), connect: vi.fn(),
  listeners: [] as ((message: JsonObject) => void)[],
  releaseSend: undefined as (() => void) | undefined,
  connectOptions: [] as { onDisconnect?: (error?: Error) => void; capabilities?: JsonObject }[],
  pendingRequests: [] as JsonObject[],
  activeTurnId: undefined as string | undefined,
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test" }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => ({}), listProviderKeys: () => [] }));
vi.mock("../src/main/providerEnvOverrides.js", async (importOriginal) => ({ ...await importOriginal<Record<string, unknown>>(), providerEnvOverrides: () => ({}) }));
vi.mock("../src/main/compactionEnvOverrides.js", () => ({ compactionEnvOverrides: () => ({}) }));
vi.mock("../src/main/providerAuth.js", () => ({ providerAuthEnvOverrides: () => ({}), getProviderAuthState: () => ({}) }));
vi.mock("../src/main/daemon/cli.js", () => ({
  packagedWhisperEngineError: () => undefined, agencSpawnEnv: () => ({}), resolveAgencCommand: () => "/never-executed-core",
  createCliBridgeFields: () => ({}), providerStatus: async () => [],
  runCliLogin: async () => {}, invalidateAccountAccess: () => {},
  runAgencCli: () => { throw new Error("Unexpected CLI execution"); },
  resolveAgencCliCwd: () => "/fixture/project", spawnPathEnv: () => ({}),
}));
vi.mock("../src/main/daemon/plugins.js", () => ({ createPluginBridgeFields: () => ({ mcpAuthRuns: new Map() }), pluginStatus: async () => ({ errors: [] }) }));
vi.mock("../src/vendor/agenc-sdk/index.js", async original => ({
  ...await original<typeof import("../src/vendor/agenc-sdk/index.js")>(),
  resolveAgencHome: () => "/fixture/agenc", resolveDaemonSocketPath: () => "/fixture/agenc/socket", connect: mocks.connect,
}));
import { DaemonBridge } from "../src/main/daemon.js";
import { disclosure } from "./fixtures/cross-provider-disclosure.js";

const parent = "conv-parent", child = "f70d6b20-child", grandchild = "0a1b2c3d-grandchild";
const parentTurn = "sub-conv-parent-3", childTurn = `sub-${child}-0`;
const cwd = "/fixture/project", time = "2026-09-22T19:01:34.000Z";
const row = { sessionId: parent, agentId: parent, cwd, status: "idle", createdAt: time };
let bridge: DaemonBridge;
let events: IpcEvent[];

function notify(params: JsonObject, method = "event.session_event"): void {
  for (const listener of mocks.listeners) listener({ jsonrpc: "2.0", method, params: { sessionId: parent, ...params } });
}
function cards() {
  return events.filter((event): event is Extract<IpcEvent, { kind: "permission-request" }> => event.kind === "permission-request")
    .map(event => event.permission);
}
function resolved() {
  return events.filter((event): event is Extract<IpcEvent, { kind: "permission-resolved" }> => event.kind === "permission-resolved")
    .map(event => event.pendingId);
}
const rpcs = (method: string) => mocks.request.mock.calls.filter(([name]) => name === method).map(([, params]) => params as JsonObject);
function childRequest(requestId: string, extra: JsonObject = {}): JsonObject {
  return {
    eventId: `${requestId}:request_permissions`, requestId, callId: "call_exec", turnId: childTurn,
    sourceConversationId: child, sourceAgentNickname: "Braindance", sourceAgentPath: "/root/echo_probe",
    toolName: "exec_command", permissions: ["tool.use"], input: { cmd: "echo SUBAGENT_OK" },
    reason: "Permission required to use exec_command", ...extra,
  };
}
function decision(requestId: string, source = child): JsonObject {
  return { event: { type: "permission_decision", payload: {
    requestId, sourceConversationId: source, callId: "call_exec", turnId: childTurn, decision: "abort", source: "aborted",
  } } };
}

async function startParentTurn(): Promise<void> {
  expect(bridge.prompt({ sessionId: parent, content: "spawn a sub-agent", operationId: "op-1", clientMessageId: "cm-1" }).accepted).toBe(true);
  await vi.waitFor(() => expect(rpcs("message.send")).toHaveLength(1));
  notify({ event: { type: "user_message", messageId: "cm-1", payload: { message: "spawn a sub-agent", messageId: "cm-1" } } });
  notify({ turnId: parentTurn, clientMessageId: "cm-1", event: { type: "turn_started", payload: { turnId: parentTurn, clientMessageId: "cm-1" } } });
}

beforeEach(async () => {
  vi.resetAllMocks(); events = []; mocks.listeners = []; mocks.releaseSend = undefined;
  mocks.connectOptions = []; mocks.pendingRequests = []; mocks.activeTurnId = undefined;
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: [row] };
    if (method === "tool.approve" || method === "tool.deny" || method === "session.cancelTurn") return {};
    if (method === "message.send") {
      // The parent's turn stays open while its sub-agent waits.
      await new Promise<void>(resolve => { mocks.releaseSend = resolve; });
      return { messageId: "cm-1", disposition: "accepted", terminal: { code: 0, message: "done" } };
    }
    if (method === "permission.list") return { permissions: [], pendingRequests: mocks.pendingRequests };
    if (method === "session.transcript.v2") return { schemaVersion: 2, sessionId: parent, runId: parent,
      historyEpoch: "fixture", asOfSequence: 0, messages: [], planModeSequence: 0,
      ...(mocks.activeTurnId !== undefined ? { activeTurn: { turnId: mocks.activeTurnId } } : {}) };
    if (method === "session.snapshot" || method === "session.applyConfig") return {};
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.attach.mockResolvedValue({ attach: { agentId: parent, sessionIds: [parent] } });
  mocks.resume.mockImplementation(async (sessionId: string) => ({ sessionId }));
  mocks.connect.mockImplementation(async (options: (typeof mocks.connectOptions)[number]) => {
    mocks.connectOptions.push(options);
    return {
    request: mocks.request, close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {},
    onSessionNotification: (_id: string, listener: (message: JsonObject) => void) => {
      mocks.listeners.push(listener);
      return () => { mocks.listeners = mocks.listeners.filter(item => item !== listener); };
    },
    spawnAgent: mocks.spawn, resumeSession: mocks.resume, attachAgent: mocks.attach, stopAgent: async () => {},
    };
  });
  bridge = new DaemonBridge(); bridge.setPush(event => events.push(event));
  await bridge.start();
});
afterEach(async () => { mocks.releaseSend?.(); await bridge.stop(); });

describe("sub-agent permission requests", () => {
  it("releases a lost turn before publishing the retirement of its pending card", async () => {
    vi.stubEnv("AGENC_DESKTOP_TIMELINE", "1");
    try {
      await startParentTurn();
      notify(childRequest("closed-card"), "event.permission_request");
      await vi.waitFor(() => expect(cards()).toHaveLength(1));
      const pendingId = cards()[0]!.pendingId;
      let activeAtRetirement: string | null | undefined;
      bridge.setPush(event => {
        events.push(event);
        if (event.kind === "permission-resolved" && event.pendingId === pendingId) {
          activeAtRetirement = bridge.activeTurnOf(parent)?.operationId ?? null;
        }
      });
      const socket = mocks.connectOptions.find(value =>
        (value as { clientName?: string }).clientName === "agenc-desktop-turn")!;
      socket.onDisconnect!();
      expect(activeAtRetirement).toBeNull();
      expect(rpcs("tool.approve")).toEqual([]);
      expect(rpcs("tool.deny")).toEqual([]);
      expect(events.filter(event => event.kind === "turn-error")).toMatchObject([
        { turnId: parentTurn, code: "DAEMON_DISCONNECTED" },
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("shows an adopted turn's graceful shutdown as a resumable notice without a raw failure", async () => {
    mocks.activeTurnId = parentTurn;
    await bridge.transcript(parent);
    expect(events).toContainEqual(expect.objectContaining({ kind: "turn-state", turn: expect.objectContaining({ turnId: parentTurn }) }));
    notify({ turnId: parentTurn, eventId: "shutdown-1", event: { type: "turn_aborted", payload: {
      turnId: parentTurn, reason: "daemon_shutdown",
    } } });
    expect(events).not.toContainEqual(expect.objectContaining({ kind: "turn-error", code: "DAEMON_TURN_FAILED" }));
    expect(events).toContainEqual(expect.objectContaining({ kind: "turn-error",
      eventId: "shutdown-1", message: "The daemon stopped during this turn." }));

    let state = createRendererState();
    for (const event of events) state = rendererReducer(state, { type: "ipc", event, receivedAt: 1 });
    expect(materializeTranscript(state.sessions[parent]!).filter(item => item.kind === "error"))
      .toEqual([expect.objectContaining({ text: "The daemon stopped during this turn.", transportInterrupted: true })]);
    state = rendererReducer(state, { type: "hydrateStarted", sessionId: parent, requestId: "restart" });
    state = rendererReducer(state, { type: "hydrateSucceeded", sessionId: parent, requestId: "restart",
      snapshot: normalizeTranscriptV2(parent, { schemaVersion: 2, sessionId: parent, runId: parent,
        historyEpoch: "fixture", asOfSequence: 3, messages: [], events: [
          { type: "turn_aborted", eventId: "shutdown-1", committedSequence: 3,
            payload: { turnId: parentTurn, reason: "daemon_shutdown" } },
        ] }), marks: [] });
    const render = () => renderToStaticMarkup(createElement(Transcript, {
      items: materializeTranscript(state.sessions[parent]!), streaming: false,
      sessionKey: parent, cwd, onContinue: () => true,
    }));
    expect(render()).toContain("The daemon stopped during this turn.");
    expect(render()).toContain(">Continue</button>");
    expect(render()).not.toContain("daemon_shutdown");

    const resumed = { sessionId: parent, operationId: `daemon-turn:${parentTurn}`,
      clientMessageId: `daemon-turn:${parentTurn}`, turnId: parentTurn, phase: "streaming" as const,
      startedAt: time, permissionRequestIds: [], elicitationRequestIds: [] };
    state = rendererReducer(state, { type: "ipc", event: { kind: "turn-state", turn: resumed }, receivedAt: 2 });
    state = rendererReducer(state, { type: "ipc", event: { kind: "turn-result", sessionId: parent,
      operationId: resumed.operationId, turnId: parentTurn,
      result: { stopReason: "completed", exitCode: 0, finalMessage: "Done" } }, receivedAt: 3 });
    expect(render()).not.toContain(">Continue</button>");
  });
  it("advertises cross-provider consent and sends only marked once or session approvals", async () => {
    expect(mocks.connectOptions[0]?.capabilities).toMatchObject({ "approvals.cross_provider_spawn.v1": true });
    await startParentTurn();
    expect(mocks.connectOptions.some(options => (options as { clientName?: string }).clientName === "agenc-desktop-turn" &&
      options.capabilities?.["approvals.cross_provider_spawn.v1"] === true)).toBe(true);
    for (const [requestId, scope] of [["consent-once", "once"], ["consent-session", "session"]] as const) {
      notify(childRequest(requestId, { kind: "cross_provider_spawn", crossProvider: disclosure }), "event.permission_request");
      await vi.waitFor(() => expect(cards().some(card => card.requestId === requestId)).toBe(true));
      const card = cards().find(card => card.requestId === requestId)!;
      expect(card).toMatchObject({ kind: "cross_provider_spawn", crossProvider: disclosure });
      expect(bridge.respondPermission(card.pendingId, { behavior: "allow", scope })).toBe(false);
      expect(bridge.respondPermission(card.pendingId, { behavior: "allow", scope, approvalKind: "cross_provider_spawn" })).toBe(true);
    }
    await vi.waitFor(() => expect(rpcs("tool.approve")).toEqual([
      { sessionId: parent, requestId: "consent-once", scope: "once", approvalKind: "cross_provider_spawn" },
      { sessionId: parent, requestId: "consent-session", scope: "session", approvalKind: "cross_provider_spawn" },
    ]));
  });

  it("keeps two parallel consents separate and denies through tool.deny", async () => {
    await startParentTurn();
    notify(childRequest("consent-a", { kind: "cross_provider_spawn", crossProvider: disclosure }), "event.permission_request");
    notify(childRequest("consent-b", { kind: "cross_provider_spawn", crossProvider: { ...disclosure, taskId: "task-b" } }), "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    expect(bridge.respondPermission(cards()[0]!.pendingId, { behavior: "deny", reason: "declined" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.deny")).toEqual([{ sessionId: parent, requestId: "consent-a", reason: "declined" }]));
    expect(bridge.snapshot.pendingPermissions.map(card => card.requestId)).toEqual(["consent-b"]);
    expect(rpcs("tool.approve")).toEqual([]);
  });

  it("restores a cross-provider consent after reconnect and retires it when Core withdraws it", async () => {
    await startParentTurn();
    notify(childRequest("consent-restored", { kind: "cross_provider_spawn", crossProvider: disclosure }), "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    mocks.pendingRequests = [{ ownerRunId: parent, sessionId: child, requestId: "consent-restored", toolName: "spawn_agent",
      kind: "cross_provider_spawn", crossProvider: disclosure, sourceAgentNickname: "Braindance", sourceAgentPath: "/root/echo_probe" }];
    mocks.connectOptions[0]!.onDisconnect!(new Error("socket closed"));
    await vi.waitFor(() => expect(cards()).toHaveLength(2), { timeout: 12_000 });
    const restored = cards()[1]!;
    expect(restored).toMatchObject({ restored: true, kind: "cross_provider_spawn", crossProvider: disclosure });
    notify(decision("consent-restored"));
    await vi.waitFor(() => expect(resolved()).toContain(restored.pendingId));
    expect(bridge.respondPermission(restored.pendingId, { behavior: "allow", scope: "once", approvalKind: "cross_provider_spawn" })).toBe(false);
    expect(rpcs("tool.approve")).toEqual([]);
  }, 20_000);

  it("reconciles an answered consent after the control connection reconnects before Core acknowledges it", async () => {
    const requestId = "consent-awaiting-ack";
    const other = "conv-other";
    const baseRequest = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (method: string, params: JsonObject) => {
      if (method === "session.list") return { sessions: [row, { ...row, sessionId: other, agentId: other }] };
      if (method === "permission.list" && params.sessionId === other) return { permissions: [], pendingRequests: [] };
      return baseRequest(method, params);
    });
    mocks.attach.mockImplementation(async (agentId: string) => ({ attach: { agentId, sessionIds: [agentId] } }));
    await bridge.refresh();
    mocks.pendingRequests = [{ ownerRunId: parent, sessionId: child, requestId, toolName: "spawn_agent",
      kind: "cross_provider_spawn", crossProvider: disclosure }];
    await bridge.resumeSession(parent);
    await bridge.resumeSession(other);
    const card = cards()[0]!;
    expect(card.requestId).toBe(requestId);

    const originalRequest = mocks.request.getMockImplementation()!;
    let releaseApproval: (() => void) | undefined;
    let approvalCalls = 0;
    mocks.request.mockImplementation(async (method: string, params: JsonObject) => {
      if (method === "tool.approve" && ++approvalCalls === 1) {
        await new Promise<void>(resolve => { releaseApproval = resolve; });
        throw new Error("transport closed before acknowledgement");
      }
      return originalRequest(method, params);
    });
    try {
      expect(bridge.respondPermission(card.pendingId, { behavior: "allow", scope: "once", approvalKind: "cross_provider_spawn" })).toBe(true);
      await vi.waitFor(() => expect(releaseApproval).toBeTypeOf("function"));
      expect(bridge.snapshot.pendingPermissions).toEqual([]);

      // The other chat is selected again after reconnect; the waiting chat
      // must return through the bridge's own reconciliation.
      mocks.connectOptions[0]!.onDisconnect!(new Error("control socket closed"));
      await vi.waitFor(() => expect(bridge.snapshot.status).toBe("connected"), { timeout: 12_000 });
      await bridge.resumeSession(other);
      await vi.waitFor(() => expect(bridge.snapshot.pendingPermissions).toMatchObject([
        { sessionId: parent, requestId, restored: true, kind: "cross_provider_spawn" },
      ]), { timeout: 12_000 });
    } finally {
      releaseApproval?.();
    }
    const restored = bridge.snapshot.pendingPermissions[0]!;
    expect(bridge.respondPermission(restored.pendingId, { behavior: "allow", scope: "once", approvalKind: "cross_provider_spawn" })).toBe(true);
    await vi.waitFor(() => expect(approvalCalls).toBe(2));
  }, 20_000);

  it("retires a reattached chat's consent when the chat is terminated", async () => {
    const requestId = "consent-closed-chat";
    mocks.pendingRequests = [{ ownerRunId: parent, sessionId: child, requestId, toolName: "spawn_agent",
      kind: "cross_provider_spawn", crossProvider: disclosure }];
    await bridge.resumeSession(parent);
    const card = cards()[0]!;
    expect(bridge.snapshot.pendingPermissions.map(item => item.pendingId)).toEqual([card.pendingId]);
    expect(bridge.snapshot.activeTurns).toEqual([]);

    const originalRequest = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (method: string, params: JsonObject) =>
      method === "session.terminate" ? {} : originalRequest(method, params));
    const turnConnections = () => mocks.connectOptions.filter(options =>
      (options as { clientName?: string }).clientName === "agenc-desktop-turn").length;
    const before = turnConnections();
    await bridge.terminateSession(parent);
    expect(bridge.snapshot.pendingPermissions).toEqual([]);
    expect(resolved()).toContain(card.pendingId);
    await Promise.resolve();
    expect(turnConnections()).toBe(before);
  });

  it("shows consent arriving after reattachment to an already running parent turn only once", async () => {
    mocks.activeTurnId = parentTurn;
    await bridge.resumeSession(parent);
    await bridge.transcript(parent);
    expect(bridge.snapshot.activeTurns).toMatchObject([{ sessionId: parent, turnId: parentTurn }]);
    const request = { eventId: "late-consent", requestId: "late-consent", turnId: parentTurn,
      toolName: "spawn_agent", permissions: [], kind: "cross_provider_spawn", crossProvider: disclosure };
    notify(request, "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0]).toMatchObject({ sessionId: parent, requestId: "late-consent", kind: "cross_provider_spawn" });
    notify(request, "event.permission_request");
    expect(cards()).toHaveLength(1);
    notify(decision("late-consent", parent));
    await vi.waitFor(() => expect(resolved()).toContain(cards()[0]!.pendingId));
    expect(bridge.snapshot.pendingPermissions).toEqual([]);
    notify(request, "event.permission_request");
    expect(cards()).toHaveLength(1);
    notify({ ...request, eventId: "late-consent-2", requestId: "late-consent-2" }, "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    const ending = cards()[1]!;
    notify({ turnId: parentTurn, event: { type: "turn_complete", payload: { turnId: parentTurn } } });
    await vi.waitFor(() => expect(resolved()).toContain(ending.pendingId));
    expect(bridge.snapshot.pendingPermissions).toEqual([]);
  });

  it("retires consent on a lost turn connection and answers through its replacement", async () => {
    const clients: { request: ReturnType<typeof vi.fn>; closeTransport: () => void }[] = [];
    let failNextApproval = false;
    let blockNextApproval = false;
    let releaseApproval: (() => void) | undefined;
    mocks.connect.mockImplementation(async (options: (typeof mocks.connectOptions)[number]) => {
      mocks.connectOptions.push(options);
      let closed = false;
      const request = vi.fn(async (method: string, params: JsonObject) => {
        if (closed) throw new Error("transport closed");
        if (method === "tool.approve" && failNextApproval) {
          failNextApproval = false;
          throw new Error("approval transport failed");
        }
        if (method === "tool.approve" && blockNextApproval) {
          blockNextApproval = false;
          await new Promise<void>(resolve => { releaseApproval = resolve; });
          if (closed) throw new Error("transport closed");
        }
        return mocks.request(method, params);
      });
      clients.push({ request, closeTransport: () => { closed = true; options.onDisconnect?.(new Error("transport closed")); } });
      return {
        request, close: async () => { closed = true; }, listAgents: async () => ({ agents: [] }), onNotification: () => () => {},
        onSessionNotification: (_id: string, listener: (message: JsonObject) => void) => {
          mocks.listeners.push(listener);
          return () => { mocks.listeners = mocks.listeners.filter(item => item !== listener); };
        },
        spawnAgent: mocks.spawn, resumeSession: mocks.resume, attachAgent: mocks.attach,
      };
    });
    const requestId = "replaced-consent";
    mocks.pendingRequests = [{ ownerRunId: parent, sessionId: parent, requestId, toolName: "spawn_agent",
      kind: "cross_provider_spawn", crossProvider: disclosure }];
    await bridge.resumeSession(parent);
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    const stale = cards()[0]!;
    clients[0]!.closeTransport();
    await vi.waitFor(() => expect(resolved()).toContain(stale.pendingId));
    expect(bridge.respondPermission(stale.pendingId, { behavior: "allow", scope: "once", approvalKind: "cross_provider_spawn" })).toBe(false);
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    const live = cards()[1]!;
    expect(live.pendingId).not.toBe(stale.pendingId);
    expect(bridge.snapshot.pendingPermissions.map(card => card.pendingId)).toEqual([live.pendingId]);
    failNextApproval = true;
    expect(bridge.respondPermission(live.pendingId, { behavior: "allow", scope: "once", approvalKind: "cross_provider_spawn" })).toBe(true);
    await vi.waitFor(() => expect(clients[1]!.request.mock.calls.some(([method]) => method === "tool.approve")).toBe(true));
    expect(clients[0]!.request.mock.calls.some(([method]) => method === "tool.approve")).toBe(false);
    await vi.waitFor(() => expect(cards()).toHaveLength(3));
    const retry = cards()[2]!;
    expect(retry).toMatchObject({ requestId, responseError: "approval transport failed" });
    expect(bridge.snapshot.pendingPermissions.map(card => card.pendingId)).toEqual([retry.pendingId]);
    expect(bridge.respondPermission(retry.pendingId, { behavior: "allow", scope: "once", approvalKind: "cross_provider_spawn" })).toBe(true);
    await vi.waitFor(() => expect(clients[1]!.request.mock.calls.filter(([method]) => method === "tool.approve")).toHaveLength(2));

    const racingId = "answer-before-disconnect";
    mocks.pendingRequests = [{ ownerRunId: parent, sessionId: parent, requestId: racingId,
      toolName: "spawn_agent", kind: "cross_provider_spawn", crossProvider: disclosure }];
    notify({ requestId: racingId, turnId: parentTurn, toolName: "spawn_agent", permissions: [],
      kind: "cross_provider_spawn", crossProvider: disclosure }, "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(4));
    blockNextApproval = true;
    expect(bridge.respondPermission(cards()[3]!.pendingId, { behavior: "allow", scope: "once", approvalKind: "cross_provider_spawn" })).toBe(true);
    await vi.waitFor(() => expect(releaseApproval).toBeTypeOf("function"));
    clients[1]!.closeTransport();
    await vi.waitFor(() => expect(cards()).toHaveLength(5));
    releaseApproval?.();
    const replacement = cards()[4]!;
    await vi.waitFor(() => expect(bridge.snapshot.pendingPermissions).toMatchObject([
      { pendingId: replacement.pendingId, responseError: "transport closed" },
    ]));
    expect(bridge.respondPermission(replacement.pendingId, { behavior: "allow", scope: "once", approvalKind: "cross_provider_spawn" })).toBe(true);
    await vi.waitFor(() => expect(clients[2]!.request.mock.calls.some(([method]) => method === "tool.approve")).toBe(true));
  });
  it("control: the parent's own request in the same turn raises an unattributed card", async () => {
    await startParentTurn();
    notify({ eventId: "event:46", requestId: "event:46", callId: "call_spawn", turnId: parentTurn,
      toolName: "spawn_agent", permissions: ["tool.use"], input: { message: "echo" } }, "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0]).toMatchObject({ sessionId: parent, requestId: "event:46", operationId: "op-1" });
    expect(cards()[0]!.subAgent).toBeUndefined();
  });

  it("shows a child's forwarded request as a card attributed to the child and routes the answer back", async () => {
    await startParentTurn();
    notify(childRequest("child-approval:ns:event:14"), "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    const card = cards()[0]!;
    expect(card).toMatchObject({
      sessionId: parent, requestId: "child-approval:ns:event:14", toolName: "exec_command",
      input: { cmd: "echo SUBAGENT_OK" },
      subAgent: { sessionId: child, nickname: "Braindance", agentPath: "/root/echo_probe" },
    });
    // A card for an async child must survive the parent's turn ending.
    expect(card.operationId).toBeUndefined();
    expect(bridge.snapshot.pendingPermissions.map(item => item.pendingId)).toContain(card.pendingId);

    // A replayed delivery never raises a second card.
    notify(childRequest("child-approval:ns:event:14"), "event.permission_request");
    expect(cards()).toHaveLength(1);

    expect(bridge.respondPermission(card.pendingId, { behavior: "allow", scope: "once" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.approve")).toEqual([
      { sessionId: parent, requestId: "child-approval:ns:event:14", scope: "once" },
    ]));
  });

  it("sends a denial for the child back to Core under the parent's session", async () => {
    await startParentTurn();
    notify(childRequest("child-approval:ns:event:20"), "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(bridge.respondPermission(cards()[0]!.pendingId, { behavior: "deny", reason: "denied in AgenC Desktop" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.deny")).toEqual([
      { sessionId: parent, requestId: "child-approval:ns:event:20", reason: "denied in AgenC Desktop" },
    ]));
  });

  it("shows a nested sub-agent's request, and one that arrives while no parent turn is running", async () => {
    await startParentTurn();
    // The parent's turn ends: an async child can outlive it and still ask.
    notify({ turnId: parentTurn, clientMessageId: "cm-1", event: { type: "turn_complete", payload: { turnId: parentTurn } } });
    mocks.releaseSend?.();
    await vi.waitFor(() => expect(bridge.snapshot.activeTurns).toHaveLength(0));
    notify(childRequest("child-approval:nested:event:3", {
      sourceConversationId: grandchild, sourceAgentNickname: "Ghost", sourceAgentPath: "/root/echo_probe/inner",
      turnId: `sub-${grandchild}-0`,
    }), "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0]).toMatchObject({ sessionId: parent, subAgent: { sessionId: grandchild, nickname: "Ghost" } });
  });

  it("retires the card when Core settles the request elsewhere (Stop, timeout or another client) without answering it again", async () => {
    await startParentTurn();
    notify(childRequest("child-approval:ns:event:30"), "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    const card = cards()[0]!;
    notify(decision("child-approval:ns:event:30"));
    await vi.waitFor(() => expect(resolved()).toContain(card.pendingId));
    expect(bridge.snapshot.pendingPermissions).toEqual([]);
    expect(bridge.respondPermission(card.pendingId, { behavior: "allow", scope: "once" })).toBe(false);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(rpcs("tool.approve")).toEqual([]);
    expect(rpcs("tool.deny")).toEqual([]);
  });

  it("folds a Write that Core allowed with a cached file grant without sending another answer", async () => {
    vi.stubEnv("AGENC_DESKTOP_TIMELINE", "1");
    try {
      await startParentTurn();
      notify({ requestId: "event:84", callId: "second-write", turnId: parentTurn,
        toolName: "Write", permissions: ["tool.use"], input: { file_path: "/fixture/project/existing.txt", content: "indigo" },
      }, "event.permission_request");
      await vi.waitFor(() => expect(cards()).toHaveLength(1));
      notify({ event: { type: "permission_decision", payload: { requestEventId: "event:84",
        callId: "second-write", turnId: parentTurn, decision: "approved_for_session", source: "cache" } } });
      await vi.waitFor(() => expect(resolved()).toContain(cards()[0]!.pendingId));
      const history = events.reduce<AskHistory>((asks, event) => reduceAskHistory(asks, event), []);
      expect(history).toMatchObject([{ state: "answered", answer: "Allowed this file for this chat" }]);
      expect(bridge.snapshot.pendingPermissions).toEqual([]);
      expect(rpcs("tool.approve")).toEqual([]);
      expect(rpcs("tool.deny")).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  /** What Core's permission.list reports for the child's still-pending request. */
  function corePending(requestId: string): JsonObject {
    return {
      ownerRunId: parent, sessionId: child, requestId, toolName: "exec_command", turnId: childTurn,
      input: { cmd: "echo SUBAGENT_OK" }, reason: "Permission required to use exec_command",
      sourceAgentNickname: "Braindance", sourceAgentPath: "/root/echo_probe",
    };
  }

  it("advertises that it lists pending approvals, so Core counts it as able to show one", () => {
    expect(mocks.connectOptions[0]?.capabilities).toMatchObject({ "approvals.pending.list.v1": true });
  });

  it("shows an unanswered child card again after a disconnect, and the answer reaches the child", async () => {
    await startParentTurn();
    const requestId = "child-approval:ns:event:40";
    notify(childRequest(requestId), "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    const before = cards()[0]!;
    // Core keeps the session and the child's request across the disconnect.
    mocks.pendingRequests = [corePending(requestId)];
    mocks.connectOptions[0]!.onDisconnect!(new Error("socket closed"));
    // The dead connection is never asked to deny it, and the stale card goes.
    await vi.waitFor(() => expect(resolved()).toContain(before.pendingId));
    expect(rpcs("tool.deny")).toEqual([]);

    // Reconnect: Core's pending request comes back as a card for the child.
    await vi.waitFor(() => expect(cards()).toHaveLength(2), { timeout: 12_000 });
    const after = cards()[1]!;
    expect(after).toMatchObject({
      sessionId: parent, requestId, toolName: "exec_command", input: { cmd: "echo SUBAGENT_OK" },
      subAgent: { sessionId: child, nickname: "Braindance", agentPath: "/root/echo_probe" },
    });
    expect(bridge.snapshot.pendingPermissions.map((item) => item.pendingId)).toEqual([after.pendingId]);
    // A replay of the live event after reconnect does not raise a duplicate.
    notify(childRequest(requestId), "event.permission_request");
    expect(cards()).toHaveLength(2);

    expect(bridge.respondPermission(after.pendingId, { behavior: "allow", scope: "once" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.approve")).toEqual([{ sessionId: parent, requestId, scope: "once" }]));
  }, 20_000);

  it("shows a child request Core already holds when the session is attached", async () => {
    mocks.pendingRequests = [corePending("child-approval:ns:event:50")];
    await bridge.resumeSession(parent);
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0]).toMatchObject({
      sessionId: parent, requestId: "child-approval:ns:event:50",
      subAgent: { sessionId: child, nickname: "Braindance" },
    });
  });

  it("carries a restored request's fileWritePreview through the same reconciliation path as a live one", async () => {
    mocks.pendingRequests = [{
      ...corePending("child-approval:ns:event:60"), toolName: "Write",
      input: { file_path: "/tmp/example.txt", content: "new content\n" },
      fileWritePreview: { kind: "existing", content: "old content\n" },
    }];
    await bridge.resumeSession(parent);
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0]).toMatchObject({
      sessionId: parent, requestId: "child-approval:ns:event:60", toolName: "Write",
      fileWritePreview: { kind: "existing", content: "old content\n" },
    });
  });

  it("carries a restored missing-file and unavailable fileWritePreview the same way", async () => {
    mocks.pendingRequests = [
      { ...corePending("child-approval:ns:event:61"), toolName: "Write", fileWritePreview: { kind: "missing" } },
      { ...corePending("child-approval:ns:event:62"), toolName: "Write", fileWritePreview: { kind: "unavailable", reason: "symlink outside the workspace" } },
    ];
    await bridge.resumeSession(parent);
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    expect(cards()[0]).toMatchObject({ requestId: "child-approval:ns:event:61", fileWritePreview: { kind: "missing" } });
    expect(cards()[1]).toMatchObject({ requestId: "child-approval:ns:event:62", fileWritePreview: { kind: "unavailable", reason: "symlink outside the workspace" } });
  });

  it("drops a restored request's fileWritePreview when it is not one of Core's three known shapes", async () => {
    mocks.pendingRequests = [{
      ...corePending("child-approval:ns:event:63"), toolName: "Write",
      fileWritePreview: "old content as a plain string, no longer a valid shape",
    }];
    await bridge.resumeSession(parent);
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0]).not.toHaveProperty("fileWritePreview");
  });
});
