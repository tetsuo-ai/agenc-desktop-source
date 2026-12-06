/**
 * Speed and usage limit resets, from what the CLIs themselves say.
 *
 * Codex: answers recorded from the installed codex-cli 0.167.1 app-server on
 * 2026-11-18 with read-only requests (fixtures/codex-speed-usage.jsonl:
 * initialize, model/list, account/rateLimits/read, and two ephemeral
 * thread/start, the second with `serviceTier: "priority"`; no turn was run;
 * account id, plan and balance removed). A reset the account can use is
 * shaped by the schema that CLI writes (`codex app-server generate-ts`): this
 * account had none to record.
 *
 * Claude Code: the recorded `initialize` answer (fixtures/claude-initialize.jsonl,
 * 2.1.321), which marks the models that take fast mode and reports
 * `sdk_opt_in_required`, the only block a pick lifts. 2.1.326 answers the same,
 * and `fast_mode_state: "on"` when started with `--settings '{"fastMode":true}'`.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CODEX_STANDARD_TIER, CodexEngine, codexSpeeds } from "./codexEngine.js";
import { CLAUDE_SPEEDS, ClaudeEngine, claudeCatalog, fastModeOpen, initializeModels } from "./claudeEngine.js";
import { Emitter, type OutsideAgentEngine, type OutsideAgentEvent, type OutsideModelCatalog, type OutsideModelChoice } from "./engine.js";
import { OutsideChatHost } from "./chatHost.js";
import type { OutsideLimitResetOutcome } from "../../../shared/outsideAgents.js";
import { FakeProcess, readFixture } from "./fakeProcess.js";
import { codexResetCredits } from "./planLimits.js";
import { chatArgs, resumeArgs } from "../harnesses.js";
import { parseChoice } from "../outsideAgentsIpc.js";

const fixture = (name: string) => readFixture(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const recorded = fixture("codex-speed-usage.jsonl");
const answer = (id: number) => recorded.find(line => line.id === id)!.result as Record<string, unknown>;
const flush = async () => { for (let i = 0; i < 4; i += 1) await new Promise(resolve => setTimeout(resolve, 0)); };

type Written = Record<string, unknown> & { id?: number; method?: string; params?: Record<string, unknown> };

/** Codex as recorded, answering by method. Turns start and end at once; resets follow `account`. */
function codex(options: { threadAnswer?: number; account?: () => Record<string, unknown>; consume?: (params: Record<string, unknown>) => unknown;
  /** Hold the next limits read's answer (as it stood when asked) until `release` is called. */
  hold?: { next: boolean; release?: () => void } } = {}) {
  let turns = 0;
  return new FakeProcess((message, process) => {
    const { id, method } = message as Written;
    if (id === undefined || typeof method !== "string") return;
    const reply = (result: unknown) => process.emit({ id, result });
    if (method === "initialize") reply(answer(1));
    else if (method === "model/list") reply(answer(2));
    else if (method === "account/rateLimits/read") {
      const now = options.account?.() ?? answer(3);
      if (options.hold?.next) { options.hold.next = false; options.hold.release = () => reply(now); } else reply(now);
    }
    else if (method === "thread/start") reply(answer(options.threadAnswer ?? 4));
    else if (method === "account/rateLimitResetCredit/consume") {
      const result = options.consume?.((message as Written).params ?? {});
      if (result !== undefined) process.emit(result instanceof Error ? { id, error: { code: -32000, message: result.message } } : { id, result });
    } else if (method === "turn/start") {
      turns += 1;
      const turn = { id: `turn-${turns}`, status: "inProgress" };
      reply({ turn });
      process.emit({ method: "turn/started", params: { threadId: (answer(4).thread as { id: string }).id, turn } });
      process.emit({ method: "turn/completed", params: { threadId: (answer(4).thread as { id: string }).id, turn: { ...turn, status: "completed", items: [] } } });
    } else reply({});
  });
}

describe("Codex speeds: model/list's serviceTiers, a pick on turn/start, the thread's tier read back", () => {
  it("offers a speed only on a model that lists a tier, standard first, in Codex's own names", async () => {
    const process = codex();
    const engine = new CodexEngine({ spawn: async () => process, cwd: "/work/project", externallySandboxed: true, clientVersion: "0.0.0" });
    const catalog = await engine.models();
    const astra = catalog.models.find(model => model.id === "gpt-6.2-astra")!;
    expect(astra.speeds).toEqual([{ id: CODEX_STANDARD_TIER, label: "standard" }, { id: "priority", label: "fast" }]);
    // gpt 6.2 sol also lists Ultrafast (0.167.1).
    expect(catalog.models.find(model => model.id === "gpt-6.2-sol")!.speeds?.map(speed => speed.label)).toEqual(["standard", "fast", "ultrafast"]);
    // The recorded list names no default tier: none is assumed.
    expect(catalog.models.every(model => model.defaultSpeed === undefined)).toBe(true);
    // A model that lists no tier has no speed choice.
    expect(codexSpeeds([])).toEqual([]);
    expect(codexSpeeds(undefined)).toEqual([]);
    expect(codexSpeeds([{ id: "--settings", name: "Bad" }, { id: "default", name: "Standard" }])).toEqual([]);
    await engine.stop();
  });

  it("sends a picked speed as serviceTier on the next turn/start only, and reports the tier Codex says the thread runs at", async () => {
    const process = codex();
    const engine = new CodexEngine({ spawn: async () => process, cwd: "/work/project", externallySandboxed: true, clientVersion: "0.0.0" });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("first");
    await flush();
    const turns = () => (process.written as Written[]).filter(message => message.method === "turn/start");
    // No pick: nothing is sent, Codex's own setting holds. The thread's tier as Codex reported it.
    expect(turns()[0]!.params).not.toHaveProperty("serviceTier");
    expect(events.find(event => event.type === "session")).toMatchObject({ model: "gpt-6-astra", speed: "default" });

    engine.setChoice({ model: null, effort: null, speed: "priority" });
    await engine.send("second");
    await flush();
    expect(turns()[1]!.params).toMatchObject({ serviceTier: "priority" });
    expect(turns()[1]!.params).not.toHaveProperty("model");
    // Standard, picked: Codex's word for it.
    engine.setChoice({ model: "gpt-6.2-astra", effort: "low", speed: "default" });
    await engine.send("third");
    await flush();
    expect(turns()[2]!.params).toMatchObject({ model: "gpt-6.2-astra", effort: "low", serviceTier: "default" });
    // Never a name that reads as an option.
    engine.setChoice({ model: null, effort: null, speed: "--fast" });
    await engine.send("fourth");
    await flush();
    expect(turns()[3]!.params).not.toHaveProperty("serviceTier");
    await engine.stop();
  });

  it("reads the tier from a thread started on one, and from a settings notice", async () => {
    const process = codex({ threadAnswer: 5 });
    const engine = new CodexEngine({ spawn: async () => process, cwd: "/work/project", externallySandboxed: true, clientVersion: "0.0.0" });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("hi");
    await flush();
    expect(events.find(event => event.type === "session")).toMatchObject({ speed: "priority" });
    const threadId = (answer(5).thread as { id: string }).id;
    process.emit({ method: "thread/settings/updated", params: { threadId, threadSettings: { model: "gpt-6-astra", effort: "low", serviceTier: null } } });
    // Null is no tier: standard.
    expect(events.filter(event => event.type === "session").at(-1)).toMatchObject({ speed: "default" });
    await engine.stop();
  });
});

describe("Codex usage limit resets: counted by account/rateLimits/read, used by account/rateLimitResetCredit/consume", () => {
  it("counts only what Codex says the account can use now", () => {
    // Recorded on 0.167.1: the account had none.
    expect(answer(3).rateLimitResetCredits).toEqual({ availableCount: 0, credits: [] });
    expect(codexResetCredits(answer(3))).toBe(0);
    // An older answer without the field, or a null summary: none.
    expect(codexResetCredits({ rateLimits: answer(3).rateLimits })).toBe(0);
    expect(codexResetCredits({ ...answer(3), rateLimitResetCredits: null })).toBe(0);
    expect(codexResetCredits({ ...answer(3), rateLimitResetCredits: { availableCount: 2, credits: null } })).toBe(2);
  });

  it("reports the count with the windows, keeps it through rolling updates, and uses one reset with one key per attempt", async () => {
    let available = 1;
    let used = 56;
    const keys: string[] = [];
    let answerConsume: "reset" | "silent" | "refuse" = "silent";
    const hold: { next: boolean; release?: () => void } = { next: false };
    const process = codex({ hold,
      account: () => ({ ...answer(3), rateLimits: { ...(answer(3).rateLimits as object), primary: { usedPercent: used, windowDurationMins: 10080, resetsAt: 1795354038 } },
        rateLimitsByLimitId: null, rateLimitResetCredits: { availableCount: available, credits: null } }),
      consume: params => {
        keys.push(String(params.idempotencyKey));
        if (answerConsume === "silent") return undefined;
        if (answerConsume === "refuse") return new Error("Try again later.");
        available -= 1; used = 0;
        return { outcome: "reset" };
      },
    });
    const engine = new CodexEngine({ spawn: async () => process, cwd: "/work/project", externallySandboxed: true, clientVersion: "0.0.0", requestTimeoutMs: 40 });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    const limits = () => events.filter((event): event is Extract<OutsideAgentEvent, { type: "plan_limits" }> => event.type === "plan_limits");

    await engine.refreshLimits();
    expect(limits().at(-1)).toMatchObject({ resets: 1, windows: [{ usedPercent: 56 }] });
    // A rolling update carries no count: the last one stands.
    process.emit({ method: "account/rateLimits/updated", params: { rateLimits: { limitId: "codex", primary: { usedPercent: 57, windowDurationMins: 10080, resetsAt: 1795354038 } } } });
    expect(limits().at(-1)).toMatchObject({ resets: 1, windows: [{ usedPercent: 57 }] });

    // No answer: the reset may have been used, so the next try sends the same key.
    await expect(engine.resetLimit()).rejects.toThrow(/in time/);
    answerConsume = "refuse";
    await expect(engine.resetLimit()).rejects.toThrow("Try again later.");
    expect(keys[1]).toBe(keys[0]);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    // Codex said no: the next try is a new attempt.
    answerConsume = "reset";
    await expect(engine.resetLimit()).resolves.toBe("reset");
    expect(keys[2]).not.toBe(keys[1]);
    // Read again after the reset: none left, nothing used.
    expect(limits().at(-1)).toMatchObject({ resets: 0, windows: [{ usedPercent: 0 }] });
    const consume = (process.written as Written[]).filter(message => message.method === "account/rateLimitResetCredit/consume");
    expect(consume.map(message => Object.keys(message.params ?? {}))).toEqual([["idempotencyKey"], ["idempotencyKey"], ["idempotencyKey"]]);

    // A read that began before a reset (opening the picker starts one) does not stand for after it.
    available = 1; used = 90;
    await engine.refreshLimits();
    const reads = () => (process.written as Written[]).filter(message => message.method === "account/rateLimits/read").length;
    hold.next = true;
    const slowRead = engine.refreshLimits();
    await flush();
    const before = reads();
    const resetting = engine.resetLimit();
    await flush();
    hold.release!();
    await expect(resetting).resolves.toBe("reset");
    await slowRead;
    // The old read answered with what stood before; one more read came after the reset, and its numbers are the ones kept.
    expect(reads()).toBe(before + 1);
    expect(limits().at(-1)).toMatchObject({ resets: 0, windows: [{ usedPercent: 0 }] });

    // Another account signed in: nothing of the old one stays.
    process.emit({ method: "account/updated", params: {} });
    expect(limits().at(-1)).toEqual({ type: "plan_limits", windows: [], resets: 0 });
    await engine.stop();
  });
});

describe("Claude Code fast mode: initialize's supportsFastMode and fast_mode_disabled_reason, --settings on the next process", () => {
  const recording = fixture("claude-initialize.jsonl");
  const response = (recording[1] as { response: { response: Record<string, unknown> } }).response.response;

  it("offers fast only on the models that take it, and only when nothing but the opt-in blocks it", () => {
    expect(response).toMatchObject({ fast_mode_state: "off", fast_mode_disabled_reason: "sdk_opt_in_required" });
    expect(fastModeOpen(response)).toBe(true);
    const models = initializeModels(response)!;
    expect(models.filter(model => model.fast).map(model => model.value)).toEqual(["default", "opus", "fable", "claude-opus-5", "claude-opus-4-8"]);
    const catalog = claudeCatalog(models, true)!;
    expect(catalog.models.find(model => model.id === "opus")!.speeds).toEqual([...CLAUDE_SPEEDS]);
    expect(catalog.models.find(model => model.id === "sonnet")!.speeds).toBeUndefined();
    expect(catalog.models.find(model => model.id === "haiku")!.speeds).toBeUndefined();
    expect(catalog.defaultModel?.speeds).toEqual([...CLAUDE_SPEEDS]);
    // Anything else blocks it (usage credits off, the organization's choice, a provider without it), or the CLI did not say.
    for (const reason of ["extra_usage_disabled", "preference", "free", "not_first_party", "pending", "network_error"]) {
      expect(fastModeOpen({ fast_mode_state: "off", fast_mode_disabled_reason: reason }), reason).toBe(false);
    }
    expect(fastModeOpen({ models: [] })).toBeNull();
    expect(fastModeOpen({ fast_mode_state: "on" })).toBe(true);
    expect(claudeCatalog(models, false)!.models.every(model => model.speeds === undefined)).toBe(true);
  });

  it("starts the next process with fast mode when picked, reports what init says, and says once when fast mode is refused", async () => {
    const spawns: Array<Record<string, unknown>> = [];
    const processes: FakeProcess[] = [];
    let init: Record<string, unknown> = { fast_mode_state: "off", fast_mode_disabled_reason: "sdk_opt_in_required" };
    const engine = new ClaudeEngine({
      initializeTimeoutMs: 200,
      spawn: async (options) => {
        spawns.push({ ...options });
        const process = new FakeProcess((message, self) => {
          if (message.type === "control_request") {
            self.emit({ type: "control_response", response: { subtype: "success", request_id: (message as { request_id: string }).request_id, response: { ...response, ...init } } });
          } else if (message.type === "user") {
            self.emit({ type: "system", subtype: "init", session_id: "4359a591-36f3-4c5b-8017-9d82d6ead33b", model: "claude-opus-5-5", ...init });
            self.emit({ type: "result", subtype: "success", is_error: false, result: "ok", session_id: "4359a591-36f3-4c5b-8017-9d82d6ead33b" });
          }
        });
        processes.push(process);
        return process;
      },
    });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    const sessions = () => events.filter((event): event is Extract<OutsideAgentEvent, { type: "session" }> => event.type === "session");

    const catalog = await engine.models();
    expect(catalog.models.find(model => model.id === "opus")!.speeds?.map(speed => speed.id)).toEqual(["standard", "fast"]);
    await engine.send("first");
    await flush();
    expect(spawns[0]).not.toHaveProperty("fast");
    expect(sessions().at(-1)).toMatchObject({ speed: "standard" });

    // A pick ends the process after its turn; the next one starts with fast mode.
    engine.setChoice({ model: "opus", effort: null, speed: "fast" });
    init = { fast_mode_state: "on" };
    await engine.send("second");
    await flush();
    expect(processes[0]!.signals).toEqual(["SIGTERM"]);
    expect(spawns[1]).toMatchObject({ resume: "4359a591-36f3-4c5b-8017-9d82d6ead33b", model: "opus", fast: true });
    expect(sessions().at(-1)).toMatchObject({ speed: "fast" });
    expect(events.some(event => event.type === "notice")).toBe(false);

    // Started with fast mode and told no: one line in the turn, and fast is no longer offered.
    engine.setChoice({ model: "opus", effort: "low", speed: "fast" });
    init = { fast_mode_state: "off", fast_mode_disabled_reason: "extra_usage_disabled" };
    await engine.send("third");
    await flush();
    expect(spawns[2]).toMatchObject({ fast: true, effort: "low" });
    expect(sessions().at(-1)).toMatchObject({ speed: "standard" });
    expect(events.filter(event => event.type === "notice")).toEqual([{ type: "notice", text: "Fast mode is not available, so Claude Code runs at standard speed." }]);
    await engine.send("fourth");
    await flush();
    expect(events.filter(event => event.type === "notice")).toHaveLength(1);
    expect((await engine.models()).models.every(model => model.speeds === undefined)).toBe(true);

    // Standard: no setting passed, the CLI's own speed.
    engine.setChoice({ model: "opus", effort: "low", speed: "standard" });
    await engine.send("fifth");
    await flush();
    expect(spawns.at(-1)).not.toHaveProperty("fast");
    // A speed Claude Code has no word for is dropped.
    engine.setChoice({ model: "opus", effort: null, speed: "priority" });
    await engine.send("sixth");
    await flush();
    expect(spawns.at(-1)).not.toHaveProperty("fast");
    await engine.stop();
  });

  it("puts fast mode in the process's own --settings, nowhere else", () => {
    const session = "4359a591-36f3-4c5b-8017-9d82d6ead33b";
    expect(chatArgs("claude-code", { resume: session, model: "opus", fast: true }).slice(-6))
      .toEqual(["--resume", session, "--model", "opus", "--settings", "{\"fastMode\":true}"]);
    expect(chatArgs("claude-code", { resume: session, model: "opus" })).not.toContain("--settings");
    expect(chatArgs("codex", { fast: true })).toEqual(["app-server"]);
  });

  it("turns Claude Code's own command sandbox off inside Desktop's wall only, in the same one --settings", () => {
    const session = "4359a591-36f3-4c5b-8017-9d82d6ead33b";
    // macOS refuses a sandbox inside Desktop's: with a project's sandbox.enabled every command failed with exit 71.
    expect(chatArgs("claude-code", { resume: session, walled: true }).slice(-2)).toEqual(["--settings", "{\"sandbox\":{\"enabled\":false}}"]);
    expect(chatArgs("claude-code", { resume: session, fast: true, walled: true }).filter(arg => arg === "--settings")).toHaveLength(1);
    expect(chatArgs("claude-code", { resume: session, fast: true, walled: true }).at(-1)).toBe("{\"fastMode\":true,\"sandbox\":{\"enabled\":false}}");
    expect(resumeArgs("claude-code", { agentSessionId: session, walled: true })).toEqual(["--resume", session, "--settings", "{\"sandbox\":{\"enabled\":false}}"]);
    expect(resumeArgs("claude-code", { agentSessionId: session })).toEqual(["--resume", session]);
  });
});

describe("a pick from the renderer", () => {
  it("takes a speed as one more short plain name, and only when given", () => {
    expect(parseChoice({ model: null, effort: null, speed: "priority" })).toEqual({ model: null, effort: null, speed: "priority" });
    expect(parseChoice({ model: "gpt-6.2-astra", effort: "low" })).toEqual({ model: "gpt-6.2-astra", effort: "low" });
    expect(parseChoice({ model: null, effort: null, speed: null })).toEqual({ model: null, effort: null });
    expect(parseChoice({ model: null, effort: null, speed: 2 })).toBeUndefined();
    expect(parseChoice({ model: null, effort: null, speed: "x".repeat(101) })).toBeUndefined();
  });
});

/** An engine that says only what a test tells it to. */
class ScriptedEngine implements OutsideAgentEngine {
  readonly events = new Emitter<OutsideAgentEvent>();
  readonly choices: Array<OutsideModelChoice | null> = [];
  readonly resets: number[] = [];
  agentSessionId: string | null = null;
  busy = false;
  outcome: OutsideLimitResetOutcome | Error = "reset";
  constructor(readonly harness: "codex" | "claude-code", readonly catalog: OutsideModelCatalog) {}
  onEvent(listener: (event: OutsideAgentEvent) => void) { return this.events.on(listener); }
  async send() {}
  answer() { return false; }
  async interrupt() {}
  async stop() {}
  setChoice(choice: OutsideModelChoice | null) { this.choices.push(choice); }
  async models() { return this.catalog; }
  async resetLimit() {
    this.resets.push(1);
    if (this.outcome instanceof Error) throw this.outcome;
    return this.outcome;
  }
}

describe("the chat host: a speed pick, the reported speed and a usage limit reset", () => {
  const codexCatalog: OutsideModelCatalog = { harness: "codex", source: "cli", offersDefault: false, models: [
    { id: "gpt-6.2-astra", label: "gpt 6.2 astra", efforts: ["low", "medium"], speeds: [{ id: "default", label: "standard" }, { id: "priority", label: "fast" }] },
    { id: "gpt-old", label: "gpt old", efforts: ["low"] } ] };

  function host(timeline = true) {
    const engines: ScriptedEngine[] = [];
    const chats = new OutsideChatHost({ push: () => {}, storePath: null, timeline,
      engine: chat => { const engine = new ScriptedEngine(chat.harness as "codex", codexCatalog); engines.push(engine); return engine; } });
    const { sessionId } = chats.create({ harness: "codex", cwd: "/work" });
    return { chats, sessionId, engine: () => engines[0]! };
  }

  it("keeps a speed the CLI lists for the model the next message uses, and refuses any other", async () => {
    const { chats, sessionId, engine } = host();
    // Before the CLI listed anything: no speed.
    expect(chats.pick(sessionId, { model: null, effort: null, speed: "priority" })).toEqual({ ok: false, message: "That speed is not offered for this model." });
    await chats.models(sessionId);
    engine().events.emit({ type: "session", agentSessionId: "thread-1", model: "gpt-6.2-astra", effort: "low", speed: "default" });
    expect(chats.state(sessionId)).toMatchObject({ reportedModel: "gpt-6.2-astra", reportedSpeed: "default" });
    // The model the chat runs on lists Fast.
    expect(chats.pick(sessionId, { model: null, effort: null, speed: "priority" })).toEqual({ ok: true });
    expect(chats.state(sessionId)).toMatchObject({ pick: { model: null, effort: null, speed: "priority" }, pickPending: true });
    expect(engine().choices.at(-1)).toEqual({ model: null, effort: null, speed: "priority" });
    // A model that lists no speed, or a speed it does not list: refused, the pick stays.
    expect(chats.pick(sessionId, { model: "gpt-old", effort: null, speed: "priority" })).toEqual({ ok: false, message: "That speed is not offered for this model." });
    expect(chats.pick(sessionId, { model: null, effort: null, speed: "ultrafast" })).toEqual({ ok: false, message: "That speed is not offered for this model." });
    expect(chats.state(sessionId)?.pick).toEqual({ model: null, effort: null, speed: "priority" });
    // Without a speed the pick keeps its old shape.
    expect(chats.pick(sessionId, { model: "gpt-old", effort: "low" })).toEqual({ ok: true });
    expect(chats.state(sessionId)?.pick).toEqual({ model: "gpt-old", effort: "low" });
    await chats.dispose();
  });

  it("offers a reset only while the CLI counts one, and asks the engine to use it", async () => {
    const { chats, sessionId, engine } = host();
    await chats.models(sessionId);
    const window = { id: "codex/primary", label: "7 day", usedPercent: 56, resetsAt: 1795354038000 };
    engine().events.emit({ type: "plan_limits", windows: [window], resets: 0 });
    expect(chats.state(sessionId)).not.toHaveProperty("limitResets");
    expect(await chats.resetLimit(sessionId)).toEqual({ ok: false, message: "Codex has no reset to use." });
    expect(engine().resets).toEqual([]);

    engine().events.emit({ type: "plan_limits", windows: [window], resets: 2 });
    expect(chats.state(sessionId)).toMatchObject({ planWindows: [window], limitResets: 2 });
    // A rolling update without a count keeps it.
    engine().events.emit({ type: "plan_limits", windows: [{ ...window, usedPercent: 57 }] });
    expect(chats.state(sessionId)).toMatchObject({ limitResets: 2 });
    expect(await chats.resetLimit(sessionId)).toEqual({ ok: true, outcome: "reset" });
    engine().outcome = new Error("Codex did not answer account/rateLimitResetCredit/consume in time.");
    expect(await chats.resetLimit(sessionId)).toEqual({ ok: false, message: "Codex did not answer account/rateLimitResetCredit/consume in time." });
    expect(engine().resets).toEqual([1, 1]);
    await chats.dispose();
  });

  it("says nothing of speeds or resets with the switch off", async () => {
    const { chats, sessionId, engine } = host(false);
    await chats.models(sessionId);
    engine().events.emit({ type: "session", agentSessionId: "thread-1", model: "gpt-6.2-astra", speed: "priority" });
    engine().events.emit({ type: "plan_limits", windows: [{ id: "codex/primary", label: "7 day", usedPercent: 5 }], resets: 3 });
    const state = chats.state(sessionId)!;
    expect(state).not.toHaveProperty("reportedSpeed");
    expect(state).not.toHaveProperty("limitResets");
    expect(await chats.resetLimit(sessionId)).toEqual({ ok: false, message: "Codex has no reset to use." });
    await chats.dispose();
  });
});
