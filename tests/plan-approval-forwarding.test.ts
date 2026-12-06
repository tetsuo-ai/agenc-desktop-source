import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { IpcEvent } from "../src/shared/types.js";
import type { AgencPermissionRequest } from "../src/vendor/agenc-sdk/client.js";
import { promptEventFromNotification } from "../src/vendor/agenc-sdk/events.js";

const mocks = vi.hoisted(() => ({ request: vi.fn(), connect: vi.fn() }));
vi.mock("electron", () => ({ app: { getVersion: () => "test" }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => { throw new Error("Unexpected credential access"); }, listProviderKeys: () => [] }));
vi.mock("../src/main/daemon/cli.js", () => ({
  packagedWhisperEngineError: () => undefined,
  agencSpawnEnv: () => ({}), resolveAgencCommand: () => "/never-executed-core",
  createCliBridgeFields: () => ({}), providerStatus: async () => [],
  runAgencCli: () => { throw new Error("Unexpected CLI execution"); },
  resolveAgencCliCwd: () => "/unused/plan-approval", spawnPathEnv: () => ({}),
}));
vi.mock("../src/main/daemon/plugins.js", () => ({
  createPluginBridgeFields: () => ({ mcpAuthRuns: new Map() }), pluginStatus: async () => ({ errors: [] }),
}));
vi.mock("../src/vendor/agenc-sdk/index.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/vendor/agenc-sdk/index.js")>(),
  resolveAgencHome: () => "/unused/plan-approval", resolveDaemonSocketPath: () => "/unused/plan-approval/socket",
  connect: mocks.connect,
}));
import { DaemonBridge } from "../src/main/daemon.js";

const plan = "# Plan: search endpoint\n\n## Context\n\n- add `GET /notes/search`\n";
const planFilePath = "/home/user/.agenc/plans/harbor-engine-c43c1bf4.md";
let bridge: DaemonBridge;
let events: IpcEvent[];

beforeEach(async () => {
  mocks.request.mockReset(); mocks.connect.mockReset();
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: [] };
    if (method === "tool.approve" || method === "tool.deny") return {};
    throw new Error(`Unexpected test RPC ${method}`);
  });
  mocks.connect.mockImplementation(async () => ({
    request: mocks.request, close: async () => {}, listAgents: async () => ({ agents: [] }),
    onNotification: () => () => {}, onSessionNotification: () => () => {},
    resumeSession: async () => ({}), attachAgent: async () => ({}),
  }));
  bridge = new DaemonBridge(); events = []; bridge.setPush(event => { events.push(event); });
  await bridge.start();
});
afterEach(async () => { await bridge.stop(); });

it("hands the renderer the plan and plan file of an ExitPlanMode request", async () => {
  const options = mocks.connect.mock.calls[0]?.[0] as { onPermissionRequest: (request: AgencPermissionRequest) => Promise<unknown> };
  // Decoded exactly as a prompt stream decodes the daemon's notification.
  const event = promptEventFromNotification({ method: "event.permission_request", params: {
    sessionId: "session-plan", eventId: "event:28134", requestId: "event:28134", callId: "call-exit-plan",
    toolName: "ExitPlanMode", permissions: ["tool.use"], reason: "Permission required to use ExitPlanMode",
    input: { plan, planFilePath }, planContent: plan, planFilePath,
  } });
  expect(event?.type).toBe("permission_request");
  const decision = options.onPermissionRequest({ ...(event as Omit<AgencPermissionRequest, "sessionId">), sessionId: "session-plan" });
  const requests = events.filter((item): item is Extract<IpcEvent, { kind: "permission-request" }> => item.kind === "permission-request");
  expect(requests).toHaveLength(1);
  expect(requests[0].permission).toMatchObject({
    sessionId: "session-plan", requestId: "event:28134", callId: "call-exit-plan", toolName: "ExitPlanMode",
    input: { plan, planFilePath }, planContent: plan, planFilePath,
  });
  expect(bridge.respondPermission(requests[0].permission.pendingId, { behavior: "allow", scope: "once", exitPlan: { action: "approve" } })).toBe(true);
  await expect(decision).resolves.toEqual({ behavior: "allow", scope: "once", exitPlan: { action: "approve" } });
});

it("leaves the plan fields off requests that carry none", async () => {
  const options = mocks.connect.mock.calls[0]?.[0] as { onPermissionRequest: (request: AgencPermissionRequest) => Promise<unknown> };
  void options.onPermissionRequest({ type: "permission_request", sessionId: "session-plan", requestId: "request-bash",
    toolName: "Bash", permissions: ["shell"], input: { command: "pwd" } });
  const request = events.find((item): item is Extract<IpcEvent, { kind: "permission-request" }> => item.kind === "permission-request");
  expect(request?.permission).not.toHaveProperty("planContent");
  expect(request?.permission).not.toHaveProperty("planFilePath");
  expect(request?.permission).not.toHaveProperty("fileWritePreview");
  bridge.respondPermission(request!.permission.pendingId, { behavior: "deny" });
});

it("hands the renderer the content a Write request would overwrite", async () => {
  const options = mocks.connect.mock.calls[0]?.[0] as { onPermissionRequest: (request: AgencPermissionRequest) => Promise<unknown> };
  // Core's own shape (runtime/src/session/event-log.ts, FileWriteApprovalPreview).
  const overwritten = { kind: "existing" as const, content: "old line one\nold line two\n" };
  // Decoded exactly as a prompt stream decodes the daemon's notification.
  const event = promptEventFromNotification({ method: "event.permission_request", params: {
    sessionId: "session-write", eventId: "event:9001", requestId: "request-write", callId: "call-write",
    toolName: "Write", permissions: ["tool.use"],
    input: { file_path: "/tmp/example.txt", content: "new line one\n" },
    fileWritePreview: overwritten,
  } });
  expect(event?.type).toBe("permission_request");
  void options.onPermissionRequest({ ...(event as Omit<AgencPermissionRequest, "sessionId">), sessionId: "session-write" });
  const requests = events.filter((item): item is Extract<IpcEvent, { kind: "permission-request" }> => item.kind === "permission-request");
  expect(requests).toHaveLength(1);
  expect(requests[0].permission).toMatchObject({
    sessionId: "session-write", requestId: "request-write", callId: "call-write", toolName: "Write",
    input: { file_path: "/tmp/example.txt", content: "new line one\n" }, fileWritePreview: overwritten,
  });
  bridge.respondPermission(requests[0].permission.pendingId, { behavior: "deny" });
});
