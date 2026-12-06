import { afterEach, describe, expect, it, vi } from "vitest";
const native = vi.hoisted(() => ({ windows: new Map<number, unknown>(), handlers: new Map<string, (...args: any[]) => unknown>() }));
vi.mock("electron", () => ({ BrowserWindow: { fromId: (id: number) => native.windows.get(id), fromWebContents: (sender: unknown) => [...native.windows.values()].find((win: any) => win.webContents === sender) },
  ipcMain: { handle: (name: string, callback: (...args: any[]) => unknown) => native.handlers.set(name, callback) },
  screen: { getDisplayMatching: () => ({ workArea: { x: -1920, y: 20, width: 1920, height: 1000 } }) } }));
import { DesktopControl, desktopFractionBounds } from "./desktopControl.js";

afterEach(() => { native.windows.clear(); native.handlers.clear(); vi.useRealTimers(); });
function windowFixture() {
  let maximized = false, minimized = false;
  const win = { id: 1, isDestroyed: () => false, getBounds: () => ({ x: 0, y: 0, width: 800, height: 700 }), getMinimumSize: () => [600, 400],
    isMaximized: () => maximized, isMinimized: () => minimized, isFullScreen: () => false, setFullScreen: vi.fn(), setBounds: vi.fn(),
    maximize: vi.fn(() => { maximized = true; }), unmaximize: vi.fn(() => { maximized = false; }), minimize: vi.fn(() => { minimized = true; }), restore: vi.fn(() => { minimized = false; }), close: vi.fn(),
    webContents: { mainFrame: {}, send: vi.fn() } };
  native.windows.set(1, win); return win;
}
describe("owned Desktop window operations", () => {
  it("maximizes idempotently instead of toggling and restores minimized windows", async () => {
    const win = windowFixture(), control = new DesktopControl(() => null);
    await control.window(1, { action: "minimize" }); await control.window(1, { action: "maximize" }); await control.window(1, { action: "maximize" });
    expect(win.maximize).toHaveBeenCalledOnce(); expect(win.restore).toHaveBeenCalledOnce();
  });
  it("fits 3/4 in the correct display work area, including negative origins", async () => {
    const win = windowFixture(), control = new DesktopControl(() => null);
    await control.window(1, { action: "resize", fraction: 0.75 }); expect(win.setBounds).toHaveBeenCalledWith({ x: -1680, y: 145, width: 1440, height: 750 });
    expect(desktopFractionBounds({ x: 0, y: 0, width: 500, height: 300 }, .75, "right", 800, 600)).toEqual({ x: 0, y: 0, width: 500, height: 300 });
    expect(() => control.window(1, { action: "resize", fraction: 9 })).toThrow();
  });
  it("waits for asynchronous minimize before dispatching restore", async () => {
    vi.useFakeTimers(); const win = windowFixture(); let minimized = false;
    win.isMinimized = () => minimized;
    win.minimize.mockImplementation(() => { setTimeout(() => { minimized = true; }, 200); });
    win.restore.mockImplementation(() => { setTimeout(() => { minimized = false; }, 200); });
    const control = new DesktopControl(() => null);
    const minimizing = control.window(1, { action: "minimize" });
    const restoring = control.window(1, { action: "restore" });
    await vi.advanceTimersByTimeAsync(150); expect(win.restore).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100); expect(win.restore).toHaveBeenCalledOnce();
    await expect(minimizing).resolves.toMatchObject({ minimized: true });
    await vi.advanceTimersByTimeAsync(250); await expect(restoring).resolves.toMatchObject({ minimized: false });
    control.dispose();
  });
  it("does not close until active work completes and never closes another window", () => {
    vi.useFakeTimers(); const win = windowFixture(); let blocked: string | null = "running task"; const control = new DesktopControl(() => blocked);
    expect(control.window(1, { action: "close" })).toMatchObject({ status: "scheduled" });
    vi.advanceTimersByTime(1000); expect(win.close).not.toHaveBeenCalled(); blocked = null; vi.advanceTimersByTime(500); expect(win.close).toHaveBeenCalledOnce(); control.dispose();
  });
  it("only accepts UI acknowledgments from the owning main frame", async () => {
    const win = windowFixture(), control = new DesktopControl(() => null); control.register();
    const result = control.ui(1, "session-one", { action: "state" }); await Promise.resolve(); await Promise.resolve();
    const request = win.webContents.send.mock.calls[0]?.[1]; expect(request.callerSessionId).toBe("session-one");
    const handler = native.handlers.get("agenc:desktopControlResponse")!;
    handler({ sender: win.webContents, senderFrame: {} }, { requestId: request.requestId, ok: true, value: "spoof" });
    handler({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, { requestId: request.requestId, ok: true, value: "actual" });
    await expect(result).resolves.toBe("actual"); control.dispose();
  });
  it("never dispatches a queued UI mutation after cancellation", async () => {
    const win = windowFixture(), control = new DesktopControl(() => null); control.register();
    const first = control.ui(1, "one", { action: "state" });
    const abort = new AbortController();
    const queued = control.ui(1, "one", { action: "settings.update", patch: { uiFontSize: 18 } }, abort.signal);
    const rejected = expect(queued).rejects.toThrow("cancelled before dispatch"); abort.abort();
    await Promise.resolve(); await Promise.resolve();
    const request = win.webContents.send.mock.calls[0]?.[1];
    native.handlers.get("agenc:desktopControlResponse")!({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, { requestId: request.requestId, ok: true, value: {} });
    await first; await rejected; expect(win.webContents.send).toHaveBeenCalledTimes(1); control.dispose();
  });
  it("discards queued UI operations when disposed even if the native window still exists", async () => {
    const win = windowFixture(), control = new DesktopControl(() => null); control.register();
    const pending = control.ui(1, "one", { action: "state" });
    const queued = control.ui(1, "one", { action: "settings.update", patch: { uiFontSize: 18 } });
    const activeFailure = expect(pending).rejects.toThrow("closed before acknowledging");
    const queuedFailure = expect(queued).rejects.toThrow("cancelled before dispatch");
    await Promise.resolve(); await Promise.resolve();
    control.dispose(); await activeFailure; await queuedFailure;
    expect(win.webContents.send).toHaveBeenCalledOnce();
  });
  it("does not schedule a close from an already cancelled request", () => {
    vi.useFakeTimers(); const win = windowFixture(), control = new DesktopControl(() => null);
    const abort = new AbortController(); abort.abort();
    expect(() => control.window(1, { action: "close" }, abort.signal)).toThrow("cancelled before dispatch");
    vi.advanceTimersByTime(120_000); expect(win.close).not.toHaveBeenCalled();
    expect(control.window(1, { action: "state" })).toMatchObject({ pendingClose: null });
    control.dispose();
  });
});
