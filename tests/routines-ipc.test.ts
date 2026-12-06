import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgencPreloadApi } from "../src/preload/index.js";
import type { DaemonBridge } from "../src/main/daemon.js";
import type { BrowserPane } from "../src/main/browserPane.js";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  exposed: { value: null as unknown }, invoke: vi.fn(),
}));
vi.mock("electron", () => ({
  app: { getPath: () => "/unused/routines-ipc", getVersion: () => "test" },
  BrowserWindow: { getAllWindows: () => [] }, Menu: {}, clipboard: {}, dialog: {}, nativeTheme: {}, shell: {},
  ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler) },
  ipcRenderer: { on: vi.fn(), invoke: mocks.invoke },
  contextBridge: { exposeInMainWorld: (_name: string, api: unknown) => { mocks.exposed.value = api; } },
  webFrame: {}, webUtils: {},
}));
vi.mock("../src/main/daemon.js", () => ({ DaemonBridge: class {}, spawnPathEnv: () => ({}) }));
vi.mock("../src/main/keystore.js", () => ({
  getProviderKey: vi.fn(() => { throw new Error("Unexpected credential access"); }),
  decryptProviderKeys: vi.fn(() => { throw new Error("Unexpected credential access"); }),
  listProviderKeys: () => [], setProviderKey: vi.fn(), deleteProviderKey: vi.fn(),
}));
import { registerIpc } from "../src/main/ipc.js";
import "../src/preload/index.js";

const operations = ["routineCapabilities", "routineList", "routineGet", "routineCreate", "routineUpdate", "routineDelete", "routineRun", "routineRuns", "routineCancel", "routineOpenSession"] as const;
const methods = Object.fromEntries(operations.map(name => [name, vi.fn(async input => ({ received: input }))]));
function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  return Promise.resolve().then(() => {
    const handler = mocks.handlers.get(channel);
    if (!handler) throw new Error("Missing IPC handler");
    return handler({}, ...args);
  });
}
beforeEach(() => {
  mocks.handlers.clear(); mocks.invoke.mockReset();
  for (const fn of Object.values(methods)) fn.mockClear();
  mocks.invoke.mockImplementation(invoke);
  registerIpc({ ...methods, setPush: vi.fn() } as unknown as DaemonBridge, {} as BrowserPane);
});

describe("routine preload and IPC", () => {
  const id = "routine_test";
  const create = { name: "Review", instructions: "Review local changes", cwd: "/tmp", schedule: { kind: "manual" } };
  const payloads: Record<typeof operations[number], unknown> = {
    routineCapabilities: undefined, routineList: undefined, routineGet: { id }, routineCreate: create,
    routineUpdate: { id, patch: { enabled: false } }, routineDelete: { id }, routineRun: { id },
    routineRuns: { id, limit: 10 }, routineCancel: { id, runId: "routine_run_test" },
    routineOpenSession: { id, runId: "routine_run_test" },
  };
  it.each(operations)("roundtrips %s through its exact preload channel and validated handler", async name => {
    const api = mocks.exposed.value as AgencPreloadApi;
    const fn = api[name] as (input?: unknown) => Promise<unknown>;
    await fn(payloads[name]);
    const noInput = name === "routineCapabilities" || name === "routineList";
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith(`agenc:${name}`, ...(noInput ? [] : [payloads[name]]));
    // The Routines screen is the operator's own: main, not the renderer, says so.
    const operator = name === "routineCreate" || name === "routineUpdate";
    expect(methods[name]).toHaveBeenCalledExactlyOnceWith(...(noInput ? [] : [
      operator ? { ...(payloads[name] as object), permissionAuthority: { kind: "operator" } } : payloads[name],
    ]));
  });
  it("passes the routine revision after applying the app model to a saved routine", async () => {
    const input = { id, expectedUpdatedAt: "2026-12-02T11:00:00.000Z" };
    await (mocks.exposed.value as AgencPreloadApi).routineRun(input);
    expect(methods.routineRun).toHaveBeenCalledExactlyOnceWith(input);
  });
  it("lets the Routines screen choose any mode a session could use", async () => {
    for (const permissionMode of ["default", "plan", "acceptEdits", "bypassPermissions"]) {
      await invoke("agenc:routineCreate", { ...create, permissionMode });
      expect(methods.routineCreate).toHaveBeenLastCalledWith({ ...create, permissionMode, permissionAuthority: { kind: "operator" } });
      await invoke("agenc:routineUpdate", { id, patch: { permissionMode } });
      expect(methods.routineUpdate).toHaveBeenLastCalledWith({ id, patch: { permissionMode }, permissionAuthority: { kind: "operator" } });
    }
  });
  it("rejects unknown authority and effect targets before any bridge mutation", async () => {
    const attempts: [string, unknown][] = [
      ["routineCreate", { ...create, env: { API_KEY: "synthetic-secret" } }],
      ["routineCreate", { ...create, runtimeOptions: { permissionMode: "bypassPermissions" } }],
      ["routineUpdate", { id, patch: { permissionMode: "auto" } }],
      // The renderer cannot name an authority; main adds the operator's own.
      ["routineCreate", { ...create, permissionAuthority: { kind: "operator" } }],
      ["routineUpdate", { id, patch: { enabled: false }, permissionAuthority: { kind: "session", sessionId: "chat" } }],
      ["routineCancel", { id, runId: "../../other" }],
      ["routineDelete", { id: "../outside" }],
    ];
    for (const [name, value] of attempts) await expect(invoke(`agenc:${name}`, value)).rejects.toThrow("Invalid routine request.");
    for (const fn of Object.values(methods)) expect(fn).not.toHaveBeenCalled();
  });
});
