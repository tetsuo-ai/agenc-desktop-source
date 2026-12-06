/**
 * An agent's own sub-agents in the shared turn model (pw-lineage): streams
 * recorded on this PC (Claude Code 2.1.321 stream-json on haiku 5.5 low, with
 * its Agent tool in the foreground and in the background; codex-cli 0.162.1
 * app-server on gpt-6-luna low spawning one agent), confined, stub wallet,
 * account lines removed, paths replaced. Replayed through the engines and
 * the chat host with the timeline on.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { IpcEvent } from "../../../shared/types.js";
import type { WireChatTurn, WireChildPart, WirePart } from "../../../shared/chatTurn.js";
import { childTask } from "../../../shared/chatTurn.js";
import { ClaudeEngine, claudeChildState } from "./claudeEngine.js";
import { codexAgentState, codexChildStep } from "./codexEngine.js";
import type { OutsideAgentEngine } from "./engine.js";
import { FakeProcess, readFixture } from "./fakeProcess.js";
import { OutsideChatHost } from "./chatHost.js";
import { codexReplay, hostRun } from "./replay.js";
import { OutsideTurnBuilder, childUsage, type TurnSnapshot } from "./turnBuilder.js";

const fixture = (name: string) => readFixture(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const ofType = <T extends WirePart["type"]>(turn: WireChatTurn, type: T) =>
  turn.parts.filter((part): part is Extract<WirePart, { type: T }> => part.type === type);
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Claude Code's lines for one message, a few milliseconds apart, so the host's snapshots see each state. */
function paced(lines: Record<string, unknown>[], ms: number) {
  return new FakeProcess((message, fake) => {
    if (message.type !== "user") return;
    void (async () => { for (const line of lines) { fake.emit(line); await wait(ms); } })();
  });
}

describe("Claude Code's Agent tool in the foreground, recorded", () => {
  const lines = fixture("subagent-claude-code.jsonl");

  it("shows one child at its call, with its task, role, result, reported total and its own timeline", async () => {
    const { turns, events } = await hostRun("claude-code", paced(lines, 6), "spawn");
    expect(turns).toHaveLength(1);
    const turn = turns[0]!;
    expect(turn.end).toEqual({ state: "done" });
    const [child, ...more] = ofType(turn, "child");
    expect(more).toEqual([]);
    expect(child).toMatchObject({
      id: "claude:toolu_01Qf16jncuHDcWQr3FHxtNS8", callId: "toolu_01Qf16jncuHDcWQr3FHxtNS8",
      agent: { kind: "claude-code", role: "general-purpose" }, task: "Read notes.txt first line",
      prompt: "Read notes.txt and reply with its first line only.", state: "done",
      result: "kestrel over the harbour", toolUses: 1, usage: { total: 26689, mark: "reported" },
    });
    expect(child!.step).toBeUndefined();
    expect(child!.background).toBeUndefined();
    // The child's own timeline: the prompt it was given, then its Read.
    const own = child!.turn!;
    expect(own.end).toEqual({ state: "done" });
    expect(own.parts[0]).toMatchObject({ type: "message", role: "user", text: "Read notes.txt and reply with its first line only." });
    expect(ofType(own, "step").map(step => `${step.kind}:${step.state}:${step.target}`)).toEqual(["read:done:/work/project/notes.txt"]);
    // The parent's own steps: only the Agent call. The child's Read is not the parent's.
    expect(ofType(turn, "step").map(step => step.tool)).toEqual(["Agent"]);
    // The child sits right after its call.
    const ids = turn.parts.map(part => part.id);
    expect(ids.indexOf(child!.id)).toBe(ids.findIndex(id => id.endsWith(":step:toolu_01Qf16jncuHDcWQr3FHxtNS8")) + 1);
    // The answer is the parent's, once.
    const answers = ofType(turn, "message").filter(part => part.role === "agent");
    expect(answers.at(-1)!.text).toContain("kestrel over the harbour");
    expect(answers.filter(part => part.text === "kestrel over the harbour")).toEqual([]);
    // While it ran, the card had the live step line from Claude Code's progress report.
    const live = events.flatMap(event => event.kind === "outside-turn" ? event.parts : [])
      .filter((part): part is WireChildPart => part.type === "child" && part.state === "running");
    expect(live.some(part => part.step === "Reading notes.txt")).toBe(true);
  });
});

describe("Claude Code's Agent tool in the background, recorded", () => {
  const lines = fixture("subagent-claude-code-bg.jsonl");

  it("keeps the child in the turn that started it after that turn ended, and shows Claude Code's own follow-up turn", async () => {
    // Everything Claude Code wrote, in order, for the one message: the turn, the child's work after it, the follow-up.
    const process = paced(lines, 1);
    const events: IpcEvent[] = [];
    const host = new OutsideChatHost({ push: event => events.push(event), storePath: null, timeline: true, flushMs: 5,
      engine: (): OutsideAgentEngine => new ClaudeEngine({ spawn: async () => process, agentTurns: true }) });
    const session = host.create({ harness: "claude-code", cwd: "/work/project" });
    await host.prompt({ sessionId: session.sessionId, content: "spawn in the background", operationId: "op-1", clientMessageId: "cm-1" });
    for (let i = 0; i < 300 && events.filter(event => event.kind === "turn-result").length < 2; i += 1) await wait(10);
    await wait(30);
    const turns = host.turns(session.sessionId);
    await host.dispose();

    expect(events.filter(event => event.kind === "turn-result")).toHaveLength(2);
    expect(turns).toHaveLength(2);
    const [first, second] = turns as [WireChatTurn, WireChatTurn];
    const [child] = ofType(first, "child");
    expect(child).toMatchObject({ background: true, state: "done", result: "kestrel over the harbour", task: "Read notes.txt first line" });
    expect(ofType(child!.turn!, "step").map(step => step.kind)).toEqual(["read"]);
    expect(ofType(child!.turn!, "message").filter(part => part.role === "agent").map(part => part.text)).toEqual(["kestrel over the harbour"]);
    // The follow-up: no message from the person, Claude Code's own answer.
    expect(ofType(second, "message").filter(part => part.role === "user")).toEqual([]);
    expect(ofType(second, "message").map(part => part.text).join(" ")).toContain("kestrel over the harbour");
    expect(second.end).toEqual({ state: "done" });
    // The first turn's later update went out as a whole part of that same turn.
    const late = events.filter((event): event is Extract<IpcEvent, { kind: "outside-turn" }> => event.kind === "outside-turn" && event.turn.id === first.id && event.turn.end !== undefined);
    expect(late.some(event => event.parts.some(part => part.type === "child" && part.state === "done"))).toBe(true);
  });
});

describe("with the timeline switch off", () => {
  it("a background agent's follow-up is dropped as before: one turn, no child, no turn nobody sent", async () => {
    const lines = fixture("subagent-claude-code-bg.jsonl");
    const events: IpcEvent[] = [];
    const host = new OutsideChatHost({ push: event => events.push(event), storePath: null, timeline: false, flushMs: 5,
      engine: (): OutsideAgentEngine => new ClaudeEngine({ spawn: async () => paced(lines, 1) }) });
    const session = host.create({ harness: "claude-code", cwd: "/work/project" });
    await host.prompt({ sessionId: session.sessionId, content: "spawn in the background", operationId: "op-1", clientMessageId: "cm-1" });
    await wait(400);
    const transcript = host.transcript(session.sessionId);
    await host.dispose();
    expect(events.filter(event => event.kind === "turn-result")).toHaveLength(1);
    expect(events.some(event => event.kind === "outside-turn")).toBe(false);
    expect(transcript.entries.map(entry => entry.text).join(" ")).not.toContain("The sub-agent reported");
    // The child's own words never became the parent's either.
    expect(transcript.entries.filter(entry => entry.role === "assistant").map(entry => entry.text)).not.toContain("kestrel over the harbour");
  });
});

describe("Codex's own sub-agent, recorded", () => {
  const lines = fixture("subagent-codex.jsonl");

  it("keeps the child's thread apart: its command and answer are the child's, the turn ends with the parent's answer", async () => {
    const { turns, events } = await hostRun("codex", codexReplay(lines), "spawn");
    expect(turns).toHaveLength(1);
    const turn = turns[0]!;
    expect(turn.end).toEqual({ state: "done" });
    expect(events.filter(event => event.kind === "turn-result")).toHaveLength(1);
    const [child, ...more] = ofType(turn, "child");
    expect(more).toEqual([]);
    expect(child).toMatchObject({ agent: { kind: "codex", model: "gpt-6-luna", effort: "low", name: "read_first_line" },
      task: "read first line", state: "done", result: "kestrel over the harbour" });
    expect(child!.id).toMatch(/^codex:01a1/);
    // Codex counted each of the child's model calls: reported.
    expect(child!.usage.mark).toBe("reported");
    expect(child!.usage.input).toBeGreaterThan(0);
    expect(ofType(child!.turn!, "step").map(step => `${step.kind}:${step.target}`)).toEqual(["command:head -n 1 notes.txt"]);
    // Nothing of the child leaks into the parent's steps or words.
    expect(ofType(turn, "step").filter(step => step.kind === "command")).toEqual([]);
    const answers = ofType(turn, "message").filter(part => part.role === "agent").map(part => part.text);
    expect(answers.at(-1)).toContain("kestrel over the harbour");
    expect(answers).not.toContain("kestrel over the harbour");
    expect(turn.usage.mark).toBe("reported");
  });
});

describe("the builder's children", () => {
  function builder() {
    const snapshots: TurnSnapshot[] = [];
    let now = 1000;
    const timers: (() => void)[] = [];
    const b = new OutsideTurnBuilder({ id: "t1", agent: { kind: "claude-code" }, user: { id: "u1", text: "go" },
      onSnapshot: snapshot => snapshots.push(snapshot), now: () => now,
      schedule: (run) => { timers.push(run); return { cancel: () => { const at = timers.indexOf(run); if (at >= 0) timers.splice(at, 1); } }; } });
    const tick = () => { for (const run of timers.splice(0)) run(); };
    return { b, snapshots, tick, advance: (ms: number) => { now += ms; } };
  }

  it("never invents a child: an agent tool with no report stays a step", () => {
    const { b } = builder();
    b.apply({ type: "tool_started", callId: "c1", toolName: "Agent", input: { description: "x", prompt: "y" } });
    b.apply({ type: "tool_finished", callId: "c1", toolName: "Agent", output: "done" });
    b.apply({ type: "child_event", childId: "claude:c1", event: { type: "message", messageId: "m", text: "hi" } });
    const turn = b.finish({ state: "done" }).turn;
    expect(ofType(turn, "child")).toEqual([]);
    expect(ofType(turn, "step")).toHaveLength(1);
  });

  it("takes a child's reports after the turn ended, and sends the whole turn again", () => {
    const { b, snapshots, tick } = builder();
    b.apply({ type: "child", childId: "k1", callId: "c1", description: "Look around", state: "running", background: true });
    b.apply({ type: "child_event", childId: "k1", event: { type: "tool_started", callId: "r1", toolName: "Read", input: { file_path: "a.txt" } } });
    tick();
    b.finish({ state: "done" });
    expect(b.childrenRunning).toBe(true);
    const before = snapshots.length;
    b.apply({ type: "child", childId: "k1", callId: "c1", step: "Reading a.txt", usage: { totalTokens: 50 } });
    b.apply({ type: "child_event", childId: "k1", event: { type: "tool_finished", callId: "r1", toolName: "Read", output: "a" } });
    b.apply({ type: "child", childId: "k1", callId: "c1", state: "done", result: "Found a." });
    tick();
    expect(snapshots.length).toBeGreaterThan(before);
    const last = snapshots.at(-1)!;
    expect(last.final).toBe(true);
    const [child] = ofType(last.turn, "child");
    expect(child).toMatchObject({ state: "done", result: "Found a.", usage: { total: 50, mark: "reported" }, background: true });
    expect(child!.step).toBeUndefined();
    expect(child!.turn!.end).toEqual({ state: "done" });
    expect(ofType(child!.turn!, "step")[0]).toMatchObject({ state: "done", output: "a" });
    expect(b.childrenRunning).toBe(false);
  });

  it("stops a foreground child when its turn is stopped, and every child when the process ends", () => {
    const { b, tick } = builder();
    b.apply({ type: "child", childId: "fg", callId: "c1", description: "Front", state: "running" });
    b.apply({ type: "child", childId: "bg", callId: "c2", description: "Back", state: "running", background: true });
    const stopped = b.finish({ state: "stopped", by: "user" }).turn;
    expect(ofType(stopped, "child").map(part => `${part.id}:${part.state}`)).toEqual(["fg:stopped", "bg:running"]);
    expect(b.childrenRunning).toBe(true);
    b.stopChildren();
    tick();
    expect(b.childrenRunning).toBe(false);
  });

  it("marks usage reported, or missing, never zero", () => {
    expect(childUsage(undefined, undefined)).toEqual({ mark: "missing" });
    expect(childUsage(undefined, { totalTokens: 12 })).toEqual({ total: 12, mark: "reported" });
  });

  it("reads each CLI's state words, and a short task", () => {
    expect(["completed", "failed", "killed", "running", "weird"].map(claudeChildState)).toEqual(["done", "failed", "stopped", "running", null]);
    expect(["pendingInit", "completed", "errored", "shutdown", "notFound"].map(codexAgentState)).toEqual(["running", "done", "failed", "stopped", null]);
    expect(codexChildStep({ type: "commandExecution", command: "/bin/bash -lc 'ls'" })).toBe("Running ls");
    expect(childTask(undefined, "First line\nsecond")).toBe("First line");
    expect(childTask("  ", undefined)).toBe("Sub-agent");
    expect(childTask("x".repeat(200), undefined)).toHaveLength(120);
  });
});

describe("Claude Code's follow-up to a background agent", () => {
  it("refuses a message sent while Claude Code is about to answer its finished agent", async () => {
    const lines = fixture("subagent-claude-code-bg.jsonl");
    const upToNotice = lines.slice(0, lines.findIndex(line => line.subtype === "task_notification") + 1);
    const process = new FakeProcess((message, fake) => {
      if (message.type === "user") for (const line of upToNotice) fake.emit(line);
    });
    const engine = new ClaudeEngine({ spawn: async () => process, agentTurns: true });
    const ends: string[] = [];
    engine.onEvent(event => { if (event.type === "turn_completed") ends.push(event.status); });
    await engine.send("spawn in the background");
    await wait(20);
    expect(ends).toEqual(["completed"]);
    await expect(engine.send("next")).rejects.toThrow(/answering its sub-agent/);
  });
});
