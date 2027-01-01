import { afterEach, expect, it, vi } from "vitest";

const expose = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ contextBridge: { exposeInMainWorld: expose }, ipcRenderer: {} }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  expose.mockClear();
});

it.each([
  [false, true, true], [true, false, true], [true, true, false], [true, true, true],
])("exposes Messages only to the sandboxed, isolated main frame (%s %s %s)", async (isMainFrame, sandboxed, contextIsolated) => {
  vi.stubGlobal("process", Object.create(process, {
    isMainFrame: { value: isMainFrame }, sandboxed: { value: sandboxed }, contextIsolated: { value: contextIsolated },
  }));
  await import("../../preload/messages.js");
  if (isMainFrame && sandboxed && contextIsolated) {
    expect(expose).toHaveBeenCalledOnce();
    expect(expose.mock.calls[0]![0]).toBe("messages");
    expect(Object.keys(expose.mock.calls[0]![1]).sort()).toEqual(["connection", "request", "subscribe", "viewing", "whisper"]);
    expect(Object.keys(expose.mock.calls[0]![1].whisper).sort()).toEqual(["cancel","onInterrupt","start","transcribe"]);
  } else expect(expose).not.toHaveBeenCalled();
});

it("only relays real activations of the static title strip controls", async () => {
  const { ipcRenderer } = await import("electron");
  const invoke = vi.fn(async () => {});
  const handlers = new Map<string, (event: { isTrusted: boolean }) => void>();
  const ready = vi.fn();
  vi.stubGlobal("document", {
    addEventListener: ready,
    getElementById: (id: string) => ({
      addEventListener: (_name: string, handler: (event: { isTrusted: boolean }) => void) => handlers.set(id, handler),
    }),
  });
  vi.stubGlobal("process", Object.create(process, {
    isMainFrame: { value: true }, sandboxed: { value: true }, contextIsolated: { value: true },
  }));
  Object.assign(ipcRenderer, { invoke, on: vi.fn() });
  await import("../../preload/messages.js");
  ready.mock.calls.find(([name]) => name === "DOMContentLoaded")![1]();
  expect([...handlers.keys()]).toEqual(["show-sidebar", "minimize", "maximize", "close"]);
  for (const handler of handlers.values()) handler({ isTrusted: false });
  expect(invoke).not.toHaveBeenCalled();
  handlers.get("show-sidebar")!({ isTrusted: true });
  expect(invoke.mock.calls).toEqual([["messages:window","show-sidebar"]]);
});

it("requires a user activation for a Messages report on the private request channel", async () => {
  const { ipcRenderer } = await import("electron");
  const invoke = vi.fn(async () => {});
  Object.assign(ipcRenderer, { invoke, on: vi.fn() });
  vi.stubGlobal("process", Object.create(process, {
    isMainFrame: { value: true }, sandboxed: { value: true }, contextIsolated: { value: true },
  }));
  const userActivation = { isActive: false };
  vi.stubGlobal("navigator", { userActivation });
  await import("../../preload/messages.js");
  const api = expose.mock.calls[0]![1];
  const request = { action: "report", chat: 1 };
  await expect(api.request(request)).rejects.toThrow("Press Report");
  expect(invoke).not.toHaveBeenCalled();
  userActivation.isActive = true;
  await api.request(request);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("messages:request", request);
});
