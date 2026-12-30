import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from "electron";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { anything, macElectron } from "../../tests/helpers/mac-app.js";
import { MacKeychain } from "../../tests/helpers/mac-storage.js";
import { guardShellRequests } from "./trustedSender.js";

type Listener = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

/** Electron's `ipcMain.handle`, as far as the app uses it: one handler a channel. */
function requests() {
  const handlers = new Map<string, Listener>();
  const ipc = { handle: (channel: string, listener: Listener) => {
    if (handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
    handlers.set(channel, listener);
  } } as unknown as Pick<IpcMain, "handle">;
  return { ipc, handlers };
}

const address = "file:///opt/AgenC/resources/app.asar/out/renderer/index.html";

/** A window with its shell document, and the event of a request made there. */
function shell(url = address) {
  const mainFrame = { url };
  const webContents = { mainFrame, isDestroyed: () => false, setIgnoreMenuShortcuts() {}, send() {} };
  const window = { webContents, isDestroyed: () => false } as unknown as BrowserWindow;
  return { window, mainFrame, webContents, event: { sender: webContents, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent };
}

/** Requests from anywhere but the shell document in the main window's main frame. */
function strangers(own: ReturnType<typeof shell>): readonly (readonly [string, IpcMainInvokeEvent])[] {
  const from = (sender: unknown, senderFrame: unknown) => ({ sender, senderFrame }) as IpcMainInvokeEvent;
  const other = shell();
  return [
    ["another page's contents", other.event],
    ["a frame inside the window", from(own.webContents, { url: address })],
    ["a frame that is gone", from(own.webContents, null)],
    ["another page's contents with the shell's frame", from(other.webContents, own.mainFrame)],
    ["no sender", {} as IpcMainInvokeEvent],
  ];
}

describe("the guard in front of the window's requests", () => {
  it("answers the shell document and hands its arguments, answers and errors through", async () => {
    const { ipc, handlers } = requests();
    const own = shell();
    guardShellRequests(ipc, () => own.window, address);
    const seen = vi.fn((_event: unknown, a: number, b: number) => a + b);
    ipc.handle("sum", seen);
    ipc.handle("later", async () => { throw new Error("its own refusal"); });
    expect(handlers.get("sum")!(own.event, 2, 3)).toBe(5);
    expect(seen).toHaveBeenCalledExactlyOnceWith(own.event, 2, 3);
    await expect(handlers.get("later")!(own.event)).rejects.toThrow("its own refusal");
    // The address of the document with a fragment is the same document.
    own.mainFrame.url = `${address}#part`;
    expect(handlers.get("sum")!(own.event, 1, 1)).toBe(2);
  });

  it("refuses every other sender before the handler runs", () => {
    const { ipc, handlers } = requests();
    const own = shell();
    let window: BrowserWindow | null = own.window;
    guardShellRequests(ipc, () => window, address);
    const handler = vi.fn();
    ipc.handle("ask", handler);
    const ask = (event: IpcMainInvokeEvent) => () => handlers.get("ask")!(event);
    for (const [name, event] of strangers(own)) expect(ask(event), name).toThrow("only answered in AgenC Desktop's own window");
    for (const url of ["https://site.test/", "about:blank", `${address}?x`, `${address}.bak`, "http://localhost:5173/", ""]) {
      own.mainFrame.url = url;
      expect(ask(own.event), url).toThrow("only answered in AgenC Desktop's own window");
    }
    own.mainFrame.url = address;
    window = null;
    expect(ask(own.event), "no window").toThrow("only answered in AgenC Desktop's own window");
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("the app's own handlers", () => {
  let profile: string | undefined;
  afterEach(() => {
    for (const name of ["electron", "../../build/icon.png?asset", "../../build/icon-light.png?asset", "./runtimeStartup.js", "./appUpdates.js",
      "./paidJobQuit.js", "./market/marketBoot.js"]) vi.doUnmock(name);
    vi.resetModules();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    if (profile !== undefined) rmSync(profile, { recursive: true, force: true });
  });

  it("answer the shell document only, every one the app registers", async () => {
    profile = mkdtempSync(join(tmpdir(), "shell-requests-"));
    const { ipc, handlers } = requests();
    const own = shell();
    const electron = macElectron(profile, new MacKeychain());
    vi.stubEnv("HOME", join(profile, "home"));
    vi.stubEnv("SHELL", "/bin/sh");
    vi.stubEnv("AGENC_START_TIMES", "1");
    // Nothing of this computer's can be started, should a handler run after all.
    vi.stubEnv("PATH", join(profile, "no-programs"));
    vi.stubEnv("AGENC_BIN", join(profile, "no-programs", "agenc"));
    vi.stubEnv("ELECTRON_RENDERER_URL", "http://localhost:5173");
    own.mainFrame.url = "http://localhost:5173/";
    vi.resetModules();
    vi.doMock("../../build/icon.png?asset", () => ({ default: "icon.png" }));
    vi.doMock("../../build/icon-light.png?asset", () => ({ default: "icon-light.png" }));
    // Core, the updater and the wallet do not start, and nothing listens for the system's end: only what registers a request is under test.
    vi.doMock("./runtimeStartup.js", () => ({ startDesktopRuntime: () => new Promise(() => {}) }));
    vi.doMock("./appUpdates.js", async (original) => ({ ...await original<object>(), createAppUpdater: () => new Promise(() => {}) }));
    vi.doMock("./paidJobQuit.js", async (original) => ({ ...await original<object>(), endWithSystem() {} }));
    const market = new Proxy({}, { get: (_target, name) => name === "state" ? { status: "off" } : name === "prepareUpdateCapability" ? async () => {} : anything });
    vi.doMock("./market/marketBoot.js", async (original) => ({ ...await original<object>(), createMarketHost: () => market }));
    vi.doMock("electron", () => ({
      ...Object.fromEntries(["Menu", "MenuItem", "Notification", "WebContentsView", "View", "clipboard", "desktopCapturer", "dialog", "globalShortcut",
        "nativeImage", "nativeTheme", "net", "powerMonitor", "powerSaveBlocker", "protocol", "screen", "session", "shell", "systemPreferences",
        "webContents"].map((name) => [name, anything])),
      ...electron.module, BrowserWindow: anything, ipcMain: ipc,
    }));
    const { FirstRunStore } = await import("./firstRun.js");
    const read = vi.spyOn(FirstRunStore.prototype, "state");
    const app = electron.module.app as Electron.App;
    app.configureHostResolver = vi.fn();
    vi.stubGlobal("__ARC_PINS__", { arc: "test", descriptor: "test" });
    const lock = vi.spyOn(app, "requestSingleInstanceLock");
    await import("./index.js");
    // Only the lock holder reads the marker, alongside Electron startup.
    expect(read).toHaveBeenCalledOnce();
    expect(read.mock.invocationCallOrder[0]).toBeGreaterThan(lock.mock.invocationCallOrder[0]);
    await electron.ready();
    await read.mock.results[0].value;
    await new Promise(resolve => setImmediate(resolve));
    expect(read).toHaveBeenCalledOnce();
    // The test window reports itself destroyed. Reopening must read again.
    app.emit("second-instance", {} as Electron.Event, [], "", {});
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await read.mock.results[1].value;
    await vi.waitFor(() => expect(handlers.size).toBeGreaterThan(250), 20_000);
    const names = [...handlers.keys()];
    // One of each file that registers requests, so a part that stopped registering here is noticed.
    expect(names).toEqual(expect.arrayContaining(["agenc:messagesOpen", "agenc:startTime", "agenc:setMenuShortcuts", "agenc:mcpAdd", "agenc:openExternal", "agenc:permissionRespond",
      "agenc:trustWorkspace", "agenc:savePicture", "agenc:terminalStart", "agenc:market:call", "agenc:gitWorkflowGet", "agenc:desktopControlResponse",
      "agenc:openLegalNotice", "agenc:installAppUpdate", "agenc:localModels:scan", "agenc:whisper:status", "agenc:telegramStatus", "agenc:sshList",
      "agenc:outsideAgents", "agenc:marketConnect"]));
    const answered: string[] = [];
    for (const [channel, handler] of handlers) for (const [name, event] of strangers(own)) {
      try { await handler(event); answered.push(`${channel}: ${name}`); }
      catch (error) { if (!/only answered in AgenC Desktop's own window/.test(String(error))) answered.push(`${channel}: ${name}: ${String(error)}`); }
    }
    expect(answered).toEqual([]);
  }, 60_000);
});
