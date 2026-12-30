import { afterEach, describe, expect, it, vi } from "vitest";
import type { PendingPermission, PermissionMode } from "../../../shared/types.js";
import { calls, marketServer, modes, reply, send } from "../../../../tests/helpers/market-words.js";
import { AcpEngine } from "./acpEngine.js";
import { ClaudeEngine } from "./claudeEngine.js";
import { CodexEngine } from "./codexEngine.js";
import { OutsideChatHost } from "./chatHost.js";
import { FakeProcess } from "./fakeProcess.js";

const agents = ["claude-code", "codex", "opencode", "dsh"] as const;
const launch = "agenc_market_0123456789abcdef";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const close of cleanups.splice(0)) await close();
});

async function chat(harness: typeof agents[number], mode: PermissionMode, answer: "allow" | "deny" | "wait" = "allow") {
  const cards: PendingPermission[] = [];
  const process = new FakeProcess(({ id, method }, cli) => {
    if (method === "initialize") cli.emit({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
    if (method === "session/new") cli.emit({ id, result: { sessionId: "s",
      modes: { currentModeId: mode === "plan" ? "plan" : "build", availableModes: [{ id: "plan" }, { id: "build" }] } } });
    if (method === "thread/start") cli.emit({ id, result: { thread: { id: "t" }, collaborationMode: { mode } } });
    if (method === "turn/start") cli.emit({ id, result: { turn: { id: "u" } } });
  });
  const common = { cwd: "/work", clientVersion: "0", timeline: true, externallySandboxed: true };
  const engine = harness === "claude-code" ? new ClaudeEngine({ ...common, spawn: async () => ({ process, marketServerName: launch }) })
    : harness === "codex" ? new CodexEngine({ ...common, spawn: async () => process })
    : new AcpEngine({ ...common, harness, label: harness, spawn: async () => ({ process, mcpServers: [] }) });
  const host = new OutsideChatHost({ timeline: true, storePath: null, engine: () => engine, push: event => {
    if (event.kind !== "permission-request") return;
    cards.push(event.permission);
    if (answer !== "wait") host.respondPermission(event.permission.pendingId, { behavior: answer, scope: "once" });
  } });
  // Codex Plan is its collaboration mode, separate from the permission chip.
  const permissionMode = harness === "codex" && mode === "plan" ? "default" : mode;
  const { sessionId } = host.create({ harness, cwd: "/work", permissionMode });
  await host.prompt({ sessionId, content: "Go", operationId: "op", clientMessageId: "cm" });
  await new Promise(resolve => setImmediate(resolve));
  const market = await marketServer(sessionId, id => host.marketChat(id));
  cleanups.push(async () => { process.exit(0); await host.dispose(); await market.close(); });
  let id = 0;
  async function adapter(tool: string, input: Record<string, unknown>) {
    if (engine instanceof ClaudeEngine) return (await engine.askPermission({ tool_name: `mcp__${launch}__${tool}`, input })).behavior === "allow";
    if (harness === "opencode") return true; // No MCP permission request.
    if (harness === "codex") {
      process.emit({ id: ++id, method: "mcpServer/elicitation/request", params: { threadId: "t", turnId: "u", serverName: "agenc_market",
        mode: "form", message: `Allow the agenc_market MCP server to run tool "${tool}"?`, requestedSchema: { type: "object", properties: {} },
        _meta: { tool_name: tool, tool_params: input } } });
      return (process.written.at(-1) as { result: { action: string } }).result.action === "accept";
    }
    process.emit({ jsonrpc: "2.0", id: ++id, method: "session/request_permission", params: { sessionId: "s",
      toolCall: { title: `mcp__agenc_market__${tool}`, rawInput: input },
      options: [{ optionId: "once", kind: "allow_once" }, { optionId: "no", kind: "reject_once" }] } });
    return (process.written.at(-1) as { result: { outcome: { optionId: string } } }).result.outcome.optionId === "once";
  }
  return { ...market, cards, host, adapter, sessionId, process };
}

describe.each(agents)("%s through the chat and Market server", harness => {
  it.each(modes)("%s counts cards and sends for history, send, ask and reply", async mode => {
    const { cards, adapter, call, writes, host, sessionId } = await chat(harness, mode);
    for (const [tool, input] of calls) {
      const before = cards.length, sent = writes.length;
      const read = input.action === "history";
      const ok = await adapter(tool, input) && (await call(tool, input)).ok;
      expect(ok).toBe(read || mode !== "plan");
      expect(writes.length - sent).toBe(Number(!read && mode !== "plan"));
      expect(cards.length - before).toBe(Number(!read && ["default", "acceptEdits"].includes(mode)));
      if (cards.length > before) {
        expect(cards.at(-1)?.reason).toContain("listing" in input ? input.listing : input.jobId);
        expect(cards.at(-1)?.reason).toContain("text" in input ? input.text.trim() : send.message.body);
        if (input === reply) expect(cards.at(-1)?.reason).toContain("1. One page");
      }
    }
    expect(host.marketChat(sessionId)?.mode).toBe(mode);
  });
});

it("consumes a yes once, even for two identical messages in a row", async () => {
  const { adapter, call, writes, cards } = await chat("claude-code", "default");
  expect(await adapter("market_job", send)).toBe(true);
  await call("market_job", send);
  expect(cards).toHaveLength(1);
  await call("market_job", send);
  expect(cards).toHaveLength(2);
  expect(writes).toEqual([send.message, send.message]);
});

it("matches text, job, listing, question and ordered terms, and expires a yes after two minutes", async () => {
  const { adapter, call, cards } = await chat("claude-code", "default");
  vi.useFakeTimers({ toFake: ["Date"] });
  await adapter("market_job", send);
  await call("market_job", { ...send, message: { ...send.message, body: "Changed." } });
  await call("market_job", { ...send, jobId: "job-2" });
  await adapter("market_inquiry", { ...reply, listing: "2".repeat(32) });
  await adapter("market_inquiry", { ...reply, question_id: "other" });
  await adapter("market_inquiry", { ...reply, terms: ["Another page"] });
  await call("market_inquiry", reply);
  expect(cards).toHaveLength(7);
  vi.setSystemTime(Date.now() + 120_001);
  await call("market_job", send);
  expect(cards).toHaveLength(8);
});

it.each(["the chat closes", "the agent gives up"])("sends nothing when %s before the answer, and ignores a late one", async end => {
  const { host, sessionId, call, writes, cards } = await chat("opencode", "default", "wait");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const agent = new AbortController();
  const pending = call("market_job", send, agent.signal).catch(() => ({ ok: false }));
  await vi.advanceTimersByTimeAsync(1);
  expect(cards).toHaveLength(1);
  if (end === "the chat closes") {
    const closing = host.remove(sessionId);
    await vi.advanceTimersByTimeAsync(2000);
    await closing;
  } else {
    agent.abort();
    await vi.advanceTimersByTimeAsync(1);
  }
  expect((await pending).ok).toBe(false);
  expect(host.respondPermission(cards[0]!.pendingId, { behavior: "allow" })).toBe(false);
  expect(writes).toEqual([]);
});

it.each(["opencode", "claude-code"] as const)("%s's card waits for a person who comes back an hour later", async harness => {
  const { host, call, writes, cards, adapter } = await chat(harness, "default", "wait");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const pending = adapter("market_job", send).then(yes => yes ? call("market_job", send) : { ok: false });
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(cards).toHaveLength(1);
  expect(writes).toEqual([]);
  expect(host.respondPermission(cards[0]!.pendingId, { behavior: "allow", scope: "once" })).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect((await pending).ok).toBe(true);
  expect(cards).toHaveLength(1);
  expect(writes).toEqual([send.message]);
});

it("reads the review record in Plan", async () => {
  const { call, cards } = await chat("codex", "plan");
  expect(await call("market_review", { job_id: "one", action: "record" })).toMatchObject({ ok: true, review_record: { entries: [] } });
  expect(cards).toEqual([]);
});

it("refuses a late change after Stop but still reads history", async () => {
  const { call, host, sessionId } = await chat("opencode", "default");
  await host.cancel({ sessionId, operationId: "op" });
  expect(await call("market_job", { action: "join", jobId: "one" })).toEqual({
    ok: false, message: "This agent's connection to Market was closed, so nothing was sent.",
  });
  expect((await call("market_job", { action: "history", jobId: "one" })).ok).toBe(true);
});

it("rechecks the turn after the person answers the words card", async () => {
  const current = { mode: "default" as const, turn: {} as object | undefined, ask: async () => {
    current.turn = undefined;
    return true;
  } };
  const market = await marketServer("chat", () => current);
  cleanups.push(market.close);
  expect(await market.call("market_job", send)).toEqual({
    ok: false, message: "This agent's connection to Market was closed, so nothing was sent.",
  });
  expect(market.writes).toEqual([]);
});

it("refuses every change when Codex reports Plan, including calls with no adapter ask", async () => {
  const { call, cards, writes } = await chat("codex", "plan");
  for (const [name, args] of [
    ["market_job", send], ["market_job", { action: "retryMessages", jobId: "one" }],
    ["market_inquiry", reply], ["market_work", { action: "claim" }], ["market_offer", { action: "create" }],
    ["market_post", { request: "A draft", reward_usd: 2 }], ["market_hire", { service: reply.listing, request: "A draft" }],
    ["market_review", { job_id: "one", action: "approve" }],
  ] as const) expect(await call(name, args)).toEqual({ ok: false, message: "This chat is in Plan. Switch the mode first." });
  expect(cards).toEqual([]);
  expect(writes).toEqual([]);
});

it("rejects invisible job and public words and terms before asking", async () => {
  const { call, cards, writes } = await chat("opencode", "default");
  const hidden = "שלום a\u200eb";
  for (const [name, args] of [["market_job", { ...send, message: { ...send.message, body: hidden } }],
    ["market_inquiry", { ...reply, text: hidden }], ["market_inquiry", { ...reply, terms: ["ok", hidden] }]] as const) {
    expect(await call(name, args)).toMatchObject({ ok: false, message: expect.stringContaining("Remove hidden characters") });
  }
  expect(cards).toEqual([]);
  expect(writes).toEqual([]);
});

it("keeps a yes in its own chat and consumes it atomically", async () => {
  const first = await chat("claude-code", "default");
  const second = await chat("opencode", "default", "deny");
  await first.adapter("market_job", send);
  expect((await second.call("market_job", send)).ok).toBe(false);
  expect(second.cards).toHaveLength(1);
  expect(second.writes).toEqual([]);
  await Promise.all([first.call("market_job", send), first.call("market_job", send)]);
  expect(first.cards).toHaveLength(2);
  expect(first.writes).toHaveLength(2);
});

it("rechecks Codex's live collaboration mode after a direct card", async () => {
  const { process, cards, host, call, writes } = await chat("codex", "default", "wait");
  const pending = call("market_job", send);
  await vi.waitFor(() => expect(cards).toHaveLength(1));
  process.emit({ method: "thread/settings/updated", params: { threadId: "t", threadSettings: { collaborationMode: { mode: "plan" } } } });
  host.respondPermission(cards[0]!.pendingId, { behavior: "allow" });
  expect(await pending).toEqual({ ok: false, message: "This chat is in Plan. Switch the mode first." });
  expect(writes).toEqual([]);
});
