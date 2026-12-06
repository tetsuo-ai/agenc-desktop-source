import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IpcMainInvokeEvent, WebContents } from "electron";
import { WhisperBridge } from "../src/main/whisperBridge.js";
const mocks = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>(), quits: [] as Array<() => void> }));
vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, listener: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, listener) },
  app: { once: (_event: string, listener: () => void) => mocks.quits.push(listener) },
}));
import { registerWhisperIpc } from "../src/main/whisperIpc.js";
afterEach(() => { for (const quit of mocks.quits.splice(0)) quit(); mocks.handlers.clear(); });

class Sender extends EventEmitter {
  readonly mainFrame = {};
  destroyed = false;
  readonly sent: Array<[string, unknown]> = [];
  isDestroyed(): boolean { return this.destroyed; }
  send(channel: string, payload: unknown): void { this.sent.push([channel, payload]); }
}
const status = { available: false, engine: "whisper.cpp", models: [] };
function setup() {
  const bridge = { status: vi.fn(async () => status), install: vi.fn(async () => status), transcribe: vi.fn(async () => ({ text: "sample", model: "base", provider: "local" })), cancel: vi.fn(() => ({ cancelled: false })), releaseOwner: vi.fn(), close: vi.fn() };
  const sender = new Sender();
  registerWhisperIpc(bridge as unknown as WhisperBridge, event => event.sender === sender as unknown as WebContents);
  const event = { sender, senderFrame: sender.mainFrame };
  const call = (name: string, ...args: unknown[]) => Promise.resolve().then(() => mocks.handlers.get(`agenc:whisper:${name}`)!(event, ...args));
  return { bridge, sender, event, call };
}
describe("native Whisper IPC authority and lifecycle", () => {
  it.each(["status", "install", "transcribe", "cancel"])("rejects an unrelated window, child frame or destroyed owner for %s", async method => {
    const f = setup(), listener = mocks.handlers.get(`agenc:whisper:${method}`)!;
    for (const event of [{ sender: new Sender(), senderFrame: f.sender.mainFrame }, { sender: f.sender, senderFrame: {} }, { sender: f.sender, senderFrame: null }]) {
      expect(() => listener(event)).toThrow("WHISPER_UNTRUSTED");
    }
    f.sender.destroyed = true; expect(() => listener(f.event)).toThrow("WHISPER_UNTRUSTED");
    for (const name of ["status", "install", "transcribe", "cancel"] as const) expect(f.bridge[name]).not.toHaveBeenCalled();
  });
  it("passes only the exact registered owner and attaches lifecycle listeners once", async () => {
    const f = setup(), audio = { requestId: "request", data: "fixture", model: "base", language: "auto" };
    await f.call("status"); await f.call("status"); await f.call("install", "base"); await f.call("transcribe", audio); await f.call("cancel", "request");
    expect(f.bridge.status).toHaveBeenCalledWith(f.sender); expect(f.bridge.install).toHaveBeenCalledWith(f.sender, "base", expect.any(Function));
    expect(f.bridge.transcribe).toHaveBeenCalledWith(f.sender, audio); expect(f.bridge.cancel).toHaveBeenCalledWith(f.sender, "request");
    expect(f.sender.listenerCount("destroyed")).toBe(1); expect(f.sender.listenerCount("render-process-gone")).toBe(1); expect(f.sender.listenerCount("did-start-navigation")).toBe(1);
    await expect(f.call("status", { audio: "not allowed" })).rejects.toThrow("WHISPER_INVALID_REQUEST"); expect(f.bridge.status).toHaveBeenCalledTimes(2);
  });
  it("releases audio/install work on main-frame navigation, crash and destruction, not child navigation", async () => {
    const f = setup(); await f.call("status");
    f.sender.emit("did-start-navigation", {}, "about:blank", false, false); expect(f.bridge.releaseOwner).not.toHaveBeenCalled();
    f.sender.emit("did-start-navigation", {}, "about:blank", false, true); expect(f.bridge.releaseOwner).toHaveBeenCalledExactlyOnceWith(f.sender);
    f.sender.emit("render-process-gone", {}); expect(f.bridge.releaseOwner).toHaveBeenCalledTimes(2);
    f.sender.emit("destroyed"); expect(f.bridge.releaseOwner).toHaveBeenCalledTimes(3);
    expect(f.sender.listenerCount("render-process-gone")).toBe(0); expect(f.sender.listenerCount("did-start-navigation")).toBe(0);
  });
  it("releases listeners and every active lane on application quit", async () => {
    const f = setup(); await f.call("status"); mocks.quits[0]!();
    expect(f.bridge.releaseOwner).toHaveBeenCalledExactlyOnceWith(f.sender); expect(f.bridge.close).toHaveBeenCalledOnce();
    expect(f.sender.eventNames()).toEqual([]);
  });
  it("sends only the byte count, to the window that asked, and nothing once it is gone", async () => {
    const f = setup();
    await f.call("install", "base");
    const report = f.bridge.install.mock.calls[0]![2] as (receivedBytes: unknown) => void;
    // Whatever reaches this boundary, only a whole, non-negative number crosses it.
    for (const value of [{ model: "base", receivedBytes: 1 }, "/private/model.partial", -1, 1.5, Number.NaN]) report(value);
    report(1_024);
    expect(f.sender.sent).toEqual([["agenc:whisper:installProgress", 1_024]]);
    f.sender.destroyed = true;
    report(2_048);
    expect(f.sender.sent).toHaveLength(1);
  });
  it.each([
    ["destroyed", (sender: Sender) => sender.emit("destroyed")],
    ["crashed", (sender: Sender) => sender.emit("render-process-gone", {})],
    ["navigated", (sender: Sender) => sender.emit("did-start-navigation", {}, "about:blank", false, true)],
  ] as const)("stops watching the download as soon as the window is %s, even if Core never answers", async (_how, leave) => {
    const request = vi.fn(() => new Promise<never>(() => {}));
    const close = vi.fn(() => new Promise<void>(() => {}));
    const stop = vi.fn();
    let report: ((receivedBytes: number) => void) | undefined;
    const bridge = new WhisperBridge(async () => ({ request, close }), { watchInstall: onBytes => { report = onBytes; return stop; } });
    const sender = new Sender();
    registerWhisperIpc(bridge, event => event.sender === sender as unknown as WebContents);
    const event = { sender, senderFrame: sender.mainFrame } as unknown as IpcMainInvokeEvent;
    void Promise.resolve(mocks.handlers.get("agenc:whisper:install")!(event, "base")).catch(() => {});
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    report?.(512);
    expect(sender.sent).toHaveLength(1);
    leave(sender);
    // At once, not after Core answers or the connection finishes closing.
    expect(stop).toHaveBeenCalledOnce();
    report?.(1_024);
    expect(sender.sent).toEqual([["agenc:whisper:installProgress", 512]]);
  });
  it("cancels an in-progress model install when its renderer is destroyed", async () => {
    let reject!: (reason: Error) => void;
    const pending = new Promise<never>((_resolve, no) => { reject = no; });
    const close = vi.fn(async () => { reject(new Error("fixture disconnect")); });
    const request = vi.fn(() => pending), bridge = new WhisperBridge(async () => ({ request, close })), sender = new Sender();
    registerWhisperIpc(bridge, event => event.sender === sender as unknown as WebContents);
    const event = { sender, senderFrame: sender.mainFrame } as unknown as IpcMainInvokeEvent;
    const install = Promise.resolve(mocks.handlers.get("agenc:whisper:install")!(event, "small"));
    const assertion = expect(install).rejects.toThrow("WHISPER_CANCELLED"); await Promise.resolve();
    sender.emit("destroyed"); await assertion; expect(close).toHaveBeenCalled(); expect(request).toHaveBeenCalledExactlyOnceWith("audio.whisper.install", { model: "small" });
  });
});
