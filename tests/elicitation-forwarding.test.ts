import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { IpcEvent } from "../src/shared/types.js";
import type { AgencElicitationRequest } from "../src/vendor/agenc-sdk/client.js";

const mocks = vi.hoisted(() => ({ request: vi.fn(), connect: vi.fn() }));
vi.mock("electron", () => ({ app: { getVersion: () => "test" }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => { throw new Error("Unexpected credential access"); }, listProviderKeys: () => [] }));
vi.mock("../src/main/daemon/cli.js", () => ({
  packagedWhisperEngineError: () => undefined,
  agencSpawnEnv: () => ({}), resolveAgencCommand: () => "/never-executed-core",
  createCliBridgeFields: () => ({}), providerStatus: async () => [],
  runAgencCli: () => { throw new Error("Unexpected CLI execution"); },
  resolveAgencCliCwd: () => "/unused/elicitation-forwarding", spawnPathEnv: () => ({}),
}));
vi.mock("../src/main/daemon/plugins.js", () => ({
  createPluginBridgeFields: () => ({ mcpAuthRuns: new Map() }), pluginStatus: async () => ({ errors: [] }),
}));
vi.mock("../src/vendor/agenc-sdk/index.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/vendor/agenc-sdk/index.js")>(),
  resolveAgencHome: () => "/unused/elicitation-forwarding", resolveDaemonSocketPath: () => "/unused/elicitation-forwarding/socket",
  connect: mocks.connect,
}));
import { DaemonBridge } from "../src/main/daemon.js";

let bridge: DaemonBridge;
let events: IpcEvent[];

beforeEach(async () => {
  mocks.request.mockReset(); mocks.connect.mockReset();
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: [] };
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

/** The pending elicitation card this bridge most recently raised. */
function lastElicitation() {
  const pushed = events.filter((item): item is Extract<IpcEvent, { kind: "elicitation-request" }> => item.kind === "elicitation-request");
  expect(pushed).toHaveLength(1);
  return pushed[0].elicitation;
}

it("offers a JSON-schema enum property as choices, with enumNames as labels", async () => {
  const options = mocks.connect.mock.calls[0]?.[0] as { onElicitationRequest: (request: AgencElicitationRequest) => Promise<unknown> };
  void options.onElicitationRequest({
    type: "elicitation_request", sessionId: "session-mcp", kind: "mcp", requestId: "req-1", serverName: "review-bot",
    request: {
      mode: "form", message: "Pick a review type.",
      requestedSchema: {
        type: "object",
        properties: {
          reviewType: { type: "string", enum: ["quick", "deep"], enumNames: ["Quick pass", "Deep review"] },
        },
        required: ["reviewType"],
      },
    },
  });
  const elicitation = lastElicitation();
  expect(elicitation.mcpFields).toEqual([
    {
      name: "reviewType", type: "string", required: true,
      choices: [
        { value: "quick", label: "Quick pass" },
        { value: "deep", label: "Deep review" },
      ],
    },
  ]);
});

it("falls back to the enum value itself when enumNames is absent, and leaves a plain field free text", async () => {
  const options = mocks.connect.mock.calls[0]?.[0] as { onElicitationRequest: (request: AgencElicitationRequest) => Promise<unknown> };
  void options.onElicitationRequest({
    type: "elicitation_request", sessionId: "session-mcp", kind: "mcp", requestId: "req-2", serverName: "review-bot",
    request: {
      mode: "form", message: "Pick a priority and add a note.",
      requestedSchema: {
        type: "object",
        properties: {
          priority: { type: "string", enum: ["low", "high"] },
          notes: { type: "string", description: "Anything else?" },
        },
      },
    },
  });
  const elicitation = lastElicitation();
  expect(elicitation.mcpFields).toEqual([
    { name: "priority", type: "string", required: false, choices: [{ value: "low", label: "low" }, { value: "high", label: "high" }] },
    { name: "notes", type: "string", required: false, description: "Anything else?" },
  ]);
});

it("keeps an empty enum as an enum (choices: []), not free text: Core itself accepts enum: []", async () => {
  const options = mocks.connect.mock.calls[0]?.[0] as { onElicitationRequest: (request: AgencElicitationRequest) => Promise<unknown> };
  void options.onElicitationRequest({
    type: "elicitation_request", sessionId: "session-mcp", kind: "mcp", requestId: "req-3", serverName: "review-bot",
    request: {
      mode: "form", message: "Pick a category.",
      requestedSchema: {
        type: "object",
        properties: { category: { type: "string", enum: [] } },
        required: ["category"],
      },
    },
  });
  const elicitation = lastElicitation();
  expect(elicitation.mcpFields).toEqual([
    { name: "category", type: "string", required: true, choices: [] },
  ]);
});

it("rejects malformed enum entries instead of widening the field to free text, and keeps enumNames aligned by index", async () => {
  const options = mocks.connect.mock.calls[0]?.[0] as { onElicitationRequest: (request: AgencElicitationRequest) => Promise<unknown> };
  void options.onElicitationRequest({
    type: "elicitation_request", sessionId: "session-mcp", kind: "mcp", requestId: "req-4", serverName: "review-bot",
    request: {
      mode: "form", message: "Pick one.",
      requestedSchema: {
        type: "object",
        properties: {
          // index 0 and 2 are malformed (not strings); enumNames must stay
          // aligned to the ORIGINAL index, not shift after the bad entries
          // are dropped.
          mixed: { type: "string", enum: [123, "valid", null, "another"], enumNames: ["Num Label", "Valid Label", "Null Label", "Another Label"] },
          allMalformed: { type: "string", enum: [1, 2, 3] },
        },
      },
    },
  });
  const elicitation = lastElicitation();
  expect(elicitation.mcpFields).toEqual([
    {
      name: "mixed", type: "string", required: false,
      choices: [
        { value: "valid", label: "Valid Label" },
        { value: "another", label: "Another Label" },
      ],
    },
    { name: "allMalformed", type: "string", required: false, choices: [] },
  ]);
});
