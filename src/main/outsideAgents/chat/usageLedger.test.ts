/**
 * Session context's numbers for an outside agent's chat: what each CLI
 * reported, replayed from its recordings through the engine and the chat
 * host, checked against the CLI's own totals in the same recording.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IpcEvent } from "../../../shared/types.js";
import type { OutsideAgentId } from "../../../shared/outsideAgents.js";
import { OutsideChatHost, type OpenInCli } from "./chatHost.js";
import { AcpEngine, acpPromptTokens } from "./acpEngine.js";
import { ClaudeEngine, resultUsage } from "./claudeEngine.js";
import { CodexEngine } from "./codexEngine.js";
import { PiEngine } from "./piEngine.js";
import { Emitter, type OutsideAgentEngine, type OutsideAgentEvent } from "./engine.js";
import { FakeProcess, readFixture } from "./fakeProcess.js";
import { acpReplay, claudeReplay, codexReplay } from "./replay.js";

type Line = Record<string, any>;
const fixture = (name: string): Line[] => readFixture(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** One chat with the timeline on, each prompt run to its turn's end. */
async function chat(harness: OutsideAgentId, engine: () => OutsideAgentEngine, prompts: readonly string[], storePath: string | null = null) {
  const events: IpcEvent[] = [];
  const host = new OutsideChatHost({ push: event => events.push(event), storePath, timeline: true, flushMs: 5, engine });
  const { sessionId } = host.create({ harness, cwd: "/work/project" });
  for (const [n, content] of prompts.entries()) {
    await host.prompt({ sessionId, content, operationId: `op-${n}`, clientMessageId: `cm-${n}` });
    // Describe-level runs too, so a plain wait rather than expect.poll.
    for (let wait = 0; wait < 400 && events.filter(event => event.kind === "turn-result").length <= n; wait += 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    if (events.filter(event => event.kind === "turn-result").length <= n) throw new Error(`turn ${n + 1} of the recording did not end`);
  }
  return { host, sessionId, events, usage: () => host.state(sessionId)?.usage };
}

describe("Codex: each model call as Codex counted it", async () => {
  const lines = fixture("codex-app-server.jsonl");
  const run = await chat("codex", () => new CodexEngine({ spawn: async () => codexReplay(lines), cwd: "/work/project",
    externallySandboxed: true, clientVersion: "0" }), ["first", "second"]);
  const usage = run.usage()!;
  const reports = lines.filter(line => line.method === "thread/tokenUsage/updated").map(line => line.params);
  // Codex's own running total for the thread, after the last call.
  const own = reports.at(-1)!.tokenUsage.total;
  const lastTurn = reports.filter(report => report.turnId === reports.at(-1)!.turnId).map(report => report.tokenUsage.last);
  await run.host.dispose();

  it("sums to Codex's own thread total, cached input included", () => {
    expect(usage.total).toEqual({ input: own.inputTokens, output: own.outputTokens, cached: own.cachedInputTokens });
    expect(usage.total.input! + usage.total.output!).toBe(own.totalTokens);
    expect(usage.cacheInput).toBe(own.inputTokens);
  });

  it("counts both turns, names the model Codex ran them on, and reports no cost", () => {
    expect(usage).toMatchObject({ turns: 2, counted: 2 });
    expect(usage.models).toEqual([{ model: "gpt-6-astra", turns: 2, input: own.inputTokens, output: own.outputTokens }]);
    expect(usage.total.costUsd).toBeUndefined();
    expect(usage.costSource).toBeUndefined();
  });

  it("keeps the last turn's own calls", () => {
    const sum = (key: string) => lastTurn.reduce((total, call) => total + call[key], 0);
    expect(usage.last).toEqual({ total: { input: sum("inputTokens"), output: sum("outputTokens"), cached: sum("cachedInputTokens") },
      models: [{ model: "gpt-6-astra", turns: 1, input: sum("inputTokens"), output: sum("outputTokens"), cached: sum("cachedInputTokens") }] });
  });
});

describe("Claude Code: its own split by model, which its cost covers", async () => {
  const lines = fixture("claude-stream-json.jsonl");
  const run = await chat("claude-code", () => new ClaudeEngine({ spawn: async () => claudeReplay(lines) }), ["first", "second"]);
  const usage = run.usage()!;
  const results = lines.filter(line => line.type === "result");
  // Claude Code's own running totals for the session, in its last result.
  const own = results.at(-1)!.modelUsage["claude-opus-5-5"];
  const turn = results.at(-1)!.model_usage_since_last_result["claude-opus-5-5"];
  await run.host.dispose();

  it("matches Claude Code's own session totals per model and its total cost", () => {
    const input = own.inputTokens + own.cacheReadInputTokens + own.cacheCreationInputTokens;
    expect(usage.models).toEqual([{ model: "claude-opus-5-5", turns: 2, input, output: own.outputTokens, costUsd: expect.closeTo(own.costUSD, 9) }]);
    expect(usage.total).toEqual({ input, output: own.outputTokens, cached: own.cacheReadInputTokens, costUsd: expect.closeTo(results.at(-1)!.total_cost_usd, 9) });
    expect(usage).toMatchObject({ turns: 2, counted: 2, cacheInput: input, costSource: "Claude Code's own estimate" });
    expect(usage.costPartial).toBeUndefined();
  });

  it("keeps the last turn as Claude Code counted it since the result before", () => {
    expect(usage.last?.total).toEqual({ input: turn.inputTokens + turn.cacheReadInputTokens + turn.cacheCreationInputTokens,
      output: turn.outputTokens, cached: turn.cacheReadInputTokens, costUsd: turn.costUSD });
    expect(usage.last?.models.map(row => row.model)).toEqual(["claude-opus-5-5"]);
  });

  it("counts a sub-agent's calls with the turn, as the cost does (the turn line counts the main conversation)", async () => {
    const lines = fixture("subagent-claude-code.jsonl");
    const run = await chat("claude-code", () => new ClaudeEngine({ spawn: async () => claudeReplay(lines) }), ["spawn"]);
    const result = lines.find(line => line.type === "result")!;
    const split = result.model_usage_since_last_result["claude-haiku-5-5"];
    const usage = run.usage()!;
    expect(usage.total).toEqual({ input: split.inputTokens + split.cacheReadInputTokens + split.cacheCreationInputTokens,
      output: split.outputTokens, cached: split.cacheReadInputTokens, costUsd: result.total_cost_usd });
    const main = result.usage;
    expect(run.host.turns(run.sessionId).at(-1)?.usage).toMatchObject({
      input: main.input_tokens + main.cache_read_input_tokens + main.cache_creation_input_tokens, output: main.output_tokens });
    await run.host.dispose();
  });

  it("counts a background agent and Claude Code's own follow-up turn, adding up to its session total", async () => {
    const lines = fixture("subagent-claude-code-bg.jsonl");
    // Everything Claude Code wrote for the one message, a millisecond apart: the turn, the child's work, the follow-up.
    const process = new FakeProcess((message, fake) => {
      if (message.type !== "user") return;
      void (async () => { for (const line of lines) { fake.emit(line); await new Promise(resolve => setTimeout(resolve, 1)); } })();
    });
    const events: IpcEvent[] = [];
    const host = new OutsideChatHost({ push: event => events.push(event), storePath: null, timeline: true, flushMs: 5,
      engine: () => new ClaudeEngine({ spawn: async () => process, agentTurns: true }) });
    const { sessionId } = host.create({ harness: "claude-code", cwd: "/work/project" });
    await host.prompt({ sessionId, content: "spawn in the background", operationId: "op-1", clientMessageId: "cm-1" });
    await expect.poll(() => events.filter(event => event.kind === "turn-result").length, { interval: 10, timeout: 3000 }).toBe(2);
    const result = lines.filter(line => line.type === "result").at(-1)!;
    const own = result.modelUsage["claude-haiku-5-5"];
    expect(host.state(sessionId)?.usage).toMatchObject({ turns: 2, counted: 2, total: {
      input: own.inputTokens + own.cacheReadInputTokens + own.cacheCreationInputTokens, output: own.outputTokens,
      cached: own.cacheReadInputTokens, costUsd: expect.closeTo(result.total_cost_usd, 9) } });
    await host.dispose();
  });

  it("splits a turn the way Claude Code did, one row per model", () => {
    const usage = resultUsage({ usage: { input_tokens: 5, output_tokens: 9 }, model_usage_since_last_result: {
      "claude-opus-5-5": { inputTokens: 3, outputTokens: 7, cacheReadInputTokens: 100, cacheCreationInputTokens: 10, costUSD: 0.02 },
      "claude-haiku-5-5": { inputTokens: 2, outputTokens: 2, costUSD: 0.001 },
      "": { inputTokens: 1 }, broken: "x",
    } });
    expect(usage?.models).toEqual([
      { model: "claude-opus-5-5", inputTokens: 113, outputTokens: 7, cachedInputTokens: 100, costUsd: 0.02 },
      { model: "claude-haiku-5-5", inputTokens: 2, outputTokens: 2, costUsd: 0.001 },
    ]);
    // A CLI without the per-result split says nothing about models.
    expect(resultUsage({ usage: { input_tokens: 3, output_tokens: 4 } })?.models).toBeUndefined();
  });
});

describe("an ACP agent (OpenCode): the turn as OpenCode counted it", async () => {
  const lines = fixture("acp-opencode-turn.jsonl");
  const run = await chat("opencode", () => new AcpEngine({ timeline: true, harness: "opencode", label: "OpenCode", cwd: "/work/project", clientVersion: "0",
    spawn: async () => ({ process: acpReplay(lines), mcpServers: [] }) }), ["steps"]);
  const usage = run.usage()!;
  const reported = lines.filter(entry => entry.dir === "in").map(entry => JSON.parse(String(entry.line)))
    .find(line => line.result?.usage !== undefined).result.usage;
  await run.host.dispose();

  it("counts the prompt with the cache OpenCode keeps apart, so it adds up to OpenCode's own total", () => {
    expect(usage.total).toMatchObject({ input: reported.inputTokens + reported.cachedReadTokens, output: reported.outputTokens, cached: reported.cachedReadTokens });
    expect(usage.total.input! + usage.total.output!).toBe(reported.totalTokens);
    expect(usage.cacheInput).toBe(usage.total.input);
  });

  it("names the session's model, with the cost OpenCode reported for the session (its free model: $0)", () => {
    const update = lines.filter(entry => entry.dir === "in").map(entry => JSON.parse(String(entry.line)))
      .find(line => line.params?.update?.sessionUpdate === "usage_update").params.update;
    expect(update.cost).toEqual({ amount: 0, currency: "USD" });
    expect(usage.models).toEqual([{ model: "opencode/big-pickle", turns: 1, input: usage.total.input, output: usage.total.output, costUsd: 0 }]);
    expect(usage).toMatchObject({ total: { costUsd: 0 }, costSource: "OpenCode's own estimate" });
  });

  it("gives each turn what the session's own cost grew by, and nothing for a turn it cannot tell", async () => {
    // An ACP agent whose usage_update carries the session's cost so far, as the ACP schema says.
    let prompts = 0;
    const costs = [0.012, 0.0305];
    const agent = () => new FakeProcess((sent, proc) => {
      const reply = (result: unknown) => proc.emit({ jsonrpc: "2.0", id: sent.id, result });
      if (sent.method === "initialize") reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
      else if (sent.method === "session/new" || sent.method === "session/load") reply(sent.method === "session/new" ? { sessionId: "acp-s1" } : {});
      else if (sent.method === "session/prompt") {
        const amount = costs[prompts++]!;
        proc.emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "acp-s1", update: { sessionUpdate: "usage_update", used: 900, size: 100000, cost: { amount, currency: "USD" } } } });
        reply({ stopReason: "end_turn", usage: { inputTokens: 800, outputTokens: 20, totalTokens: 820 } });
      }
    });
    const first = agent();
    const run = await chat("opencode", () => new AcpEngine({ timeline: true, harness: "opencode", label: "OpenCode", cwd: "/work/project", clientVersion: "0",
      spawn: async () => ({ process: first, mcpServers: [] }) }), ["one", "two"]);
    expect(run.host.turns(run.sessionId).map(turn => turn.usage.costUsd)).toEqual([0.012, expect.closeTo(0.0185, 12)]);
    expect(run.usage()).toMatchObject({ total: { input: 1600, output: 40, costUsd: expect.closeTo(0.0305, 12) }, costSource: "OpenCode's own estimate" });
    expect(run.usage()?.costPartial).toBeUndefined();
    first.exit(0);
    await run.host.dispose();

    // The same session continued later: what it had cost before is unknown, so its first turn says nothing.
    prompts = 1;
    const second = agent();
    const later = await chat("opencode", () => new AcpEngine({ timeline: true, harness: "opencode", label: "OpenCode", cwd: "/work/project", clientVersion: "0",
      sessionId: "acp-s1", spawn: async () => ({ process: second, mcpServers: [] }) }), ["three"]);
    expect(later.host.turns(later.sessionId).at(-1)?.usage.costUsd).toBeUndefined();
    second.exit(0);
    await later.host.dispose();
  });

  it("leaves OpenCode's input as it came, and reads no cost, with the switch off", async () => {
    const process = acpReplay(lines);
    const engine = new AcpEngine({ harness: "opencode", label: "OpenCode", cwd: "/work/project", clientVersion: "0",
      spawn: async () => ({ process, mcpServers: [] }) });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("steps");
    await expect.poll(() => events.some(event => event.type === "turn_completed"), { interval: 5, timeout: 2000 }).toBe(true);
    const usage = events.find(event => event.type === "usage" && event.usage.outputTokens !== undefined);
    expect(usage).toMatchObject({ usage: { inputTokens: reported.inputTokens, outputTokens: reported.outputTokens, cachedInputTokens: reported.cachedReadTokens } });
    expect(usage?.type === "usage" && usage.usage.costUsd).toBeUndefined();
    process.exit(0);
    await engine.stop();
  });

  it("takes an agent's input as it came when its total does not show the cache apart", () => {
    expect(acpPromptTokens(541, 14, 8192, undefined, undefined, 8747)).toBe(8733);
    expect(acpPromptTokens(9000, 14, 8192, undefined, undefined, 9014)).toBe(9000);
    expect(acpPromptTokens(100, 5, 300, undefined, undefined, undefined)).toBe(400);
    expect(acpPromptTokens(900, 5, 300, 20, 7, 1232)).toBe(1220);
    expect(acpPromptTokens(900, 5, undefined, undefined, undefined, 905)).toBe(900);
  });
});

describe("Pi: its own split by the model each message names, with its cost", async () => {
  const message = (model: string, usage: Line) => ({ type: "message_end", message: { role: "assistant", model, provider: "zai", stopReason: "stop", usage } });
  const turns = [
    [message("glm-5", { input: 100, output: 10, cacheRead: 50, cacheWrite: 0, cost: { total: 0.002 } }),
      message("glm-5", { input: 20, output: 5, cacheRead: 0, cacheWrite: 0, cost: { total: 0.001 } })],
    [message("glm-5.1", { input: 30, output: 3, cacheRead: 0, cacheWrite: 4, cost: { total: 0.0005 } })],
  ];
  let turn = 0;
  const process = new FakeProcess((sent, proc) => {
    if (sent.type === "get_state") proc.emit({ id: sent.id, type: "response", command: "get_state", success: true, data: { sessionId: "pi-s1", model: { id: "glm-5", provider: "zai" } } });
    else if (sent.type === "prompt") {
      proc.emit({ id: sent.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
      for (const line of turns[turn++]!) proc.emit(line);
      proc.emit({ type: "agent_settled", aborted: false });
    } else proc.emit({ id: sent.id, type: "response", command: sent.type, success: true, data: {} });
  });
  const run = await chat("pi", () => new PiEngine({ spawn: async () => process }), ["one", "two"]);
  const usage = run.usage()!;
  await run.host.dispose();

  it("keeps each model's tokens and Pi's own cost, the cache counted where Pi said 0", () => {
    expect(usage.models).toEqual([
      { model: "glm-5", turns: 1, input: 170, output: 15, costUsd: expect.closeTo(0.003, 12) },
      { model: "glm-5.1", turns: 1, input: 34, output: 3, costUsd: 0.0005 },
    ]);
    expect(usage.total).toEqual({ input: 204, output: 18, cached: 50, costUsd: expect.closeTo(0.0035, 12) });
    expect(usage).toMatchObject({ turns: 2, counted: 2, cacheInput: 204, costSource: "Pi's own estimate" });
    expect(usage.last?.total).toEqual({ input: 34, output: 3, cached: 0, costUsd: 0.0005 });
  });
});

/** A scripted agent for what no recording holds: failures, the CLI's own screen, a turn under way. */
class ScriptedEngine implements OutsideAgentEngine {
  readonly events = new Emitter<OutsideAgentEvent>();
  agentSessionId: string | null = null;
  busy = false;
  constructor(readonly harness: OutsideAgentId) {}
  onEvent(listener: (event: OutsideAgentEvent) => void) { return this.events.on(listener); }
  async send() { this.busy = true; }
  answer() { return false; }
  async interrupt() {}
  async stop() {}
  setChoice() {}
  async models() { return { harness: this.harness, models: [], source: "documented" as const, offersDefault: true }; }
  emit(event: OutsideAgentEvent) { this.events.emit(event); }
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe("the chat host's record", () => {
  function scripted(options: { storePath?: string | null; timeline?: boolean; openInCli?: OpenInCli } = {}) {
    const engines: ScriptedEngine[] = [];
    const host = new OutsideChatHost({ push: () => {}, storePath: options.storePath ?? null, timeline: options.timeline ?? true,
      ...(options.openInCli !== undefined ? { openInCli: options.openInCli } : {}),
      engine: chat => { const engine = new ScriptedEngine(chat.harness); engines.push(engine); return engine; } });
    return { host, engines };
  }
  const send = (sessionId: string, n: number) => ({ sessionId, content: `message ${n}`, operationId: `op-${n}`, clientMessageId: `cm-${n}` });

  it("counts every turn that ended, and a turn the CLI reported nothing for as no tokens, never zero", async () => {
    const { host, engines } = scripted();
    const { sessionId } = host.create({ harness: "codex", cwd: "/work" });
    expect(host.state(sessionId)?.usage).toEqual({ turns: 0, counted: 0, total: {}, models: [] });
    await host.prompt(send(sessionId, 1));
    engines[0]!.emit({ type: "session", agentSessionId: "thread-1", model: "gpt-6-luna" });
    engines[0]!.emit({ type: "usage", usage: { inputTokens: 1000, outputTokens: 20, cachedInputTokens: 600 } });
    // Mid-turn: what Codex reported so far.
    expect(host.state(sessionId)?.usage?.live).toEqual({ input: 1000, output: 20, cached: 600 });
    engines[0]!.emit({ type: "usage", usage: { inputTokens: 1100, outputTokens: 30, cachedInputTokens: 1000 } });
    engines[0]!.emit({ type: "turn_completed", turnId: "t1", status: "completed" });
    await host.prompt(send(sessionId, 2));
    engines[0]!.emit({ type: "turn_completed", turnId: "t2", status: "failed", error: "Codex could not reach its server." });
    const usage = host.state(sessionId)?.usage;
    expect(usage).toMatchObject({ turns: 2, counted: 1, total: { input: 2100, output: 50, cached: 1600 }, cacheInput: 2100,
      last: { total: {}, models: [] } });
    expect(usage?.live).toBeUndefined();
    await host.dispose();
  });

  it("gives each call to the model the chat ran on when it was made", async () => {
    const { host, engines } = scripted();
    const { sessionId } = host.create({ harness: "codex", cwd: "/work" });
    await host.prompt(send(sessionId, 1));
    engines[0]!.emit({ type: "session", agentSessionId: "thread-1", model: "gpt-6-luna" });
    engines[0]!.emit({ type: "usage", usage: { inputTokens: 500, outputTokens: 5 } });
    // Codex moved the turn to another model (model/rerouted).
    engines[0]!.emit({ type: "session", agentSessionId: "thread-1", model: "gpt-6-astra" });
    engines[0]!.emit({ type: "usage", usage: { inputTokens: 700, outputTokens: 9 } });
    engines[0]!.emit({ type: "turn_completed", turnId: "t1", status: "completed" });
    const usage = host.state(sessionId)?.usage;
    expect(usage?.models).toEqual([{ model: "gpt-6-astra", turns: 1, input: 700, output: 9 }, { model: "gpt-6-luna", turns: 1, input: 500, output: 5 }]);
    // No cache count from this CLI: the totals carry none.
    expect(usage?.total).toEqual({ input: 1200, output: 14 });
    expect(usage?.cacheInput).toBeUndefined();
    await host.dispose();
  });

  it("marks a cost as a lower bound once a counted turn came without one", async () => {
    const { host, engines } = scripted();
    const { sessionId } = host.create({ harness: "claude-code", cwd: "/work" });
    await host.prompt(send(sessionId, 1));
    engines[0]!.emit({ type: "usage", usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.01, costSource: "Claude Code's own estimate", model: "claude-haiku-5-5" } });
    engines[0]!.emit({ type: "turn_completed", turnId: "t1", status: "completed" });
    await host.prompt(send(sessionId, 2));
    engines[0]!.emit({ type: "usage", usage: { inputTokens: 7, outputTokens: 1, model: "claude-haiku-5-5" } });
    engines[0]!.emit({ type: "turn_completed", turnId: "t2", status: "completed" });
    // A turn that spent nothing needs no cost (Claude Code's stopped turn splits into no models).
    await host.prompt(send(sessionId, 3));
    engines[0]!.emit({ type: "usage", usage: { inputTokens: 0, outputTokens: 0, models: [] } });
    engines[0]!.emit({ type: "turn_completed", turnId: "t3", status: "interrupted" });
    const usage = host.state(sessionId)?.usage;
    expect(usage).toMatchObject({ turns: 3, counted: 2, total: { input: 17, output: 3, costUsd: 0.01 }, costPartial: true,
      costSource: "Claude Code's own estimate" });
    expect(usage?.models).toEqual([{ model: "claude-haiku-5-5", turns: 2, input: 17, output: 3 }]);
    await host.dispose();
  });

  it("takes an older chat's totals from what it kept, and counts its cache from the next turn on", async () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-ledger-"));
    dirs.push(dir);
    const storePath = join(dir, "outside-chats.json");
    const sessionId = "oa-chat-00000000-0000-4000-8000-000000000001";
    writeFileSync(storePath, JSON.stringify({ version: 1, chats: [{
      sessionId, harness: "codex", cwd: "/work", createdAt: "2026-11-17T10:00:00.000Z", lastActiveAt: "2026-11-17T10:05:00.000Z",
      agentSessionId: "thread-old", model: "gpt-6-luna", entries: [], sequence: 9,
      turnResults: [{ turnId: "oa-turn-1", committedSequence: 4, outcome: "completed", durationMs: 1000, inputTokens: 458200, outputTokens: 3000, totalTokens: 461200, model: "gpt-6-luna" }],
      usage: { inputTokens: 458200, outputTokens: 3000, costUsd: 0, costTurns: 0, turns: 1, reported: true },
    }] }));
    const { host, engines } = scripted({ storePath });
    expect(host.state(sessionId)?.usage).toEqual({ turns: 1, counted: 1, total: { input: 458200, output: 3000 },
      models: [{ model: "gpt-6-luna", turns: 1, input: 458200, output: 3000 }],
      last: { total: { input: 458200, output: 3000 }, models: [{ model: "gpt-6-luna", turns: 1, input: 458200, output: 3000 }] } });
    await host.prompt(send(sessionId, 2));
    engines[0]!.emit({ type: "usage", usage: { inputTokens: 460000, outputTokens: 500, cachedInputTokens: 450000 } });
    engines[0]!.emit({ type: "turn_completed", turnId: "t2", status: "completed" });
    expect(host.state(sessionId)?.usage).toMatchObject({ turns: 2, counted: 2, total: { input: 918200, output: 3500, cached: 450000 },
      cacheInput: 460000, cachePartial: true });
    await host.dispose();
    // Kept with the chat: the next start reads the same sums.
    const again = scripted({ storePath }).host;
    expect(again.state(sessionId)?.usage).toMatchObject({ turns: 2, counted: 2, total: { input: 918200, output: 3500, cached: 450000 } });
    await again.dispose();
  });

  it("says the totals are a lower bound after the conversation went on in the CLI's own screen", async () => {
    const opened: Array<Parameters<OpenInCli>[0]> = [];
    const { host, engines } = scripted({ openInCli: async request => { opened.push(request); return { close: () => request.onEnd() }; } });
    const { sessionId } = host.create({ harness: "claude-code", cwd: "/work" });
    await host.prompt(send(sessionId, 1));
    engines[0]!.emit({ type: "session", agentSessionId: "4359a591-36f3-4c5b-8017-9d82d6ead33b", model: "claude-haiku-5-5" });
    engines[0]!.emit({ type: "usage", usage: { inputTokens: 10, outputTokens: 2 } });
    engines[0]!.emit({ type: "turn_completed", turnId: "t1", status: "completed" });
    expect(host.state(sessionId)?.usage?.uncounted).toBeUndefined();
    expect(await host.openInCli(sessionId, 1)).toEqual({ ok: true });
    opened[0]!.onEnd();
    await flush();
    expect(host.state(sessionId)?.usage).toMatchObject({ turns: 1, uncounted: true });
    await host.dispose();
  });

  it("sends nothing new with the switch off", async () => {
    const { host, engines } = scripted({ timeline: false });
    const { sessionId } = host.create({ harness: "codex", cwd: "/work" });
    await host.prompt(send(sessionId, 1));
    engines[0]!.emit({ type: "usage", usage: { inputTokens: 10, outputTokens: 2 } });
    engines[0]!.emit({ type: "turn_completed", turnId: "t1", status: "completed" });
    expect(host.state(sessionId)).not.toHaveProperty("usage");
    expect(host.usage(sessionId)).toEqual({ inputTokens: 10, outputTokens: 2, totalTokens: 12, costUsd: 0, costKnown: false });
    await host.dispose();
  });
});
