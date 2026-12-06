import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopControl } from "../src/main/desktopControl.js";
import { DesktopRoutinePreDispatchError, type RoutinesPort } from "../src/main/desktopRoutines.js";

const electron = vi.hoisted(() => ({ windows: new Map<number, any>(), handlers: new Map<string, (...args: any[]) => unknown>() }));
vi.mock("electron", () => ({
  BrowserWindow: { fromId: (id: number) => electron.windows.get(id),
    fromWebContents: (sender: unknown) => [...electron.windows.values()].find(win => win.webContents === sender) },
  ipcMain: { handle: (name: string, handler: (...args: any[]) => unknown) => electron.handlers.set(name, handler) },
  screen: {},
}));
const controls: DesktopControl[] = [];
afterEach(() => { for (const control of controls.splice(0)) control.dispose(); electron.windows.clear(); electron.handlers.clear(); });

function fixture() {
  const requests: Array<{ requestId: string; callerSessionId: string; command: unknown }> = [];
  const webContents = { mainFrame: {}, send: vi.fn((_channel, value) => requests.push(value)) };
  const win = { id: 71, isDestroyed: vi.fn(() => false), webContents };
  electron.windows.set(win.id, win);
  const port = { routineList: vi.fn(async () => ({ routines: [] })),
    routineCapabilities: vi.fn(async () => ({ version: 1, timezone: "UTC" })) };
  const control = new DesktopControl(() => null, port as unknown as RoutinesPort); controls.push(control); control.register();
  const owner = { sessionId: "owned-session", windowId: win.id, cwd: "/workspace" };
  const respond = (response: object, sender = webContents, frame = sender.mainFrame) => electron.handlers.get("agenc:desktopControlResponse")!(
    { sender, senderFrame: frame }, { requestId: requests.at(-1)!.requestId, ...response });
  return { control, owner, requests, respond, port, win };
}

describe("routine dispatch uses live owning renderer authorization", () => {
  it("refuses scheduled-run mutations before renderer IPC or Core dispatch", async () => {
    const f = fixture();
    const owner = { ...f.owner, routineRun: { routineId: "routine-one", runId: "run-one" } };
    await expect(f.control.routine(owner, { action: "run", id: "routine-one" })).rejects.toThrow(
      "A scheduled routine run cannot create or change routines. Open Routines to do that.",
    );
    expect(f.requests).toHaveLength(0);
    expect(f.port.routineList).not.toHaveBeenCalled();
    const read = f.control.routine(owner, { action: "list" });
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    f.respond({ ok: true, value: { projects: ["/workspace"] } });
    await expect(read).resolves.toMatchObject({ routines: [] });
  });
  it("registers a routine owner immediately while another UI operation awaits a reply", async () => {
    const f = fixture();
    const stalled = f.control.ui(f.win.id, "owned-session", { action: "state" });
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    const registration = f.control.registerRoutineOwner(f.win.id, {
      liveSessionId: "session_routine_live", durableSessionId: "conv_routine_agent", routineId: "routine_one", runId: "run_one",
      session: { sessionId: "conv_routine_agent", cwd: "/workspace", status: "active" },
    });
    await vi.waitFor(() => expect(f.requests).toHaveLength(2));
    expect(f.requests[1]).toMatchObject({ callerSessionId: "session_routine_live", command: { action: "routine.owner", owner: { durableSessionId: "conv_routine_agent" } } });
    f.respond({ ok: true, value: { registered: "conv_routine_agent" } });
    await expect(registration).resolves.toMatchObject({ registered: "conv_routine_agent" });
    electron.handlers.get("agenc:desktopControlResponse")!({ sender: f.win.webContents, senderFrame: f.win.webContents.mainFrame },
      { requestId: f.requests[0].requestId, ok: true, value: { projects: [] } });
    await stalled;
  });
  it("requires an acknowledged state read for the bound caller, not the active UI session", async () => {
    const f = fixture();
    const pending = f.control.routine(f.owner, { action: "list" });
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    expect(f.requests[0]).toMatchObject({ callerSessionId: "owned-session", command: { action: "state" } });
    expect(f.port.routineList).not.toHaveBeenCalled();
    f.respond({ ok: true, value: { activeSessionId: "another-session", projects: ["/workspace"] } });
    await expect(pending).resolves.toMatchObject({ routines: [], capabilities: { timezone: "UTC" } });
    expect(f.port.routineList).toHaveBeenCalledOnce();
  });
  it("does not accept a subframe or another window acknowledgement", async () => {
    const f = fixture(), pending = f.control.routine(f.owner, { action: "list" });
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    const other = { mainFrame: {}, send: vi.fn() }; electron.windows.set(72, { id: 72, webContents: other });
    f.respond({ ok: true, value: { projects: [] } }, other);
    f.respond({ ok: true, value: { projects: [] } }, f.win.webContents, {});
    await Promise.resolve(); expect(f.port.routineList).not.toHaveBeenCalled();
    f.respond({ ok: true, value: { projects: [] } }); await pending;
    expect(f.port.routineList).toHaveBeenCalledOnce();
  });
  it("rejects an unknown caller before any routine mutation is dispatched", async () => {
    const f = fixture(), pending = f.control.routine({ ...f.owner, sessionId: "foreign" }, { action: "list" });
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    f.respond({ ok: false, error: "Caller is not owned by this Desktop." });
    const error = await pending.catch(value => value);
    expect(error.message).toContain("not owned"); expect(error).toBeInstanceOf(DesktopRoutinePreDispatchError);
    expect(f.port.routineList).not.toHaveBeenCalled();
  });
  it("rejects malformed authorized state before any backend request", async () => {
    const f = fixture(), pending = f.control.routine(f.owner, { action: "list" });
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    f.respond({ ok: true, value: { projects: [42] } });
    await expect(pending).rejects.toBeInstanceOf(DesktopRoutinePreDispatchError);
    expect(f.port.routineList).not.toHaveBeenCalled();
  });
  it("revalidates disposal after authorization resolves but before routine dispatch", async () => {
    const f = fixture(), pending = f.control.routine(f.owner, { action: "list" });
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    f.respond({ ok: true, value: { projects: [] } }); f.control.dispose();
    await expect(pending).rejects.toBeInstanceOf(DesktopRoutinePreDispatchError);
    expect(f.port.routineList).not.toHaveBeenCalled();
  });
  it("names the owning chat session, never the active UI session, as the authority for a routine mutation", async () => {
    const workspace = await realpath(await mkdtemp(join(tmpdir(), "agenc-routine-owner-")));
    try {
      const f = fixture();
      const routineCreate = vi.fn(async () => ({ routine: {} }));
      Object.assign(f.port, { routineCreate });
      const owner = { ...f.owner, cwd: workspace };
      const pending = f.control.routine(owner, { action: "create", name: "Tick", instructions: "Append the time.", schedule: { kind: "manual" } }, undefined, "call-create");
      await vi.waitFor(() => expect(f.requests).toHaveLength(1));
      f.respond({ ok: true, value: { activeSessionId: "another-session", projects: [workspace] } });
      await pending;
      expect(routineCreate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        cwd: workspace, permissionAuthority: { kind: "session", sessionId: "owned-session", toolCallId: "call-create" },
      }), expect.any(Function));
    } finally { await rm(workspace, { recursive: true, force: true }); }
  });
  it("prevents dispatch to a closed owning window and refuses missing service dependency", async () => {
    const f = fixture(); f.win.isDestroyed.mockReturnValue(true);
    await expect(f.control.routine(f.owner, { action: "list" })).rejects.toBeInstanceOf(DesktopRoutinePreDispatchError);
    const noPort = new DesktopControl(() => null); controls.push(noPort);
    await expect(noPort.routine(f.owner, { action: "list" })).rejects.toThrow("unavailable");
    expect(f.requests).toHaveLength(0); expect(f.port.routineList).not.toHaveBeenCalled();
  });
});
