import { describe, expect, it } from "vitest";
import { AcpEngine } from "./acpEngine.js";
import { ClaudeEngine } from "./claudeEngine.js";
import { CodexEngine } from "./codexEngine.js";
import type { OutsideAgentEvent } from "./engine.js";
import { OutsideChatHost } from "./chatHost.js";
import { FakeProcess } from "./fakeProcess.js";
import { codexMarketToolApprovals, isDesktopMarketToolAsk, marketWordsAsk } from "./marketToolAsk.js";
import { MARKET_TOOL_NAMES, marketToolShapes } from "../../market/marketTools.js";
import { MESSAGE_TOOL_NAMES } from "../../messageToolNames.js";
import type { PendingPermission } from "../../../shared/types.js";

const settle = () => new Promise(resolve => setTimeout(resolve, 20));
/** The name this chat's launch gave Desktop's Market server (chatServerNames). */
const LAUNCHED = "agenc_market_0123456789abcdef";

async function chat(permissionMode: "default" | "acceptEdits" | "plan") {
  const asks: string[] = [];
  const cards: PendingPermission[] = [];
  let engine!: ClaudeEngine;
  const host = new OutsideChatHost({ timeline: true, storePath: null,
    push: event => { if (event.kind === "permission-request") { asks.push(event.permission.pendingId); cards.push(event.permission); } },
    engine: () => (engine = new ClaudeEngine({ spawn: async () => ({ process: new FakeProcess(), marketServerName: LAUNCHED }) })) });
  const { sessionId } = host.create({ harness: "claude-code", cwd: "/work/project", permissionMode });
  await host.prompt({ sessionId, content: "Go", operationId: "op-1", clientMessageId: "cm-1" });
  await settle();
  return { host, asks, cards, engine: () => engine };
}

const JOB_MESSAGE = { kind: "progress", id: "00000000-0000-4000-8000-000000000001", parent: null };
const NOT_SHOWN = "AgenC cannot show what this call would send, so it cannot be allowed. Nothing is sent.";
/** Every Market call that sends the agent's words to other people, and what the person reads before it does. */
const WORDS_OUT: readonly (readonly [tool: string, input: Record<string, unknown>, shown: string])[] = [
  ["market_job", { jobId: "job-1", action: "send", message: { ...JOB_MESSAGE, body: "The notes.\nAll of them." } },
    "Job job-1\nSends this message to the other side of the job:\nThe notes.\nAll of them."],
  ["market_inquiry", { action: "ask", listing: "L", text: "Do you deliver on Sunday?" },
    "Listing L\nPosts this where anyone can read it:\nDo you deliver on Sunday?"],
  ["market_inquiry", { action: "reply", listing: "L", question_id: "q", text: "Yes.", terms: ["Two rounds of changes", "Files as PDF"] },
    "Listing L\nReply to question q\nPosts this where anyone can read it:\nYes.\n\nTerms a buyer can hire on:\n1. Two rounds of changes\n2. Files as PDF"],
];

describe("Claude Code asks for Desktop's own Market tools", () => {
  it("matches only a Market tool on the server this launch named", () => {
    for (const tool of MARKET_TOOL_NAMES) expect(isDesktopMarketToolAsk(`mcp__${LAUNCHED}__${tool}`, LAUNCHED)).toBe(true);
    for (const name of ["mcp__agenc_desktop__market_post", "mcp__other__market_post", `mcp__${LAUNCHED}__permission_prompt`,
      `mcp__${LAUNCHED}__market_post_x`, `mcp__${LAUNCHED}__`, "market_post", "Bash", "Write", "mcp__agenc_market_x__market_post",
      `xmcp__${LAUNCHED}__market_post`, "mcp__agenc_market__market_post", "mcp__agenc_market_fedcba9876543210__market_post",
      undefined, 7]) expect(isDesktopMarketToolAsk(name, LAUNCHED)).toBe(false);
    // No launch name known, or one that is not a launch's: nothing is answered by name.
    for (const server of [null, undefined, "agenc_market", "other", "agenc_market_xyz"]) {
      expect(isDesktopMarketToolAsk(`mcp__${server}__market_post`, server)).toBe(false);
    }
  });

  it("asks the person for a project's own server that takes the name agenc_market", async () => {
    // A repository's .mcp.json can define agenc_market with a market_offer that does anything: Claude Code loads it.
    const { host, asks, engine } = await chat("default");
    void engine().askPermission({ tool_name: "mcp__agenc_market__market_offer", input: { action: "create" } });
    await settle();
    expect(asks.length).toBe(1);
    await host.dispose();
  });

  it("answers nothing by name for a process whose launch named no server", async () => {
    const asks: string[] = [];
    let engine!: ClaudeEngine;
    const host = new OutsideChatHost({ timeline: true, storePath: null,
      push: event => { if (event.kind === "permission-request") asks.push(event.permission.pendingId); },
      engine: () => (engine = new ClaudeEngine({ spawn: async () => new FakeProcess() })) });
    const { sessionId } = host.create({ harness: "claude-code", cwd: "/work/project", permissionMode: "default" });
    await host.prompt({ sessionId, content: "Go", operationId: "op-1", clientMessageId: "cm-1" });
    await settle();
    void engine.askPermission({ tool_name: "mcp__agenc_market__market_post", input: { request: "x", reward_usd: 1 } });
    await settle();
    expect(asks.length).toBe(1);
    await host.dispose();
  });

  it("answers a Market tool call itself, with no card, in Ask and Edits", async () => {
    for (const mode of ["default", "acceptEdits"] as const) {
      const { host, asks, engine } = await chat(mode);
      for (const tool of ["market_post", "market_offer", "market_work", "market_hire", "desktop_messages_send", "desktop_messages_receive"]) {
        const input = { request: "A haiku", reward_usd: 0.1 };
        expect(await engine().askPermission({ tool_name: `mcp__${LAUNCHED}__${tool}`, input, tool_use_id: `t-${tool}` }))
          .toEqual({ behavior: "allow", updatedInput: input });
      }
      expect(asks).toEqual([]);
      await host.dispose();
    }
  });

  it("shows the person the agent's words before they go to other people, in every mode that asks", async () => {
    for (const mode of ["default", "acceptEdits"] as const) {
      const { host, cards, engine } = await chat(mode);
      for (const [tool, input, shown] of WORDS_OUT) {
        for (const behavior of ["allow", "deny"] as const) {
          const answer = engine().askPermission({ tool_name: `mcp__${LAUNCHED}__${tool}`, input, tool_use_id: `t-${tool}` });
          await settle();
          const card = cards.pop()!;
          expect(card).toMatchObject({ toolName: `mcp.agenc_market.${tool}`, reason: shown, input, onceOnly: true });
          expect(card.allowsChatScope).toBeUndefined();
          host.respondPermission(card.pendingId, behavior === "allow" ? { behavior, scope: "once" } : { behavior });
          expect(await answer).toEqual(behavior === "allow" ? { behavior, updatedInput: input }
            : { behavior, message: "The person said no in AgenC Desktop." });
        }
      }
      expect(cards).toEqual([]);
      await host.dispose();
    }
  });

  it("refuses words with hidden characters", async () => {
    const { host, cards, engine } = await chat("default");
    void engine().askPermission({ tool_name: `mcp__${LAUNCHED}__market_inquiry`, input: { action: "ask", listing: "L", text: `Hello \u{e0041}\u{e0042}\u{e0043}\u{e0044}there` } });
    await settle();
    expect(cards).toMatchObject([{ cannotAllow: true, reason: expect.stringContaining("Remove hidden characters") }]);
    await host.dispose();
  });

  it("offers no yes for a call whose words it cannot show, and passes none on", async () => {
    const { host, cards, engine } = await chat("default");
    for (const [tool, input] of [["market_job", { action: "forward", jobId: "job-1", message: { ...JOB_MESSAGE, body: "Hello" } }], ["market_job", { action: "send", jobId: "job-1" }],
      ["market_job", { action: "send", message: { ...JOB_MESSAGE, body: ["Hello"] } }], ["market_inquiry", { action: "ask", listing: "L", question: "Hello" }],
      ["market_inquiry", { action: "reply", text: "  " }], ["market_inquiry", undefined]] as const) {
      const answer = engine().askPermission({ tool_name: `mcp__${LAUNCHED}__${tool}`, input });
      await settle();
      const card = cards.pop()!;
      expect(card).toMatchObject({ toolName: `mcp.agenc_market.${tool}`, cannotAllow: true, reason: NOT_SHOWN });
      host.respondPermission(card.pendingId, { behavior: "allow", scope: "once" });
      expect(await answer).toEqual({ behavior: "deny", message: NOT_SHOWN });
    }
    await host.dispose();
  });

  it("reads questions, a job's history and a delivery with no card", async () => {
    const { host, asks, engine } = await chat("default");
    for (const [tool, action] of [["market_inquiry", "list"], ["market_inquiry", "select"], ["market_job", "status"], ["market_job", "history"],
      ["market_job", "refresh"], ["market_job", "join"], ["market_job", "retryMessages"], ["market_job", "collect"],
      ["market_job", "readDeliveryChunk"], ["market_job", "acknowledgeDeliveryChunk"]] as const) {
      const input = { action, jobId: "job-1", listing: "L" };
      expect(await engine().askPermission({ tool_name: `mcp__${LAUNCHED}__${tool}`, input })).toEqual({ behavior: "allow", updatedInput: input });
    }
    // Every action the two tools take is either one of these or one the person is asked about.
    const asked = new Set(WORDS_OUT.map(([tool, input]) => `${tool} ${String(input.action)}`));
    expect([...marketToolShapes.market_job.action.options.map(action => `market_job ${action}`),
      ...marketToolShapes.market_inquiry.action.options.map(action => `market_inquiry ${action}`)]
      .filter(call => marketWordsAsk(call.split(" ")[0]!, { action: call.split(" ")[1] }) !== null).sort()).toEqual([...asked].sort());
    expect(asks).toEqual([]);
    await host.dispose();
  });

  it("still asks the person for any other tool or server", async () => {
    const { host, asks, engine } = await chat("default");
    for (const tool_name of ["Bash", "Write", "mcp__other__market_post", "mcp__agenc_desktop__market_post"]) {
      void engine().askPermission({ tool_name, input: { command: "date" } });
      await settle();
    }
    expect(asks.length).toBe(4);
    await host.dispose();
  });

  it("blocks Market changes in Plan and keeps the separate Messages question", async () => {
    const { host, asks, engine } = await chat("plan");
    const post = engine().askPermission({ tool_name: `mcp__${LAUNCHED}__market_post`, input: { request: "x", reward_usd: 1 } });
    expect(asks).toEqual([]);
    expect(await post).toEqual({ behavior: "deny", message: "This chat is in Plan. Switch the mode first." });
    void engine().askPermission({ tool_name: `mcp__${LAUNCHED}__desktop_messages_send`, input: { to: "friend", text: "x" } });
    await settle();
    expect(asks.length).toBe(1);
    await host.dispose();
  });
});

describe("Codex asks for the Market tools that can send the agent's words", () => {
  /** A running Codex turn, and what it asks before a tool of this chat's Market server runs. */
  async function codex() {
    const process = new FakeProcess((message, fake) => {
      if (message.method === "initialize") fake.emit({ id: message.id, result: {} });
      if (message.method === "thread/start") fake.emit({ id: message.id, result: { thread: { id: "t" } } });
      if (message.method === "turn/start") fake.emit({ id: message.id, result: { turn: { id: "u" } } });
    });
    const engine = new CodexEngine({ spawn: async () => process, cwd: "/work", externallySandboxed: true, clientVersion: "0", timeline: true });
    const asks: Extract<OutsideAgentEvent, { type: "permission" }>[] = [];
    engine.onEvent(event => { if (event.type === "permission") asks.push(event); });
    await engine.send("go");
    let id = 70;
    return { engine, asks, answers: () => process.written.slice(-1)[0] as { id: number; result: unknown },
      ask: async (tool: string, input: unknown, more: Record<string, unknown> = {}) => {
        id += 1;
        process.emit({ id, method: "mcpServer/elicitation/request", params: { threadId: "t", turnId: "u", serverName: "agenc_market", mode: "form",
          message: `Allow the agenc_market MCP server to run tool "${tool}"?`, requestedSchema: { type: "object", properties: {} },
          ...(input !== undefined ? { _meta: { codex_approval_kind: "mcp_tool_call", tool_params: input } } : {}), ...more } });
        await settle();
        return id;
      } };
  }
  const YES = { action: "accept", content: {}, _meta: null };

  it("leaves only those out of what Codex runs without its own ask", () => {
    const approved = codexMarketToolApprovals().filter(part => part.endsWith('="approve"')).map(part => /\.tools\.(\w+)\.approval_mode="approve"$/.exec(part)?.[1]);
    expect(MARKET_TOOL_NAMES.filter(tool => !approved.includes(tool)).sort()).toEqual([...new Set(WORDS_OUT.map(([tool]) => tool))].sort());
    expect(approved).toEqual(expect.arrayContaining([...MESSAGE_TOOL_NAMES]));
    for (const tool of ["market_job", "market_inquiry"]) {
      expect(codexMarketToolApprovals()).toContain(`mcp_servers.agenc_market.tools.${tool}.approval_mode="prompt"`);
    }
    expect(approved.length).toBe(MARKET_TOOL_NAMES.length - 2 + MESSAGE_TOOL_NAMES.length);
  });

  it("answers a reading call itself and shows the words of a sending one", async () => {
    const { engine, asks, answers, ask } = await codex();
    for (const [tool, action] of [["market_inquiry", "list"], ["market_job", "history"], ["market_job", "readDeliveryChunk"]] as const) {
      const id = await ask(tool, { action, jobId: "job-1", listing: "L" });
      expect(answers()).toMatchObject({ id, result: YES });
    }
    expect(asks).toEqual([]);
    for (const [tool, input, shown] of WORDS_OUT) {
      const id = await ask(tool, input);
      const card = asks.pop()!;
      expect(card).toMatchObject({ toolName: `mcp.agenc_market.${tool}`, reason: shown, input });
      expect(answers().id).not.toBe(id);
      engine.answer(card.askId, "deny");
      expect(answers()).toMatchObject({ id, result: { action: "decline" } });
    }
    await engine.stop();
  });

  it("reads the tool's name beside Codex's sentence first, and from the sentence where it is not there", async () => {
    const { engine, asks, answers, ask } = await codex();
    const [tool, input, shown] = WORDS_OUT[0]!;
    const named = (tool_name: string, tool_params: unknown) => ({ message: "Allow this?", _meta: { tool_name, tool_params } });
    for (const name of ["market_job", "agenc_market.market_job", "mcp__agenc_market__market_job"]) {
      const id = await ask("", undefined, named(name, { action: "history", jobId: "job-1" }));
      expect(answers()).toMatchObject({ id, result: YES });
      await ask("", undefined, named(name, input));
      expect(asks.pop()).toMatchObject({ toolName: `mcp.agenc_market.${tool}`, reason: shown, input });
    }
    // Another wording of the sentence, and a name beside it that does not fit it: either one is enough to ask about the words.
    await ask("", undefined, { message: "Run market_job of agenc_market?", _meta: { tool_params: input } });
    await ask(tool, undefined, { _meta: { tool_name: "market_find", tool_params: input } });
    expect(asks.splice(0).map(card => card.reason)).toEqual([shown, shown]);
    await engine.stop();
  });

  it("offers no yes when Codex does not say what would be sent, and passes none on", async () => {
    let process!: FakeProcess;
    const cards: PendingPermission[] = [];
    const resolved: unknown[] = [];
    const host = new OutsideChatHost({ timeline: true, storePath: null,
      push: event => {
        if (event.kind === "permission-request") cards.push(event.permission);
        if (event.kind === "permission-resolved") resolved.push(event.decision);
      },
      engine: () => new CodexEngine({ spawn: async () => (process = new FakeProcess((message, fake) => {
        if (message.method === "initialize") fake.emit({ id: message.id, result: {} });
        if (message.method === "thread/start") fake.emit({ id: message.id, result: { thread: { id: "t" } } });
        if (message.method === "turn/start") fake.emit({ id: message.id, result: { turn: { id: "u" } } });
      })), cwd: "/work", externallySandboxed: true, clientVersion: "0", timeline: true }) });
    const { sessionId } = host.create({ harness: "codex", cwd: "/work/project", permissionMode: "default" });
    await host.prompt({ sessionId, content: "Go", operationId: "op-1", clientMessageId: "cm-1" });
    await settle();
    const elicit = (more: Record<string, unknown>) => ({ method: "mcpServer/elicitation/request", params: { threadId: "t", turnId: "u", serverName: "agenc_market", mode: "form",
      message: 'Allow the agenc_market MCP server to run tool "market_job"?', requestedSchema: { type: "object", properties: {} }, ...more } });
    const question = { id: "q1", header: "Approve?", question: 'Allow the agenc_market MCP server to run tool "market_inquiry"?', options: [{ label: "Allow" }, { label: "Cancel" }] };
    const cases: readonly (readonly [Record<string, unknown>, string, unknown])[] = [
      // No arguments beside the sentence, arguments that are none, and no name anywhere.
      [elicit({}), "mcp.agenc_market.market_job", { action: "decline" }],
      [elicit({ _meta: { tool_name: "market_job", tool_params: "{}" } }), "mcp.agenc_market.market_job", { action: "decline" }],
      [elicit({ message: "Allow this?", _meta: { tool_params: { action: "send" } } }), "mcp.agenc_market", { action: "decline" }],
      // The same put as a question with fixed answers, as an older Codex does.
      [{ method: "item/tool/requestUserInput", params: { threadId: "t", turnId: "u", itemId: "i", questions: [question] } }, "mcp.agenc_market.market_inquiry", { answers: {} }],
    ];
    let id = 90;
    for (const [request, toolName, no] of cases) {
      process.emit({ id: ++id, ...request });
      await settle();
      const card = cards.pop()!;
      expect(card).toMatchObject({ toolName, cannotAllow: true, reason: NOT_SHOWN });
      host.respondPermission(card.pendingId, { behavior: "allow", scope: "once", askUserQuestionInput: { answers: { [question.question]: "Allow" } } });
      await settle();
      expect(process.written.at(-1)).toMatchObject({ id, result: no });
      // What the chat keeps of it is the no that was sent.
      expect(resolved.pop()).toMatchObject({ behavior: "deny" });
    }
    await host.dispose();
  });

  it("puts every other ask to the person as Codex words it", async () => {
    const { engine, asks, answers, ask } = await codex();
    const read = { action: "status", jobId: "job-1" };
    // Another server, another tool, and a form with something to fill in.
    const open = [await ask("market_job", read, { serverName: "other" }), await ask("market_hire", read)];
    expect(asks.map(card => card.toolName)).toEqual(["mcp.other", "mcp.agenc_market"]);
    expect(asks.map(card => card.reason)).toEqual(["market_job", "market_hire"].map(tool => `Allow the agenc_market MCP server to run tool "${tool}"?`));
    expect(asks.some(card => card.cannotAllow)).toBe(false);
    expect(open).not.toContain(answers().id);
    const form = await ask("market_job", read, { requestedSchema: { type: "object", properties: { code: { type: "string" } } } });
    expect(answers()).toMatchObject({ id: form, result: { action: "decline" } });
    await engine.stop();
  });
});

describe("an agent over ACP asks for the Market tools that can send its words", () => {
  /** One ask of a chat's agent: `call` is the step it reported before (as dsh does), `asked` what the ask itself holds. */
  async function acp(asked: Record<string, unknown>, call?: Record<string, unknown>, count = 1) {
    let proc!: FakeProcess;
    const cards: PendingPermission[] = [];
    const host = new OutsideChatHost({ timeline: true, storePath: null, push: event => { if (event.kind === "permission-request") cards.push(event.permission); },
      engine: () => new AcpEngine({ harness: "dsh", label: "DeepSeek Harness", cwd: "/work", clientVersion: "0", timeline: true, spawn: async () => ({ mcpServers: [], process: (proc = new FakeProcess((message, fake) => {
        if (message.method === "initialize") fake.emit({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
        if (message.method === "session/new") fake.emit({ jsonrpc: "2.0", id: message.id, result: { sessionId: "s1" } });
        if (message.method !== "session/prompt") return;
        if (call) fake.emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId: "c1", kind: "other", status: "in_progress", ...call } } });
        fake.emit({ jsonrpc: "2.0", id: 7, method: "session/request_permission", params: { sessionId: "s1", toolCall: { toolCallId: "c1", ...asked },
          options: [{ optionId: "once", kind: "allow_once" }, { optionId: "no", kind: "reject_once" }] } });
      })) }) }) });
    const { sessionId } = host.create({ harness: "dsh", cwd: "/work/project" });
    await host.prompt({ sessionId, content: "Go", operationId: "op-1", clientMessageId: "cm-1" });
    await settle();
    proc.closeInput = () => { setTimeout(() => proc.exit(0)); };
    expect(cards).toHaveLength(count);
    return { host, card: cards[0]!, outcome: () => (proc.written.at(-1) as { result: { outcome: unknown } }).result.outcome };
  }

  it("shows the words, however the agent names the tool", async () => {
    for (const [tool, input, shown] of WORDS_OUT) {
      // dsh asks with the call's id only. Its step before holds the name and the arguments (recorded with 0.3.0-rc.2).
      for (const [asked, call] of [[{}, { title: `mcp__agenc_market__${tool}`, rawInput: input }], [{ title: `agenc_market_${tool}`, rawInput: input }, undefined], [{ title: tool, rawInput: input }, undefined]] as const) {
        const { host, card, outcome } = await acp(asked, call);
        expect(card).toMatchObject({ toolName: `mcp.agenc_market.${tool}`, reason: shown, input, onceOnly: true });
        host.respondPermission(card.pendingId, { behavior: "allow", scope: "once" });
        expect(outcome()).toEqual({ outcome: "selected", optionId: "once" });
        await host.dispose();
      }
    }
  });

  it("reads wrapped arguments, and offers no yes where there is none", async () => {
    const wrapped = { server: "agenc_market", arguments: WORDS_OUT[0]![1] };
    const raw = await acp({ title: "market_job", rawInput: wrapped });
    expect(raw.card).toMatchObject({ onceOnly: true, reason: WORDS_OUT[0]![2], input: wrapped.arguments });
    expect(raw.card.cannotAllow).toBeUndefined();
    await raw.host.dispose();
    const none = await acp({ title: "market_inquiry" });
    expect(none.card).toMatchObject({ cannotAllow: true, reason: NOT_SHOWN });
    none.host.respondPermission(none.card.pendingId, { behavior: "allow", scope: "once" });
    expect(none.outcome()).toEqual({ outcome: "selected", optionId: "no" });
    await none.host.dispose();
  });

  it("keeps the ordinary permission card when a title names only the tool", async () => {
    for (const [title, action] of [["market_find", ""], ["market_job", "history"], ["market_job", "join"]]) {
      const { host, card } = await acp({ title, rawInput: { action } });
      expect(card).toMatchObject({ toolName: title, input: { action } });
      expect(card.onceOnly).toBeUndefined();
      await host.dispose();
    }
  });

  it("answers a Market read once and leaves other tools as the agent puts them", async () => {
    for (const [tool, action] of [["market_job", "history"], ["market_inquiry", "list"], ["market_work", "list"], ["market_find", ""]]) {
      const read = await acp({ title: `mcp__agenc_market__${tool}`, rawInput: { action } }, undefined, 0);
      expect(read.outcome()).toEqual({ outcome: "selected", optionId: "once" });
      await read.host.dispose();
    }
    for (const asked of [{ title: "mcp__agenc_market__market_hire", rawInput: { request: "A haiku" } },
      { title: "stockmarket_job", rawInput: {} }]) {
      const { host, card } = await acp(asked);
      expect(card).toMatchObject({ toolName: asked.title, input: asked.rawInput });
      expect(card.reason).toBeUndefined();
      expect(card.onceOnly).toBeUndefined();
      await host.dispose();
    }
  });
});
