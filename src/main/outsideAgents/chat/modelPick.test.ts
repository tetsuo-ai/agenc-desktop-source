/**
 * Model and effort picks, and the CLI's own screen, on streams recorded from
 * the real CLIs on 2026-11-17 (codex-cli 0.162.1 `app-server`, Claude Code
 * 2.1.321 stream-json; paths and account details removed) and with fake
 * processes.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CodexEngine } from "./codexEngine.js";
import { CLAUDE_EFFORTS, CLAUDE_MODEL_ALIASES, ClaudeEngine } from "./claudeEngine.js";
import type { OutsideAgentEvent } from "./engine.js";
import { FakeProcess, readFixture } from "./fakeProcess.js";
import { chatArgs, resumeArgs } from "../harnesses.js";
import { outsideModelLabel } from "../../../shared/outsideAgents.js";
import { parseChoice } from "../outsideAgentsIpc.js";

const fixture = (name: string) => readFixture(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const codexLines = fixture("codex-model-pick.jsonl");
const claudeLines = fixture("claude-model-pick.jsonl");
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/** The n-th request gets the n-th recorded answer, then the notifications that followed it. */
function codexReplay(lines: Record<string, unknown>[]) {
  const responses: number[] = lines.flatMap((line, index) => ("id" in line && !("method" in line)) ? [index] : []);
  let requestCount = 0;
  return new FakeProcess((message, process) => {
    if (typeof message.method !== "string" || message.id === undefined) return;
    // Recorded before Desktop read Codex's settings: answered as an app server without `config/read`.
    if (message.method === "config/read") { process.emit({ id: message.id, error: { code: -32601, message: "Method not found" } }); return; }
    const at = responses[requestCount];
    requestCount += 1;
    if (at === undefined) return;
    process.emit({ ...lines[at], id: message.id });
    const end = responses[requestCount] ?? lines.length;
    for (const line of lines.slice(at + 1, end)) process.emit(line);
  });
}

describe("model names as the app shows them", () => {
  it("are lowercase without dashes", () => {
    expect(outsideModelLabel("claude-opus-5-5")).toBe("opus 5.5");
    expect(outsideModelLabel("claude-sonnet-5-5")).toBe("sonnet 5.5");
    expect(outsideModelLabel("claude-haiku-4-5-20251001")).toBe("haiku 4.5");
    expect(outsideModelLabel("claude-opus-5-5[1m]")).toBe("opus 5.5 1m");
    expect(outsideModelLabel("gpt-6.1-sol")).toBe("gpt 6.1 sol");
    expect(outsideModelLabel("GPT-6.1 Terra")).toBe("gpt 6.1 terra");
    expect(outsideModelLabel("opus")).toBe("opus");
  });
});

describe("Codex: model/list, a pick on turn/start, and the thread read back", () => {
  it("lists Codex's own models and efforts, applies a pick to the next turn only, and shows what Codex reports", async () => {
    const process = codexReplay(codexLines);
    const engine = new CodexEngine({ spawn: async () => process, cwd: "/work/project", externallySandboxed: true, clientVersion: "0.0.0" });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));

    const catalog = await engine.models();
    expect(catalog.source).toBe("cli");
    expect(catalog.offersDefault).toBe(false);
    expect(catalog.models.map(model => model.id)).toContain("gpt-6-luna");
    const luna = catalog.models.find(model => model.id === "gpt-6-luna")!;
    expect(luna).toMatchObject({ label: "gpt 6 luna", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium" });
    expect(catalog.models.find(model => model.isDefault === true)?.id).toBe("gpt-6.1-sol");

    await engine.send("Reply with the single word ORCHID and nothing else.");
    await flush();
    const written = () => process.written as Array<Record<string, unknown> & { params?: Record<string, unknown> }>;
    const firstTurn = written().find(message => message.method === "turn/start")!;
    expect(firstTurn.params).not.toHaveProperty("model");
    expect(firstTurn.params).not.toHaveProperty("effort");
    expect(events.find(event => event.type === "session")).toMatchObject({ model: "gpt-6-astra", effort: "xhigh" });

    // A pick made now waits for the next message.
    engine.setChoice({ model: "gpt-6-luna", effort: "low" });
    await engine.send("Which word did you say before? Reply with that word only.");
    await flush(); await flush();
    const turns = written().filter(message => message.method === "turn/start");
    expect(turns[1]!.params).toMatchObject({ model: "gpt-6-luna", effort: "low" });
    expect(written().map(message => message.method)).toContain("thread/read");
    // What Codex reports after the pick, from thread/read.
    expect(events.filter(event => event.type === "session").at(-1)).toMatchObject({ model: "gpt-6-luna", effort: "low" });
    const replies = events.filter(event => event.type === "message").map(event => (event as { text: string }).text);
    expect(replies).toEqual(["ORCHID", "ORCHID"]);

    // History: both turns, oldest first, as Codex keeps them.
    const history = await engine.history();
    expect(history.map(turn => turn.agentTexts)).toEqual([["ORCHID"], ["ORCHID"]]);
    expect(history[0]!.userTexts).toEqual(["Reply with the single word ORCHID and nothing else."]);
  });

  it("never passes a name that could be read as an option", async () => {
    const process = codexReplay(codexLines.filter(line => !("id" in line && (line.id === 2)))); // no model/list answer needed
    const engine = new CodexEngine({ spawn: async () => process, cwd: "/w", externallySandboxed: true, clientVersion: "0" });
    engine.setChoice({ model: "--dangerously-bypass-approvals-and-sandbox", effort: "low" });
    await engine.send("hi");
    await flush();
    // The model is dropped; the effort stays.
    const turn = (process.written as Array<{ method?: string; params?: Record<string, unknown> }>).find(message => message.method === "turn/start")!;
    expect(turn.params).not.toHaveProperty("model");
    expect(turn.params).toMatchObject({ effort: "low" });
    expect(parseChoice({ model: "x".repeat(101), effort: null })).toBeUndefined();
    expect(parseChoice({ model: 3 })).toBeUndefined();
    expect(parseChoice(null)).toBeNull();
    expect(parseChoice({ model: "gpt-6-luna" })).toEqual({ model: "gpt-6-luna", effort: null });
  });
});

describe("Claude Code: --model and --effort on the next process", () => {
  it("ends the process after its turn and resumes the session with the pick; the model shown is the one init reports", async () => {
    const chunks: Record<string, unknown>[][] = [[]];
    for (const line of claudeLines) {
      if (line.type === "__process_end__") chunks.push([]); else chunks.at(-1)!.push(line);
    }
    const spawns: Array<{ resume: string | null; model?: string; effort?: string }> = [];
    const processes: FakeProcess[] = [];
    // These recorded processes never answer initialize: the list falls back to the documented aliases.
    const engine = new ClaudeEngine({
      initializeTimeoutMs: 50,
      spawn: async (options) => {
        spawns.push(options);
        const lines = chunks[processes.length] ?? [];
        const process = new FakeProcess((message, self) => { if (message.type === "user") for (const line of lines) self.emit(line); });
        processes.push(process);
        return process;
      },
    });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));

    await engine.send("Reply with the single word LANTERN and nothing else.");
    await flush();
    expect(spawns[0]).toEqual({ resume: null });
    expect(events.find(event => event.type === "session")).toMatchObject({ model: "claude-opus-5-5" });
    expect(engine.busy).toBe(false);

    // A pick never touches the running process: nothing is killed until the next message.
    engine.setChoice({ model: "sonnet", effort: "low" });
    expect(processes[0]!.signals).toEqual([]);
    const catalog = await engine.models();
    expect(catalog).toMatchObject({ source: "documented", offersDefault: true });
    expect(catalog.models.map(model => model.id)).toEqual([...CLAUDE_MODEL_ALIASES, "claude-opus-5-5"]);
    expect(catalog.models[0]!.efforts).toEqual([...CLAUDE_EFFORTS]);

    await engine.send("Which word did you say before? Reply with that word only.");
    await flush();
    expect(processes[0]!.signals).toEqual(["SIGTERM"]);
    expect(spawns[1]).toEqual({ resume: "4359a591-36f3-4c5b-8017-9d82d6ead33b", model: "sonnet", effort: "low" });
    // The planned restart is not reported as the agent stopping.
    expect(events.filter(event => event.type === "exited")).toEqual([]);
    expect(events.filter(event => event.type === "session").at(-1)).toMatchObject({ model: "claude-sonnet-5-5" });
    expect(events.filter(event => event.type === "message").map(event => (event as { text: string }).text)).toEqual(["LANTERN", "LANTERN"]);
    expect(events.filter(event => event.type === "turn_completed").map(event => (event as { status: string }).status)).toEqual(["completed", "completed"]);

    // The same pick again: the process stays.
    engine.setChoice({ model: "sonnet", effort: "low" });
    const before = processes.length;
    const third = processes[1]!;
    void engine.send("hi");
    await flush();
    expect(processes.length).toBe(before);
    expect(third.signals).toEqual([]);
  });

  it("drops an effort Claude Code does not document", () => {
    const engine = new ClaudeEngine({ spawn: async () => new FakeProcess(), initializeTimeoutMs: 50 });
    engine.setChoice({ model: null, effort: "ultra" });
    // Nothing valid left: the CLI's own settings.
    return engine.models().then(catalog => expect(catalog.models.every(model => !model.efforts.includes("ultra"))).toBe(true));
  });
});

describe("command lines", () => {
  it("adds --model and --effort to Claude Code's chat process only when picked", () => {
    expect(chatArgs("claude-code", { resume: "4359a591-36f3-4c5b-8017-9d82d6ead33b" })).not.toContain("--model");
    expect(chatArgs("claude-code", { resume: "4359a591-36f3-4c5b-8017-9d82d6ead33b", model: "sonnet", effort: "low" }).slice(-6))
      .toEqual(["--resume", "4359a591-36f3-4c5b-8017-9d82d6ead33b", "--model", "sonnet", "--effort", "low"]);
    expect(() => chatArgs("claude-code", { model: "--settings" })).toThrow();
    expect(chatArgs("codex", { model: "gpt-6-luna" })).toEqual(["app-server"]);
  });

  it("opens the same conversation in each CLI's own screen", () => {
    expect(resumeArgs("claude-code", { agentSessionId: "4359a591-36f3-4c5b-8017-9d82d6ead33b" }))
      .toEqual(["--resume", "4359a591-36f3-4c5b-8017-9d82d6ead33b"]);
    expect(resumeArgs("claude-code", { agentSessionId: "4359a591-36f3-4c5b-8017-9d82d6ead33b", model: "opus", effort: "high" }))
      .toEqual(["--resume", "4359a591-36f3-4c5b-8017-9d82d6ead33b", "--model", "opus", "--effort", "high"]);
    expect(resumeArgs("codex", { agentSessionId: "01a1e934-1f1e-76b0-8f23-0b2162b61215", model: "gpt-6-luna", effort: "low" }))
      .toEqual(["-c", "model=\"gpt-6-luna\"", "-c", "model_reasoning_effort=\"low\"", "resume", "01a1e934-1f1e-76b0-8f23-0b2162b61215"]);
    expect(() => resumeArgs("codex", { agentSessionId: "--last" })).toThrow();
    expect(() => resumeArgs("codex", { agentSessionId: "01a1e934-1f1e-76b0-8f23-0b2162b61215", effort: "-x" })).toThrow();
  });
});
