import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AgencClient } from "../src/vendor/agenc-sdk/client.js";
import {
  RoutineBridge, RoutineRejectedError, parseRoutineCreate, parseRoutineId, parseRoutineUpdate,
  parseRoutineDelete, parseRoutineRuns, parseRoutineCancel, parseRoutineNotification,
} from "../src/main/daemon/routines.js";

const time = "2026-09-06T10:00:00.000Z";
const routine = { id: "routine_test", name: "Review", description: "", instructions: "Review the repository.",
  cwd: "/tmp", schedule: { kind: "manual" }, permissionMode: "plan", enabled: true,
  notifyOnCompletion: true, createdAt: time, updatedAt: time, nextRunAt: null, lastRun: null };
const input = { name: routine.name, instructions: routine.instructions, cwd: routine.cwd, schedule: routine.schedule };
const capabilities = { version: 1, available: true, scheduleKinds: ["manual", "cron"], permissionModes: ["default", "plan", "acceptEdits", "bypassPermissions"], timezone: "UTC", executionMode: "local", maxRoutines: 100, maxRunsPerRoutine: 50 };
function fixture() {
  const request = vi.fn().mockResolvedValue({ routines: [routine] });
  const close = vi.fn().mockResolvedValue(undefined);
  const connect = vi.fn(async () => ({ request, close }) as unknown as AgencClient);
  return { bridge: new RoutineBridge(connect), request, close, connect };
}

describe("routine ingress", () => {
  it.each(["env", "credentials", "runtimeOptions", "permissionRules", "systemPrompt", "scheduleTimezone"])("rejects unsupported authority field %s without echoing its value", key => {
    expect(() => parseRoutineCreate({ ...input, [key]: "fixture-secret-never-render" })).toThrow("Invalid routine request");
    expect(() => parseRoutineUpdate({ id: routine.id, patch: { [key]: "fixture-secret-never-render" } })).toThrow("Invalid routine request");
  });
  it("limits routine permission modes, cron shapes, workspace targets and UTF-8 sizes", () => {
    for (const permissionMode of ["auto", "dontAsk", "bubble", "unattended", "full-access"]) {
      expect(() => parseRoutineCreate({ ...input, permissionMode })).toThrow();
    }
    for (const permissionMode of ["default", "plan", "acceptEdits", "bypassPermissions"]) {
      expect(parseRoutineCreate({ ...input, permissionMode })).toMatchObject({ permissionMode });
    }
    expect(() => parseRoutineCreate({ ...input, schedule: { kind: "manual", expression: "* * * * *" } })).toThrow();
    expect(() => parseRoutineCreate({ ...input, cwd: "../outside" })).toThrow();
    expect(() => parseRoutineCreate({ ...input, name: "🙂".repeat(33) })).toThrow();
    expect(() => parseRoutineCreate({ ...input, instructions: "x".repeat(16_385) })).toThrow();
  });
  it("treats a blank provider or model as a malformed create, not as no override", () => {
    // This is the boundary the renderer used to cross on every create: it sent
    // provider "" and model "" to mean "no override", and ingress reads a
    // present-but-blank field as malformed. Absent is how a create says none.
    expect(() => parseRoutineCreate({ ...input, provider: "", model: "" })).toThrow("Invalid routine request");
    expect(() => parseRoutineCreate({ ...input, provider: "" })).toThrow("Invalid routine request");
    expect(() => parseRoutineCreate({ ...input, model: "" })).toThrow("Invalid routine request");
    expect(parseRoutineCreate(input)).toMatchObject({ name: routine.name });
    expect(parseRoutineCreate({ ...input, provider: "grok", model: "grok-4.6" }))
      .toMatchObject({ provider: "grok", model: "grok-4.6" });
    // An update may blank them, because there it clears a saved override.
    expect(parseRoutineUpdate({ id: routine.id, patch: { provider: "", model: "" } }))
      .toMatchObject({ patch: { provider: "", model: "" } });
  });

  it("rejects traversal, stale-guard type confusion and cross-run cancellation payloads", () => {
    for (const parse of [parseRoutineId, parseRoutineDelete, parseRoutineRuns, parseRoutineCancel]) expect(() => parse({ id: "../outside" })).toThrow();
    expect(() => parseRoutineDelete({ id: routine.id, expectedUpdatedAt: "yesterday" })).toThrow();
    expect(() => parseRoutineUpdate({ id: routine.id, patch: {} })).toThrow();
    expect(() => parseRoutineCancel({ id: routine.id, runId: "../other" })).toThrow();
    expect(() => parseRoutineRuns({ id: routine.id, limit: 51 })).toThrow();
    expect(parseRoutineUpdate({ id: routine.id, expectedUpdatedAt: time, patch: { enabled: false } })).toEqual({ id: routine.id, expectedUpdatedAt: time, patch: { enabled: false } });
  });
});

describe("routine daemon bridge", () => {
  it("uses one dedicated connection for simultaneous bounded requests and releases it on disconnect", async () => {
    const f = fixture();
    await Promise.all([f.bridge.list(), f.bridge.list()]);
    expect(f.connect).toHaveBeenCalledTimes(1);
    expect(f.request).toHaveBeenCalledWith("routine.list", {});
    await f.bridge.disconnect();
    expect(f.close).toHaveBeenCalledTimes(1);
    await f.bridge.list();
    expect(f.connect).toHaveBeenCalledTimes(2);
  });
  it("keeps capability failures distinct from a supported empty inventory", async () => {
    const f = fixture();
    f.request.mockRejectedValueOnce({ code: -32601, message: "unknown method fixture-secret-never-render" });
    await expect(f.bridge.capabilities()).rejects.toThrow("Routines are not supported by this Core version");
    f.request.mockResolvedValueOnce(capabilities);
    expect(await f.bridge.capabilities()).toEqual(capabilities);
    f.request.mockResolvedValueOnce({ routines: [] });
    expect(await f.bridge.list()).toEqual({ routines: [] });
  });
  it("ignores a late close callback from a superseded routine connection", async () => {
    const callbacks: Array<() => void> = [];
    const close = vi.fn().mockResolvedValue(undefined);
    const request = vi.fn().mockResolvedValue({ routines: [] });
    const connect = vi.fn(async (onDisconnect: () => void) => {
      callbacks.push(onDisconnect);
      return { request, close } as unknown as AgencClient;
    });
    const bridge = new RoutineBridge(connect);
    await bridge.list(); await bridge.disconnect(); await bridge.list();
    callbacks[0]();
    await bridge.list();
    expect(connect).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);
    await bridge.disconnect();
  });
  it("validates and canonicalizes workspace targets before mutation", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-routines-bridge-"));
    try {
      const f = fixture();
      f.request.mockImplementation(async (_method, value) => ({ routine: { ...routine, ...value } }));
      await f.bridge.create({ ...input, cwd: root, schedule: { kind: "manual" } });
      expect(f.request).toHaveBeenCalledWith("routine.create", expect.objectContaining({ cwd: expect.stringContaining("agenc-routines-bridge-") }));
      await expect(f.bridge.create({ ...input, cwd: join(root, "missing"), schedule: { kind: "manual" } })).rejects.toThrow("existing workspace");
      expect(f.request).toHaveBeenCalledTimes(1);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it("strips unrecognized response fields and never reflects arbitrary daemon errors", async () => {
    const f = fixture();
    f.request.mockResolvedValueOnce({ routines: [{ ...routine, credentials: "fixture-secret-never-render" }], env: "fixture-secret-never-render" });
    expect(JSON.stringify(await f.bridge.list())).not.toContain("fixture-secret");
    f.request.mockRejectedValueOnce(new Error("provider request failed with fixture-secret-never-render"));
    await expect(f.bridge.run({ id: routine.id })).rejects.toThrow("Core could not complete the routine request. Try again.");
  });
  it("rejects malformed results rather than presenting them as empty state", async () => {
    const f = fixture();
    f.request.mockResolvedValueOnce({ routines: [{ ...routine, permissionMode: "auto" }] });
    await expect(f.bridge.list()).rejects.toThrow();
    f.request.mockResolvedValueOnce({ routines: [{ ...routine, permissionMode: "bypassPermissions" }] });
    expect((await f.bridge.list()).routines[0]).toMatchObject({ permissionMode: "bypassPermissions" });
  });
  it("forwards exactly a session or operator authority to Core and never stores it", async () => {
    const f = fixture();
    f.request.mockImplementation(async (method, value) => method === "routine.capabilities" ? capabilities
      : { routine: { ...routine, permissionMode: value.permissionMode ?? "default" } });
    await f.bridge.create({ ...input, permissionMode: "bypassPermissions", permissionAuthority: { kind: "operator" } });
    expect(f.request).toHaveBeenLastCalledWith("routine.create", expect.objectContaining({ permissionAuthority: { kind: "operator" } }));
    // A chat's authority travels on the connection that holds the chat, never on the Routines one.
    const chatRequest = vi.fn(async () => ({ routine }));
    const chatConnection = () => ({ request: chatRequest, serverCapabilities: { "routine.sessionAuthority.v1": true } }) as unknown as AgencClient;
    const operatorCalls = f.request.mock.calls.length;
    await f.bridge.update({ id: routine.id, patch: { instructions: "Append." }, permissionAuthority: { kind: "session", sessionId: "session_live", toolCallId: "call-update" } }, undefined, chatConnection);
    expect(chatRequest).toHaveBeenLastCalledWith("routine.update", expect.objectContaining({ permissionAuthority: { kind: "session", sessionId: "session_live", toolCallId: "call-update" } }));
    expect(f.request.mock.calls.slice(operatorCalls).map(([method]) => method)).toEqual(["routine.capabilities"]);
    await expect(f.bridge.update({ id: routine.id, patch: { instructions: "Append." }, permissionAuthority: { kind: "session", sessionId: "session_live", toolCallId: "call-update" } }))
      .rejects.toBeInstanceOf(RoutineRejectedError);
    for (const permissionAuthority of [{ kind: "model" }, { kind: "session", toolCallId: "call-fixture" },
      { kind: "session", sessionId: "", toolCallId: "call-fixture" }, { kind: "operator", permissionMode: "bypassPermissions" }]) {
      await expect(f.bridge.create({ ...input, permissionAuthority } as never)).rejects.toThrow("Invalid routine request");
    }
  });
  it("refuses a chat write without a tool call id before any RPC", async () => {
    const f = fixture();
    const chatRequest = vi.fn();
    const chatConnection = () => ({ request: chatRequest, serverCapabilities: { "routine.sessionAuthority.v1": true } }) as unknown as AgencClient;
    for (const request of [
      () => f.bridge.create({ ...input, permissionAuthority: { kind: "session", sessionId: "session_live" } }, undefined, chatConnection),
      () => f.bridge.update({ id: routine.id, patch: { enabled: false }, permissionAuthority: { kind: "session", sessionId: "session_live" } }, undefined, chatConnection),
    ]) await expect(request()).rejects.toThrow(/tool call id/i);
    expect(chatRequest).not.toHaveBeenCalled();
    expect(f.request).not.toHaveBeenCalled();
  });
  it("sends every tool call id Core accepts and refuses the rest before any RPC", async () => {
    const f = fixture();
    f.request.mockImplementation(async (method) => method === "routine.capabilities" ? capabilities : { routine });
    const chatRequest = vi.fn(async () => ({ routine }));
    const chatConnection = () => ({ request: chatRequest, serverCapabilities: { "routine.sessionAuthority.v1": true } }) as unknown as AgencClient;
    const authority = (toolCallId: string) => ({ kind: "session" as const, sessionId: "session_live", toolCallId });
    for (const toolCallId of ["x".repeat(257), "call-é", "é".repeat(2_048)]) {
      await f.bridge.create({ ...input, permissionAuthority: authority(toolCallId) }, undefined, chatConnection);
      expect(chatRequest).toHaveBeenLastCalledWith("routine.create", expect.objectContaining({ permissionAuthority: authority(toolCallId) }));
      await f.bridge.update({ id: routine.id, patch: { enabled: false }, permissionAuthority: authority(toolCallId) }, undefined, chatConnection);
      expect(chatRequest).toHaveBeenLastCalledWith("routine.update", expect.objectContaining({ permissionAuthority: authority(toolCallId) }));
    }
    const sent = chatRequest.mock.calls.length;
    for (const toolCallId of ["", "é".repeat(2_049)]) {
      await expect(f.bridge.create({ ...input, permissionAuthority: authority(toolCallId) }, undefined, chatConnection)).rejects.toThrow();
      await expect(f.bridge.update({ id: routine.id, patch: { enabled: false }, permissionAuthority: authority(toolCallId) }, undefined, chatConnection))
        .rejects.toThrow();
    }
    expect(chatRequest).toHaveBeenCalledTimes(sent);
  });
  it("still understands a Core that offers only default and plan", async () => {
    const f = fixture();
    f.request.mockResolvedValueOnce({ ...capabilities, permissionModes: ["default", "plan"] });
    expect((await f.bridge.capabilities()).permissionModes).toEqual(["default", "plan"]);
  });
  it("keeps the operator contract on a Core that runs routines read-only", async () => {
    // That Core keeps its own contract, default or plan, so nothing gets wider.
    const f = fixture();
    const sent: Array<[string, Record<string, unknown>]> = [];
    f.request.mockImplementation(async (method, value) => {
      sent.push([method, value]);
      return method === "routine.capabilities" ? { ...capabilities, permissionModes: ["default", "plan"] } : { routine };
    });
    const chatConnection = () => ({ serverCapabilities: {}, request: vi.fn() }) as unknown as AgencClient;
    await expect(f.bridge.create({ ...input, permissionAuthority: { kind: "session", sessionId: "session_live", toolCallId: "call-fixture" } }, undefined, chatConnection))
      .rejects.toBeInstanceOf(RoutineRejectedError);
    expect(sent).toEqual([]);
    await f.bridge.create({ ...input, permissionAuthority: { kind: "operator" } });
    await f.bridge.update({ id: routine.id, patch: { enabled: false }, permissionAuthority: { kind: "operator" } });
    expect(sent.map(([method]) => method)).toEqual(["routine.capabilities", "routine.create", "routine.capabilities", "routine.update"]);
    expect(sent.filter(([method]) => method !== "routine.capabilities").map(([, value]) => value))
      .toEqual([expect.not.objectContaining({ permissionAuthority: expect.anything() }), { id: routine.id, patch: { enabled: false } }]);
  });
  it("asks nothing more of Core for a request that names no authority", async () => {
    const f = fixture();
    f.request.mockResolvedValue({ routine });
    await f.bridge.update({ id: routine.id, patch: { enabled: false } });
    expect(f.request.mock.calls.map(([method]) => method)).toEqual(["routine.update"]);
  });
  it("tells the model plainly when Core cannot confirm the chat speaking for a routine", async () => {
    const request = vi.fn().mockRejectedValue({ code: -32602, data: { code: "ROUTINE_PERMISSION_DENIED" },
      message: "The session named for this routine is not attached to this connection, so this request cannot speak for it." });
    const bridge = new RoutineBridge(async () => ({ request }) as unknown as AgencClient);
    const error = await bridge.create(input).catch(value => value);
    expect(error).toBeInstanceOf(RoutineRejectedError);
    expect(error.message).toBe("Core could not confirm this chat's permission mode. Try again.");
  });
  it("reports a permission refusal as a definite no-effect rejection the model can act on", async () => {
    const request = vi.fn().mockRejectedValue({ code: -32602, data: { code: "ROUTINE_PERMISSION_DENIED" },
      message: "This session runs in default mode, so a routine it creates or changes can use at most that mode (default, plan); bypassPermissions was requested." });
    const bridge = new RoutineBridge(async () => ({ request }) as unknown as AgencClient);
    const error = await bridge.create({ ...input, permissionMode: "bypassPermissions" }).catch(value => value);
    expect(error).toBeInstanceOf(RoutineRejectedError);
    expect(error.message).toMatch(/permission mode/u);
    expect(error.message).toMatch(/Routines/u);
  });
  it("forwards only allowlisted routine invalidations", () => {
    expect(parseRoutineNotification({ method: "routine.updated", params: { id: routine.id, reason: "run", secret: "not forwarded" } })).toEqual({ id: routine.id, reason: "run" });
    expect(parseRoutineNotification({ method: "routine.updated", params: { id: "../invalid", reason: "run" } })).toBeNull();
    expect(parseRoutineNotification({ method: "other", params: { id: routine.id, reason: "run" } })).toBeNull();
  });
});
