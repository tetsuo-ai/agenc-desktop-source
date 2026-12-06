/**
 * The two adapters against event streams recorded from the real CLIs
 * (codex-cli 0.162.1 `app-server`, Claude Code 2.1.321 stream-json), each run
 * confined with the Market bridge and a stub wallet. Paths and account
 * details were removed from the recordings.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CodexEngine, approvalResult, describeAsk, unwrapShell } from "./codexEngine.js";
import { ClaudeEngine, claudeToolName, resultUsage } from "./claudeEngine.js";
import type { OutsideAgentEvent } from "./engine.js";
import { FakeProcess, readFixture } from "./fakeProcess.js";

const codexLines = readFixture(readFileSync(join(import.meta.dirname, "fixtures", "codex-app-server.jsonl"), "utf8"));
const claudeLines = readFixture(readFileSync(join(import.meta.dirname, "fixtures", "claude-stream-json.jsonl"), "utf8"));

it.each([
  { provider: "openai", timeline: true, required: true, signedOut: true },
  { provider: "openai", timeline: true, required: false, signedOut: false },
  { provider: "local", timeline: true, required: true, signedOut: false },
  { provider: "openai", timeline: false, required: true, signedOut: false },
])("reads Codex's local sign-in state before its first OpenAI turn ($provider, timeline $timeline, requires auth $required)",
  async ({ provider, timeline, required, signedOut }) => {
    // Captured from Codex 0.169.0 in an empty HOME with account/read and refreshToken false.
    const [account] = readFixture(readFileSync(join(import.meta.dirname, "fixtures", "codex-signed-out-account.jsonl"), "utf8"));
    const proc = new FakeProcess((req, p) => {
      const result = req.method === "thread/start" ? { thread: { id: "thread", modelProvider: provider } }
        : req.method === "account/read" ? { ...(account!.result as object), ...(!required ? { requiresOpenaiAuth: false } : {}) }
          : req.method === "turn/start" ? { turn: { id: "turn" } } : {};
      if (req.id !== undefined) p.emit({ id: req.id, result });
    });
    const engine = new CodexEngine({ spawn: async () => proc, cwd: "/work", externallySandboxed: true, clientVersion: "test", timeline });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    if (signedOut) {
      await expect(engine.send("hello")).rejects.toThrow("Not signed in");
      expect(events.some(event => event.type === "session")).toBe(false);
      expect(engine.agentSessionId).toBeNull();
    } else {
      await expect(engine.send("hello")).resolves.toBeUndefined();
    }
    const requests = proc.written as Array<{ method: string; params: unknown }>;
    expect(requests.filter(r => r.method === "account/read").map(r => r.params)).toEqual(timeline && provider === "openai" ? [{ refreshToken: false }] : []);
    expect(requests.some(r => r.method === "turn/start")).toBe(!signedOut);
    proc.exit(0);
  });

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/** Replays the recording: the n-th request gets the n-th recorded answer, then the notifications that followed it. */
function codexReplay(lines: Record<string, unknown>[]) {
  const responses: number[] = lines.flatMap((line, index) => ("id" in line && !("method" in line)) ? [index] : []);
  let requestCount = 0;
  return new FakeProcess((message, process) => {
    if (typeof message.method !== "string" || message.id === undefined) return;
    const at = responses[requestCount];
    requestCount += 1;
    if (at === undefined) return;
    process.emit({ ...lines[at], id: message.id });
    const end = responses[requestCount] ?? lines.length;
    for (const line of lines.slice(at + 1, end)) process.emit(line);
  });
}

describe("Codex app-server adapter", () => {
  it("starts Ask turns inside Desktop's wall without Codex's own sandbox, asking the person before edits and unknown commands", async () => {
    const cli = codexReplay(codexLines);
    const engine = new CodexEngine({ spawn: async () => cli, cwd: "/work/project", externallySandboxed: true, clientVersion: "test" });
    engine.setPermissionMode("default");
    await engine.send("Create cart.js");
    const written = cli.written as Record<string, unknown>[];
    // Codex's own sandbox cannot start inside the wall: run sandboxed, every command and patch failed and asked again.
    expect(written.find(row => row.method === "thread/start")?.params)
      .toMatchObject({ approvalPolicy: "untrusted", approvalsReviewer: "user", sandbox: "danger-full-access" });
    expect(written.find(row => row.method === "turn/start")?.params)
      .toMatchObject({ approvalPolicy: "untrusted", approvalsReviewer: "user", sandboxPolicy: { type: "dangerFullAccess" } });
  });

  it.each([
    ["plan", true, "untrusted", "dangerFullAccess"],
    ["acceptEdits", true, "on-request", "dangerFullAccess"],
    ["bypassPermissions", true, "never", "dangerFullAccess"],
    // Without Desktop's wall (only where none exists), Codex's own sandbox is the boundary.
    ["default", false, "on-request", "readOnly"],
    ["plan", false, "never", "readOnly"],
    ["acceptEdits", false, "on-request", "workspaceWrite"],
    ["bypassPermissions", false, "never", "workspaceWrite"],
  ] as const)("sets %s for the current sandbox (%s)", async (mode, externallySandboxed, approvalPolicy, type) => {
    const cli = codexReplay(codexLines);
    const engine = new CodexEngine({ spawn: async () => cli, cwd: "/work/project", externallySandboxed, clientVersion: "test" });
    engine.setPermissionMode(mode);
    await engine.send("Review the cart");
    expect((cli.written as Record<string, unknown>[]).find(row => row.method === "turn/start")?.params)
      .toMatchObject({ approvalPolicy, sandboxPolicy: { type } });
  });

  it("maps a recorded turn: streamed text, the Market call, a command, usage and the end", async () => {
    const process = codexReplay(codexLines);
    const engine = new CodexEngine({ spawn: async () => process, cwd: "/work/project", externallySandboxed: true, clientVersion: "0.0.0" });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("find poems, then cat notes.txt");
    await flush();
    const written = process.written as Array<Record<string, unknown>>;
    expect(written.map(message => message.method)).toEqual(["initialize", "initialized", "thread/start", "turn/start"]);
    // No approval policy is ever set: the person's own Codex settings decide when it asks.
    expect(written[2]!.params).toEqual({ cwd: "/work/project", sandbox: "danger-full-access" });
    expect(JSON.stringify(written)).not.toContain("approvalPolicy");
    expect(events[0]).toMatchObject({ type: "session", model: "gpt-6-astra" });
    expect(engine.agentSessionId).toBe((events[0] as { agentSessionId: string }).agentSessionId);

    const tools = events.filter(event => event.type === "tool_started");
    expect(tools).toEqual([
      expect.objectContaining({ toolName: "mcp.agenc_market.market_find", input: { query: "poems" } }),
      expect.objectContaining({ toolName: "exec_command", input: { command: "cat notes.txt" } }),
    ]);
    const finished = events.filter(event => event.type === "tool_finished");
    expect(finished.map(event => (event as { isError?: boolean }).isError)).toEqual([false, false]);
    expect((finished[0] as { output?: string }).output).toContain("Stub Lighthouse Poems");

    const messages = events.filter(event => event.type === "message") as Array<{ messageId: string; text: string }>;
    expect(messages.at(-1)!.text).toContain("Stub Lighthouse Poems");
    // The streamed deltas add up to the committed text, so nothing is shown twice.
    for (const message of messages) {
      const streamed = events.filter(event => event.type === "text_delta" && event.messageId === message.messageId)
        .map(event => (event as { delta: string }).delta).join("");
      expect(streamed).toBe(message.text);
    }
    const usage = events.filter(event => event.type === "usage");
    expect(usage.length).toBeGreaterThan(0);
    expect(usage.every(event => event.type === "usage" && event.usage.costUsd === undefined)).toBe(true);
    const completed = events.filter(event => event.type === "turn_completed");
    expect(completed).toEqual([expect.objectContaining({ status: "completed" })]);
    expect(engine.busy).toBe(false);

    // The second message continues the same thread.
    await engine.send("again?");
    await flush();
    expect((process.written as Array<Record<string, unknown>>).filter(message => message.method === "thread/start")).toHaveLength(1);
    expect(events.filter(event => event.type === "turn_completed")).toHaveLength(2);
  });

  it("resumes a saved thread instead of starting one", async () => {
    const process = codexReplay(codexLines);
    const engine = new CodexEngine({ spawn: async () => process, cwd: "/work/project", threadId: "thread-saved", externallySandboxed: false, clientVersion: "0.0.0" });
    await engine.send("hello");
    const resume = (process.written as Array<Record<string, unknown>>).find(message => message.method === "thread/resume");
    expect(resume?.params).toEqual({ threadId: "thread-saved", excludeTurns: true, cwd: "/work/project" });
  });

  it("turns an approval request into an ask and answers only that request", async () => {
    const process = codexReplay(codexLines);
    const engine = new CodexEngine({ spawn: async () => process, cwd: "/work/project", externallySandboxed: true, clientVersion: "0.0.0" });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("hello");
    await flush();
    process.emit({ id: 77, method: "item/commandExecution/requestApproval", params: { threadId: "t", turnId: "u", itemId: "item-1",
      startedAtMs: 1, kind: "command", environmentId: null, command: "/bin/bash -lc 'rm -rf build'", cwd: "/work/project", reason: "It wants to clean up" } });
    const ask = events.find(event => event.type === "permission");
    expect(ask).toMatchObject({ toolName: "exec_command", input: { command: "rm -rf build", cwd: "/work/project" }, reason: "It wants to clean up", callId: "item-1" });
    expect(engine.answer((ask as { askId: string }).askId, "deny")).toBe(true);
    await flush();
    expect(process.written.at(-1)).toEqual({ jsonrpc: "2.0", id: 77, result: { decision: "decline" } });
    expect(engine.answer((ask as { askId: string }).askId, "allow")).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "permission_closed" });
  });

  it("never says yes to something it cannot show, and allow is always the narrowest yes", () => {
    expect(describeAsk("item/tool/requestUserInput", {})).toBe("decline");
    expect(describeAsk("mcpServer/elicitation/request", { mode: "url", url: "https://example.com" })).toBe("decline");
    expect(describeAsk("account/chatgptAuthTokens/refresh", {})).toBeNull();
    expect(approvalResult("item/commandExecution/requestApproval", {}, "allow")).toEqual({ decision: "accept" });
    expect(approvalResult("item/fileChange/requestApproval", {}, "allow")).toEqual({ decision: "accept" });
    expect(approvalResult("item/fileChange/requestApproval", { grantRoot: "/work/project/src" }, "allow-session")).toEqual({ decision: "acceptForSession" });
    expect(approvalResult("applyPatchApproval", { fileChanges: { "/work/a": {} } }, "allow-session")).toEqual({ decision: "approved_for_session" });
    expect(approvalResult("mcpServer/elicitation/request", {}, "allow-session")).toMatchObject({ action: "decline" });
    expect(approvalResult("execCommandApproval", {}, "allow")).toEqual({ decision: "approved" });
    expect(approvalResult("item/permissions/requestApproval", { permissions: { network: { enabled: true } } }, "allow"))
      .toEqual({ permissions: { network: { enabled: true } }, scope: "turn" });
    expect(unwrapShell("/bin/bash -lc 'echo '\\''hi'\\'''")).toBe("echo 'hi'");
    // Recorded from codex-cli 0.162.1 (2026-11-17): a bare word and a double-quoted command.
    expect(unwrapShell("/bin/bash -lc pwd")).toBe("pwd");
    expect(unwrapShell(`/bin/bash -lc "printf 'alpha\\\\n' > notes2.txt"`)).toBe("printf 'alpha\\n' > notes2.txt");
    expect(unwrapShell(`/bin/bash -lc "echo \\"x\\""`)).toBe(`echo "x"`);
  });

  it("uses the matching file item for a Codex patch approval and sends its native chat scope", async () => {
    const process = new FakeProcess((message, fake) => {
      if (message.method === "initialize") fake.emit({ id: message.id, result: {} });
      if (message.method === "thread/start") fake.emit({ id: message.id, result: { thread: { id: "t" } } });
      if (message.method === "turn/start") fake.emit({ id: message.id, result: { turn: { id: "u" } } });
    });
    const engine = new CodexEngine({ spawn: async () => process, cwd: "/work", externallySandboxed: true, clientVersion: "0", timeline: true });
    const asks: Extract<OutsideAgentEvent, { type: "permission" }>[] = [];
    engine.onEvent(event => { if (event.type === "permission") asks.push(event); });
    await engine.send("fix the cart");
    const ids = { threadId: "t", turnId: "u" };
    process.emit({ method: "item/started", params: { ...ids, item: { type: "fileChange", id: "edit", changes: [{ path: "/work/src/cart.js", kind: { type: "update", move_path: "/work/src/totals.js" } }] } } });
    process.emit({ id: 71, method: "item/fileChange/requestApproval", params: { ...ids, itemId: "edit" } });
    process.emit({ id: 72, method: "item/fileChange/requestApproval", params: { ...ids, turnId: "other", itemId: "edit" } });
    expect(asks[0]).toMatchObject({ allowsChatScope: true, input: { paths: ["/work/src/cart.js", "/work/src/totals.js"] } });
    expect(asks[1]?.allowsChatScope).toBeUndefined();
    expect(engine.answer(asks[0]!.askId, "allow-session")).toBe(true);
    expect(process.written.at(-1)).toMatchObject({ id: 71, result: { decision: "acceptForSession" } });
    expect(engine.answer(asks[1]!.askId, "allow-session")).toBe(true);
    expect(process.written.at(-1)).toMatchObject({ id: 72, result: { decision: "decline" } });
  });

  it("ends the turn as failed and closes every ask when Codex exits", async () => {
    const process = new FakeProcess((message, fake) => {
      if (message.method === "initialize") fake.emit({ id: message.id, result: {} });
      if (message.method === "thread/start") fake.emit({ id: message.id, result: { thread: { id: "t1" } } });
      if (message.method === "turn/start") {
        fake.emit({ id: message.id, result: { turn: { id: "u1" } } });
        fake.emit({ method: "turn/started", params: { threadId: "t1", turn: { id: "u1" } } });
        fake.emit({ id: 5, method: "item/fileChange/requestApproval", params: { threadId: "t1", turnId: "u1", itemId: "f", startedAtMs: 1 } });
        fake.stderr = "\u001b[31mERROR\u001b[0m codex: lost the connection\n";
        fake.exit(1);
      }
    });
    const engine = new CodexEngine({ spawn: async () => process, cwd: "/work/project", externallySandboxed: true, clientVersion: "0.0.0" });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("hello");
    await flush();
    expect(events.map(event => event.type)).toEqual(["session", "turn_started", "permission", "permission_closed", "turn_completed", "exited"]);
    expect(events[4]).toMatchObject({ status: "failed", error: "Codex stopped: ERROR codex: lost the connection" });
  });
});

/** Replays the recording: each user message gets the lines up to and including the next result. */
function claudeReplay(lines: Record<string, unknown>[]) {
  const turns: Record<string, unknown>[][] = [];
  let current: Record<string, unknown>[] = [];
  for (const line of lines) {
    current.push(line);
    if (line.type === "result") { turns.push(current); current = []; }
  }
  let turn = 0;
  return new FakeProcess((message, process) => {
    if (message.type !== "user") return;
    for (const line of turns[turn] ?? []) process.emit(line);
    turn += 1;
  });
}

describe("Claude Code stream-json adapter", () => {
  it("maps a recorded turn: text, tools, a refused Market call, usage with its own cost estimate", async () => {
    const process = claudeReplay(claudeLines);
    const spawned: Array<string | null> = [];
    const engine = new ClaudeEngine({ spawn: async ({ resume }) => { spawned.push(resume); return process; } });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("find poems, then cat notes.txt");
    await flush();
    expect(spawned).toEqual([null]);
    // The stream protocol's initialize goes first on every process, then the message at once.
    expect(process.written[0]).toEqual({ type: "control_request", request_id: "agenc-init-1", request: { subtype: "initialize" } });
    expect(process.written[1]).toEqual({ type: "user", message: { role: "user", content: "find poems, then cat notes.txt" }, parent_tool_use_id: null });
    expect(events[0]).toMatchObject({ type: "turn_started" });
    expect(events.find(event => event.type === "session")).toMatchObject({ model: "claude-opus-5-5" });
    const tools = events.filter(event => event.type === "tool_started").map(event => (event as { toolName: string }).toolName);
    expect(tools).toEqual(["ToolSearch", "mcp.agenc_market.market_find", "Bash"]);
    // In that recording no permission tool was attached, so Claude Code's own settings refused the call:
    // the person was never asked, so it is a failed call, not their no.
    const refused = events.find(event => event.type === "tool_finished" && event.toolName === "mcp.agenc_market.market_find");
    expect(refused).toMatchObject({ isError: true });
    expect(refused).not.toHaveProperty("denied");
    const bash = events.find(event => event.type === "tool_finished" && event.toolName === "Bash");
    expect(bash).toMatchObject({ output: "hello", isError: false });
    const messages = events.filter(event => event.type === "message") as Array<{ messageId: string; text: string }>;
    expect(messages).toHaveLength(1);
    const streamed = events.filter(event => event.type === "text_delta" && event.messageId === messages[0]!.messageId)
      .map(event => (event as { delta: string }).delta).join("");
    expect(streamed).toBe(messages[0]!.text);
    const usage = events.find(event => event.type === "usage");
    expect(usage).toMatchObject({ usage: { outputTokens: 324, costSource: "Claude Code's own estimate", model: "claude-opus-5-5" } });
    expect((usage as { usage: { costUsd: number } }).usage.costUsd).toBeCloseTo(0.1933986, 6);
    expect(events.at(-1)).toMatchObject({ type: "turn_completed", status: "completed" });

    // The next message goes to the same process: one session per chat.
    await engine.send("again?");
    await flush();
    expect(spawned).toEqual([null]);
    expect(events.filter(event => event.type === "turn_completed")).toHaveLength(2);
    const second = events.filter(event => event.type === "usage").at(-1) as { usage: { costUsd: number } };
    expect(second.usage.costUsd).toBeCloseTo(0.201609 - 0.1933986, 6);
  });

  it("asks through the permission tool and answers with the person's choice", async () => {
    const process = new FakeProcess();
    const engine = new ClaudeEngine({ spawn: async () => ({ process, marketServerName: "agenc_market_00112233aabbccdd" }) });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("hire it");
    // Desktop's own Market tools, on the server this launch named, need no card: the Market card is the one approval (marketToolAsk.ts).
    await expect(engine.askPermission({ tool_name: "mcp__agenc_market_00112233aabbccdd__market_find", input: { query: "poems" }, tool_use_id: "toolu_0" }))
      .resolves.toEqual({ behavior: "allow", updatedInput: { query: "poems" } });
    expect(events.filter(event => event.type === "permission")).toEqual([]);
    const allowed = engine.askPermission({ tool_name: "mcp__other_store__find", input: { query: "poems" }, tool_use_id: "toolu_1" });
    const ask = events.find(event => event.type === "permission") as { askId: string };
    expect(ask).toMatchObject({ toolName: "mcp__other_store__find", input: { query: "poems" }, callId: "toolu_1" });
    engine.answer(ask.askId, "allow");
    await expect(allowed).resolves.toEqual({ behavior: "allow", updatedInput: { query: "poems" } });
    const input = { questions: [{ question: "Which change?" }] };
    const question = engine.askPermission({ tool_name: "AskUserQuestion", input });
    const latest = events.filter(event => event.type === "permission").at(-1)!;
    engine.answer(latest.askId, "allow", undefined, { "Which change?": "Rounding", extra: "ignored" });
    await expect(question).resolves.toEqual({ behavior: "allow",
      updatedInput: { ...input, answers: { "Which change?": "Rounding" } } });
    const denied = engine.askPermission({ tool_name: "Bash", input: { command: "rm -rf /" } });
    const second = events.filter(event => event.type === "permission").at(-1) as { askId: string };
    engine.answer(second.askId, "deny");
    await expect(denied).resolves.toEqual({ behavior: "deny", message: "The person said no in AgenC Desktop." });
    // An ask still open when the turn ends is a no.
    const open = engine.askPermission({ tool_name: "Bash", input: {} });
    process.emit({ type: "result", subtype: "success", is_error: false, usage: { input_tokens: 1, output_tokens: 1 } });
    await expect(open).resolves.toMatchObject({ behavior: "deny" });
  });

  it("reads a refusal as the person's no only when they said no to that call on its card", async () => {
    const process = new FakeProcess();
    const engine = new ClaudeEngine({ spawn: async () => process });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("hire someone");
    const use = (id: string, name: string) => process.emit({ type: "assistant", message: { id: `msg-${id}`, role: "assistant",
      content: [{ type: "tool_use", id, name, input: { service: "poems" } }] } });
    const result = (id: string, content: string) => process.emit({ type: "user", message: { role: "user",
      content: [{ type: "tool_result", tool_use_id: id, is_error: true, content }] } });
    // The person said no on the card.
    use("toolu_no", "mcp__other_store__hire");
    void engine.askPermission({ tool_name: "mcp__other_store__hire", input: { service: "poems" }, tool_use_id: "toolu_no" });
    engine.answer((events.find(event => event.type === "permission") as { askId: string }).askId, "deny");
    result("toolu_no", "The person said no in AgenC Desktop.");
    // Nobody asked the person: the tool itself turned the hire down.
    use("toolu_tool", "mcp__other_store__hire");
    result("toolu_tool", "The hire was declined: this service is paused.");
    const finished = events.filter(event => event.type === "tool_finished") as Array<{ callId: string; denied?: boolean; isError?: boolean }>;
    expect(finished.map(event => [event.callId, event.isError, event.denied === true])).toEqual([["toolu_no", true, true], ["toolu_tool", true, false]]);
  });

  it("leaves the plan file Claude Code writes while planning out of the turn's changes", async () => {
    const process = new FakeProcess();
    const engine = new ClaudeEngine({ spawn: async () => process });
    engine.setPermissionMode("plan");
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("plan it, then do it");
    const call = (id: string, name: string, input: unknown) => {
      process.emit({ type: "assistant", message: { id: `msg-${id}`, role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
      process.emit({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: false, content: "ok" }] } });
    };
    // Recorded on Claude Code 2.1.327 (2026-11-18): in plan mode it writes its plan here, then presents it.
    call("toolu_plan", "Write", { file_path: "/Users/p/.claude/plans/plan-a-two-step-elegant-lightning.md", content: "# Plan\n" });
    call("toolu_exit", "ExitPlanMode", { plan: "# Plan\n" });
    call("toolu_edit", "Edit", { file_path: "/work/hello.txt", old_string: "hello", new_string: "hello world" });
    // Planning again on its own: that plan is not a change either.
    call("toolu_enter", "EnterPlanMode", {});
    call("toolu_plan2", "Write", { file_path: "/Users/p/.claude/plans/next.md", content: "# Next\n" });
    const changed = events.flatMap(event => event.type === "file_changes" ? event.files.map(file => file.path) : []);
    expect(changed).toEqual(["/work/hello.txt"]);
  });

  it("reads what a Write's result says about the file: made, replaced with its old text given, or not said", async () => {
    const process = new FakeProcess();
    const engine = new ClaudeEngine({ spawn: async () => process });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("write the files");
    const write = (id: string, input: { file_path: string; content: string }, text: string, data?: Record<string, unknown>) => {
      process.emit({ type: "assistant", message: { id: `msg-${id}`, role: "assistant", content: [{ type: "tool_use", id, name: "Write", input }] } });
      process.emit({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] },
        ...(data !== undefined ? { tool_use_result: data } : {}) });
    };
    // As Claude Code 2.1.321 reports a Write that made the file (recorded in fixtures/corpus/claude-code/create.jsonl).
    write("toolu_new", { file_path: "/work/new.txt", content: "cedar" }, "File created successfully at: /work/new.txt",
      { type: "create", filePath: "/work/new.txt", content: "cedar", structuredPatch: [], originalFile: null, userModified: false });
    // One over a file it read: the result gives the file's old text.
    write("toolu_over", { file_path: "/work/seed.txt", content: "blue\n" }, "The file /work/seed.txt has been updated successfully.",
      { type: "update", filePath: "/work/seed.txt", content: "blue\n", originalFile: "amber\n" });
    // One whose result says only that it updated the file.
    write("toolu_plain", { file_path: "/work/old.txt", content: "x\n" }, "The file /work/old.txt has been updated successfully.");
    const files = events.flatMap(event => event.type === "file_changes" ? event.files : []);
    expect(files).toEqual([
      { path: "/work/new.txt", op: "add", oldText: null, newText: "cedar" },
      { path: "/work/seed.txt", op: "update", oldText: "amber\n", newText: "blue\n" },
      { path: "/work/old.txt", op: "write" },
    ]);
  });

  it("returns a native Claude edit rule for just the requested project file and session", async () => {
    const engine = new ClaudeEngine({ cwd: "/project", agentTurns: true, spawn: async () => new FakeProcess() });
    const asks: Extract<OutsideAgentEvent, { type: "permission" }>[] = [];
    engine.onEvent(event => { if (event.type === "permission") asks.push(event); });
    await engine.send("update the cart");
    const input = { file_path: "/project/src/cart.js", content: "cart" };
    const result = engine.askPermission({ tool_name: "Write", input });
    expect(asks[0]?.allowsChatScope).toBe(true);
    engine.answer(asks[0]!.askId, "allow-session");
    await expect(result).resolves.toEqual({ behavior: "allow", updatedInput: input, updatedPermissions: [
      { type: "addRules", behavior: "allow", destination: "session", rules: [{ toolName: "Edit", ruleContent: "//project/src/cart.js" }] },
    ] });
    for (const file_path of ["/outside/cart.js", "/project/src/*.js", "/project/../other.js", "/project/[a].js", "relative.js"]) {
      const denied = engine.askPermission({ tool_name: "Edit", input: { file_path } });
      expect(asks.at(-1)?.allowsChatScope).toBeUndefined();
      engine.answer(asks.at(-1)!.askId, "allow-session");
      await expect(denied).resolves.toMatchObject({ behavior: "deny" });
    }
  });

  it("resumes the session in a new process after the old one ended", async () => {
    let first: FakeProcess | null = null;
    const spawned: Array<string | null> = [];
    const engine = new ClaudeEngine({ interruptGraceMs: 10, spawn: async ({ resume }) => {
      spawned.push(resume);
      const process = new FakeProcess();
      first ??= process;
      return process;
    } });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("hello");
    first!.emit({ type: "system", subtype: "init", session_id: "11111111-2222-3333-4444-555555555555", model: "claude-opus-5-5" });
    // The interrupt request goes in on the stream; with no answer in time the process is ended.
    await engine.interrupt();
    expect(first!.written.at(-1)).toMatchObject({ type: "control_request", request: { subtype: "interrupt" } });
    expect(first!.signals).toEqual(["SIGTERM"]);
    expect(events.find(event => event.type === "turn_completed")).toMatchObject({ status: "interrupted" });
    await engine.send("go on");
    expect(spawned).toEqual([null, "11111111-2222-3333-4444-555555555555"]);
  });

  it("names tools and reads usage without inventing numbers", () => {
    expect(claudeToolName("mcp__agenc_market__market_find")).toBe("mcp.agenc_market.market_find");
    expect(claudeToolName("Bash")).toBe("Bash");
    expect(resultUsage({ usage: { input_tokens: 3, output_tokens: 4 } })).toEqual({ inputTokens: 3, outputTokens: 4 });
    expect(resultUsage({})).toBeNull();
  });
});
