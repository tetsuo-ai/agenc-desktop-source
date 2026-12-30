/**
 * An agent switch in a long chat, end to end in the main process: the app's
 * own `agenc:continueChat` and `agenc:prompt` handlers, the chat transfer
 * store, the outside chat host, and the real Claude Code and Codex adapters
 * replaying their recorded CLI lines (fixtures under
 * src/main/outsideAgents/chat/fixtures). Core is a recording bridge that
 * answers the session snapshot the way Core does. The new engine's first
 * request holds the earlier messages within the budget its model's window
 * gives: a quarter of it, or 32k tokens when nobody said what it is.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonBridge } from "../src/main/daemon.js";
import type { BrowserPane } from "../src/main/browserPane.js";
import type { PromptRequest, TranscriptSnapshot, UsageInfo } from "../src/shared/types.js";
import type { OutsideAgentId } from "../src/shared/outsideAgents.js";
import { OutsideChatHost } from "../src/main/outsideAgents/chat/chatHost.js";
import { ClaudeEngine } from "../src/main/outsideAgents/chat/claudeEngine.js";
import { CodexEngine } from "../src/main/outsideAgents/chat/codexEngine.js";
import { Emitter, type OutsideAgentEngine, type OutsideAgentEvent } from "../src/main/outsideAgents/chat/engine.js";
import { FakeProcess, readFixture } from "../src/main/outsideAgents/chat/fakeProcess.js";
import { chatWallet, openChatWallet } from "../src/main/chatWallet.js";
import { estimateTokens } from "../src/main/chatTransfer.js";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  userData: "",
}));
vi.mock("electron", () => ({
  app: { getPath: () => mocks.userData, getVersion: () => "test" },
  BrowserWindow: { getAllWindows: () => [] },
  Menu: {}, clipboard: {}, dialog: {}, nativeTheme: {}, shell: {},
  ipcMain: { handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) },
  ipcRenderer: { invoke: vi.fn() }, contextBridge: { exposeInMainWorld: () => {} }, webFrame: {}, webUtils: {},
}));
vi.mock("../src/main/daemon.js", () => ({ DaemonBridge: class {}, spawnPathEnv: () => ({}) }));
vi.mock("../src/main/keystore.js", () => ({ getProviderKey: vi.fn(), decryptProviderKeys: vi.fn(), listProviderKeys: () => [], setProviderKey: vi.fn(), deleteProviderKey: vi.fn() }));
// The trusted window's other services are not on this path.
vi.mock("../src/main/connectionsIpc.js", () => ({ registerConnectionsIpc: () => {} }));
vi.mock("../src/main/whisperIpc.js", () => ({ registerWhisperIpc: () => {} }));
vi.mock("../src/main/gitWorkflow.js", () => ({ createGitWorkflowService: () => ({}) }));
vi.mock("../src/main/gitWorkflowIpc.js", () => ({ registerGitWorkflowIpc: () => {} }));
vi.mock("../src/main/gitPanelIpc.js", () => ({ gitPanelEnabled: () => false, registerGitPanelIpc: () => {} }));
import { registerIpc } from "../src/main/ipc.js";

const fixture = (name: string) => readFixture(readFileSync(join(import.meta.dirname, "..", "src", "main", "outsideAgents", "chat", "fixtures", name), "utf8"));
/** Claude Code 2.1.321's recorded `initialize` answer (its model list), and its first recorded turn: Opus 5.5 reports a 1M window. */
const claudeInit = (fixture("claude-initialize.jsonl")[1]!.response as { response: Record<string, unknown> }).response;
const claudeLines = fixture("claude-stream-json.jsonl");
const claudeTurn = claudeLines.slice(0, claudeLines.findIndex(line => line.type === "result") + 1);
/** codex-cli 0.162.1's recorded app-server turn: gpt-6-astra, a 258,400 token window. */
const codexLines = fixture("codex-app-server.jsonl");

const HEADER = "Earlier messages in this conversation:";
const NEXT = "Carry on from where we stopped.";
const unbudgeted = (messages: readonly Message[]) => `${HEADER}\n${JSON.stringify(messages)}`;

interface Message { readonly role: string; readonly text: string }

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
  };
}
const WORDS = ["the", "cart", "total", "rounds", "down", "tests", "pass", "file", "café", "“quoted”", "漢字", "🙂", "C:\\path", "\"x\"", "\n",
  "```ts\nconst total = 1;\n```"];
function prose(next: () => number, length: number): string {
  let out = "";
  while (out.length < length) out += WORDS[Math.floor(next() * WORDS.length)] + " ";
  return out;
}
/** A long coding chat: the person's goal, then turns with answers of a few thousand characters. */
function longChat(turns: number, seed: number): Message[] {
  const next = random(seed);
  const messages: Message[] = [{ role: "user", text: `GOAL: build the shop's cart service with tests. ${prose(next, 600)}` }];
  for (let turn = 1; turn <= turns; turn += 1) {
    messages.push({ role: "assistant", text: `answer ${turn}: ${prose(next, 2_000 + next() * 10_000)}` });
    messages.push({ role: "user", text: `message ${turn + 1}: ${prose(next, 50 + next() * 800)}` });
  }
  messages.push({ role: "assistant", text: `LATEST answer: ${prose(next, 3_000)}` });
  return messages;
}

/** An agent that answers each message with the next answer of a chat. */
class ScriptedEngine implements OutsideAgentEngine {
  readonly events = new Emitter<OutsideAgentEvent>();
  agentSessionId: string | null = null;
  busy = false;
  #turn = 0;
  constructor(readonly harness: OutsideAgentId, private readonly answers: readonly string[]) {}
  onEvent(listener: (event: OutsideAgentEvent) => void) { return this.events.on(listener); }
  async send() {
    const n = this.#turn++;
    this.busy = true;
    queueMicrotask(() => {
      this.agentSessionId = "scripted-session";
      this.events.emit({ type: "session", agentSessionId: "scripted-session" });
      this.events.emit({ type: "turn_started", turnId: `t${n}` });
      this.events.emit({ type: "message", messageId: `m${n}`, text: this.answers[n] ?? "ok" });
      this.busy = false;
      this.events.emit({ type: "turn_completed", turnId: `t${n}`, status: "completed" });
    });
  }
  answer() { return false; }
  async interrupt() {}
  async stop() {}
  setChoice() {}
  async models() { return { harness: this.harness, models: [], source: "documented" as const, offersDefault: true }; }
}

/** Claude Code as recorded: its initialize answer, then the recorded turn for each message. */
function claudeProcess(): FakeProcess {
  return new FakeProcess((message, process) => {
    if (message.type === "control_request" && (message.request as { subtype?: string } | undefined)?.subtype === "initialize") {
      process.emit({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: claudeInit } });
    } else if (message.type === "user") {
      for (const line of claudeTurn) process.emit(line);
    }
  });
}

/** Codex as recorded: each request gets the next recorded answer and the notifications after it; a thread read gets the recorded thread. */
function codexProcess(): FakeProcess {
  const answers = codexLines.flatMap((line, index) => ("id" in line && !("method" in line)) ? [index] : []);
  const thread = (codexLines[answers[1]!]!.result as { thread: unknown }).thread;
  let count = 0;
  return new FakeProcess((message, process) => {
    if (typeof message.method !== "string" || message.id === undefined) return;
    if (message.method === "thread/read") { process.emit({ id: message.id, result: { thread } }); return; }
    const at = answers[count];
    count += 1;
    if (at === undefined) return;
    process.emit({ ...codexLines[at], id: message.id });
    for (const line of codexLines.slice(at + 1, answers[count] ?? codexLines.length)) process.emit(line);
  });
}

/** Core as the app sees it: transcripts, the session snapshot's context breakdown, and every prompt it gets. */
function coreBridge(transcripts: Record<string, TranscriptSnapshot>, window?: { windowTokens: number; effectiveWindowTokens?: number }) {
  const prompts: Array<{ request: PromptRequest; content: unknown }> = [];
  const usageAsked: string[] = [];
  const zero = { messageTokens: 0, systemPromptTokens: 0, systemToolTokens: 0, systemToolCount: 0, mcpToolTokens: 0, mcpToolCount: 0,
    deferredToolTokens: 0, deferredToolCount: 0, memoryFileTokens: 0, memoryFileCount: 0 };
  const methods: Record<string, unknown> = {
    snapshot: { status: "connected", sessions: [{ sessionId: "core-target" }], agents: [] },
    transcript: async (sessionId: string) => transcripts[sessionId],
    // No compaction kept rows of these chats: the bridge hands the snapshot back as it is.
    withEarlierTurns: async (snapshot: TranscriptSnapshot) => snapshot,
    usage: async (sessionId: string): Promise<UsageInfo> => {
      usageAsked.push(sessionId);
      return { inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0,
        ...(window ? { contextBreakdown: { provider: "grok", model: "grok-4.6", estimated: true, ...zero, ...window } } : {}) };
    },
    prompt: async (request: PromptRequest, content?: unknown) => {
      prompts.push({ request, content });
      return { accepted: true, operationId: request.operationId, clientMessageId: request.clientMessageId, acceptedAt: new Date(0).toISOString() };
    },
  };
  const bridge = new Proxy(methods, {
    get: (object, key) => key in object ? object[key as string] : typeof key === "string" ? () => Promise.resolve(undefined) : undefined,
  }) as unknown as DaemonBridge;
  return { bridge, prompts, usageAsked };
}

const coreTranscript = (sessionId: string, messages: readonly Message[]): TranscriptSnapshot => ({ schemaVersion: 2, sessionId,
  entries: messages.flatMap((message, index) => [{ id: `${sessionId}-${index}`, ...message },
    // Tool rows are not messages: never handed over.
    ...(index % 50 === 1 ? [{ id: `${sessionId}-tool-${index}`, role: "tool", text: "ls -la" }] : [])]) });

function setup(transcripts: Record<string, TranscriptSnapshot> = {}, window?: { windowTokens: number; effectiveWindowTokens?: number }) {
  const claude: FakeProcess[] = [];
  const codex: FakeProcess[] = [];
  const scripted = new Map<OutsideAgentId, readonly string[]>();
  const host = new OutsideChatHost({ push: () => {}, storePath: null, timeline: process.env.AGENC_DESKTOP_TIMELINE === "1", flushMs: 5,
    engine: chat => {
      if (chat.harness === "claude-code") {
        return new ClaudeEngine({ cwd: chat.cwd, initializeTimeoutMs: 2_000, ...(chat.agentSessionId ? { sessionId: chat.agentSessionId } : {}),
          spawn: async () => { const process = claudeProcess(); claude.push(process); return process; } });
      }
      if (chat.harness === "codex") {
        return new CodexEngine({ cwd: chat.cwd, externallySandboxed: true, clientVersion: "test", timeline: true,
          spawn: async () => { const process = codexProcess(); codex.push(process); return process; } });
      }
      return new ScriptedEngine(chat.harness, scripted.get(chat.harness) ?? []);
    } });
  const core = coreBridge(transcripts, window);
  registerIpc(core.bridge, {} as BrowserPane, undefined, () => true, host);
  return { host, claude, codex, scripted, ...core };
}

const invoke = (channel: string, ...args: unknown[]) => Promise.resolve(mocks.handlers.get(channel)!({ sender: {} }, ...args));
const prompt = (sessionId: string, n: number, extra: Partial<PromptRequest> = {}): PromptRequest =>
  ({ sessionId, content: NEXT, operationId: `op-${n}`, clientMessageId: `cm-${n}`, ...extra });
async function until<T>(read: () => T | undefined | null | false, what: string, ms = 5_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value !== undefined && value !== null && value !== false) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}
/** The person's message as the Claude Code process got it. */
const claudeUserText = (processes: readonly FakeProcess[]) => processes.flatMap(process => process.written as Array<Record<string, unknown>>)
  .filter(message => message.type === "user").map(message => (message.message as { content: string }).content)[0];
/** The person's message as the Codex process got it. */
const codexUserText = (processes: readonly FakeProcess[]) => processes.flatMap(process => process.written as Array<Record<string, unknown>>)
  .filter(message => message.method === "turn/start")
  .map(message => ((message.params as { input: Array<{ text: string }> }).input[0]!.text))[0];

/** The handed-over context from a first request: header, the note when messages were left out, the list. */
function handedOver(firstRequest: string): { context: string; note: string | null; list: Message[] } {
  expect(firstRequest.endsWith(`\n\n${NEXT}`)).toBe(true);
  const context = firstRequest.slice(0, firstRequest.length - NEXT.length - 2);
  const lines = context.split("\n");
  expect(lines[0]).toBe(HEADER);
  return { context, note: lines.length === 3 ? lines[1]! : null, list: JSON.parse(lines.at(-1)!) as Message[] };
}

/** First message whole, then the newest whole and in order, within the budget, and nearly all of it used. */
function expectFitted(firstRequest: string, messages: readonly Message[], budget: number) {
  const { context, note, list } = handedOver(firstRequest);
  expect(estimateTokens(context)).toBeLessThanOrEqual(budget);
  expect(estimateTokens(context)).toBeGreaterThan(budget * 0.85);
  // The whole first request: the earlier messages, a blank line, the person's message.
  expect(estimateTokens(firstRequest)).toBeLessThanOrEqual(budget + estimateTokens(`\n\n${NEXT}`) + 1);
  expect(list[0]).toEqual(messages[0]);
  expect(list.slice(1)).toEqual(messages.slice(messages.length - list.length + 1));
  expect(list.at(-1)!.text).toMatch(/^LATEST answer/);
  expect(note).toBe(`${messages.length - list.length} earlier messages left out after the first message.`);
  return list;
}

let previousTimeline: string | undefined;
beforeEach(() => {
  mocks.handlers.clear();
  mocks.userData = mkdtempSync(join(tmpdir(), "chat-switch-"));
  openChatWallet(mocks.userData);
  previousTimeline = process.env.AGENC_DESKTOP_TIMELINE;
  process.env.AGENC_DESKTOP_TIMELINE = "1";
});
afterEach(() => {
  if (previousTimeline === undefined) delete process.env.AGENC_DESKTOP_TIMELINE;
  else process.env.AGENC_DESKTOP_TIMELINE = previousTimeline;
  rmSync(mocks.userData, { recursive: true, force: true });
});

describe("switching a long chat to another agent", () => {
  const long = longChat(300, 5);

  it.skipIf(process.platform === "win32")("keeps the mark on a switch into a known AgenC chat only", async () => {
    const { host } = setup();
    const source = host.create({ harness: "gemini", cwd: "/work/project" }).sessionId;
    expect(chatWallet.mark(source, "messages")).toBeUndefined();
    await expect(invoke("agenc:continueChat", source, "unknown")).rejects.toThrow(/only send once/);
    await invoke("agenc:continueChat", source, "core-target");
    expect(chatWallet.state("core-target")).toBe("messages");
    expect(await invoke("agenc:prompt", prompt("core-target", 2, {textAttachments:["/fixture/test.txt"]})))
      .toMatchObject({ accepted: false, message: expect.stringMatching(/Open a new chat for files or commands/) });
    await host.dispose();
  });

  it("AgenC to Claude Code on Opus: the 1M window Claude Code reported for Opus in another chat, capped at 64k tokens", async () => {
    const { host, claude } = setup({ "core-long": coreTranscript("core-long", long) });
    expect(estimateTokens(unbudgeted(long))).toBeGreaterThan(600_000);
    // An earlier Claude Code chat: its recorded turn ran on Opus 5.5 and reported the window.
    const earlier = host.create({ harness: "claude-code", cwd: "/work/project" }).sessionId;
    expect(await invoke("agenc:prompt", { ...prompt(earlier, 1), content: "find poems" })).toMatchObject({ accepted: true });
    expect(await until(() => host.contextWindow(earlier), "the reported window")).toBe(1_000_000);

    // The switch: a new Claude Code chat, Opus picked in the picker (its list came from Claude Code).
    const target = host.create({ harness: "claude-code", cwd: "/work/project" }).sessionId;
    expect((await host.models(target)).source).toBe("cli");
    expect(host.pick(target, { model: "opus", effort: null })).toEqual({ ok: true });
    await invoke("agenc:continueChat", "core-long", target);
    const sent = claude.length;
    expect(await invoke("agenc:prompt", prompt(target, 2, { includePreviousChat: true }))).toMatchObject({ accepted: true });
    const first = await until(() => claudeUserText(claude.slice(sent)), "Claude Code's first request");
    const list = expectFitted(first, long, 64_000);
    expect(list.length).toBeGreaterThan(40);
    await host.dispose();
  });

  it("AgenC to Claude Code on Haiku, which no CLI reported: the fixed 32k tokens", async () => {
    const { host, claude, usageAsked } = setup({ "core-long": coreTranscript("core-long", long) });
    const target = host.create({ harness: "claude-code", cwd: "/work/project" }).sessionId;
    await invoke("agenc:continueChat", "core-long", target);
    await invoke("agenc:prompt", prompt(target, 1, { includePreviousChat: true }));
    expectFitted(await until(() => claudeUserText(claude), "Claude Code's first request"), long, 32_000);
    // Core is not asked about a chat it does not run.
    expect(usageAsked).toEqual([]);
    await host.dispose();
  });

  it("Gemini CLI to Codex on gpt 6 astra: a quarter of the 258,400 window Codex reported in another chat", async () => {
    const { host, codex, claude, scripted } = setup();
    // The long chat ran in Gemini CLI, played by a scripted agent so it can be long (an outside chat keeps 600 entries).
    const chat = longChat(250, 3);
    scripted.set("gemini", chat.filter(message => message.role === "assistant").map(message => message.text));
    const source = host.create({ harness: "gemini", cwd: "/work/project" }).sessionId;
    for (const [n, message] of chat.filter(message => message.role === "user").entries()) {
      await invoke("agenc:prompt", { ...prompt(source, n), content: message.text });
      await until(() => !host.busy(source), "the scripted turn");
    }
    expect(host.transcript(source).entries.map(({ role, text }) => ({ role, text }))).toEqual(chat);
    expect(claude).toHaveLength(0);

    const earlier = host.create({ harness: "codex", cwd: "/work/project" }).sessionId;
    await invoke("agenc:prompt", { ...prompt(earlier, 900), content: "find poems, then cat notes.txt" });
    expect(await until(() => host.contextWindow(earlier), "the reported window")).toBe(258_400);
    const target = host.create({ harness: "codex", cwd: "/work/project" }).sessionId;
    expect(host.pick(target, { model: "gpt-6-astra", effort: null })).toEqual({ ok: true });
    await invoke("agenc:continueChat", source, target);
    const sent = codex.length;
    await invoke("agenc:prompt", prompt(target, 901, { includePreviousChat: true }));
    expectFitted(await until(() => codexUserText(codex.slice(sent)), "Codex's first request"), chat, 64_600);
    await host.dispose();
  });

  it("an outside agent to AgenC: a quarter of the effective window Core reports for the session", async () => {
    const { host, scripted, prompts, usageAsked } = setup({}, { windowTokens: 200_000, effectiveWindowTokens: 190_000 });
    const source = host.create({ harness: "gemini", cwd: "/work/project" }).sessionId;
    const chat = longChat(250, 9);
    scripted.set("gemini", chat.filter(message => message.role === "assistant").map(message => message.text));
    for (const [n, message] of chat.filter(message => message.role === "user").entries()) {
      await invoke("agenc:prompt", { ...prompt(source, n), content: message.text });
      await until(() => !host.busy(source), "the scripted turn");
    }
    await invoke("agenc:continueChat", source, "core-target");
    await invoke("agenc:prompt", prompt("core-target", 1, { includePreviousChat: true }));
    expect(usageAsked).toEqual(["core-target"]);
    expect(prompts).toHaveLength(1);
    // Core gets the earlier messages and the person's words as two text blocks.
    const [context, words] = prompts[0]!.content as Array<{ type: string; text: string }>;
    expect(words).toEqual({ type: "text", text: NEXT });
    expectFitted(`${context!.text}\n\n${NEXT}`, chat, 47_500);
  });

  it("a short chat goes over exactly as before", async () => {
    const short = [{ role: "user", text: "Remember the rosemary." }, { role: "assistant", text: "Saved, \"rosemary\" 🙂" }];
    const { host, claude } = setup({ "core-short": coreTranscript("core-short", short) });
    const target = host.create({ harness: "claude-code", cwd: "/work/project" }).sessionId;
    await invoke("agenc:continueChat", "core-short", target);
    await invoke("agenc:prompt", prompt(target, 1, { includePreviousChat: true }));
    expect(await until(() => claudeUserText(claude), "Claude Code's first request")).toBe(`${unbudgeted(short)}\n\n${NEXT}`);
    await host.dispose();
  });

  it("with the timeline switch off nothing is handed over, as before", async () => {
    delete process.env.AGENC_DESKTOP_TIMELINE;
    const { host, claude, usageAsked } = setup({ "core-long": coreTranscript("core-long", long) });
    expect(mocks.handlers.has("agenc:continueChat")).toBe(false);
    const target = host.create({ harness: "claude-code", cwd: "/work/project" }).sessionId;
    await invoke("agenc:prompt", prompt(target, 1, { includePreviousChat: true }));
    expect(await until(() => claudeUserText(claude), "Claude Code's first request")).toBe(NEXT);
    expect(usageAsked).toEqual([]);
    await host.dispose();
  });
});
