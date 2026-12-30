import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcEvent } from "../src/shared/types.js";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";
import { createRendererState, rendererReducer } from "../src/renderer/src/store.js";

// After its daemon was killed mid-turn, Core reopens the chat and continues
// the turn on its own. That turn's approval reaches the chat's connection, but
// no turn this app started owns it, so before the fix no card was raised and
// the chat waited until a shutdown aborted the request. The daemon is a
// fixture: no Electron process, real daemon or model is involved.
const mocks = vi.hoisted(() => ({
  request: vi.fn(), attach: vi.fn(), resume: vi.fn(), connect: vi.fn(),
  listeners: [] as ((message: JsonObject) => void)[],
  releaseSend: undefined as (() => void) | undefined,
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
import { markComposerRequest } from "../src/main/messageChat.js";
import { DaemonBridge } from "../src/main/daemon.js";

const chat = "conv-chat";
const continued = "sub-conv-chat-14";
const cwd = "/fixture/project", time = "2026-11-20T13:53:02.000Z";
const row = { sessionId: chat, agentId: chat, cwd, status: "idle", createdAt: time };
let bridge: DaemonBridge;
let events: IpcEvent[];

function notify(params: JsonObject, method = "event.session_event"): void {
  for (const listener of mocks.listeners) listener({ jsonrpc: "2.0", method, params: { sessionId: chat, ...params } });
}
/** The continued turn's apply_patch asks, as Core sends it on the chat's connection. */
function continuedRequest(requestId: string): JsonObject {
  return {
    eventId: requestId, requestId, callId: "call_patch", turnId: continued, toolName: "apply_patch",
    permissions: ["tool.use"], input: { patch: "*** Begin Patch\n*** Update File: notes.txt\n@@\n gamma\n+delta\n*** End Patch" },
    reason: "Permission required to use apply_patch",
  };
}
function decision(requestId: string, value = "approved"): JsonObject {
  return { turnId: continued, event: { type: "permission_decision", payload: {
    requestId, callId: "call_patch", turnId: continued, decision: value, source: value === "abort" ? "aborted" : "user",
  } } };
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
/** What the person's window holds after these events. */
function shown() {
  let state = createRendererState();
  for (const event of events) state = rendererReducer(state, { type: "ipc", event, receivedAt: 1 });
  return state.permissions.map(permission => permission.requestId);
}
function questions() {
  return events.filter((event): event is Extract<IpcEvent, { kind: "elicitation-request" }> => event.kind === "elicitation-request")
    .map(event => event.elicitation);
}
function shownQuestions() {
  let state = createRendererState();
  for (const event of events) state = rendererReducer(state, { type: "ipc", event, receivedAt: 1 });
  return state.elicitations.map(elicitation => elicitation.pendingId);
}

/** Desktop reattaches the chat after the restart and sees Core's live turn. */
async function reattachWhileCoreContinues(): Promise<void> {
  mocks.activeTurnId = continued;
  await bridge.resumeSession(chat);
  await bridge.transcript(chat);
  expect(bridge.snapshot.activeTurns).toMatchObject([{ sessionId: chat, turnId: continued }]);
  notify({ turnId: continued, event: { type: "turn_resumed", payload: { turnId: continued, fromCheckpointSeq: 2, fromIteration: 1 } } });
}

beforeEach(async () => {
  vi.resetAllMocks(); events = []; mocks.listeners = []; mocks.releaseSend = undefined;
  mocks.pendingRequests = []; mocks.activeTurnId = undefined;
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: [row] };
    if (method === "tool.approve" || method === "tool.deny" || method === "session.cancelTurn" || method === "elicitation.respond") return {};
    if (method === "message.send") {
      // Core holds the person's message behind the turn it continues.
      await new Promise<void>(resolve => { mocks.releaseSend = resolve; });
      return { messageId: "cm-2", disposition: "accepted", terminal: { code: 0, message: "done" } };
    }
    if (method === "permission.list") return { permissions: [], pendingRequests: mocks.pendingRequests };
    if (method === "session.transcript.v2") return { schemaVersion: 2, sessionId: chat, runId: chat,
      historyEpoch: "fixture", asOfSequence: 0, messages: [], planModeSequence: 0,
      ...(mocks.activeTurnId !== undefined ? { activeTurn: { turnId: mocks.activeTurnId } } : {}) };
    if (method === "session.snapshot" || method === "session.applyConfig") return {};
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.attach.mockResolvedValue({ attach: { agentId: chat, sessionIds: [chat] } });
  mocks.resume.mockImplementation(async (sessionId: string) => ({ sessionId }));
  mocks.connect.mockImplementation(async () => ({
    request: mocks.request, close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {},
    onSessionNotification: (_id: string, listener: (message: JsonObject) => void) => {
      mocks.listeners.push(listener);
      return () => { mocks.listeners = mocks.listeners.filter(item => item !== listener); };
    },
    resumeSession: mocks.resume, attachAgent: mocks.attach, stopAgent: async () => {},
  }));
  bridge = new DaemonBridge(); bridge.setPush(event => events.push(event));
  await bridge.start();
});
afterEach(async () => { mocks.releaseSend?.(); await bridge.stop(); vi.unstubAllEnvs(); });

it("keeps a resumed Core turn from using the queued prompt's Messages identity", async () => {
  await reattachWhileCoreContinues();
  const request = { sessionId: chat, content: "and then?", operationId: "op-2", clientMessageId: "cm-2" };
  expect(bridge.prompt(request).accepted).toBe(true);
  await vi.waitFor(() => expect(rpcs("message.send")).toHaveLength(1));
  expect(bridge.messageTurn(chat)).toBe(false);

  notify({ turnId: continued, event: { type: "turn_complete", payload: { turnId: continued } } });
  notify({ event: { type: "user_message", messageId: "cm-2", payload: { message: request.content, messageId: "cm-2" } } });
  const turn = { clientMessageId: "cm-2", turnId: "own" };
  notify({ ...turn, event: { type: "turn_started", payload: turn } });
  expect(bridge.messageTurn(chat)).toBe(request.operationId);
});

describe.each([["off", undefined], ["on", "1"]] as const)("a turn Core continued after a restart (timeline switch %s)", (_label, timeline) => {
  beforeEach(() => { if (timeline !== undefined) vi.stubEnv("AGENC_DESKTOP_TIMELINE", timeline); });

  it("shows its approval as one card and answers Core once", async () => {
    await reattachWhileCoreContinues();
    notify(continuedRequest("event:501"), "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    const card = cards()[0]!;
    expect(card).toMatchObject({ sessionId: chat, requestId: "event:501", toolName: "apply_patch", turnId: continued });
    expect(card.operationId).toBeUndefined();
    expect(shown()).toEqual(["event:501"]);
    // A replayed delivery raises no second card.
    notify(continuedRequest("event:501"), "event.permission_request");
    expect(cards()).toHaveLength(1);

    expect(bridge.respondPermission(card.pendingId, { behavior: "allow", scope: "once" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.approve")).toEqual([{ sessionId: chat, requestId: "event:501", scope: "once" }]));
    expect(shown()).toEqual([]);
    // Core records the answer; nothing is sent again and no card comes back.
    notify(decision("event:501"));
    notify(continuedRequest("event:501"), "event.permission_request");
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(rpcs("tool.approve")).toHaveLength(1);
    expect(rpcs("tool.deny")).toEqual([]);
    expect(cards()).toHaveLength(1);
  });

  it("shows it while the person's next message waits behind that turn", async () => {
    await reattachWhileCoreContinues();
    expect(bridge.prompt({ sessionId: chat, content: "and then?", operationId: "op-2", clientMessageId: "cm-2" }).accepted).toBe(true);
    await vi.waitFor(() => expect(rpcs("message.send")).toHaveLength(1));
    notify(continuedRequest("event:601"), "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0]).toMatchObject({ requestId: "event:601", turnId: continued });
    expect(cards()[0]!.operationId).toBeUndefined();
    expect(shown()).toEqual(["event:601"]);
    expect(bridge.respondPermission(cards()[0]!.pendingId, { behavior: "deny", reason: "not now" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.deny")).toEqual([{ sessionId: chat, requestId: "event:601", reason: "not now" }]));
  });

  it("shows it when the turn asks before this app learned the turn is running", async () => {
    // The transcript read raced Core's resume: no live turn was named, and a
    // resumed turn sends no turn_started.
    await bridge.resumeSession(chat);
    expect(bridge.snapshot.activeTurns).toEqual([]);
    notify(continuedRequest("event:901"), "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(shown()).toEqual(["event:901"]);
  });

  it("raises no second card when the attach listing already showed the request", async () => {
    mocks.pendingRequests = [{ ownerRunId: chat, sessionId: chat, requestId: "event:701", turnId: continued,
      toolName: "apply_patch", input: { patch: "*** Begin Patch" } }];
    await reattachWhileCoreContinues();
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    notify(continuedRequest("event:701"), "event.permission_request");
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(cards()).toHaveLength(1);
    expect(bridge.snapshot.pendingPermissions.map(card => card.requestId)).toEqual(["event:701"]);
  });

  it("shows a question that turn asks as one card, answers Core once, and drops it when the turn ends", async () => {
    await reattachWhileCoreContinues();
    const question = { requestId: "input-1", turnId: continued,
      questions: [{ id: "color", question: "Which color?", options: [{ label: "Blue" }, { label: "Green" }] }] };
    notify(question, "event.user_input_request");
    await vi.waitFor(() => expect(questions()).toHaveLength(1));
    expect(questions()[0]).toMatchObject({ sessionId: chat, kind: "request_user_input" });
    expect(questions()[0]!.operationId).toBeUndefined();
    notify(question, "event.user_input_request");
    expect(questions()).toHaveLength(1);
    expect(shownQuestions()).toEqual([questions()[0]!.pendingId]);
    expect(bridge.respondElicitation(questions()[0]!.pendingId, { kind: "request_user_input", answers: { color: "Blue" } })).toBe(true);
    await vi.waitFor(() => expect(rpcs("elicitation.respond")).toEqual([{ sessionId: chat, requestId: "input-1",
      kind: "request_user_input", response: { answers: { color: { answers: ["Blue"] } } } }]));
    // A question still open when the turn ends goes with it, unanswered.
    notify({ ...question, requestId: "input-2" }, "event.user_input_request");
    await vi.waitFor(() => expect(questions()).toHaveLength(2));
    notify({ turnId: continued, event: { type: "turn_complete", payload: { turnId: continued } } });
    await vi.waitFor(() => expect(events).toContainEqual({ kind: "elicitation-resolved", pendingId: questions()[1]!.pendingId }));
    expect(bridge.snapshot.pendingElicitations).toEqual([]);
    expect(rpcs("elicitation.respond")).toHaveLength(1);
  });

  it("retires the card when Core settles the request some other way", async () => {
    await reattachWhileCoreContinues();
    notify(continuedRequest("event:801"), "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    const card = cards()[0]!;
    notify(decision("event:801", "abort"));
    await vi.waitFor(() => expect(resolved()).toContain(card.pendingId));
    expect(bridge.snapshot.pendingPermissions).toEqual([]);
    expect(shown()).toEqual([]);
    expect(bridge.respondPermission(card.pendingId, { behavior: "allow", scope: "once" })).toBe(false);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(rpcs("tool.approve")).toEqual([]);
    expect(rpcs("tool.deny")).toEqual([]);
  });
});

it.each([true, false])("only resets a Core conversation on a trusted composer submission (typed %s)", async typed => {
  const starting = vi.fn();
  bridge.setMessagesControls({ holds: () => true, close() {}, disconnect() {}, starting });
  const content = "🌲".repeat(5000);
  const request = { sessionId: chat, content, composerText: content, operationId: "op-2", clientMessageId: "cm-2" };
  markComposerRequest(request, vi.fn());
  expect(bridge.prompt(typed ? request : { ...request }).accepted).toBe(true);
  expect(starting).toHaveBeenCalledExactlyOnceWith(chat, typed);
  await vi.waitFor(() => expect(rpcs("message.send")).toHaveLength(1));
  expect(rpcs("message.send")[0].content).toBe(content);
});
