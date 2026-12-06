import { mkdtemp, mkdir, realpath, rm, symlink, lstat, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopRoutines, DesktopRoutinePreDispatchError, desktopRoutineCommandSchema, type DesktopRoutineAccess, type RoutinesPort } from "../src/main/desktopRoutines.js";
import { RoutineBridge, RoutineRejectedError, parseRoutineRun } from "../src/main/daemon/routines.js";
import type { Routine, RoutineCapabilities } from "../src/shared/routines.js";
import type { AgencClient } from "../src/vendor/agenc-sdk/client.js";

const time = "2026-09-09T10:00:00.000Z";
const create = { action: "create", name: "Review", instructions: "Inspect the project", schedule: { kind: "manual" } };
const capabilities: RoutineCapabilities = { version: 1, available: true, scheduleKinds: ["manual", "cron"],
  permissionModes: ["default", "plan"], timezone: "Europe/Berlin", executionMode: "local", maxRoutines: 100, maxRunsPerRoutine: 50 };
const directories: string[] = [];
afterEach(async () => { for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true }); });
async function fixture() {
  const temp = await mkdtemp(join(tmpdir(), "agenc-desktop-routines-unit-")); directories.push(temp);
  const root = await realpath(temp);
  const cwd = join(root, "workspace"), project = join(root, "project"), outside = join(root, "outside");
  await Promise.all([cwd, project, outside].map(path => mkdir(path)));
  const routine: Routine = { id: "routine_test", name: "Review", description: "Private description", instructions: "Private instructions",
    cwd, schedule: { kind: "manual" }, permissionMode: "plan", enabled: true, notifyOnCompletion: true,
    createdAt: time, updatedAt: time, nextRunAt: null, lastRun: null };
  const run = { id: "run_test", routineId: routine.id, status: "running" as const, trigger: "manual" as const,
    startedAt: time, finishedAt: null, agentId: "agent_test", sessionId: "session_test", coreRunId: null, error: null };
  const port = {
    routineCapabilities: vi.fn(async () => capabilities), routineList: vi.fn(async () => ({ routines: [routine] })),
    routineGet: vi.fn(async () => ({ routine })), routineCreate: vi.fn(async () => ({ routine })),
    routineUpdate: vi.fn(async () => ({ routine })), routineDelete: vi.fn(async () => ({ deleted: true as const })),
    routineRun: vi.fn(async () => ({ run })), routineRuns: vi.fn(async () => ({ runs: [run] })),
    routineCancel: vi.fn(async () => ({ run: { ...run, status: "cancelled" as const } })),
  } satisfies RoutinesPort;
  const access = { cwd, sessionId: "owner-session", toolCallId: "call-fixture", authorize: vi.fn(async () => [project]), assertCurrent: vi.fn() } satisfies DesktopRoutineAccess;
  return { root, cwd, project, outside, routine, run, port, access, service: new DesktopRoutines(port) };
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }

describe("Desktop routine ingress", () => {
  it.each([
    // The model may name a mode, never an authority: Core reads the chat's own mode.
    { ...create, permissionAuthority: { kind: "operator" } },
    { ...create, permissionAuthority: { kind: "session", sessionId: "another-chat" } },
    { action: "update", id: "one", patch: { enabled: false }, expectedUpdatedAt: time, permissionAuthority: { kind: "operator" } },
    { ...create, permissionMode: "auto" }, { ...create, permissionMode: "dontAsk" }, { ...create, cwd: "../outside" },
    { ...create, env: { PRIVATE: "not echoed" } }, { ...create, credentials: "not echoed" },
    { ...create, runtimeOptions: {} }, { ...create, schedule: { kind: "cron", expression: "* * * * *", timezone: "UTC" } },
    { ...create, expectedWorkspace: { cwd: "/tmp", dev: "1", ino: "2" } },
    { action: "update", id: "one", patch: { cwd: "/tmp" }, expectedUpdatedAt: time, expectedWorkspace: { cwd: "/tmp", dev: "1", ino: "2" } },
    { ...create, name: "🙂".repeat(33) }, { ...create, instructions: "x".repeat(16_385) },
    { action: "update", id: "one", patch: { enabled: false } },
    { action: "update", id: "one", patch: {}, expectedUpdatedAt: time },
    { action: "update", id: "one", patch: { enabled: undefined }, expectedUpdatedAt: time },
    { action: "update", id: "one", patch: { permissionMode: "full-access" }, expectedUpdatedAt: time },
    { action: "delete", id: "one" }, { action: "cancel", id: "one" },
    { action: "run", id: "../other" }, { action: "runs", id: "one", limit: 51 },
  ])("rejects privileged or ambiguous inputs before authorizing: %j", async input => {
    const f = await fixture();
    await expect(f.service.execute(input, f.access)).rejects.toBeInstanceOf(DesktopRoutinePreDispatchError);
    expect(f.access.authorize).not.toHaveBeenCalled();
    for (const call of Object.values(f.port)) expect(call).not.toHaveBeenCalled();
  });
  it("leaves an unnamed mode to Core, which gives the routine this chat's mode, and accepts every routine mode", () => {
    expect(desktopRoutineCommandSchema.parse(create)).not.toHaveProperty("permissionMode");
    for (const permissionMode of ["default", "plan", "acceptEdits", "bypassPermissions"]) {
      expect(desktopRoutineCommandSchema.parse({ ...create, permissionMode })).toMatchObject({ permissionMode });
      expect(desktopRoutineCommandSchema.parse({ action: "update", id: "one", patch: { permissionMode }, expectedUpdatedAt: time }))
        .toMatchObject({ patch: { permissionMode } });
    }
    expect(desktopRoutineCommandSchema.parse({ action: "update", id: "one", patch: { provider: "", model: "" }, expectedUpdatedAt: time }))
      .toMatchObject({ patch: { provider: "", model: "" } });
  });
});

describe("owned Desktop routine operations", () => {
  it("refuses create and update without a tool call id before authorization or backend reads", async () => {
    const f = await fixture();
    const access = { ...f.access, toolCallId: undefined };
    for (const command of [create, { action: "update", id: f.routine.id, patch: { enabled: false }, expectedUpdatedAt: time }]) {
      await expect(f.service.execute(command, access)).rejects.toThrow(/tool call id/i);
    }
    expect(f.access.authorize).not.toHaveBeenCalled();
    for (const call of Object.values(f.port)) expect(call).not.toHaveBeenCalled();
  });
  it("accepts any tool call id Core accepts: opaque, non-empty, at most 4,096 UTF-8 bytes", async () => {
    for (const toolCallId of ["x".repeat(257), "call-\u00e9", "\u00e9".repeat(2_048)]) {
      const f = await fixture();
      await f.service.execute(create, { ...f.access, toolCallId });
      expect(f.port.routineCreate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        permissionAuthority: { kind: "session", sessionId: "owner-session", toolCallId } }), expect.any(Function));
    }
    for (const toolCallId of ["", "\u00e9".repeat(2_049)]) {
      const f = await fixture();
      await expect(f.service.execute(create, { ...f.access, toolCallId })).rejects.toThrow(/tool call id/i);
      expect(f.port.routineCreate).not.toHaveBeenCalled();
    }
  });
  it("lists actual timezone and bounded summaries; get retains the full definition", async () => {
    const f = await fixture();
    const list = await f.service.execute({ action: "list" }, f.access);
    expect(list).toMatchObject({ capabilities, routines: [{ id: f.routine.id, cwd: f.cwd, updatedAt: time }] });
    expect(JSON.stringify(list)).not.toMatch(/Private|instructions|description/u);
    expect(await f.service.execute({ action: "get", id: f.routine.id }, f.access)).toEqual({ routine: f.routine });
    expect(f.port.routineGet).toHaveBeenCalledExactlyOnceWith({ id: f.routine.id }, expect.any(Function));
  });
  it("uses the caller workspace by default, canonicalizes a known project's alias, and never creates paths", async () => {
    const f = await fixture();
    await f.service.execute(create, f.access);
    const info = await lstat(f.cwd, { bigint: true });
    expect(f.port.routineCreate).toHaveBeenLastCalledWith({ name: create.name, instructions: create.instructions,
      schedule: create.schedule, cwd: f.cwd,
      expectedWorkspace: { cwd: f.cwd, dev: String(info.dev), ino: String(info.ino) },
      permissionAuthority: { kind: "session", sessionId: "owner-session", toolCallId: "call-fixture" } }, expect.any(Function));
    const alias = join(f.root, "project-alias"); await symlink(f.project, alias);
    await f.service.execute({ ...create, cwd: alias, permissionMode: "plan" }, f.access);
    expect(f.port.routineCreate).toHaveBeenLastCalledWith(expect.objectContaining({ cwd: f.project, permissionMode: "plan" }), expect.any(Function));
    await expect(f.service.execute({ ...create, cwd: join(f.root, "missing") }, f.access)).rejects.toThrow("existing Desktop project");
    expect(f.port.routineCreate).toHaveBeenCalledTimes(2);
  });
  it("rejects outside, unregistered descendant and escape-symlink workspaces", async () => {
    const f = await fixture();
    const child = join(f.project, "child"), escape = join(f.project, "escape");
    await mkdir(child); await symlink(f.outside, escape);
    for (const cwd of [f.outside, child, escape]) await expect(f.service.execute({ ...create, cwd }, f.access)).rejects.toThrow("returned by desktop_state");
    expect(f.port.routineCreate).not.toHaveBeenCalled();
  });
  it("checks stale updates and deletes, and forwards the exact backend revision guard", async () => {
    const f = await fixture();
    for (const action of ["update", "delete"]) await expect(f.service.execute({ action, id: f.routine.id,
      ...(action === "update" ? { patch: { enabled: false } } : {}), expectedUpdatedAt: "2026-09-08T10:00:00.000Z" }, f.access))
      .rejects.toThrow("changed");
    expect(f.port.routineUpdate).not.toHaveBeenCalled(); expect(f.port.routineDelete).not.toHaveBeenCalled();
    const command = { action: "update", id: f.routine.id, patch: { enabled: false }, expectedUpdatedAt: time };
    await f.service.execute(command, f.access);
    expect(f.port.routineUpdate).toHaveBeenCalledExactlyOnceWith({ id: f.routine.id, patch: { enabled: false }, expectedUpdatedAt: time,
      permissionAuthority: { kind: "session", sessionId: "owner-session", toolCallId: "call-fixture" } }, expect.any(Function));
    await f.service.execute({ action: "delete", id: f.routine.id, expectedUpdatedAt: time }, f.access);
    expect(f.port.routineDelete).toHaveBeenCalledExactlyOnceWith({ id: f.routine.id, expectedUpdatedAt: time }, expect.any(Function));
  });
  it("checks effective update/run workspace and cancels only the requested run", async () => {
    const f = await fixture();
    await expect(f.service.execute({ action: "update", id: f.routine.id, patch: { cwd: f.outside }, expectedUpdatedAt: time }, f.access)).rejects.toThrow();
    f.port.routineGet.mockResolvedValue({ routine: { ...f.routine, cwd: f.outside } });
    await expect(f.service.execute({ action: "update", id: f.routine.id, patch: { enabled: true }, expectedUpdatedAt: time }, f.access)).rejects.toThrow();
    await expect(f.service.execute({ action: "run", id: f.routine.id }, f.access)).rejects.toThrow();
    expect(f.port.routineUpdate).not.toHaveBeenCalled(); expect(f.port.routineRun).not.toHaveBeenCalled();
    await f.service.execute({ action: "cancel", id: f.routine.id, runId: f.run.id }, f.access);
    expect(f.port.routineCancel).toHaveBeenCalledExactlyOnceWith({ id: f.routine.id, runId: f.run.id }, expect.any(Function));
  });
  it("speaks for the owning chat on every create and update, and lets Core judge a named mode against it", async () => {
    const f = await fixture();
    await f.service.execute({ ...create, permissionMode: "bypassPermissions" }, f.access);
    expect(f.port.routineCreate).toHaveBeenLastCalledWith(expect.objectContaining({
      permissionMode: "bypassPermissions", permissionAuthority: { kind: "session", sessionId: "owner-session", toolCallId: "call-fixture" },
    }), expect.any(Function));
    await f.service.execute({ action: "update", id: f.routine.id, patch: { instructions: "Append the time." }, expectedUpdatedAt: time }, f.access);
    expect(f.port.routineUpdate).toHaveBeenLastCalledWith(expect.objectContaining({
      patch: { instructions: "Append the time." }, permissionAuthority: { kind: "session", sessionId: "owner-session", toolCallId: "call-fixture" },
    }), expect.any(Function));
    // Reads, runs, deletes and cancels carry no authority: they grant nothing.
    await f.service.execute({ action: "run", id: f.routine.id }, f.access);
    expect(f.port.routineRun.mock.calls[0]![0]).not.toHaveProperty("permissionAuthority");
  });
  it("binds the manual run to the reviewed workspace and definition revision", async () => {
    const f = await fixture();
    await expect(f.service.execute({ action: "run", id: f.routine.id }, f.access)).resolves.toEqual({ run: f.run });
    expect(f.port.routineRun).toHaveBeenCalledExactlyOnceWith({ id: f.routine.id, expectedUpdatedAt: time }, expect.any(Function));
  });
  it("proves no routine mutation when an authorization read fails", async () => {
    const f = await fixture(); const failure = new Error("Desktop did not acknowledge the operation");
    f.access.authorize.mockRejectedValue(failure);
    await expect(f.service.execute(create, f.access)).rejects.toBeInstanceOf(DesktopRoutinePreDispatchError);
    expect(f.port.routineCreate).not.toHaveBeenCalled();
  });
  it("serializes mutations, reauthorizes at the queue head, and clones queued inputs", async () => {
    const f = await fixture(), gate = deferred<{ routine: Routine }>();
    f.port.routineCreate.mockReturnValueOnce(gate.promise);
    const first = f.service.execute(create, f.access);
    await vi.waitFor(() => expect(f.port.routineCreate).toHaveBeenCalledOnce());
    const input = { ...create, name: "Queued" };
    const second = f.service.execute(input, f.access); input.name = "Tampered";
    expect(f.access.authorize).toHaveBeenCalledOnce();
    gate.resolve({ routine: f.routine }); await Promise.all([first, second]);
    expect(f.access.authorize).toHaveBeenCalledTimes(2);
    expect(f.port.routineCreate).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Queued" }), expect.any(Function));
  });
  it("aborts while queued and during authorization before any backend dispatch", async () => {
    const f = await fixture(), gate = deferred<readonly string[]>(), abort = new AbortController();
    f.access.authorize.mockImplementationOnce(() => gate.promise);
    const first = f.service.execute(create, f.access, abort.signal);
    const secondAbort = new AbortController();
    const second = f.service.execute(create, f.access, secondAbort.signal);
    abort.abort(); secondAbort.abort(); gate.resolve([f.project]);
    const failures = await Promise.allSettled([first, second]);
    expect(failures.every(result => result.status === "rejected" && result.reason instanceof DesktopRoutinePreDispatchError)).toBe(true);
    expect(f.port.routineCreate).not.toHaveBeenCalled();
  });
  it("rechecks cancellation and ownership after a preflight read", async () => {
    const f = await fixture(), gate = deferred<{ routine: Routine }>(), abort = new AbortController();
    f.port.routineGet.mockReturnValueOnce(gate.promise);
    const pending = f.service.execute({ action: "delete", id: f.routine.id, expectedUpdatedAt: time }, f.access, abort.signal);
    await vi.waitFor(() => expect(f.port.routineGet).toHaveBeenCalledOnce());
    abort.abort(); gate.resolve({ routine: f.routine });
    await expect(pending).rejects.toBeInstanceOf(DesktopRoutinePreDispatchError);
    expect(f.port.routineDelete).not.toHaveBeenCalled();
  });
  it("does not relabel a dispatched mutation as cancelled or retry an unknown backend outcome", async () => {
    const f = await fixture(), gate = deferred<{ routine: Routine }>(), abort = new AbortController();
    f.port.routineCreate.mockReturnValueOnce(gate.promise);
    const pending = f.service.execute(create, f.access, abort.signal);
    await vi.waitFor(() => expect(f.port.routineCreate).toHaveBeenCalledOnce());
    abort.abort(); gate.resolve({ routine: f.routine });
    await expect(pending).resolves.toEqual({ routine: f.routine });
    const failure = new Error("Core connection lost after send"); f.port.routineCreate.mockRejectedValueOnce(failure);
    await expect(f.service.execute(create, f.access)).rejects.toBe(failure);
    expect(f.port.routineCreate).toHaveBeenCalledTimes(2);
    expect(failure).not.toBeInstanceOf(DesktopRoutinePreDispatchError);
  });
});

describe("dedicated RoutineBridge last-moment guards and rejection provenance", () => {
  it.each(["create", "update"])("preserves the approved identity when a workspace changes before %s dispatch", async action => {
    const f = await fixture();
    // Core first confirms it reads the chat's authority, then refuses the mutation.
    const capabilities = { version: 1, available: true, scheduleKinds: ["manual", "cron"], permissionModes: ["default", "plan", "acceptEdits", "bypassPermissions"], timezone: "UTC", executionMode: "local", maxRoutines: 100, maxRunsPerRoutine: 50 };
    const request = vi.fn(async (method: string) => {
      if (method === "routine.capabilities") return capabilities;
      throw { code: -32602, data: { code: "ROUTINE_CONFLICT" }, message: "Workspace changed" };
    });
    const bridge = new RoutineBridge(async () => ({ request }) as unknown as AgencClient);
    let approved: unknown;
    const port = { ...f.port,
      routineCreate: async (input: Parameters<RoutinesPort["routineCreate"]>[0], guard?: () => void) => {
        approved = input.expectedWorkspace;
        await rename(f.project, join(f.root, "original")); await symlink(f.outside, f.project);
        // In the Desktop the chat's own connection carries its authority.
        return bridge.create(input, guard, () => ({ request, serverCapabilities: { "routine.sessionAuthority.v1": true } }) as unknown as AgencClient);
      },
      routineUpdate: async (input: Parameters<RoutinesPort["routineUpdate"]>[0], guard?: () => void) => {
        approved = input.expectedWorkspace;
        await rename(f.project, join(f.root, "original")); await symlink(f.outside, f.project);
        return bridge.update(input, guard, () => ({ request, serverCapabilities: { "routine.sessionAuthority.v1": true } }) as unknown as AgencClient);
      },
    } satisfies RoutinesPort;
    const info = await lstat(f.project, { bigint: true });
    const command = action === "create" ? { ...create, cwd: f.project }
      : { action, id: f.routine.id, expectedUpdatedAt: time, patch: { cwd: f.project } };
    await expect(new DesktopRoutines(port).execute(command, f.access)).rejects.toBeInstanceOf(RoutineRejectedError);
    expect(approved).toEqual({ cwd: f.project, dev: String(info.dev), ino: String(info.ino) });
    const mutations = request.mock.calls.filter(([method]) => method !== "routine.capabilities");
    expect(mutations).toEqual([[`routine.${action}`, expect.objectContaining({
      ...(action === "create" ? { cwd: f.outside } : { patch: { cwd: f.outside } }), expectedWorkspace: approved,
    })]]);
  });
  it("preserves run's optional exact revision and classifies an atomic stale rejection without retry", async () => {
    expect(parseRoutineRun({ id: "routine_test" })).toEqual({ id: "routine_test" });
    expect(() => parseRoutineRun({ id: "routine_test", expectedUpdatedAt: "yesterday" })).toThrow();
    const request = vi.fn().mockRejectedValue({ code: -32602, data: { code: "ROUTINE_CONFLICT" }, message: "Routine changed" });
    const bridge = new RoutineBridge(async () => ({ request }) as unknown as AgencClient);
    await expect(bridge.run({ id: "routine_test", expectedUpdatedAt: time })).rejects.toBeInstanceOf(RoutineRejectedError);
    expect(request).toHaveBeenCalledExactlyOnceWith("routine.run", { id: "routine_test", expectedUpdatedAt: time });
  });
  it("retains a typed pre-dispatch abort after connection setup without sending or retrying", async () => {
    const connection = deferred<AgencClient>(); const request = vi.fn();
    const bridge = new RoutineBridge(() => connection.promise);
    const cancelled = new DesktopRoutinePreDispatchError("Cancelled before send");
    const guard = vi.fn(() => { throw cancelled; });
    const pending = bridge.delete({ id: "routine_test", expectedUpdatedAt: time }, guard);
    connection.resolve({ request } as unknown as AgencClient);
    await expect(pending).rejects.toBe(cancelled);
    expect(guard).toHaveBeenCalledOnce(); expect(request).not.toHaveBeenCalled();
  });
  const codes = ["ROUTINE_INVALID_ARGUMENT", "ROUTINE_NOT_FOUND", "ROUTINE_CONFLICT", "ROUTINE_BUSY", "ROUTINE_LIMIT", "ROUTINE_RUN_NOT_FOUND", "ROUTINE_UNAVAILABLE", "ROUTINE_PERMISSION_DENIED"];
  it.each(codes)("recognizes exact precommit RPC rejection %s and sanitizes its message", async code => {
    const request = vi.fn().mockRejectedValue({ code: -32602, data: { code }, message: "PRIVATE_BACKEND_DETAIL" });
    const bridge = new RoutineBridge(async () => ({ request }) as unknown as AgencClient);
    const error = await bridge.delete({ id: "routine_test" }).catch(value => value);
    expect(error).toBeInstanceOf(RoutineRejectedError);
    expect(error.message).not.toContain("PRIVATE_BACKEND_DETAIL"); expect(request).toHaveBeenCalledOnce();
  });
  it.each([
    { code: -32602, data: { code: "ROUTINE_STORAGE_UNAVAILABLE" } },
    { code: -32602, data: { code: "ROUTINE_CONFLICT_EXTRA" } },
    { code: -32000, data: { code: "ROUTINE_CONFLICT" } },
    { code: "-32602", data: { code: "ROUTINE_CONFLICT" } },
    { code: -32602, data: "ROUTINE_CONFLICT" },
    { message: "ROUTINE_CONFLICT stale changed not found" },
    new Error("Socket closed after write"),
  ])("does not certify storage, malformed, or message-only failures as no effect: %j", async failure => {
    const request = vi.fn().mockRejectedValue(failure);
    const bridge = new RoutineBridge(async () => ({ request }) as unknown as AgencClient);
    const error = await bridge.delete({ id: "routine_test" }).catch(value => value);
    expect(error).toBeInstanceOf(Error); expect(error).not.toBeInstanceOf(RoutineRejectedError);
    expect(request).toHaveBeenCalledOnce();
  });
});
