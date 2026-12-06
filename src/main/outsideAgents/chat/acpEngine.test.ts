/**
 * The generic ACP client on what the agents said on this PC (2026-11-17), in
 * throwaway homes, signed in to nothing: the handshakes of Grok Build 1.0.88,
 * Antigravity CLI 1.5.10, Gemini CLI 0.68.0, OpenCode 1.19.6 and Hermes Agent
 * v0.23.2, and one real OpenCode turn on its free default model (no sign-in,
 * no cost). Plus the protocol's other shapes (asks, cancel, versions,
 * unknown kinds) on scripted streams.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AcpEngine, acpCapabilities, acpDiffs, acpInputChanges, acpSessionOptions, acpStepKind, acpTitleIsPath, type AcpMcpServer } from "./acpEngine.js";
import { OutsideAuthRequired, stopReason, type OutsideAgentEvent } from "./engine.js";
import { FakeProcess, readFixture } from "./fakeProcess.js";
import { acpReplay, hostRunEngine } from "./replay.js";
import type { OutsideAgentId } from "../../../shared/outsideAgents.js";
import type { WireChatTurn, WirePart } from "../../../shared/chatTurn.js";
import { toolDisplayName } from "../../../shared/toolNames.js";

const fixture = (name: string) => readFixture(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const BRIDGE: AcpMcpServer[] = [{ name: "agenc_market", command: "/app/agenc", args: ["/app/market-bridge.mjs"],
  env: [{ name: "AGENC_MARKET_BRIDGE_SOCKET", value: "/tmp/s.sock" }, { name: "AGENC_MARKET_BRIDGE_TOKEN", value: "bearer-of-this-process" }] }];

function engineOn(harness: OutsideAgentId, label: string, process: FakeProcess, sessionId?: string) {
  return new AcpEngine({ harness, label, cwd: "/work/project", clientVersion: "0.0.0", ...(sessionId !== undefined ? { sessionId } : {}),
    spawn: async () => ({ process, mcpServers: BRIDGE }) });
}

const written = (process: FakeProcess) => process.written as Array<Record<string, unknown>>;

describe("ACP handshakes recorded from the real agents", () => {
  const cases: Array<{ file: string; harness: OutsideAgentId; label: string; resume: boolean; load: boolean; failure: RegExp }> = [
    { file: "acp-grok-handshake.jsonl", harness: "grok", label: "Grok Build", resume: true, load: true, failure: /needs its own sign-in first/ },
    { file: "acp-grok-1.0.5-session.jsonl", harness: "grok", label: "Grok Build 1.0.5", resume: true, load: true, failure: /needs its own sign-in first/ },
    { file: "acp-antigravity-handshake.jsonl", harness: "antigravity", label: "Antigravity CLI", resume: true, load: true, failure: /needs its own sign-in first/ },
    { file: "acp-gemini-handshake.jsonl", harness: "gemini", label: "Gemini CLI", resume: false, load: true, failure: /needs its own sign-in first/ },
    { file: "acp-hermes-handshake.jsonl", harness: "hermes", label: "Hermes Agent", resume: true, load: true, failure: /Internal error/ },
  ];
  for (const entry of cases) {
    it(`${entry.label}: protocol 1, no file system or terminal offered, the bridge in session/new, a plain line when it wants a sign-in`, async () => {
      const process = acpReplay(fixture(entry.file));
      const engine = engineOn(entry.harness, entry.label, process);
      await expect(engine.send("hello")).rejects.toThrow(entry.failure);
      const { turns } = await hostRunEngine(entry.harness,
        () => engineOn(entry.harness, entry.label, acpReplay(fixture(entry.file))), "hello");
      if (entry.harness === "hermes") {
        expect(turns[0]?.end).toMatchObject({ state: "failed", message: "Internal error" });
        expect(turns[0]?.end).not.toHaveProperty("code");
      } else {
        expect(turns[0]?.end).toMatchObject({ state: "failed", code: "OUTSIDE_AUTH_REQUIRED", message: "Not signed in" });
      }
      const [init, open] = written(process);
      expect(init).toMatchObject({ method: "initialize", params: { protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } } });
      expect(open).toMatchObject({ method: "session/new", params: { cwd: "/work/project", mcpServers: BRIDGE } });
      expect(engine.capabilities).toMatchObject({ protocolVersion: 1, resume: entry.resume, loadSession: entry.load });
      // Desktop never calls authenticate: the person signs in in the agent's own screen.
      expect(written(process).some(message => message.method === "authenticate")).toBe(false);
      expect(engine.busy).toBe(false);
    });
  }

  it("Grok Build: its own models and efforts from its hello, before any sign-in", async () => {
    const engine = engineOn("grok", "Grok Build", acpReplay(fixture("acp-grok-handshake.jsonl")));
    const catalog = await engine.models();
    expect(catalog.source).toBe("cli");
    expect(catalog.models[0]).toMatchObject({ id: "grok-4.6", label: "grok 4.6", isDefault: true });
    expect(catalog.models[0]!.efforts).toEqual(expect.arrayContaining(["high", "medium"]));
  });

  it("OpenCode: a session without sign-in, its models from configOptions, a pick sent before the next prompt only", async () => {
    const process = acpReplay(fixture("acp-opencode-handshake.jsonl"));
    const engine = engineOn("opencode", "OpenCode", process);
    const catalog = await engine.models();
    expect(catalog.models.length).toBe(12);
    expect(catalog.models.find(model => model.isDefault === true)?.id).toBe("opencode/big-pickle");
    expect(catalog.models.every(model => model.label === model.label.toLowerCase() && !model.label.includes("-"))).toBe(true);
    expect(catalog.defaultModel?.resolvedModel).toBe("opencode/big-pickle");
    engine.setChoice({ model: "opencode/glm-5.3-flash-free", effort: null });
    void engine.send("hi").catch(() => undefined);
    await flush(); await flush();
    const methods = written(process).map(message => message.method);
    expect(methods.slice(0, 3)).toEqual(["initialize", "session/new", "session/set_config_option"]);
    expect(written(process)[2]).toMatchObject({ params: { configId: "model", value: "opencode/glm-5.3-flash-free" } });
  });
});

describe("a real OpenCode turn through the ACP client and the host (timeline on)", async () => {
  const run = await hostRunEngine("opencode", () => engineOn("opencode", "OpenCode", acpReplay(fixture("acp-opencode-turn.jsonl"))), "steps");
  const turn = run.turns[0] as WireChatTurn;
  const of = <T extends WirePart["type"]>(type: T) => turn.parts.filter((part): part is Extract<WirePart, { type: T }> => part.type === type);

  it("ends done, with tokens reported and no cost made up", () => {
    expect(turn.end).toEqual({ state: "done" });
    expect(turn.usage).toEqual({ input: 541, output: 14, cached: 8192, mark: "reported" });
  });

  it("names each step by its tool and kind, with the agent's own title for the command", () => {
    const steps = of("step");
    expect(steps.map(step => `${step.tool}:${step.kind}:${step.state}`)).toEqual([
      "todowrite:other:done", "write:edit:done", "todowrite:other:done", "read:read:done", "edit:edit:done",
      "todowrite:other:done", "bash:command:done", "todowrite:other:done",
    ]);
    const bash = steps.find(step => step.tool === "bash")!;
    expect(bash).toMatchObject({ title: "cat notes.txt", target: "cat notes.txt", output: "beta\n", exitCode: 0 });
  });

  it("keeps the to-do list as the turn's plan, the file changes with a diff, the thinking", () => {
    expect(of("plan")).toEqual([expect.objectContaining({ origin: "todo", steps: [
      { text: "Create notes.txt with line alpha", state: "done" },
      { text: "Edit notes.txt so alpha becomes beta", state: "done" },
      expect.objectContaining({ state: "done" }),
    ] })]);
    const [changes] = of("changes");
    // OpenCode's write says the file was not there (exists: false): a new file, its lines added.
    expect(changes!.files).toEqual([{ path: "notes.txt", added: 2, removed: 1, op: "add",
      stepIds: of("step").filter(step => step.tool === "write" || step.tool === "edit").map(step => step.id) }]);
    expect(changes!.diff).toContain("-alpha");
    expect(of("reasoning").length).toBeGreaterThan(0);
    const answers = of("message").filter(part => part.role === "agent");
    expect(answers.at(-1)!.final).toBe(true);
    expect(new Set(answers.map(part => part.text)).size).toBe(answers.length);
  });
});

describe("the ACP client on scripted streams", () => {
  it.each([true, false])("offers a registered agent's advertised terminal login only in the chat look (timeline %s)", async timeline => {
    const method = { type: "terminal", id: "login", args: ["--login"], env: { ACP_INTERACTIVE_LOGIN: "1" } };
    const proc = new FakeProcess((req, child) => child.emit({ id: req.id, ...(req.method === "initialize"
      ? { result: { protocolVersion: 1, authMethods: [method] } } : { error: { code: -32000, message: "Unavailable" } }) }));
    const engine = new AcpEngine({ harness: "acp:Peer", label: "Peer", cwd: "/work/project", clientVersion: "test", timeline,
      spawn: async () => ({ process: proc, mcpServers: [] }) });
    await expect(engine.send("hello")).rejects.toBeInstanceOf(OutsideAuthRequired);
    const init = written(proc)[0]!.params as { clientCapabilities: { auth?: unknown } };
    expect(init.clientCapabilities.auth).toEqual(timeline ? { terminal: true } : undefined);
    expect(await engine.readTerminalLogin()).toEqual(timeline ? { args: method.args, env: method.env } : undefined);
    expect(written(proc).map(req => req.method)).toEqual(["initialize", "session/new"]);
  });

  it("keeps a resumed session on an auth refusal even when the message has no sign-in words", async () => {
    const proc = new FakeProcess((req, child) => child.emit({ id: req.id, ...(req.method === "initialize"
      ? { result: { protocolVersion: 1, authMethods: [{ id: "oauth" }], agentCapabilities: { loadSession: true } } }
      : { error: { code: -32000, message: "Unavailable" } }) }));
    const engine = engineOn("gemini", "Gemini CLI", proc, "earlier");
    await expect(engine.send("again")).rejects.toBeInstanceOf(OutsideAuthRequired);
    expect(written(proc).map(req => req.method)).toEqual(["initialize", "session/load"]);
    expect(engine.agentSessionId).toBe("earlier");
  });

  it("keeps a prompt error ordinary when only its words and advertised methods mention sign-in", async () => {
    const proc = scripted((id, child) => child.emit({ id, error: { code: -32603, message: "Cannot read login.ts" } }),
      { authMethods: [{ id: "oauth" }] });
    const { turns } = await hostRunEngine("gemini", () => engineOn("gemini", "Gemini CLI", proc), "hi");
    expect(turns[0]?.end).toEqual({ state: "failed", message: "Cannot read login.ts", retry: "now", chatUsable: true });
  });

  // Grok Build 1.0.89, measured 2026-11-19: its service's errors come as -32603 "Internal error" with the reason in data.
  it("shows the agent's own reason, not a bare Internal error", async () => {
    const reason = "API error (status 400 Bad Request): invalid-argument: Incorrect API key provided. You can obtain an API key from https://console.x.ai.";
    const proc = scripted((id, child) => child.emit({ id, error: { code: -32603, message: "Internal error", data: { message: reason, http_status: 400 } } }));
    const { turns } = await hostRunEngine("grok", () => engineOn("grok", "Grok Build", proc), "hi");
    expect(turns[0]?.end).toMatchObject({ state: "failed", message: reason });
    expect(turns[0]?.end).not.toHaveProperty("code");
  });

  it("reads a 401 from the agent's own service as not signed in, on a prompt too", async () => {
    const proc = scripted((id, child) => child.emit({ id, error: { code: -32603, message: "Internal error", data: {
      message: "Unauthorized (401) from https://cli-chat-proxy.grok.com/v1/responses: Invalid or expired credentials", http_status: 401 } } }));
    const { turns } = await hostRunEngine("grok", () => engineOn("grok", "Grok Build", proc), "hi");
    expect(turns[0]?.end).toMatchObject({ state: "failed", code: "OUTSIDE_AUTH_REQUIRED", message: "Not signed in", canSignIn: true });
  });

  // Gemini CLI 0.29.3, signed out, measured 2026-11-19: session/new answers code 401, not ACP's -32000.
  const GEMINI_CONSENT = "Interactive consent could not be obtained.\nPlease run Gemini CLI in an interactive terminal to authenticate, or use NO_BROWSER=true for manual authentication.";
  const signedOutGemini = () => new FakeProcess((req, child) => child.emit({ id: req.id, ...(req.method === "initialize"
    ? { result: { protocolVersion: 1, authMethods: [{ id: "oauth-personal" }], agentCapabilities: { loadSession: true } } }
    : { error: { code: 401, message: GEMINI_CONSENT } }) }));

  it("reads a 401 on session/new as not signed in: the sign-in line, not Gemini's terminal advice", async () => {
    await expect(engineOn("gemini", "Gemini CLI", signedOutGemini()).send("hello")).rejects.toBeInstanceOf(OutsideAuthRequired);
    const { turns } = await hostRunEngine("gemini", () => engineOn("gemini", "Gemini CLI", signedOutGemini()), "hello");
    expect(turns[0]?.end).toMatchObject({ state: "failed", code: "OUTSIDE_AUTH_REQUIRED", message: "Not signed in" });
  });

  it("reads a 401 on session/load as not signed in and keeps the resumed session", async () => {
    const proc = signedOutGemini();
    const engine = engineOn("gemini", "Gemini CLI", proc, "earlier");
    await expect(engine.send("again")).rejects.toBeInstanceOf(OutsideAuthRequired);
    expect(written(proc).map(req => req.method)).toEqual(["initialize", "session/load"]);
    expect(engine.agentSessionId).toBe("earlier");
  });

  it("keeps a 401 on a prompt an ordinary error: only a session start answers a missing sign-in", async () => {
    const proc = scripted((id, child) => child.emit({ id, error: { code: 401, message: "Upstream said 401" } }));
    const { turns } = await hostRunEngine("gemini", () => engineOn("gemini", "Gemini CLI", proc), "hi");
    expect(turns[0]?.end).toEqual({ state: "failed", message: "Upstream said 401", retry: "now", chatUsable: true });
  });

  /** A process that answers initialize and session/new, then runs `onPrompt` for the prompt. */
  function scripted(onPrompt: (id: unknown, process: FakeProcess) => void, init: Record<string, unknown> = {}) {
    return new FakeProcess((message, process) => {
      if (message.method === "initialize") process.emit({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: 1, agentCapabilities: {}, ...init } });
      else if (message.method === "session/new") process.emit({ jsonrpc: "2.0", id: message.id, result: { sessionId: "s1" } });
      else if (message.method === "session/prompt") onPrompt(message.id, process);
    });
  }
  const update = (body: Record<string, unknown>) => ({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: body } });

  it("shares one initialize and one session between a simultaneous model lookup and send", async () => {
    const proc = scripted((id, p) => p.emit({ id, result: { stopReason: "end_turn" } }));
    const engine = new AcpEngine({ harness: "acp:Peer", label: "Peer", cwd: "/work/project", clientVersion: "test",
      spawn: async () => ({ process: proc, mcpServers: [] }) });
    const [catalog] = await Promise.all([engine.models(), engine.send("Hello")]);
    expect(catalog.capabilities).toEqual({ setModel: false, setEffort: false });
    expect(written(proc).map(request => request.method)).toEqual(["initialize", "session/new", "session/prompt"]);
    proc.exit(0);
  });

  it("asks on a card; Allow picks the agent's allow-once choice and nothing wider", async () => {
    let promptId: unknown;
    const process = scripted((id, proc) => {
      promptId = id;
      proc.emit({ jsonrpc: "2.0", id: 77, method: "session/request_permission", params: { sessionId: "s1",
        toolCall: { toolCallId: "c1", title: "Run rm -rf build", kind: "execute", rawInput: { command: "rm -rf build" } },
        options: [{ optionId: "always", name: "Always", kind: "allow_always" }, { optionId: "once", name: "Once", kind: "allow_once" },
          { optionId: "no", name: "No", kind: "reject_once" }] } });
    });
    const engine = engineOn("gemini", "Gemini CLI", process);
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("clean");
    await flush();
    const ask = events.find(event => event.type === "permission") as Extract<OutsideAgentEvent, { type: "permission" }>;
    // A command ask is named by its kind ("Run a command" on the card), with the command as what it runs.
    expect(ask).toMatchObject({ toolName: "bash", callId: "c1", input: { command: "rm -rf build" } });
    expect(engine.answer(ask.askId, "allow")).toBe(true);
    expect(written(process).at(-1)).toEqual({ jsonrpc: "2.0", id: 77, result: { outcome: { outcome: "selected", optionId: "once" } } });
    process.emit({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
    await flush();
    expect(events.at(-1)).toMatchObject({ type: "turn_completed", status: "completed" });
  });

  it("OpenCode's command ask titled with the command (\"date\"): the card says Run a command, as Pi's and Claude Code's do (rt12-b)", async () => {
    const process = scripted((_id, proc) => {
      proc.emit({ jsonrpc: "2.0", id: 9, method: "session/request_permission", params: { sessionId: "s1",
        toolCall: { toolCallId: "c9", title: "date", kind: "execute" },
        options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }, { optionId: "no", name: "Deny", kind: "reject_once" }] } });
    });
    const engine = engineOn("opencode", "OpenCode", process);
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("run date");
    await flush();
    const ask = events.find(event => event.type === "permission") as Extract<OutsideAgentEvent, { type: "permission" }>;
    expect(ask).toMatchObject({ toolName: "bash", callId: "c9", input: { command: "date" } });
    expect(toolDisplayName(ask.toolName)).toBe("Run a command");
  });

  it("an agent that offers no allow-once choice: Allow answers no, and the card says why", async () => {
    const process = scripted((_id, proc) => {
      proc.emit({ jsonrpc: "2.0", id: 5, method: "session/request_permission", params: { sessionId: "s1", toolCall: { toolCallId: "c1", title: "Edit a.ts" },
        options: [{ optionId: "always", name: "Always", kind: "allow_always" }, { optionId: "never", name: "Never", kind: "reject_always" }] } });
    });
    const engine = engineOn("grok", "Grok Build", process);
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("edit");
    await flush();
    const ask = events.find(event => event.type === "permission") as Extract<OutsideAgentEvent, { type: "permission" }>;
    expect(ask.reason).toMatch(/no way to allow this only once/);
    engine.answer(ask.askId, "allow");
    expect(written(process).at(-1)).toEqual({ jsonrpc: "2.0", id: 5, result: { outcome: { outcome: "cancelled" } } });
  });

  it("OpenCode's file ask titled with the file's full path: the card is named by its kind, and the path is what it changes", async () => {
    const file = "/Users/demo/projects/notes/work/chats/opencode-deny.txt";
    const process = scripted((_id, proc) => {
      proc.emit({ jsonrpc: "2.0", id: 6, method: "session/request_permission", params: { sessionId: "s1",
        toolCall: { toolCallId: "c1", title: file, kind: "edit" },
        options: [{ optionId: "once", kind: "allow_once" }, { optionId: "no", kind: "reject_once" }] } });
    });
    const engine = engineOn("opencode", "OpenCode", process);
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("create opencode-deny.txt");
    await flush();
    const ask = events.find(event => event.type === "permission") as Extract<OutsideAgentEvent, { type: "permission" }>;
    expect(ask).toMatchObject({ toolName: "edit", input: { path: file } });
    expect(toolDisplayName(ask.toolName)).toBe("Edit a file");
    expect(toolDisplayName(ask.toolName)).not.toContain("users");
    // A title in words is kept as the agent wrote it.
    expect(acpTitleIsPath("Edit a.ts")).toBe(false);
    expect(acpTitleIsPath("Run rm -rf build/out")).toBe(false);
    expect(acpTitleIsPath("src/a.ts")).toBe(true);
    expect(acpTitleIsPath("C:\\Users\\me\\My Files\\a.txt")).toBe(true);
  });

  it("Stop: open asks are cancelled, session/cancel is sent, and a cancelled turn ends interrupted", async () => {
    let promptId: unknown;
    const process = scripted((id, proc) => {
      promptId = id;
      proc.emit({ jsonrpc: "2.0", id: 9, method: "session/request_permission", params: { sessionId: "s1", toolCall: { toolCallId: "c1" },
        options: [{ optionId: "once", kind: "allow_once" }] } });
    });
    const engine = engineOn("opencode", "OpenCode", process);
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("long job");
    await flush();
    await engine.interrupt();
    expect(written(process).slice(-2)).toEqual([
      { jsonrpc: "2.0", id: 9, result: { outcome: { outcome: "cancelled" } } },
      { jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "s1" } },
    ]);
    process.emit({ jsonrpc: "2.0", id: promptId, result: { stopReason: "cancelled" } });
    await flush();
    expect(events.some(event => event.type === "permission_closed")).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "turn_completed", status: "interrupted" });
  });

  it("maps message and thought chunks, tool calls with diffs and live output, plans and usage; tolerates kinds it does not know", async () => {
    const process = scripted((id, proc) => {
      proc.emit(update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Plan the " } }));
      proc.emit(update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "change" } }));
      proc.emit(update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Editing " } }));
      proc.emit(update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "now." } }));
      proc.emit(update({ sessionUpdate: "plan", entries: [{ content: "Edit", priority: "high", status: "in_progress" }] }));
      proc.emit(update({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Run tests", kind: "execute", status: "in_progress", rawInput: { command: "npm test" } }));
      proc.emit(update({ sessionUpdate: "tool_call_update", toolCallId: "t1", content: [{ type: "content", content: { type: "text", text: "ok 1" } }] }));
      proc.emit(update({ sessionUpdate: "tool_call_update", toolCallId: "t1", content: [{ type: "content", content: { type: "text", text: "ok 1\nok 2" } }] }));
      proc.emit(update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "failed", rawOutput: { output: "ok 1\nok 2\nnot ok 3", metadata: { exit: 1 } } }));
      proc.emit(update({ sessionUpdate: "tool_call", toolCallId: "t2", title: "Edit src/a.ts", kind: "edit", status: "pending", locations: [{ path: "/work/project/src/a.ts" }] }));
      proc.emit(update({ sessionUpdate: "tool_call_update", toolCallId: "t2", status: "completed",
        content: [{ type: "diff", path: "/work/project/src/a.ts", oldText: "a\nb\n", newText: "a\nB\n" }] }));
      proc.emit(update({ sessionUpdate: "tool_call", toolCallId: "t3", title: "Read shot.png", kind: "read", status: "pending", locations: [{ path: "/work/project/shot.png" }] }));
      proc.emit(update({ sessionUpdate: "tool_call_update", toolCallId: "t3", status: "completed" }));
      proc.emit(update({ sessionUpdate: "usage_update", used: 1234, size: 200000 }));
      proc.emit(update({ sessionUpdate: "brand_new_kind", whatever: true }));
      proc.emit({ jsonrpc: "2.0", method: "_vendor/extension", params: {} });
      proc.emit({ jsonrpc: "2.0", id: 31, method: "fs/read_text_file", params: { path: "/etc/passwd" } });
      proc.emit({ jsonrpc: "2.0", id, result: { stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 20, thoughtTokens: 5 } } });
    });
    const engine = engineOn("hermes", "Hermes Agent", process);
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("go");
    await flush();
    expect(events.filter(event => event.type === "reasoning")).toEqual([{ type: "reasoning", id: expect.stringMatching(/^thought-/), text: "Plan the change" }]);
    expect(events.filter(event => event.type === "message")).toEqual([{ type: "message", messageId: expect.stringMatching(/^message-/), text: "Editing now." }]);
    expect(events.filter(event => event.type === "tool_output").map(event => (event as { delta: string }).delta)).toEqual(["ok 1", "\nok 2"]);
    expect(events.find(event => event.type === "tool_finished" && event.callId === "t1")).toMatchObject({ isError: true, exitCode: 1, output: "ok 1\nok 2\nnot ok 3" });
    expect(events.find(event => event.type === "file_changes")).toMatchObject({ files: [{ path: "/work/project/src/a.ts", op: "update", oldText: "a\nb\n", newText: "a\nB\n" }] });
    expect(events.find(event => event.type === "media")).toMatchObject({ paths: ["/work/project/shot.png"], origin: "opened" });
    expect(events.find(event => event.type === "plan")).toMatchObject({ steps: [{ text: "Edit", state: "running" }] });
    expect(events.filter(event => event.type === "usage").map(event => (event as { usage: unknown }).usage)).toEqual([
      { contextTokens: 1234, contextWindow: 200000 },
      { turnId: "acp-turn-1", inputTokens: 100, outputTokens: 20, reasoningOutputTokens: 5 },
    ]);
    // The agent asked to read a file through Desktop: refused, Desktop offers no file system.
    expect(written(process).find(message => message.id === 31)).toMatchObject({ error: { code: -32601 } });
    expect(events.at(-1)).toMatchObject({ type: "turn_completed", status: "completed" });
  });

  it("reads a write with no diff by what the agent says of the file: made (OpenCode's exists false), there, or not said", async () => {
    const write = (proc: FakeProcess, id: string, path: string, metadata: Record<string, unknown>) => {
      proc.emit(update({ sessionUpdate: "tool_call", toolCallId: id, title: "write", kind: "edit", status: "pending", locations: [], rawInput: {} }));
      proc.emit(update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "in_progress", kind: "edit", title: "write",
        locations: [{ path }], rawInput: { content: "cedar\n", filePath: path } }));
      // As OpenCode 1.19.6 reports its write (fixtures/corpus/opencode/create.jsonl).
      proc.emit(update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", title: path.slice(1),
        content: [{ type: "content", content: { type: "text", text: "Wrote file successfully." } }],
        rawOutput: { output: "Wrote file successfully.", metadata: { diagnostics: {}, filepath: path, ...metadata, truncated: false } } }));
    };
    const process = scripted((id, proc) => {
      write(proc, "w1", "/work/project/new.txt", { exists: false });
      write(proc, "w2", "/work/project/seed.txt", { exists: true });
      write(proc, "w3", "/work/project/other.txt", {});
      proc.emit({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
    });
    const engine = engineOn("opencode", "OpenCode", process);
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("write them");
    await flush();
    expect(events.flatMap(event => event.type === "file_changes" ? event.files : [])).toEqual([
      { path: "/work/project/new.txt", op: "add", oldText: null, newText: "cedar\n" },
      { path: "/work/project/seed.txt", op: "write" },
      { path: "/work/project/other.txt", op: "write" },
    ]);
  });

  it("an agent that stops at start: one line that says why, from what it wrote first, not the end of its usage text", async () => {
    // Gemini CLI 0.29.3 on this Mac, given --acp (2026-11-18): "Unknown argument: acp", then its usage text, exit 1.
    const usage = readFileSync(join(import.meta.dirname, "fixtures", "gemini-0.29.3-acp-usage.txt"), "utf8");
    const process = new FakeProcess((message, proc) => { if (message.method === "initialize") { proc.stderr = usage; proc.exit(1); } });
    const engine = engineOn("gemini", "Gemini CLI", process);
    await expect(engine.send("hi")).rejects.toThrow(/^Gemini CLI stopped: Unknown argument: acp$/);
    expect(engine.busy).toBe(false);
  });

  it("refuses an agent that answers with another protocol version", async () => {
    const process = scripted(() => undefined, { protocolVersion: 2 });
    const engine = engineOn("grok", "Grok Build", process);
    await expect(engine.send("hi")).rejects.toThrow(/version of its chat protocol \(2\)/);
  });

  it("continues a saved session with session/resume where the agent can, else session/load (its replay kept out of the turn), else a new one", async () => {
    const make = (capabilities: Record<string, unknown>) => new FakeProcess((message, process) => {
      if (message.method === "initialize") process.emit({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: 1, agentCapabilities: capabilities } });
      else if (message.method === "session/load") {
        process.emit(update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "old question" } }));
        process.emit(update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "old answer" } }));
        process.emit({ jsonrpc: "2.0", id: message.id, result: {} });
      } else if (message.method === "session/resume") process.emit({ jsonrpc: "2.0", id: message.id, result: {} });
      else if (message.method === "session/new") process.emit({ jsonrpc: "2.0", id: message.id, result: { sessionId: "fresh" } });
    });
    for (const [capabilities, method] of [
      [{ sessionCapabilities: { resume: {} }, loadSession: true }, "session/resume"],
      [{ loadSession: true }, "session/load"],
      [{}, "session/new"],
    ] as const) {
      const process = make(capabilities);
      const engine = engineOn("opencode", "OpenCode", process, "s1");
      const events: OutsideAgentEvent[] = [];
      engine.onEvent(event => events.push(event));
      void engine.send("next");
      await flush(); await flush();
      expect(written(process)[1]).toMatchObject({ method, params: { cwd: "/work/project", mcpServers: BRIDGE } });
      expect(events.some(event => event.type === "text_delta")).toBe(false);
      expect(engine.agentSessionId).toBe(method === "session/new" ? "fresh" : "s1");
    }
  });
});

/** An agent on its own recorded initialize and session/new answers, whose input closing ends it as a real one's stdio does. */
function recordedAgent(file: string): () => FakeProcess {
  const answers = fixture(file).filter(entry => entry.dir === "in").map(entry => JSON.parse(String(entry.line)) as Record<string, unknown>);
  return () => {
    const process: FakeProcess = new FakeProcess((message, child) => {
      if (typeof message.method !== "string" || message.id === undefined) return;
      const answer = (result: unknown) => child.emit({ jsonrpc: "2.0", id: message.id, result });
      if (message.method === "initialize") answer(answers[0]!.result);
      else if (message.method === "session/new") answer(answers[1]!.result);
      else if (message.method === "session/prompt") answer({ stopReason: "end_turn" });
      else answer({});
    });
    process.closeInput = () => { process.inputClosed = true; process.exit(0); };
    return process;
  };
}

describe("a permission choice the agent takes only as it starts (Antigravity CLI's approve-all option)", () => {
  // Antigravity CLI 1.4.12's own initialize and session/new answers, recorded on this Mac (no modes of its own).
  const recorded = fixture("acp-antigravity-1.4.12-session.jsonl").filter(entry => entry.dir === "in").map(entry => JSON.parse(String(entry.line)) as Record<string, unknown>);
  const agent = recordedAgent("acp-antigravity-1.4.12-session.jsonl");

  it("starts the agent with the chat's choice; a new one ends it before the next prompt and goes on in the same session", async () => {
    const spawns: Array<Record<string, unknown>> = [];
    const processes: FakeProcess[] = [];
    const events: OutsideAgentEvent[] = [];
    const engine = new AcpEngine({ harness: "antigravity", label: "Antigravity CLI", cwd: "/work/project", clientVersion: "0.0.0", timeline: true,
      spawn: async (options) => { spawns.push({ ...options }); const process = agent(); processes.push(process); return { process, mcpServers: [] }; } });
    engine.onEvent(event => events.push(event));
    engine.setPermissionMode("default");
    // Its own modes are none: the choice is Desktop's, through the option the launcher adds.
    expect(await engine.modes()).toEqual({ modes: [], current: null, toggles: false });
    await engine.send("first");
    await flush(); await flush();
    const session = engine.agentSessionId;
    expect(session).toBe((recorded[1]!.result as { sessionId: string }).sessionId);
    // No session option for an agent that takes its choice as it starts.
    expect(written(processes[0]!).find(message => message.method === "session/new")?.params).not.toHaveProperty("_meta");

    engine.setPermissionMode("bypassPermissions");
    await engine.send("second");
    await flush(); await flush();
    expect(spawns).toEqual([{ permissionMode: "default" }, { permissionMode: "bypassPermissions" }]);
    // The first process was asked to go (its input closed) and its exit was not reported as the agent stopping.
    expect(processes[0]!.inputClosed).toBe(true);
    expect(events.some(event => event.type === "exited")).toBe(false);
    // The second one continues the same conversation, then takes the message.
    expect(written(processes[1]!).map(message => message.method)).toEqual(["initialize", "session/resume", "session/prompt"]);
    expect(written(processes[1]!)[1]).toMatchObject({ params: { sessionId: session, cwd: "/work/project" } });
    expect(engine.agentSessionId).toBe(session);

    // The same choice again: the same process.
    await engine.send("third");
    await flush(); await flush();
    expect(processes).toHaveLength(2);
    // Back to Ask: started again without the option.
    engine.setPermissionMode("default");
    await engine.send("fourth");
    await flush(); await flush();
    expect(spawns.at(-1)).toEqual({ permissionMode: "default" });
    expect(processes).toHaveLength(3);
    expect(engine.busy).toBe(false);
  });

  it("starts the next process only once the one it replaces has gone, even when the chat asks it something meanwhile", async () => {
    const log: string[] = [];
    const engine = new AcpEngine({ harness: "antigravity", label: "Antigravity CLI", cwd: "/work/project", clientVersion: "0.0.0", timeline: true,
      spawn: async (options) => {
        log.push(`start ${options.permissionMode}`);
        const process = agent();
        // It takes a moment to go after its input closes, as a real agent does.
        process.closeInput = () => { process.inputClosed = true; setTimeout(() => { log.push("gone"); process.exit(0); }, 30); };
        return { process, mcpServers: [] };
      } });
    engine.setPermissionMode("default");
    await engine.send("first");
    await flush(); await flush();
    engine.setPermissionMode("bypassPermissions");
    const sending = engine.send("second");
    await flush();
    // The composer asks for the modes while the first process is going.
    const asked = engine.modes();
    await sending;
    await asked;
    await flush(); await flush();
    expect(log).toEqual(["start default", "gone", "start bypassPermissions"]);
  });

  it("an agent given no choice starts as before, and never again for one", async () => {
    const spawns: Array<Record<string, unknown>> = [];
    const engine = new AcpEngine({ harness: "hermes", label: "Hermes Agent", cwd: "/work/project", clientVersion: "0.0.0", timeline: true,
      spawn: async (options) => { spawns.push({ ...options }); return { process: agent(), mcpServers: [] }; } });
    await engine.send("one");
    await flush(); await flush();
    await engine.send("two");
    await flush(); await flush();
    expect(spawns).toEqual([{}]);
  });
});

describe("Grok Build: the permission choice as its own session option, _meta.yoloMode", () => {
  // Grok Build 1.0.89's own answers, recorded on this Mac. Measured there with its config set to always-approve:
  // yoloMode false on session/new or session/resume makes it ask; session/resume of a running session switches it.
  const agent = recordedAgent("acp-grok-1.0.89-session.jsonl");
  const grokEngine = (spawns: Array<Record<string, unknown>>, processes: FakeProcess[], sessionId?: string) => new AcpEngine({
    harness: "grok", label: "Grok Build", cwd: "/work/project", clientVersion: "0.0.0", timeline: true, yoloMeta: true,
    ...(sessionId !== undefined ? { sessionId } : {}),
    spawn: async (options) => { spawns.push({ ...options }); const process = agent(); processes.push(process); return { process, mcpServers: [] }; } });
  const sent = (process: FakeProcess, method: string) => written(process).filter(message => message.method === method).map(message => message.params as Record<string, unknown>);

  it("opens the session with it, switches the running session with session/resume, and never starts Grok again", async () => {
    const spawns: Array<Record<string, unknown>> = [];
    const processes: FakeProcess[] = [];
    const engine = grokEngine(spawns, processes);
    engine.setPermissionMode("default");
    await engine.send("first");
    await flush(); await flush();
    // Ask: yoloMode false, so Grok asks even where its own config says always-approve.
    expect(sent(processes[0]!, "session/new")[0]).toMatchObject({ cwd: "/work/project", _meta: { yoloMode: false } });
    const session = engine.agentSessionId;

    engine.setPermissionMode("bypassPermissions");
    await engine.send("second");
    await flush(); await flush();
    // The same process: the same session again with yoloMode true, before the message.
    expect(processes).toHaveLength(1);
    expect(written(processes[0]!).map(message => message.method).slice(-2)).toEqual(["session/resume", "session/prompt"]);
    expect(sent(processes[0]!, "session/resume")[0]).toMatchObject({ sessionId: session, cwd: "/work/project", _meta: { yoloMode: true } });
    expect(engine.agentSessionId).toBe(session);

    // The same choice again sends nothing more; back to Ask switches it back.
    await engine.send("third");
    await flush(); await flush();
    expect(sent(processes[0]!, "session/resume")).toHaveLength(1);
    engine.setPermissionMode("default");
    await engine.send("fourth");
    await flush(); await flush();
    expect(sent(processes[0]!, "session/resume").at(-1)).toMatchObject({ sessionId: session, _meta: { yoloMode: false } });
    expect(spawns).toEqual([{ permissionMode: "default" }]);
    expect(engine.busy).toBe(false);
  });

  it("reopens a saved session with it, as after the app started again", async () => {
    const processes: FakeProcess[] = [];
    const engine = grokEngine([], processes, "saved-session-1");
    engine.setPermissionMode("default");
    await engine.send("where were we");
    await flush(); await flush();
    expect(sent(processes[0]!, "session/resume")[0]).toMatchObject({ sessionId: "saved-session-1", _meta: { yoloMode: false } });
  });

  it("sends no session option before a choice", async () => {
    const processes: FakeProcess[] = [];
    const engine = grokEngine([], processes);
    await engine.send("hello");
    await flush(); await flush();
    expect(sent(processes[0]!, "session/new")[0]).not.toHaveProperty("_meta");
  });
});

describe("what a stopped agent said", () => {
  it("is the line that says what went wrong, else its last line, without Node's warnings", () => {
    expect(stopReason("Unknown argument: acp\nUsage: gemini [options]\n  -h, --help  Show help  [boolean]\n")).toBe("Unknown argument: acp");
    expect(stopReason("(node:42) [DEP0040] DeprecationWarning: The `punycode` module is deprecated.\n(Use `node --trace-deprecation ...` to show where the warning was created)\nError: Cannot find module 'x'\n    at load (a.js:1:1)"))
      .toBe("Error: Cannot find module 'x'");
    expect(stopReason("usage: agent [-h] [--acp]\nagent: error: unrecognized arguments: --stdio")).toBe("agent: error: unrecognized arguments: --stdio");
    expect(stopReason("\x1b[31mlost the connection\x1b[0m\n")).toBe("lost the connection");
    expect(stopReason("  \n")).toBeUndefined();
  });
});

describe("ACP helpers", () => {
  it("reads capabilities, including snake-case spellings", () => {
    expect(acpCapabilities({ agentCapabilities: { load_session: true, session_capabilities: { resume: {} }, promptCapabilities: { image: true } },
      agentInfo: { name: "X", version: "1" }, authMethods: [{ id: "a" }] }))
      .toEqual({ protocolVersion: 1, loadSession: true, resume: true, image: true, agentName: "X", agentVersion: "1", authMethods: ["a"] });
  });

  it("reads model and effort choices from configOptions (grouped too) or models", () => {
    const fromConfig = acpSessionOptions({ configOptions: [
      { id: "model", category: "model", type: "select", currentValue: "m2", options: [{ group: "g", name: "G", options: [{ value: "m1", name: "M1" }, { value: "m2", name: "M2" }] }] },
      { id: "thought", category: "thought_level", type: "select", currentValue: "low", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
    ] });
    expect(fromConfig).toMatchObject({ modelVia: { kind: "config", id: "model" }, currentModel: "m2", effortVia: { id: "thought" }, efforts: ["low", "high"] });
    expect(fromConfig.models.map(model => model.id)).toEqual(["m1", "m2"]);
    const fromModels = acpSessionOptions({ models: { currentModelId: "x", availableModels: [{ modelId: "x", name: "X" }] } });
    expect(fromModels).toMatchObject({ modelVia: { kind: "models" }, currentModel: "x", models: [{ id: "x", name: "X" }] });
  });

  it("maps tool kinds, diffs and edit inputs", () => {
    expect(["read", "edit", "delete", "move", "search", "execute", "think", "fetch", "switch_mode", "other", "new"].map(acpStepKind))
      .toEqual(["read", "edit", "edit", "edit", "search", "command", "other", "fetch", "other", "other", undefined]);
    expect(acpDiffs([{ type: "diff", path: "/a", oldText: null, newText: "x" }, { type: "content" }])).toEqual([{ path: "/a", op: "add", oldText: null, newText: "x" }]);
    expect(acpInputChanges({ filePath: "/a", oldString: "x", newString: "y" })).toEqual([{ path: "/a", op: "update", oldText: "x", newText: "y" }]);
    // A write from its input: new lines only where the agent said the file was not there.
    expect(acpInputChanges({ filePath: "/a", content: "z" }, false)).toEqual([{ path: "/a", op: "add", oldText: null, newText: "z" }]);
    expect(acpInputChanges({ filePath: "/a", content: "z" }, true)).toEqual([{ path: "/a", op: "write" }]);
    expect(acpInputChanges({ filePath: "/a", content: "z" })).toEqual([{ path: "/a", op: "write" }]);
    expect(acpInputChanges({ command: "ls" })).toEqual([]);
  });
});
