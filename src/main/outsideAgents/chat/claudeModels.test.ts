/**
 * Claude Code's own list of models, from the stream protocol's `initialize`
 * answer. The fixture is a real answer recorded on this PC on 2026-11-17
 * (Claude Code 2.1.321; `account` and the home folder removed, `pid` zeroed).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CLAUDE_MODEL_ALIASES, ClaudeEngine, claudeCatalog, initializeModels } from "./claudeEngine.js";
import { FakeProcess, readFixture } from "./fakeProcess.js";
import { OutsideChatHost } from "./chatHost.js";
import type { OutsideAgentEngine } from "./engine.js";
import { findOutsideModel } from "../../../shared/outsideAgents.js";

const [request, answer] = readFixture(readFileSync(join(import.meta.dirname, "fixtures", "claude-initialize.jsonl"), "utf8"));
const recorded = (answer!.response as { response: Record<string, unknown> }).response;
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const isInitialize = (message: Record<string, unknown>) =>
  message.type === "control_request" && (message.request as { subtype?: string } | undefined)?.subtype === "initialize";

/** Answers initialize as Claude Code did here, with an account added to prove it is never kept. */
function answering(options: { reply?: "success" | "error" | "never"; turn?: Record<string, unknown>[] } = {}) {
  return new FakeProcess((message, self) => {
    if (isInitialize(message)) {
      if (options.reply === "never") return;
      self.emit(options.reply === "error"
        ? { type: "control_response", response: { subtype: "error", request_id: message.request_id, error: "not now" } }
        : { type: "control_response", response: { subtype: "success", request_id: message.request_id,
          response: { ...recorded, account: { email: "someone@example.test", organization: "Example Org" } } } });
    } else if (message.type === "user") {
      for (const line of options.turn ?? []) self.emit(line);
    }
  });
}

const turnLines = (sessionId: string, model: string) => [
  { type: "system", subtype: "init", session_id: sessionId, model },
  { type: "assistant", message: { id: "msg_1", role: "assistant", content: [{ type: "text", text: "OK" }] }, parent_tool_use_id: null },
  { type: "result", subtype: "success", is_error: false, result: "OK", session_id: sessionId, usage: { input_tokens: 1, output_tokens: 1 } },
];

describe("the recorded initialize answer", () => {
  it("is the request Desktop sends", () => {
    expect(request).toEqual({ type: "control_request", request_id: "probe-1", request: { subtype: "initialize" } });
    expect(JSON.stringify(answer)).not.toMatch(/"account"|\/home\//);
  });

  it("maps to the picker: app-style names, the CLI's notes, each model's own efforts, and what default means now", () => {
    const models = initializeModels(recorded)!;
    expect(models).toHaveLength(14);
    const catalog = claudeCatalog(models)!;
    expect(catalog).toMatchObject({ harness: "claude-code", source: "cli", offersDefault: true,
      defaultModel: { resolvedModel: "claude-opus-5-5", label: "opus 5.5" } });
    expect(catalog.models.map(model => model.id)).not.toContain("default");
    expect(catalog.models.map(model => model.label)).toEqual([
      "opus 5.5", "fable 5.2", "sonnet 5.5", "haiku 5.5", "fable 5.1", "haiku 4.5", "sonnet 5", "opus 5", "fable 5",
      "opus 4.8", "opus 4.7", "opus 4.6", "sonnet 4.6"]);
    for (const model of catalog.models) expect(model.label).toMatch(/^[a-z0-9. ]+$/);
    expect(catalog.models[0]).toMatchObject({ id: "opus", resolvedModel: "claude-opus-5-5", note: "For complex work and everyday tasks",
      efforts: ["low", "medium", "high", "xhigh", "max"] });
    expect(catalog.models.find(model => model.label === "fable 5.1")).toMatchObject({ id: "claude-fable-5-1" });
    // Haiku 4.5 takes no effort; Opus 4.6 has no xhigh.
    expect(catalog.models.find(model => model.label === "haiku 4.5")!.efforts).toEqual([]);
    expect(catalog.models.find(model => model.label === "opus 4.6")!.efforts).toEqual(["low", "medium", "high", "max"]);
    // The model a turn reports finds its alias's row.
    expect(findOutsideModel(catalog, "claude-opus-5-5")?.id).toBe("opus");
    expect(findOutsideModel(catalog, "claude-fable-5-2")?.id).toBe("fable");
  });

  it("keeps only models and efforts: never the account, the commands or the settings", () => {
    const models = initializeModels({ ...recorded, account: { email: "someone@example.test" } })!;
    const kept = JSON.stringify([models, claudeCatalog(models)]);
    expect(kept).not.toMatch(/someone@|deep-research|commands|permission|output-styles|claude_code_version/);
  });

  it("refuses odd entries, and says nothing without a list", () => {
    expect(initializeModels({})).toBeNull();
    expect(initializeModels({ models: [] })).toBeNull();
    const models = initializeModels({ models: [
      { value: "--settings", displayName: "Bad" },
      { value: "opus", displayName: "Opus 5.5", description: "Fast — and good", supportsEffort: true, supportedEffortLevels: ["low", "-x"] },
      { value: "opus", displayName: "Again" },
    ] })!;
    expect(models.map(model => model.value)).toEqual(["opus"]);
    expect(claudeCatalog(models)!.models[0]).toMatchObject({ note: "Fast, and good", efforts: ["low"] });
    expect(claudeCatalog(models)!.defaultModel).toBeUndefined();
  });
});

describe("Claude Code engine: initialize on every process", () => {
  it("before a first message, starts the process for the list (no message sent) and keeps it for that message", async () => {
    const spawns: Array<{ resume: string | null }> = [];
    const processes: FakeProcess[] = [];
    const engine = new ClaudeEngine({ spawn: async (options) => {
      spawns.push(options);
      const process = answering({ turn: turnLines("11111111-2222-3333-4444-555555555555", "claude-opus-5-5") });
      processes.push(process);
      return process;
    } });
    const catalog = await engine.models();
    expect(catalog.source).toBe("cli");
    expect(catalog.defaultModel?.label).toBe("opus 5.5");
    expect(spawns).toEqual([{ resume: null }]);
    expect(processes[0]!.written).toHaveLength(1);
    expect(isInitialize(processes[0]!.written[0] as Record<string, unknown>)).toBe(true);
    // Asking again does not start another process.
    await engine.models();
    expect(spawns).toHaveLength(1);

    await engine.send("Reply with exactly OK.");
    await flush();
    expect(spawns).toHaveLength(1);
    expect((processes[0]!.written[1] as { type: string }).type).toBe("user");
    expect(engine.busy).toBe(false);
  });

  it("a resumed process after a pick gets initialize first too, and the turn still runs", async () => {
    const spawns: Array<{ resume: string | null; model?: string; effort?: string }> = [];
    const processes: FakeProcess[] = [];
    const engine = new ClaudeEngine({ spawn: async (options) => {
      spawns.push(options);
      const process = answering({ turn: turnLines("11111111-2222-3333-4444-555555555555", processes.length === 0 ? "claude-opus-5-5" : "claude-haiku-5-5") });
      processes.push(process);
      return process;
    } });
    await engine.send("one");
    await flush();
    engine.setChoice({ model: "haiku", effort: "low" });
    await engine.send("two");
    await flush();
    expect(spawns[1]).toEqual({ resume: "11111111-2222-3333-4444-555555555555", model: "haiku", effort: "low" });
    const second = processes[1]!.written as Record<string, unknown>[];
    expect(isInitialize(second[0]!)).toBe(true);
    expect(second[0]!.request_id).not.toBe((processes[0]!.written[0] as Record<string, unknown>).request_id);
    expect(second[1]!.type).toBe("user");
    expect(engine.busy).toBe(false);
  });

  it("a late answer never blocks a turn: the message goes in at once, and the list falls back until it comes", async () => {
    let process: FakeProcess | null = null;
    let initId: unknown = null;
    const engine = new ClaudeEngine({ initializeTimeoutMs: 30, spawn: async () => {
      process = new FakeProcess((message, self) => {
        if (isInitialize(message)) initId = message.request_id;
        else if (message.type === "user") for (const line of turnLines("11111111-2222-3333-4444-555555555555", "claude-opus-5-5")) self.emit(line);
      });
      return process;
    } });
    const started = Date.now();
    await engine.send("hi");
    expect(Date.now() - started).toBeLessThan(25);
    await flush();
    expect(engine.busy).toBe(false);
    const fallback = await engine.models();
    expect(fallback.source).toBe("documented");
    expect(fallback.models.map(model => model.id)).toEqual([...CLAUDE_MODEL_ALIASES, "claude-opus-5-5"]);
    // The answer arrives after all: the next look has the CLI's list.
    process!.emit({ type: "control_response", response: { subtype: "success", request_id: initId, response: recorded } });
    expect((await engine.models()).source).toBe("cli");
  });

  it("a failed answer, or a process that ends first, falls back at once", async () => {
    const failing = new ClaudeEngine({ spawn: async () => answering({ reply: "error" }) });
    expect((await failing.models()).source).toBe("documented");

    const ending = new ClaudeEngine({ spawn: async () => {
      const process = answering({ reply: "never" });
      setTimeout(() => process.exit(1), 5);
      return process;
    } });
    const started = Date.now();
    expect((await ending.models()).source).toBe("documented");
    expect(Date.now() - started).toBeLessThan(1000);

    const broken = new ClaudeEngine({ spawn: async () => { throw new Error("claude is not installed"); } });
    expect((await broken.models()).source).toBe("documented");
  });
});

describe("the chat host with Claude Code's list", () => {
  function host() {
    return new OutsideChatHost({ push: () => undefined, storePath: null,
      engine: () => new ClaudeEngine({ spawn: async () => answering() }) as OutsideAgentEngine });
  }

  it("refuses an effort for a model that takes none, and a model not in Claude Code's list", async () => {
    const chatHost = host();
    const { sessionId } = chatHost.create({ harness: "claude-code", cwd: "/work/project" });
    const catalog = await chatHost.models(sessionId);
    expect(catalog.source).toBe("cli");
    expect(chatHost.pick(sessionId, { model: "claude-haiku-4-5-20251001", effort: "low" })).toMatchObject({ ok: false });
    expect(chatHost.pick(sessionId, { model: "claude-haiku-4-5-20251001", effort: null })).toEqual({ ok: true });
    expect(chatHost.pick(sessionId, { model: "claude-opus-4-6", effort: "xhigh" })).toMatchObject({ ok: false });
    expect(chatHost.pick(sessionId, { model: "haiku", effort: "low" })).toEqual({ ok: true });
    expect(chatHost.pick(sessionId, { model: "claude-nonsense-9", effort: null }))
      .toEqual({ ok: false, message: "That model is not in Claude Code's list." });
    expect(chatHost.pick(sessionId, { model: null, effort: "max" })).toEqual({ ok: true });
  });
});
