/**
 * Pi's asks through Desktop's extension (agentPermissions.ts), as Pi's RPC mode sends them (docs/rpc-extension-ui.md:
 * `extension_ui_request` confirm, answered by `extension_ui_response` with `confirmed`), and the chat's permission
 * choice: a new one starts Pi again in the same session, quietly.
 */
import { describe, expect, it } from "vitest";
import { PiEngine } from "./piEngine.js";
import type { OutsideAgentEvent } from "./engine.js";
import { FakeProcess } from "./fakeProcess.js";
import { PI_PERMISSION_TITLE } from "../agentPermissions.js";
import type { PermissionMode } from "../../../shared/types.js";

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/** A Pi that answers its commands; a prompt starts a turn that stays open until the test ends it. */
function pi() {
  return new FakeProcess((message, process) => {
    if (message.type === "get_state") process.emit({ id: message.id, type: "response", command: "get_state", success: true, data: { sessionId: "pi-session-1", thinkingLevel: "off" } });
    else if (message.type === "prompt") process.emit({ id: message.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
    else if (typeof message.id === "string") process.emit({ id: message.id, type: "response", command: message.type, success: true, data: {} });
  });
}

const ask = (id: string, tool = "bash", callId = "call_1") => ({ type: "extension_ui_request", id, method: "confirm", title: PI_PERMISSION_TITLE,
  message: JSON.stringify({ tool, callId, input: { command: "touch x" } }) });
const responses = (process: FakeProcess) => (process.written as Array<Record<string, unknown>>).filter(message => message.type === "extension_ui_response");

async function started(mode: PermissionMode = "default") {
  const spawns: Array<{ session: string | null; permissionMode?: PermissionMode }> = [];
  const processes: FakeProcess[] = [];
  const engine = new PiEngine({ spawn: async options => { spawns.push({ ...options }); const process = pi(); processes.push(process); return process; } });
  engine.setPermissionMode(mode);
  const events: OutsideAgentEvent[] = [];
  engine.onEvent(event => events.push(event));
  await engine.send("RUN_COMMAND x");
  await flush();
  return { engine, events, spawns, processes, process: processes[0]! };
}

describe("Pi: Desktop's question on the card", () => {
  it("shows the step, and Allow answers yes once", async () => {
    const { engine, events, process, spawns } = await started();
    expect(spawns).toEqual([{ session: null, permissionMode: "default" }]);
    process.emit(ask("ui-1"));
    const permission = events.find(event => event.type === "permission");
    expect(permission).toEqual({ type: "permission", askId: "pi-ask-1", toolName: "bash", input: { command: "touch x" }, callId: "call_1" });
    expect(engine.answer("pi-ask-1", "allow")).toBe(true);
    expect(responses(process)).toEqual([{ type: "extension_ui_response", id: "ui-1", confirmed: true }]);
    // Answered once: a second answer finds nothing.
    expect(engine.answer("pi-ask-1", "deny")).toBe(false);
    expect(responses(process)).toHaveLength(1);
  });

  it("Deny answers no, and the blocked step reads as denied", async () => {
    const { engine, events, process } = await started();
    process.emit({ type: "tool_execution_start", toolCallId: "call_1", toolName: "bash", args: { command: "touch x" } });
    process.emit(ask("ui-1"));
    expect(engine.answer("pi-ask-1", "deny")).toBe(true);
    expect(responses(process)).toEqual([{ type: "extension_ui_response", id: "ui-1", confirmed: false }]);
    process.emit({ type: "tool_execution_end", toolCallId: "call_1", toolName: "bash", isError: true,
      result: { content: [{ type: "text", text: "The person did not allow this in AgenC Desktop." }] } });
    expect(events.find(event => event.type === "tool_finished")).toMatchObject({ callId: "call_1", isError: true, denied: true });
  });

  it("the card closes as soon as the answer is sent, not when the turn ends (rt4 tester B bug 5)", async () => {
    for (const answer of ["deny", "allow"] as const) {
      const { engine, events, process } = await started();
      process.emit(ask("ui-1"));
      expect(engine.answer("pi-ask-1", answer)).toBe(true);
      // No turn end yet: Pi is still working on the step.
      expect(events.some(event => event.type === "turn_completed")).toBe(false);
      expect(events.filter(event => event.type === "permission_closed")).toEqual([{ type: "permission_closed", askId: "pi-ask-1" }]);
    }
  });

  it("Allow for this chat is not offered: it answers no", async () => {
    const { engine, process } = await started();
    process.emit(ask("ui-1"));
    expect(engine.answer("pi-ask-1", "allow-session")).toBe(true);
    expect(responses(process)).toEqual([{ type: "extension_ui_response", id: "ui-1", confirmed: false }]);
  });

  it("a late answer, after the turn ended, changes nothing; the card was closed with the turn", async () => {
    const { engine, events, process } = await started();
    process.emit(ask("ui-1"));
    process.emit({ type: "agent_settled", aborted: true });
    expect(events.filter(event => event.type === "permission_closed")).toEqual([{ type: "permission_closed", askId: "pi-ask-1" }]);
    expect(events.at(-1)).toMatchObject({ type: "turn_completed", status: "interrupted" });
    expect(engine.answer("pi-ask-1", "allow")).toBe(false);
    expect(responses(process)).toEqual([]);
  });

  it("a dropped answer: Pi stopped while it waited closes the card, and nothing is answered", async () => {
    const { engine, events, process } = await started();
    process.emit(ask("ui-1"));
    process.exit(1);
    expect(events.filter(event => event.type === "permission_closed")).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "exited" });
    expect(engine.answer("pi-ask-1", "allow")).toBe(false);
  });

  it("a question outside a turn is a no; another extension's question is left to Pi", async () => {
    const { events, process } = await started();
    process.emit({ type: "agent_settled" });
    process.emit(ask("ui-late"));
    expect(responses(process)).toEqual([{ type: "extension_ui_response", id: "ui-late", confirmed: false }]);
    const before = events.length;
    process.emit({ type: "extension_ui_request", id: "ui-other", method: "confirm", title: "Clear session?", message: "All lost." });
    process.emit({ type: "extension_ui_request", id: "ui-pick", method: "select", title: PI_PERMISSION_TITLE, options: ["a"] });
    expect(events.length).toBe(before);
    expect(responses(process)).toHaveLength(1);
  });

  it("an unreadable question still asks, about a step", async () => {
    const { events, process } = await started();
    process.emit({ type: "extension_ui_request", id: "ui-1", method: "confirm", title: PI_PERMISSION_TITLE, message: "not json" });
    expect(events.find(event => event.type === "permission")).toEqual({ type: "permission", askId: "pi-ask-1", toolName: "a step" });
  });
});

describe("Pi: the chat's permission choice", () => {
  it("a new choice starts Pi again before the next message, in the same session, without ending the chat", async () => {
    const { engine, events, spawns, processes } = await started("default");
    processes[0]!.emit({ type: "agent_settled" });
    engine.setPermissionMode("bypassPermissions");
    const sending = engine.send("next");
    await flush();
    // The old process is asked to end; once it does, the new one starts with the new choice.
    expect(processes[0]!.inputClosed).toBe(true);
    processes[0]!.exit(0);
    await sending;
    expect(spawns).toEqual([{ session: null, permissionMode: "default" }, { session: "pi-session-1", permissionMode: "bypassPermissions" }]);
    expect(events.some(event => event.type === "exited")).toBe(false);
    processes[1]!.emit({ type: "agent_settled" });
    // The same choice again starts nothing.
    await engine.send("again");
    expect(spawns).toHaveLength(2);
  });

  it("a choice changed before the first message starts a new session: Pi keeps none yet, and --session would find none", async () => {
    const spawns: Array<{ session: string | null; permissionMode?: PermissionMode }> = [];
    const processes: FakeProcess[] = [];
    const engine = new PiEngine({ spawn: async options => { spawns.push({ ...options }); const process = pi(); processes.push(process); return process; } });
    engine.setPermissionMode("bypassPermissions");
    // The app asks for the models as the chat opens: Pi starts on the chat's first choice, with no message yet.
    await engine.models().catch(() => undefined);
    engine.setPermissionMode("default");
    const sending = engine.send("first");
    await flush();
    processes[0]!.exit(0);
    await sending;
    expect(spawns).toEqual([{ session: null, permissionMode: "bypassPermissions" }, { session: null, permissionMode: "default" }]);
  });

  it("a chat given a saved session continues it on a new choice", async () => {
    const spawns: Array<{ session: string | null; permissionMode?: PermissionMode }> = [];
    const processes: FakeProcess[] = [];
    const engine = new PiEngine({ sessionId: "pi-saved-1",
      spawn: async options => { spawns.push({ ...options }); const process = pi(); processes.push(process); return process; } });
    engine.setPermissionMode("bypassPermissions");
    await engine.models().catch(() => undefined);
    engine.setPermissionMode("acceptEdits");
    const sending = engine.send("next");
    await flush();
    processes[0]!.exit(0);
    await sending;
    expect(spawns.map(spawn => spawn.permissionMode)).toEqual(["bypassPermissions", "acceptEdits"]);
    expect(spawns[1]!.session).toBe("pi-session-1");
  });
});

it("shows Pi's outgoing words, destination and terms on a one-use card", async () => {
  const { process, events } = await started();
  const input = { action: "reply", listing: "L", question_id: "q", text: "Yes.", terms: ["One day"] };
  process.emit({ ...ask("ui-1"), message: JSON.stringify({ tool: "mcp__agenc_market__market_inquiry", input }) });
  expect(events.find(event => event.type === "permission")).toMatchObject({
    onceOnly: true, reason: "Listing L\nReply to question q\nPosts this where anyone can read it:\nYes.\n\nTerms a buyer can hire on:\n1. One day",
  });
});
