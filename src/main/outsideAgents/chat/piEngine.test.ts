/**
 * Pi through its RPC mode: what Pi 1.5.2 said on this PC with no key and no
 * sign-in (fixtures/pi-rpc-handshake.jsonl), and a full turn in the event
 * shapes of Pi's own docs (docs/json.md, docs/rpc-commands.md), through the
 * chat host with the timeline on.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PiEngine, piModelId, piResultText } from "./piEngine.js";
import type { OutsideAgentEvent } from "./engine.js";
import { FakeProcess, readFixture } from "./fakeProcess.js";
import { hostRunEngine } from "./replay.js";
import type { WirePart } from "../../../shared/chatTurn.js";

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const recorded = readFixture(readFileSync(join(import.meta.dirname, "fixtures", "pi-rpc-handshake.jsonl"), "utf8"))
  .filter(entry => entry.dir === "in").map(entry => JSON.parse(String(entry.line)) as Record<string, unknown>);

/** Answers each command with Pi's recorded answer to the same command (under the client's id). */
function recordedPi(extended: boolean) {
  return new FakeProcess((message, process) => {
    const answer = recorded.find(line => line.type === "response" && line.command === message.type);
    if (extended) process.emit({ type: "future_event", extension: { count: 1 } });
    if (answer !== undefined) process.emit({ ...answer, id: message.id, ...(extended ? { future_field: ["unused"] } : {}) });
  });
}

describe("Pi, as recorded without a key", () => {
  it.each([false, true])("reads state, lists no models and explains the keyless prompt failure (extended wire = %s)", async extended => {
    const spawned: Array<string | null> = [];
    const process = recordedPi(extended);
    const engine = new PiEngine({ spawn: async ({ session }) => { spawned.push(session); return process; } });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await expect(engine.send("hello")).rejects.toThrow(/Pi has no model it can use yet/);
    expect(spawned).toEqual([null]);
    expect((process.written as Array<{ type: string }>).map(message => message.type)).toEqual(["get_state", "prompt"]);
    // The session id is Pi's; "unknown" is not reported as a model.
    expect(events[0]).toMatchObject({ type: "session", effort: "off" });
    expect((events[0] as { model?: string }).model).toBeUndefined();
    expect(engine.agentSessionId).toMatch(/^[0-9a-f-]{20,}$/);
    expect(engine.busy).toBe(false);
    const catalog = await engine.models();
    expect(catalog).toMatchObject({ harness: "pi", models: [], source: "cli" });
    expect(catalog.defaultModel).toBeUndefined();
  });
});

describe("a Pi turn in its documented event shapes, through the host (timeline on)", async () => {
  const update = (assistantMessageEvent: Record<string, unknown>) => ({ type: "message_update", usage: {}, assistantMessageEvent });
  const turnLines = (id: unknown): unknown[] => [
    { id, type: "response", command: "prompt", success: true, data: { disposition: "started" } },
    { type: "agent_start" }, { type: "turn_start" },
    { type: "message_start", message: { role: "user", content: "go" } },
    { type: "message_start", message: { role: "assistant", content: [] } },
    update({ type: "thinking_delta", contentIndex: 0, delta: "Check the file" }),
    update({ type: "thinking_end", contentIndex: 0, content: "Check the file first." }),
    update({ type: "text_delta", contentIndex: 1, delta: "Edit" }),
    update({ type: "text_delta", contentIndex: 1, delta: "ing." }),
    update({ type: "text_end", contentIndex: 1, content: "Editing." }),
    { type: "message_end", message: { role: "assistant", stopReason: "toolUse", usage: { input: 100, output: 10, cacheRead: 50, cacheWrite: 0, cost: { total: 0.002 } } } },
    { type: "tool_execution_start", toolCallId: "t1", toolName: "edit", args: { path: "/work/project/a.txt", oldText: "x", newText: "y" } },
    { type: "tool_execution_end", toolCallId: "t1", toolName: "edit", result: { content: [{ type: "text", text: "Edited." }] }, isError: false, durationMs: 4 },
    { type: "tool_execution_start", toolCallId: "t2", toolName: "bash", args: { command: "cat a.txt" } },
    { type: "tool_execution_update", toolCallId: "t2", toolName: "bash", args: { command: "cat a.txt" }, partialResult: { content: [{ type: "text", text: "y" }] } },
    { type: "tool_execution_end", toolCallId: "t2", toolName: "bash", result: { content: [{ type: "text", text: "y\n" }] }, isError: false, durationMs: 9 },
    { type: "tool_execution_start", toolCallId: "t3", toolName: "read", args: { path: "/work/project/logo.png" } },
    { type: "tool_execution_end", toolCallId: "t3", toolName: "read", result: { content: [{ type: "image" }] }, isError: false },
    { type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 10, errorMessage: "529 overloaded" },
    { type: "message_start", message: { role: "assistant", content: [] } },
    update({ type: "text_delta", contentIndex: 0, delta: "Done." }),
    update({ type: "text_end", contentIndex: 0, content: "Done." }),
    { type: "message_end", message: { role: "assistant", stopReason: "stop", usage: { input: 20, output: 5, cacheRead: 0, cacheWrite: 0, cost: { total: 0.001 } } } },
    { type: "agent_end", messages: [], willRetry: false },
    { type: "compaction_start", reason: "threshold" },
    { type: "agent_settled", aborted: false },
  ];
  const process = new FakeProcess((message, proc) => {
    if (message.type === "get_state") proc.emit({ id: message.id, type: "response", command: "get_state", success: true, data: { sessionId: "pi-s1", thinkingLevel: "low", model: { id: "glm-5", provider: "zai" } } });
    else if (message.type === "set_model" || message.type === "set_thinking_level") proc.emit({ id: message.id, type: "response", command: message.type, success: true });
    else if (message.type === "prompt") for (const line of turnLines(message.id)) proc.emit(line);
  });
  const run = await hostRunEngine("pi", () => new PiEngine({ spawn: async () => process }), "go", { model: "zai/glm-5.1", effort: "high" });
  const turn = run.turns[0]!;
  const of = <T extends WirePart["type"]>(type: T) => turn.parts.filter((part): part is Extract<WirePart, { type: T }> => part.type === type);

  it("sends a pick before the prompt only, as Pi's own commands", () => {
    expect((process.written as Array<Record<string, unknown>>).map(message => message.type)).toEqual(["get_state", "set_model", "set_thinking_level", "prompt", "get_state"]);
    expect(process.written[1]).toMatchObject({ provider: "zai", modelId: "glm-5.1" });
    expect(process.written[2]).toMatchObject({ level: "high" });
  });

  it("builds the turn: thinking, messages once each, steps with times, the edit, the command output, the picture, usage", () => {
    expect(turn.end).toEqual({ state: "done" });
    expect(of("reasoning")).toEqual([expect.objectContaining({ text: "Check the file first.", afterTools: 0 })]);
    expect(of("message").filter(part => part.role === "agent").map(part => part.text)).toEqual(["Editing.", "Done."]);
    expect(of("step").map(step => `${step.tool}:${step.kind}:${step.durationMs ?? "-"}`)).toEqual(["edit:edit:4", "bash:command:9", "read:read:" + of("step")[2]!.durationMs]);
    expect(of("step")[1]!.output).toBe("y\n");
    expect(of("changes")[0]!.files).toEqual([{ path: "a.txt", added: 1, removed: 1, op: "update", stepIds: [of("step")[0]!.id] }]);
    expect(of("media")).toEqual([expect.objectContaining({ origin: "opened", paths: ["/work/project/logo.png"] })]);
    expect(of("notice").map(part => part.text)).toEqual(["Pi is retrying: 529 overloaded"]);
    expect(turn.usage).toEqual({ input: 170, output: 15, cached: 50, costUsd: 0.003, costMark: "estimated", mark: "reported" });
  });
});

describe("Pi helpers", () => {
  it("model ids carry the provider; result text is read from content blocks", () => {
    expect(piModelId({ id: "glm-5", provider: "zai" })).toBe("zai/glm-5");
    expect(piModelId({ id: "--evil" })).toBeNull();
    expect(piResultText({ content: [{ type: "text", text: "a" }, { type: "image" }] })).toBe("a");
    expect(piResultText("plain")).toBe("plain");
  });

  it("Stop sends abort; an aborted run ends interrupted", async () => {
    let prompted: unknown = null;
    const process = new FakeProcess((message, proc) => {
      if (message.type === "get_state") proc.emit({ id: message.id, type: "response", command: "get_state", success: true, data: { sessionId: "s" } });
      else if (message.type === "prompt") { prompted = message.id; proc.emit({ id: message.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } }); }
      else if (message.type === "abort") { proc.emit({ id: message.id, type: "response", command: "abort", success: true }); proc.emit({ type: "agent_settled", aborted: true }); }
    });
    const engine = new PiEngine({ spawn: async () => process });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("long");
    expect(prompted).not.toBeNull();
    await engine.interrupt();
    await flush();
    expect(events.find(event => event.type === "turn_completed")).toMatchObject({ status: "interrupted" });
  });
});
