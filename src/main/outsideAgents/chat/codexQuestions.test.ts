/**
 * Codex's own questions on the question card (timeline switch on). The shapes
 * are the app server's (`codex app-server generate-ts`, codex-cli 0.167.1:
 * ToolRequestUserInputParams and ToolRequestUserInputResponse), and the
 * recording is a real plan turn on this Mac (fixtures/codex-plan-question.jsonl,
 * from codexQuestions.live.test.ts: an ephemeral, read-only thread at low
 * effort in an empty folder; what identifies the person's setup left out).
 *
 * In that turn Codex asked which config format to use; the host put the
 * question on the card as an AskUserQuestion ask; the card's answer went back
 * as `{ answers: { [question id]: { answers: [...] } } }`; Codex planned on it.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { IpcEvent, PendingPermission } from "../../../shared/types.js";
import { OutsideChatHost } from "./chatHost.js";
import { CodexEngine, codexAnswers, codexQuestions, describeAsk } from "./codexEngine.js";
import type { OutsideAgentEvent } from "./engine.js";
import { FakeProcess, readFixture } from "./fakeProcess.js";
import { codexServer } from "./modeReplay.js";

type Json = Record<string, unknown>;
const recorded = readFixture(readFileSync(join(import.meta.dirname, "fixtures", "codex-plan-question.jsonl"), "utf8"));
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const settle = async () => { for (let i = 0; i < 8; i += 1) await flush(); };

/**
 * The recording replayed: the n-th request gets the n-th recorded answer and
 * what followed it, up to Codex's question; the rest of the turn follows only
 * once Desktop answered that question under its own id.
 */
function replay(lines: readonly Json[]) {
  const at = lines.findIndex(line => line.method === "item/tool/requestUserInput");
  const before = lines.slice(0, at + 1);
  const after = lines.slice(at + 1);
  const questionId = lines[at]!.id;
  const responses = before.flatMap((line, index) => ("id" in line && !("method" in line)) ? [index] : []);
  let count = 0;
  return new FakeProcess((message, process) => {
    if (message.method === undefined && message.id === questionId && "result" in message) {
      for (const line of after) process.emit(line);
      return;
    }
    if (typeof message.method !== "string" || message.id === undefined) return;
    const index = responses[count];
    count += 1;
    if (index === undefined) return;
    process.emit({ ...before[index], id: message.id });
    for (const line of before.slice(index + 1, responses[count] ?? before.length)) process.emit(line);
  });
}

function hostOn(process: FakeProcess, timeline = true) {
  const events: IpcEvent[] = [];
  const host = new OutsideChatHost({ push: event => events.push(event), storePath: null, timeline, flushMs: 5,
    engine: () => new CodexEngine({ spawn: async () => process, cwd: "/work/project", externallySandboxed: false, clientVersion: "0.0.0", timeline }) });
  return { host, events };
}

const asked = (events: readonly IpcEvent[]): PendingPermission[] =>
  events.flatMap(event => event.kind === "permission-request" ? [event.permission] : []);

describe("Codex's questions on the card: the recorded plan turn", () => {
  it("puts Codex's question on the card, sends the card's answer back under Codex's ids, and the plan follows it", async () => {
    const process = replay(recorded);
    const { host, events } = hostOn(process);
    const { sessionId } = host.create({ harness: "codex", cwd: "/work/project", permissionMode: "default" });
    expect(host.pick(sessionId, { model: null, effort: "low" })).toEqual({ ok: true });
    expect(await host.setMode(sessionId, "plan")).toEqual({ ok: true });
    await host.prompt({ sessionId, content: "Which config format? Plan it.", operationId: "op-1", clientMessageId: "cm-1" });
    await settle();

    // The question, as the card reads it: Codex's words, header, options and their notes, and that it takes own words.
    const [card] = asked(events);
    expect(card).toMatchObject({ toolName: "AskUserQuestion", callId: "call_75dd46beb2574e73b5854e24ebd0baf7", input: { questions: [{
      question: "Which format should the command line tool’s config file use?", header: "File format", multiSelect: false, isOther: true,
      options: [
        { label: "JSON (Recommended)", description: "Strict syntax with broad support in command line tools." },
        { label: "YAML", description: "Readable configuration with comments and indentation-based structure." },
        { label: "TOML", description: "Readable configuration with comments and explicit sections." },
      ] }] } });
    // The turn waits for the person meanwhile.
    expect(events.filter(event => event.kind === "turn-state").at(-1)).toMatchObject({ turn: { phase: "awaiting_user" } });

    // What the card sends when the person picks YAML.
    const question = (card!.input as { questions: Array<{ question: string }> }).questions[0]!.question;
    expect(host.respondPermission(card!.pendingId, { behavior: "allow", scope: "once",
      askUserQuestionInput: { ...(card!.input as Json), answers: { [question]: "YAML" } } })).toBe(true);
    await settle();
    expect((process.written as Json[]).find(message => message.id === 0 && message.method === undefined))
      .toEqual({ jsonrpc: "2.0", id: 0, result: { answers: { config_format: { answers: ["YAML"] } } } });

    // Codex planned on it, and the turn ended.
    for (let i = 0; i < 50 && !events.some(event => event.kind === "turn-result"); i += 1) await new Promise(resolve => setTimeout(resolve, 10));
    const turn = host.turns(sessionId).at(-1)!;
    expect(turn.end).toMatchObject({ state: "done" });
    expect(JSON.stringify(turn.parts.filter(part => part.type === "plan"))).toContain("config.yaml");
    expect(turn.parts.find(part => part.type === "ask")).toMatchObject({ state: "answered", answer: "allow", tool: "AskUserQuestion" });
    expect(events.find(event => event.kind === "permission-resolved")).toMatchObject({ pendingId: card!.pendingId, decision: { behavior: "allow" } });
    await host.dispose();
  });

  it("Skip on the card answers Codex as before: no answers, and Codex goes on by itself", async () => {
    const process = replay(recorded);
    const { host, events } = hostOn(process);
    const { sessionId } = host.create({ harness: "codex", cwd: "/work/project", permissionMode: "default" });
    host.pick(sessionId, { model: null, effort: "low" });
    await host.setMode(sessionId, "plan");
    await host.prompt({ sessionId, content: "Plan it.", operationId: "op-1", clientMessageId: "cm-1" });
    await settle();
    const [card] = asked(events);
    expect(host.respondPermission(card!.pendingId, { behavior: "deny", reason: "skipped in AgenC Desktop" })).toBe(true);
    await settle();
    expect((process.written as Json[]).find(message => message.id === 0 && message.method === undefined))
      .toEqual({ jsonrpc: "2.0", id: 0, result: { answers: {} } });
    await host.dispose();
  });
});

describe("Codex's questions: the mapping both ways", () => {
  const params = (questions: unknown[]): Json => ({ threadId: "t", turnId: "u", itemId: "call-1", questions, isBlocking: true, autoResolutionMs: null });
  const format = { id: "format", header: "Format", question: "Which format?", isOther: true, isSecret: false,
    options: [{ label: "JSON", description: "Strict" }, { label: "YAML", description: "Readable" }] };

  it("own words go back as Codex's own clients send them, only where Codex takes them", () => {
    const strict = { ...format, id: "strict", question: "Strict one?", isOther: false };
    const open = { id: "name", header: "Name", question: "What name?", isOther: false, isSecret: false, options: null };
    const request = params([format, strict, open]);
    expect(codexQuestions(request)).toEqual([
      { question: "Which format?", header: "Format", options: [{ label: "JSON", description: "Strict" }, { label: "YAML", description: "Readable" }], multiSelect: false, isOther: true },
      { question: "Strict one?", header: "Format", options: [{ label: "JSON", description: "Strict" }, { label: "YAML", description: "Readable" }], multiSelect: false, isOther: false },
      // No options: the person's own words are the only answer.
      { question: "What name?", header: "Name", multiSelect: false, isOther: true },
    ]);
    expect(codexAnswers(request, { "Which format?": "INI, please", "Strict one?": "Something else", "What name?": "  tidy  " }))
      .toEqual({ answers: { format: { answers: ["user_note: INI, please"] }, name: { answers: ["user_note: tidy"] } } });
    expect(codexAnswers(request, { "Which format?": "YAML", "Strict one?": "JSON" }))
      .toEqual({ answers: { format: { answers: ["YAML"] }, strict: { answers: ["JSON"] } } });
    expect(codexAnswers(request, { "Which format?": "" })).toEqual({ answers: {} });
  });

  it("declines what the card should not take, as before: a secret, no questions, the same words twice, or the switch off", () => {
    expect(describeAsk("item/tool/requestUserInput", params([format]), true)).toMatchObject({ toolName: "AskUserQuestion", callId: "call-1" });
    expect(describeAsk("item/tool/requestUserInput", params([format]), false)).toBe("decline");
    expect(describeAsk("item/tool/requestUserInput", params([{ ...format, isSecret: true }]), true)).toBe("decline");
    expect(describeAsk("item/tool/requestUserInput", params([]), true)).toBe("decline");
    expect(describeAsk("item/tool/requestUserInput", params([format, { ...format, id: "again" }]), true)).toBe("decline");
    expect(describeAsk("item/tool/requestUserInput", params([{ id: "x", question: 4 }]), true)).toBe("decline");
  });

  it("a declined question is answered at once with no answers, and never reaches the card", async () => {
    const process = codexServer();
    const engine = new CodexEngine({ spawn: async () => process, cwd: "/work/project", externallySandboxed: false, clientVersion: "0.0.0", timeline: true });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("hello");
    process.emit({ id: 7, method: "item/tool/requestUserInput", params: params([{ ...format, isSecret: true }]) });
    await settle();
    expect(events.some(event => event.type === "permission")).toBe(false);
    expect(process.written.at(-1)).toEqual({ jsonrpc: "2.0", id: 7, result: { answers: {} } });
  });

  it("a question Codex withdraws (its own timeout or the turn's end) leaves the card", async () => {
    const process = codexServer();
    const engine = new CodexEngine({ spawn: async () => process, cwd: "/work/project", externallySandboxed: false, clientVersion: "0.0.0", timeline: true });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("hello");
    process.emit({ id: 8, method: "item/tool/requestUserInput", params: params([format]) });
    await settle();
    const ask = events.find(event => event.type === "permission");
    expect(ask).toMatchObject({ toolName: "AskUserQuestion" });
    process.emit({ method: "serverRequest/resolved", params: { threadId: "thread-1", requestId: 8 } });
    expect(events.at(-1)).toMatchObject({ type: "permission_closed", askId: (ask as { askId: string }).askId });
    // A late answer finds nothing to answer.
    expect(engine.answer((ask as { askId: string }).askId, "allow", undefined, { "Which format?": "YAML" })).toBe(false);
  });
});
