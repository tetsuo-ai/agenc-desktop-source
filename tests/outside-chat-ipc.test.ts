/**
 * A normal AgenC chat is unchanged by outside-agent chats: with the switch off
 * (no host) and on (a host holding a Claude Code chat), every request for a
 * Core session reaches the daemon bridge with the same arguments and returns
 * the same answer, and the session list the renderer gets holds the same Core
 * sessions. Requests for an outside chat never reach the bridge.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonBridge } from "../src/main/daemon.js";
import type { BrowserPane } from "../src/main/browserPane.js";
import type { IpcEvent, SessionInfo } from "../src/shared/types.js";
import { OutsideChatHost } from "../src/main/outsideAgents/chat/chatHost.js";
import { Emitter, type OutsideAgentEngine, type OutsideAgentEvent } from "../src/main/outsideAgents/chat/engine.js";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  sent: [] as unknown[],
}));
vi.mock("electron", async () => ({
  app: { getPath: (await import("node:os")).tmpdir, getVersion: () => "test" },
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: (_channel: string, event: unknown) => mocks.sent.push(event) } }] },
  Menu: {}, clipboard: {}, dialog: {}, nativeTheme: {}, shell: {},
  ipcMain: { handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) },
  ipcRenderer: { invoke: vi.fn() }, contextBridge: { exposeInMainWorld: () => {} }, webFrame: {}, webUtils: {},
}));
vi.mock("../src/main/daemon.js", () => ({ DaemonBridge: class {}, spawnPathEnv: () => ({}) }));
vi.mock("../src/main/keystore.js", () => ({ getProviderKey: vi.fn(), decryptProviderKeys: vi.fn(), listProviderKeys: () => [], setProviderKey: vi.fn(), deleteProviderKey: vi.fn() }));
import { registerIpc } from "../src/main/ipc.js";

const CORE: SessionInfo = { sessionId: "core-session-1", cwd: "/work/a", status: "active", model: "grok-4.6", provider: "grok" };

/** A bridge that records every call and answers each with a value naming it. */
function recordingBridge() {
  const calls: Array<[string, unknown[]]> = [];
  let push: (event: IpcEvent) => void = () => {};
  const target = {
    get snapshot() { return { status: "connected", sessions: [CORE], agents: [] }; },
    setPush: (fn: (event: IpcEvent) => void) => { push = fn; },
  };
  const bridge = new Proxy(target, {
    get(object, key) {
      if (key in object) return Reflect.get(object, key);
      if (typeof key !== "string") return undefined;
      return (...args: unknown[]) => { calls.push([key, args]); return Promise.resolve({ answeredBy: key }); };
    },
  });
  return { bridge: bridge as unknown as DaemonBridge, calls, push: (event: IpcEvent) => push(event) };
}

class QuietEngine implements OutsideAgentEngine {
  readonly harness = "claude-code" as const;
  readonly agentSessionId = null;
  readonly busy = false;
  readonly events = new Emitter<OutsideAgentEvent>();
  onEvent(listener: (event: OutsideAgentEvent) => void) { return this.events.on(listener); }
  async send() {}
  answer() { return false; }
  async interrupt() {}
  async stop() {}
}

const invoke = (channel: string, ...args: unknown[]) => Promise.resolve(mocks.handlers.get(channel)!({ sender: {} }, ...args));

/** Every session request a chat makes, for one Core session id. */
async function coreSessionRequests(): Promise<unknown[]> {
  const prompt = { sessionId: CORE.sessionId, content: "hello", operationId: "op-1", clientMessageId: "cm-1" };
  return [
    await invoke("agenc:resumeSession", CORE.sessionId, false),
    await invoke("agenc:transcript", CORE.sessionId, false),
    await invoke("agenc:usage", CORE.sessionId),
    await invoke("agenc:prompt", prompt),
    await invoke("agenc:cancelTurn", { sessionId: CORE.sessionId, operationId: "op-1" }),
    await invoke("agenc:setSessionModel", { sessionId: CORE.sessionId, model: "grok-4.6", provider: "grok" }),
    await invoke("agenc:setSessionPermissionMode", { sessionId: CORE.sessionId, mode: "default" }),
    await invoke("agenc:effectReviews", CORE.sessionId),
    await invoke("agenc:permissionRespond", "core-pending-1", { behavior: "allow", scope: "session" }),
    await invoke("agenc:terminateSession", CORE.sessionId),
  ];
}

function setup(on: boolean) {
  mocks.handlers.clear();
  mocks.sent.length = 0;
  const recorded = recordingBridge();
  const host = on ? new OutsideChatHost({ push: () => {}, storePath: null, engine: () => new QuietEngine() }) : null;
  const outside = host?.create({ harness: "claude-code", cwd: "/work/b" }) ?? null;
  registerIpc(recorded.bridge, {} as BrowserPane, undefined, undefined, host);
  return { ...recorded, host, outside };
}

describe("a normal AgenC chat with outside agents switched off and on", () => {
  beforeEach(() => { mocks.handlers.clear(); });

  it("sends the same requests to Core and gets the same answers", async () => {
    const off = setup(false);
    const answersOff = await coreSessionRequests();
    const callsOff = structuredClone(off.calls);
    const on = setup(true);
    const answersOn = await coreSessionRequests();
    expect(on.calls).toEqual(callsOff);
    expect(answersOn).toEqual(answersOff);
    expect(callsOff.map(call => call[0])).toEqual([
      "resumeSession", "transcript", "usage", "prompt", "cancelTurn", "setSessionModel", "setSessionPermissionMode",
      "effectReviews", "respondPermission", "terminateSession",
    ]);
  });

  it("lists the same Core sessions, with an outside chat added after them only when the switch is on", async () => {
    const off = setup(false);
    const stateOff = await invoke("agenc:getState") as { sessions: SessionInfo[] };
    off.push({ kind: "sessions-updated", sessions: [CORE] });
    expect(stateOff.sessions).toEqual([CORE]);
    expect(mocks.sent).toEqual([{ kind: "sessions-updated", sessions: [CORE] }]);
    // Any other event passes through as it is.
    off.push({ kind: "remote-turn-idle", sessionId: CORE.sessionId, operationId: "x" });
    expect(mocks.sent.at(-1)).toEqual({ kind: "remote-turn-idle", sessionId: CORE.sessionId, operationId: "x" });

    const on = setup(true);
    const stateOn = await invoke("agenc:getState") as { sessions: SessionInfo[] };
    expect(stateOn.sessions[0]).toEqual(CORE);
    expect(stateOn.sessions.slice(1).map(session => session.outsideAgent)).toEqual(["claude-code"]);
    on.push({ kind: "sessions-updated", sessions: [CORE] });
    const listed = mocks.sent.at(-1) as Extract<IpcEvent, { kind: "sessions-updated" }>;
    expect(listed.sessions[0]).toEqual(CORE);
    expect(listed.sessions[1]?.sessionId).toBe(on.outside!.sessionId);
  });

  it("never sends a request for an outside chat to Core", async () => {
    const on = setup(true);
    const id = on.outside!.sessionId;
    await invoke("agenc:resumeSession", id, false);
    const transcript = await invoke("agenc:transcript", id, false) as { sessionId: string; entries: unknown[] };
    await invoke("agenc:usage", id);
    await invoke("agenc:setSessionModel", { sessionId: id, model: "x" });
    await invoke("agenc:setSessionPermissionMode", { sessionId: id, mode: "bypassPermissions" });
    await invoke("agenc:effectReviews", id);
    await invoke("agenc:cancelTurn", { sessionId: id, operationId: "op-9" });
    await invoke("agenc:terminateSession", id);
    expect(transcript).toMatchObject({ sessionId: id, entries: [] });
    expect(on.calls).toEqual([]);
  });
});
