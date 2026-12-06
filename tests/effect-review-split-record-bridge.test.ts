import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";

// Core before agenc-core #3609 could split a chat's action record across two
// project databases: a restart found the chat's folder in another project.
// Released Core then refuses the chat's run.replay with RUN_ID_AMBIGUOUS on
// every read, and a Core that reads such a record marks every page
// `source.partial`. The chat look's read (effectReviewRecord) tells the card
// which it is; the plain read the card uses with the switch off is unchanged.
// No Electron process, real daemon or model is involved: the daemon is a fixture.
const mocks = vi.hoisted(() => ({ request: vi.fn(), connect: vi.fn(), replayRun: vi.fn() }));
vi.mock("electron", () => ({ app: { getVersion: () => "test", getPath: () => "/unused/effect-review-split-test" }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => ({}), listProviderKeys: () => [] }));
vi.mock("../src/main/providerEnvOverrides.js", async (importOriginal) => ({ ...await importOriginal<Record<string, unknown>>(), providerEnvOverrides: () => ({}) }));
vi.mock("../src/main/compactionEnvOverrides.js", () => ({ compactionEnvOverrides: () => ({}) }));
vi.mock("../src/main/providerAuth.js", () => ({ providerAuthEnvOverrides: () => ({}), getProviderAuthState: () => ({}) }));
vi.mock("../src/main/daemon/cli.js", () => ({
  packagedWhisperEngineError: () => undefined, agencSpawnEnv: () => ({}), resolveAgencCommand: () => "/never-executed-core",
  createCliBridgeFields: () => ({}), providerStatus: async () => [],
  runCliLogin: async () => {}, invalidateAccountAccess: () => {},
  runAgencCli: () => { throw new Error("Unexpected CLI execution"); },
  resolveAgencCliCwd: () => "/fixture/project", spawnPathEnv: () => ({}),
}));
vi.mock("../src/main/daemon/plugins.js", () => ({ createPluginBridgeFields: () => ({ mcpAuthRuns: new Map() }), pluginStatus: async () => ({ errors: [] }) }));
vi.mock("../src/vendor/agenc-sdk/index.js", async original => ({
  ...await original<typeof import("../src/vendor/agenc-sdk/index.js")>(),
  resolveAgencHome: () => "/fixture/agenc", resolveDaemonSocketPath: () => "/fixture/agenc/socket", connect: mocks.connect,
}));
import { AgencRpcError } from "../src/vendor/agenc-sdk/index.js";
import { DaemonBridge } from "../src/main/daemon.js";

const chat = "conv-split";
const partial = { reason: "split_run", omittedProjectDirs: ["/fixture/agenc/projects/folder-project"] };
let bridge: DaemonBridge;

/** Released Core's answer for a split record. */
const refused = () => new AgencRpcError({ code: -32602, message: `run id ${chat} has conflicting or unproved journal/admission owners`,
  data: { code: "RUN_ID_AMBIGUOUS" } }, "run.replay", 7);

/** One page of a run whose call's outcome Core could not tell, so a review waits. */
function page(source: JsonObject): JsonObject {
  const call = { callId: "call-1" };
  const step = { runId: chat, stepId: "tool:turn-2:call-1" };
  return {
    source: { kind: "run_journal", available: true, sequenceScope: "run", canonical: "rollout_jsonl",
      projection: "thread_rollout_items", projectDir: "/fixture/agenc/projects/rollout-project", ...source },
    gap: null, hasMore: false, nextAfterSequence: 3,
    events: [
      { sequence: 1, eventId: "e1", runId: chat, category: "step", kind: "tool_call_started", event: "tool_call_started",
        payload: { ...call, toolName: "exec_command", arguments: { cmd: "touch done" } } },
      { sequence: 2, eventId: "e2", runId: chat, category: "effect", kind: "effect_intent", event: "effect_intent", payload: { ...call, ...step } },
      { sequence: 3, eventId: "e3", runId: chat, category: "effect", kind: "effect_unknown_outcome", event: "effect_unknown_outcome",
        payload: { ...call, ...step, requiresReview: true, reason: "acknowledgement_lost" } },
    ],
  };
}

beforeEach(async () => {
  vi.resetAllMocks();
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: [] };
    if (method === "session.transcript.v2") {
      return { schemaVersion: 2, sessionId: chat, runId: chat, historyEpoch: `history:${chat}:initial`, asOfSequence: 3, messages: [] } satisfies JsonObject;
    }
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.connect.mockImplementation(async () => ({
    request: mocks.request, replayRun: mocks.replayRun, serverProtocolVersion: "1.20.0",
    resumeSession: async () => { throw new Error("the review read must not resume the chat"); },
    close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {},
    onSessionNotification: () => () => {}, stopAgent: async () => {},
  }));
  bridge = new DaemonBridge(); bridge.setPush(() => {});
  await bridge.start();
});
afterEach(async () => { await bridge.stop(); });

describe("the chat look's read of a split action record", () => {
  it("says the record is split when Core refuses it, and the plain read still fails", async () => {
    mocks.replayRun.mockRejectedValue(refused());
    await expect(bridge.effectReviewRecord(chat)).resolves.toEqual({ reviews: [], record: "split" });
    await expect(bridge.effectReviews(chat)).rejects.toThrow("conflicting or unproved journal/admission owners");
  });

  it("passes on the reason a Core with agenc-core #3616 gives, and none for an unknown one", async () => {
    // The vendored SDK has no type for `data.reason`: the bridge reads it as data.
    const refusedFor = (reason: string | number | null) => new AgencRpcError({ code: -32602,
      message: `run id ${chat} has conflicting or unproved journal/admission owners`,
      data: { code: "RUN_ID_AMBIGUOUS", reason } }, "run.replay", 9);
    for (const reason of ["project_split", "duplicate_run_id", "admission_owner_unproved", "admission_record_limit"]) {
      mocks.replayRun.mockRejectedValueOnce(refusedFor(reason));
      await expect(bridge.effectReviewRecord(chat)).resolves.toEqual({ reviews: [], record: "split", reason });
    }
    // A reason this app does not know, or a malformed one, counts as none.
    for (const reason of ["a_reason_from_a_newer_core", 7, null]) {
      mocks.replayRun.mockRejectedValueOnce(refusedFor(reason));
      await expect(bridge.effectReviewRecord(chat)).resolves.toEqual({ reviews: [], record: "split" });
    }
  });

  it("keeps the reviews of a record Core read partially, and says it is partial", async () => {
    mocks.replayRun.mockResolvedValue(page({ partial }));
    const read = await bridge.effectReviewRecord(chat);
    expect(read?.record).toBe("partial");
    expect(read?.reviews.map((review) => review.toolCallId)).toEqual(["call-1"]);
    // The plain read hands over the same reviews, as before.
    await expect(bridge.effectReviews(chat)).resolves.toEqual(read?.reviews);
  });

  it("calls a record whole when Core marks nothing, and passes any other failure to the card", async () => {
    mocks.replayRun.mockResolvedValue(page({}));
    await expect(bridge.effectReviewRecord(chat)).resolves.toMatchObject({ record: "whole", reviews: [{ toolCallId: "call-1" }] });
    mocks.replayRun.mockRejectedValue(new AgencRpcError({ code: -32000, message: "daemon overloaded", data: { code: "OVERLOADED" } }, "run.replay", 8));
    await expect(bridge.effectReviewRecord(chat)).rejects.toThrow("daemon overloaded");
  });
});
