import { randomUUID } from "node:crypto";
import { BrowserWindow, ipcMain, screen } from "electron";
import { DesktopUiPreDispatchError, desktopUiCommandSchema, desktopWindowCommandSchema, type DesktopUiResponse, type RoutineOwnerRecord } from "../shared/desktopControl.js";
import { DesktopRoutines, DesktopRoutinePreDispatchError, type RoutinesPort } from "./desktopRoutines.js";
import type { DesktopSurfaceOwner } from "./terminal.js";
import { DesktopWindowPreDispatchError } from "./terminalError.js";

/** Only the owning app renderer can acknowledge an app-state operation. */
export class DesktopControl {
  readonly #pending = new Map<string, { windowId: number; resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  #tail: Promise<unknown> = Promise.resolve();
  #windowTail: Promise<unknown> = Promise.resolve();
  #windowGeneration = 0;
  #closeTimer: ReturnType<typeof setInterval> | undefined;
  #closeRequest: { operationId: string; windowId: number; expiresAt: number } | null = null;
  readonly #routines: DesktopRoutines | undefined;

  constructor(private readonly closeBlocked: () => string | null, routinesPort?: RoutinesPort) {
    this.#routines = routinesPort ? new DesktopRoutines(routinesPort) : undefined;
  }

  register(): void {
    ipcMain.handle("agenc:desktopControlResponse", (event, response: DesktopUiResponse) => {
      if (!response || typeof response.requestId !== "string") return;
      const pending = this.#pending.get(response.requestId);
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!pending || !win || win.id !== pending.windowId || event.senderFrame !== event.sender.mainFrame) return;
      this.#pending.delete(response.requestId); clearTimeout(pending.timer);
      if (response.ok === true) pending.resolve(response.value);
      else pending.reject(new (response.noEffect === true ? DesktopUiPreDispatchError : Error)(typeof response.error === "string" ? response.error.slice(0, 2000) : "Desktop operation failed"));
    });
  }

  registerRoutineOwner(windowId: number, owner: RoutineOwnerRecord): Promise<unknown> {
    // Preparation has Core's four-second deadline. It cannot wait behind a
    // renderer mutation from another session on the ordinary serialized lane.
    return this.ui(windowId, owner.liveSessionId, { action: "routine.owner", owner }, undefined, 3000, false);
  }

  ui(windowId: number, callerSessionId: string, input: unknown, signal?: AbortSignal, timeoutMs = 8000, serialize = true): Promise<unknown> {
    const command = desktopUiCommandSchema.parse(input);
    const generation = this.#windowGeneration;
    const send = () => new Promise<unknown>((resolve, reject) => {
      // Once IPC is sent its outcome must be acknowledged, not guessed cancelled.
      // A cancelled queued operation, however, must never reach the renderer.
      if (generation !== this.#windowGeneration || signal?.aborted) { reject(new DesktopUiPreDispatchError("Desktop operation cancelled before dispatch.")); return; }
      const win = this.#window(windowId);
      const requestId = randomUUID();
      const timer = setTimeout(() => {
        this.#pending.delete(requestId);
        reject(new Error("Desktop did not acknowledge the operation. Its outcome is unknown; inspect state before retrying."));
      }, timeoutMs);
      this.#pending.set(requestId, { windowId, resolve, reject, timer });
      try { win.webContents.send("agenc:desktopControl", { requestId, callerSessionId, command }); }
      catch (error) { clearTimeout(timer); this.#pending.delete(requestId); reject(error); }
    });
    const run = serialize ? this.#tail.catch(() => {}).then(send) : send();
    if (serialize) this.#tail = run;
    return run;
  }

  routine(owner: DesktopSurfaceOwner, input: unknown, signal?: AbortSignal, toolCallId?: unknown): Promise<unknown> {
    if (!this.#routines) return Promise.reject(new DesktopRoutinePreDispatchError("Routines are unavailable in this Desktop instance."));
    const action = typeof input === "object" && input !== null ? (input as { action?: unknown }).action : undefined;
    if (owner.routineRun && action !== "list" && action !== "get" && action !== "runs") {
      return Promise.reject(new DesktopRoutinePreDispatchError("A scheduled routine run cannot create or change routines. Open Routines to do that."));
    }
    const generation = this.#windowGeneration;
    const assertCurrent = () => {
      if (generation !== this.#windowGeneration) throw new DesktopRoutinePreDispatchError("Desktop closed before the routine operation was dispatched.");
      const win = BrowserWindow.fromId(owner.windowId);
      if (!win || win.isDestroyed()) throw new DesktopRoutinePreDispatchError("The owning Desktop window is no longer open.");
    };
    return this.#routines.execute(input, { cwd: owner.cwd, sessionId: owner.sessionId,
      toolCallId: typeof toolCallId === "string" ? toolCallId : undefined, assertCurrent, authorize: async () => {
      assertCurrent();
      // The renderer refuses unknown caller sessions before returning its state.
      // This is an authorization read. DesktopRoutines can prove that no routine mutation
      // was dispatched if this read fails, even when its IPC outcome is unavailable.
      const state = await this.ui(owner.windowId, owner.sessionId, { action: "state" }, signal);
      assertCurrent();
      const projects = (state as { projects?: unknown } | null)?.projects;
      if (!Array.isArray(projects) || projects.length > 10_000 || projects.some(path => typeof path !== "string" || path.length > 4096)) {
        throw new DesktopRoutinePreDispatchError("Desktop could not verify its project list.");
      }
      return projects as string[];
    } }, signal);
  }

  window(windowId: number, input: unknown, signal?: AbortSignal): unknown {
    const command = desktopWindowCommandSchema.parse(input);
    // The refusals below happen before any native window call, so the tool can
    // report a known no-effect. Anything thrown after a transition was sent
    // keeps its plain error: the window may already have moved.
    if (signal?.aborted) throw new DesktopWindowPreDispatchError("Window operation cancelled before dispatch.");
    const win = this.#window(windowId);
    if (command.action === "close") {
      // Return the receipt before closing. Never interrupt the turn delivering it
      // or silently kill a user's open shell. Only this Desktop window is closed.
      if (this.#closeRequest) return { status: "scheduled", ...this.#closeRequest };
      const request = { operationId: randomUUID(), windowId, expiresAt: Date.now() + 120_000 };
      this.#closeRequest = request;
      this.#closeTimer = setInterval(() => {
        if (Date.now() > request.expiresAt || win.isDestroyed()) { this.#cancelClose(); return; }
        if (this.closeBlocked() !== null) return;
        this.#cancelClose(); win.close();
      }, 500);
      return { status: "scheduled", ...request, waitingFor: this.closeBlocked(), note: "Closes after active work and terminal tabs finish; expires after two minutes." };
    }
    const snapshot = () => ({ windowId, bounds: win.getBounds(), maximized: win.isMaximized(), minimized: win.isMinimized(),
      fullscreen: win.isFullScreen(), pendingClose: this.#closeRequest });
    if (command.action === "state") return snapshot();
    const generation = this.#windowGeneration;
    // Native macOS transitions are asynchronous. A restore sent before minimize
    // completes can otherwise do nothing and report a falsely restored window.
    const run = this.#windowTail.catch(() => {}).then(async () => {
      if (generation !== this.#windowGeneration || signal?.aborted) throw new DesktopWindowPreDispatchError("Window operation cancelled before dispatch.");
      this.#window(windowId);
      const settle = async (matches: () => boolean): Promise<void> => {
        const deadline = Date.now() + 6000;
        while (!matches()) {
          if (win.isDestroyed() || generation !== this.#windowGeneration) throw new Error("Window closed before the operation was acknowledged.");
          if (Date.now() >= deadline) throw new Error("Native window transition was not acknowledged. Inspect window state before retrying.");
          await new Promise(resolve => setTimeout(resolve, 30));
        }
      };
      const restore = async () => { if (win.isMinimized()) { win.restore(); await settle(() => !win.isMinimized()); } };
      const unmaximize = async () => { if (win.isMaximized()) { win.unmaximize(); await settle(() => !win.isMaximized()); } };
      if (command.action === "maximize") {
        await restore();
        if (!win.isMaximized()) { win.maximize(); await settle(() => win.isMaximized()); }
      }
      if (command.action === "minimize" && !win.isMinimized()) { win.minimize(); await settle(() => win.isMinimized()); }
      if (command.action === "restore") {
        if (win.isFullScreen()) { win.setFullScreen(false); await settle(() => !win.isFullScreen()); }
        await restore(); await unmaximize();
      }
      if (command.action === "fullscreen" && win.isFullScreen() !== command.enabled) {
        win.setFullScreen(command.enabled); await settle(() => win.isFullScreen() === command.enabled);
      }
      if (command.action === "resize") {
        if (win.isFullScreen()) throw new DesktopWindowPreDispatchError("Exit fullscreen before resizing the window.");
        await restore(); await unmaximize();
        const area = screen.getDisplayMatching(win.getBounds()).workArea;
        const [minWidth, minHeight] = win.getMinimumSize();
        const bounds = desktopFractionBounds(area, command.fraction, command.position ?? "center", minWidth, minHeight);
        win.setBounds(bounds);
      }
      return snapshot();
    });
    this.#windowTail = run;
    return run;
  }

  #window(id: number): BrowserWindow {
    const win = BrowserWindow.fromId(id);
    if (!win || win.isDestroyed()) throw new DesktopWindowPreDispatchError("The owning Desktop window is no longer open.");
    return win;
  }
  #cancelClose(): void { clearInterval(this.#closeTimer); this.#closeTimer = undefined; this.#closeRequest = null; }
  dispose(): void {
    this.#windowGeneration += 1;
    this.#cancelClose();
    for (const pending of this.#pending.values()) { clearTimeout(pending.timer); pending.reject(new Error("Desktop closed before acknowledging the operation.")); }
    this.#pending.clear();
  }
}

export function desktopFractionBounds(area: { x: number; y: number; width: number; height: number }, fraction: number, position: "center" | "left" | "right", minWidth: number, minHeight: number) {
  const width = Math.min(area.width, Math.max(minWidth, Math.round(area.width * fraction)));
  const height = Math.min(area.height, Math.max(minHeight, Math.round(area.height * fraction)));
  return { width, height, x: area.x + (position === "left" ? 0 : position === "right" ? area.width - width : Math.round((area.width - width) / 2)),
    y: area.y + Math.round((area.height - height) / 2) };
}
