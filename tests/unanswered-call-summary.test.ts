import { describe, expect, it } from "vitest";
import type { IpcEvent, TranscriptSnapshot } from "../src/shared/types.js";
import { DAEMON_STOPPED_TURN_NOTICE } from "../src/shared/types.js";
import { activityVerb } from "../src/renderer/src/components/Transcript.js";
import { stepLabel } from "../src/renderer/src/components/ActivityGroup.js";
import { materializeTranscript, type ToolItem } from "../src/renderer/src/sessionProjection.js";
import { createRendererState, rendererReducer } from "../src/renderer/src/store.js";
import { stepSummary } from "../src/renderer/src/timeline.js";
import { reduceTranscriptSnapshot } from "../src/renderer/src/turnExtras.js";

// A Write waited on its card in Ask mode when the daemon was killed. Core did
// not resume the turn (a side effect in flight is not retried), so the file was
// never written, yet the turn's work line said "Wrote 1 file": the turn's end
// marks a call still running as done, and the summary counted it. Reopened, the
// line said the same, from Core's schema 3 row for that call.
const session = "conv-write";
const turnId = "sub-conv-write-3";
const path = "/project/live-final.txt";
const write = { requestId: "call-write", toolName: "Write", input: { file_path: path, content: "ok\n" } };

function liveTools(events: readonly IpcEvent[]): readonly ToolItem[] {
  let state = createRendererState();
  for (const event of events) state = rendererReducer(state, { type: "ipc", event, receivedAt: 1 });
  return materializeTranscript(state.sessions[session]!).filter((item): item is ToolItem => item.kind === "tool");
}
const started: IpcEvent = { kind: "turn-state", turn: { sessionId: session, operationId: "op-1", clientMessageId: "cm-1", turnId,
  phase: "streaming", startedAt: "2026-11-20T14:12:55.000Z", permissionRequestIds: [], elicitationRequestIds: [] } };
const call: IpcEvent = { kind: "turn-event", sessionId: session, operationId: "op-1", turnId,
  event: { type: "tool_call", ...write } };

describe("a call the runtime never answered", () => {
  it("is not counted as written when the daemon stopped while it waited", () => {
    const running = liveTools([started, call]);
    // In flight: not counted yet, and the step says what it is doing.
    expect(stepSummary(running, activityVerb)).toBe("");
    expect(stepLabel(running[0]!, true)).toBe("Writing live-final.txt");
    const tools = liveTools([started, call, { kind: "turn-error", sessionId: session, operationId: "op-1", turnId,
      code: "DAEMON_DISCONNECTED", retryable: true, message: DAEMON_STOPPED_TURN_NOTICE }]);
    expect(tools).toMatchObject([{ requestId: "call-write", state: "done" }]);
    expect(stepSummary(tools, activityVerb)).toBe("Did not finish writing 1 file");
    expect(stepLabel(tools[0]!, true)).toBe("Did not finish writing live-final.txt");
  });

  it("control: an answered write still counts", () => {
    const tools = liveTools([started, call,
      { kind: "turn-event", sessionId: session, operationId: "op-1", turnId,
        event: { type: "tool_result", requestId: "call-write", toolName: "Write", output: "Created live-final.txt" } },
      { kind: "turn-result", sessionId: session, operationId: "op-1", turnId,
        result: { stopReason: "completed", exitCode: 0, finalMessage: "Done." } }]);
    expect(tools).toMatchObject([{ requestId: "call-write", settled: true }]);
    expect(stepSummary(tools, activityVerb)).toBe("Wrote 1 file");
    expect(stepLabel(tools[0]!, true)).toBe("Wrote live-final.txt");
  });

  it("reads the same after a reopen: Core's row records no answer for it", () => {
    const snapshot = (isError?: boolean, keptAnswer = false): TranscriptSnapshot => ({
      schemaVersion: 2, sessionId: session, entries: [],
      turnResults: [{ turnId, committedSequence: 9, outcome: "aborted" }],
      timelineTurns: [{ turnId, toolCalls: [{ callId: "call-write", toolName: "Write", inputDigest: { file_path: path },
        ...(isError !== undefined ? { isError } : {}) }] }],
      // What this app kept of the turn it watched: the call, and its answer when one came.
      keptTurnWork: [{ turnId, startedAt: 1, endedAt: 2, stopReason: "stopped", events: [
        { at: 1, event: { type: "tool_call", ...write, turnId } },
        ...(keptAnswer ? [{ at: 2, event: { type: "tool_result" as const, requestId: "call-write", toolName: "Write", output: "ok", turnId } }] : []),
      ] }],
    } as unknown as TranscriptSnapshot);
    const steps = (value: TranscriptSnapshot) => reduceTranscriptSnapshot({}, value)[session]!.snapshot![turnId]!.steps;
    // Never answered: Core's row has no outcome for the call, and this app saw none.
    expect(stepSummary(steps(snapshot()), activityVerb)).toBe("Did not finish writing 1 file");
    expect(stepLabel(steps(snapshot())[0]!, true)).toBe("Did not finish writing live-final.txt");
    // Answered: Core recorded the outcome, or this app saw the answer.
    expect(stepSummary(steps(snapshot(false)), activityVerb)).toBe("Wrote 1 file");
    expect(stepSummary(steps(snapshot(undefined, true)), activityVerb)).toBe("Wrote 1 file");
    // A failed write wrote nothing, as before.
    expect(stepSummary(steps(snapshot(true)), activityVerb)).toBe("");
  });
});
