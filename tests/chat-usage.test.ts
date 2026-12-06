import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AcpEngine } from "../src/main/outsideAgents/chat/acpEngine.js";
import { OutsideChatHost } from "../src/main/outsideAgents/chat/chatHost.js";
import { ClaudeEngine, resultUsage } from "../src/main/outsideAgents/chat/claudeEngine.js";
import { CodexEngine } from "../src/main/outsideAgents/chat/codexEngine.js";
import { FakeProcess } from "../src/main/outsideAgents/chat/fakeProcess.js";
import { PiEngine } from "../src/main/outsideAgents/chat/piEngine.js";
import { antigravityWindows, claudeWindows, codexAccountWindows, hermesWindows } from "../src/main/outsideAgents/chat/planLimits.js";
import { acpReplay, claudeReplay } from "../src/main/outsideAgents/chat/replay.js";
import { coreChatContext } from "../src/renderer/src/chatContext.js";
import { ChatContextRing, PlanWindowList } from "../src/renderer/src/components/ChatUsage.js";
import { createRendererState, rendererReducer } from "../src/renderer/src/store.js";
import { readCliPlanWindows, supportsAgyUsage } from "../src/main/outsideAgents/cliPlanWindows.js";
import { timelineSideEvent } from "../src/main/turn-notification.js";
import type { UiTurnEvent } from "../src/shared/types.js";

const fixtureDir = new URL("../src/main/outsideAgents/chat/fixtures/", import.meta.url);
const lines = (name: string, base = fixtureDir) => readFileSync(new URL(name, base), "utf8").trim().split("\n").map(line => JSON.parse(line));
const codex = lines("codex-usage.jsonl")[0].result;
const claude = lines("claude-usage.jsonl");
const recordedWindow = { id: "codex/primary", label: "7 day", usedPercent: 15, resetsAt: 1795459227000 };
const send = { content: "OK", operationId: "op", clientMessageId: "message" };

describe("what the agents reported", () => {
  it("reads an account without prompting and preserves distinct buckets on a Codex update", async () => {
    const cli = new FakeProcess((m, proc) => {
      if (m.method === "account/rateLimits/read") proc.emit({ id: m.id, result: codex });
      if (m.method === "initialize" || m.method === "model/list" || m.method === "config/read") proc.emit({ id: m.id, result: {} });
    });
    const host = new OutsideChatHost({ storePath: null, timeline: true, push: () => {}, engine: () =>
      new CodexEngine({ cwd: "/work", spawn: async () => cli, clientVersion: "test", externallySandboxed: true }) });
    const { sessionId } = host.create({ harness: "codex", cwd: "/work" });
    await host.models(sessionId);
    expect(host.state(sessionId)?.planWindows).toEqual([recordedWindow]);
    expect(cli.written).not.toContainEqual(expect.objectContaining({ method: "turn/start" }));
    const update = (limitId: string, usedPercent: number | null) => cli.emit({ method: "account/rateLimits/updated", params: {
      rateLimits: { limitId, primary: usedPercent === null ? null : { usedPercent, windowDurationMins: 300 } },
    } });
    update("research", 0);
    expect(host.state(sessionId)?.planWindows).toEqual([recordedWindow, { id: "research/primary", label: "research · 5 hour", usedPercent: 0 }]);
    update("codex", null);
    expect(host.state(sessionId)?.planWindows).toHaveLength(2);
    await host.models(sessionId);
    await new Promise(resolve => setImmediate(resolve));
    expect(host.state(sessionId)?.planWindows).toEqual([recordedWindow]);
    cli.emit({ method: "account/updated", params: { authMode: null, planType: null } });
    expect(host.state(sessionId)?.planWindows).toBeUndefined();
    cli.exit(0);
    await host.dispose();
  });

  it("attributes the Codex context count only to the owning thread", async () => {
    const notice = lines("codex-model-pick.jsonl").find(row => row.method === "thread/tokenUsage/updated");
    const cli = new FakeProcess((m, proc) => {
      if (m.id != null) proc.emit({ id: m.id, result: {} });
    });
    const engine = new CodexEngine({ threadId: notice.params.threadId, cwd: "/work", spawn: async () => cli,
      clientVersion: "test", externallySandboxed: true });
    const counts: Array<number | undefined> = [];
    engine.onEvent(event => { if (event.type === "usage") counts.push(event.usage.contextTokens); });
    await engine.models();
    cli.emit(notice);
    cli.emit({ ...notice, params: { ...notice.params, threadId: "different-thread" } });
    expect(counts).toEqual([24321]);
    cli.exit(0);
  });

  it("restores Claude account usage before a new turn after restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chat-usage-restart-"));
    const cli = claudeReplay(claude);
    const options = { storePath: join(dir, "chats.json"), timeline: true, push: () => {},
      engine: () => new ClaudeEngine({ spawn: async () => cli }) };
    const host = new OutsideChatHost(options);
    try {
      const { sessionId } = host.create({ harness: "claude-code", cwd: "/work" });
      await host.prompt({ ...send, sessionId });
      await new Promise(resolve => setImmediate(resolve));
      const windows = host.state(sessionId)?.planWindows;
      expect(windows?.[0]?.usedPercent).toBe(61);
      cli.exit(0);
      await host.dispose();
      const reopened = new OutsideChatHost(options);
      expect(reopened.state(sessionId)?.planWindows).toEqual(windows);
      await reopened.dispose();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("keeps the last Claude call separate from turn totals across tool calls", async () => {
    const cli = claudeReplay(claude);
    const host = new OutsideChatHost({ storePath: null, timeline: true, push: () => {}, engine: () => new ClaudeEngine({ spawn: async () => cli }) });
    const { sessionId } = host.create({ harness: "claude-code", cwd: "/work" });
    await host.prompt({ ...send, sessionId });
    await new Promise(resolve => setImmediate(resolve));
    expect(host.state(sessionId)).toMatchObject({ contextUsage: { tokens: 3676, window: 1000000, mark: "reported" },
      planWindows: [{ label: "7 day", usedPercent: 61, resetsAt: 1795215600000 }] });
    const multi = lines("claude-timeline.jsonl").at(-1);
    const usage = resultUsage(multi);
    expect(usage?.contextTokens).toBe(36881);
    expect(usage?.inputTokens).toBe(141544);
    expect(resultUsage({ ...multi, usage: { input_tokens: 200, output_tokens: 2 } })?.contextTokens).toBeUndefined();
    cli.exit(0);
    await host.dispose();
  });

  it("uses OpenCode's recorded ACP context and keeps it out of per-turn billing", async () => {
    const cli = acpReplay(lines("acp-opencode-turn.jsonl"));
    const host = new OutsideChatHost({ storePath: null, timeline: true, push: () => {}, engine: () => new AcpEngine({
      harness: "opencode", cwd: "/work/project", label: "OpenCode", clientVersion: "0", spawn: async () => ({ process: cli, mcpServers: [] }),
    }) });
    const { sessionId } = host.create({ harness: "opencode", cwd: "/work/project" });
    await host.prompt({ ...send, sessionId });
    await new Promise(resolve => setImmediate(resolve));
    expect(host.state(sessionId)?.contextUsage).toEqual({ tokens: 8733, window: 200000, mark: "reported" });
    expect(host.turns(sessionId).at(-1)?.usage).toMatchObject({ input: 541, output: 14, mark: "reported" });
    expect(host.state(sessionId)?.planWindows).toBeUndefined();
    cli.exit(0);
    await host.dispose();
  });

  it("reads older Gemini turn totals without claiming a context size or an account limit", async () => {
    const cli = new FakeProcess((m, proc) => {
      const result = m.method === "initialize" ? { protocolVersion: 1, agentCapabilities: {} }
        : m.method === "session/new" ? { sessionId: "gemini-test" }
        : { stopReason: "end_turn", _meta: { quota: { token_count: { input_tokens: 8461, output_tokens: 9 } } } };
      proc.emit({ id: m.id, result });
    });
    const host = new OutsideChatHost({ storePath: null, timeline: true, push: () => {}, engine: () => new AcpEngine({
      timeline: true, harness: "gemini", cwd: "/work", label: "Gemini CLI", clientVersion: "0",
      spawn: async () => ({ process: cli, mcpServers: [] }),
    }) });
    const { sessionId } = host.create({ harness: "gemini", cwd: "/work" });
    await host.prompt({ ...send, sessionId });
    await new Promise(resolve => setImmediate(resolve));
    expect(host.turns(sessionId).at(-1)?.usage).toMatchObject({ input: 8461, output: 9, mark: "reported" });
    expect(host.state(sessionId)?.contextUsage).toBeUndefined();
    expect(host.state(sessionId)?.planWindows).toBeUndefined();
    cli.exit(0);
    await host.dispose();
  });

  it("uses Pi's current estimate and clears it after compaction, independently of session totals", async () => {
    const stats = lines("pi-usage.jsonl")[0].data;
    let tokens: number | null = stats.contextUsage.tokens;
    const cli = new FakeProcess((m, proc) => {
      const data = m.type === "get_state" ? { sessionId: "pi-session" }
        : m.type === "get_session_stats" ? { ...stats, contextUsage: { ...stats.contextUsage, tokens } } : {};
      proc.emit({ id: m.id, type: "response", success: true, data });
      if (m.type === "prompt") proc.emit({ type: "agent_settled", aborted: false });
    });
    const host = new OutsideChatHost({ storePath: null, timeline: true, push: () => {}, engine: () => new PiEngine({ timeline: true, spawn: async () => cli }) });
    const { sessionId } = host.create({ harness: "pi", cwd: "/work" });
    await host.models(sessionId);
    expect(host.state(sessionId)?.contextUsage).toEqual({ tokens: 0, window: 200000, mark: "estimated" });
    tokens = 250;
    await host.prompt({ ...send, sessionId });
    await new Promise(resolve => setImmediate(resolve));
    expect(host.state(sessionId)?.contextUsage).toEqual({ tokens: 250, window: 200000, mark: "estimated" });
    stats.tokens.total = 83000;
    tokens = null;
    await host.prompt({ ...send, operationId: "second", clientMessageId: "second", sessionId });
    await new Promise(resolve => setImmediate(resolve));
    expect(host.state(sessionId)?.contextUsage).toBeUndefined();
    cli.exit(0);
    await host.dispose();
  });

  it("uses Antigravity's own groups and skips a disabled bucket", () => {
    expect([null, "1.1.10", "1.1.11", "antigravity 1.5.10"].map(supportsAgyUsage)).toEqual([false, false, true, true]);
    const data = { groups: [{ name: "Gemini", buckets: [
      { id: "weekly", window: "weekly", remaining_fraction: 0.75, reset_time: "2026-11-20T08:00:00Z" },
      { id: "five-hour", disabled: true, remaining_fraction: 0 },
    ] }] };
    expect(antigravityWindows({ status: "SUCCESS", command: { name: "usage", data } })).toEqual([
      { id: "weekly", label: "Gemini · weekly", usedPercent: 25, resetsAt: Date.UTC(2026, 10, 20, 8) },
    ]);
    expect(antigravityWindows({ status: "SUCCESS", response: "25% used" })).toEqual([]);
  });

  it.skipIf(process.platform !== "linux" || !existsSync("/usr/bin/bwrap"))("reads Hermes through the confined account command", async () => {
    const home = mkdtempSync(join(tmpdir(), "agenc-test-hermes-"));
    try {
      const bin = join(home, ".hermes", "hermes");
      mkdirSync(join(home, ".hermes"));
      writeFileSync(bin, `#!/bin/sh
[ "$#" -eq 2 ] && [ "$1" = usage ] && [ "$2" = --json ] || exit 1
echo '{"provider":"anthropic","windows":[{"label":"Weekly","used_percent":27}]}'
`, { mode: 0o700 });
      const windows = await readCliPlanWindows({
        tmpRoot: home, home, walletSocketDir: join(home, "wallet"), userDataPath: join(home, "desktop"),
        baseEnv: () => ({ HOME: home, PATH: "/bin" }),
        detect: async id => ({ id, path: bin, installed: true, label: "Hermes", version: null }),
      }, "hermes");
      expect(windows).toEqual([{ id: "anthropic/0", label: "anthropic · Weekly", usedPercent: 27 }]);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it.skipIf(process.platform !== "linux" || !existsSync("/usr/bin/bwrap"))("never asks Antigravity CLI for /usage: Desktop cannot tell a consumer Google plan from a business one", async () => {
    const home = mkdtempSync(join(tmpdir(), "agenc-test-agy-"));
    try {
      mkdirSync(join(home, ".gemini"));
      const bin = join(home, ".gemini", "agy");
      const usage = { status: "SUCCESS", command: { name: "usage", data: { groups: [{ name: "Gemini", buckets: [{ id: "weekly", window: "weekly", remaining_fraction: 0.75 }] }] } } };
      writeFileSync(bin, `#!/bin/sh\necho '${JSON.stringify(usage)}'\n`, { mode: 0o700 });
      const windows = await readCliPlanWindows({
        tmpRoot: home, home, walletSocketDir: join(home, "wallet"), userDataPath: join(home, "desktop"),
        baseEnv: () => ({ HOME: home, PATH: "/bin", GEMINI_API_KEY: "test-key" }),
        detect: async id => ({ id, path: bin, installed: true, label: "Antigravity CLI", version: "1.5.10" }),
      }, "antigravity");
      expect(windows).toEqual([]);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it("keeps absent and unquantified limits distinct from a reported zero", () => {
    expect(codexAccountWindows({})).toEqual([]);
    expect(codexAccountWindows({ rateLimits: { individualLimit: { remainingPercent: 83, resetsAt: 5000 } } }))
      .toEqual([{ id: "codex/individual", label: "Spend limit", usedPercent: 17, resetsAt: 5000000 }]);
    expect(resultUsage({ usage: { output_tokens: 10 } })).toEqual({ outputTokens: 10 });
    expect(claudeWindows({ status: "allowed", rateLimitType: "five_hour" })).toEqual([]);
    expect(claudeWindows({ rateLimitType: "five_hour", resetsAt: 1234, surpassedThreshold: 0.5 }))
      .toEqual([{ id: "five_hour", label: "5 hour", resetsAt: 1234000 }]);
    expect(hermesWindows({ provider: "anthropic", windows: [{ label: "Weekly", used_percent: 0, resets_at: "2026-09-19T21:00:00+00:00" }] }))
      .toEqual([{ id: "anthropic/0", label: "anthropic · Weekly", usedPercent: 0, resetsAt: Date.UTC(2026, 8, 19, 21) }]);
    expect(hermesWindows({ windows: [] })).toEqual([]);
  });
});

describe("the chat context bar", () => {
  const report = lines("tlcore-turns.jsonl", new URL("./fixtures/tl-caps/", import.meta.url))
    .map(row => row.wire && timelineSideEvent(row.wire, { timeline: true })).filter(row => row?.event.type === "turn_usage").at(-1)!;
  function observe(events: UiTurnEvent[]) {
    let state = rendererReducer(createRendererState(), { type: "promptSubmitted", sessionId: "s", operationId: "op", clientMessageId: "c",
      itemId: "u", content: "hi", submittedAt: 1 });
    for (const [n, event] of events.entries()) state = rendererReducer(state, { type: "ipc", receivedAt: n + 2, event: {
      kind: "turn-event", sessionId: "s", operationId: "op", turnId: report.turnId, event,
    } });
    return state.liveContext.s;
  }
  it("feeds a tool-free turn report to the bar as an estimate and prefers a measured call", () => {
    const usage = coreChatContext("deepseek-flash", "deepseek", null, observe([report.event]));
    expect(usage).toMatchObject({ tokens: 16028, mark: "estimated" });
    expect(usage?.window).toBeGreaterThan(0);
    expect(observe([{ type: "tool_call", callId: "a", toolName: "read", input: {} }, report.event])).toBeUndefined();
    const measured = observe([{ type: "context_usage", promptTokens: 70, totalTokens: 75, model: "deepseek-flash", provider: "deepseek",
      eventId: "call", sequence: 1 }, report.event]);
    expect(coreChatContext("deepseek-flash", "deepseek", null, measured)).toMatchObject({ tokens: 75, mark: "reported" });
    expect(coreChatContext("different", "deepseek", null, measured)).toBeNull();
    expect(coreChatContext("deepseek-flash", "deepseek", null, measured, {
      phase: "completed", permissionRequestIds: [], elicitationRequestIds: [],
      lastOutcome: { outcome: "completed", turnId: "newer-turn", finishedAt: 4 },
    })).toBeNull();
  });

  it("draws the context as a ring with its numbers and provenance, and never fills it for missing capacity", () => {
    const html = (usage: Parameters<typeof ChatContextRing>[0]["usage"], onOpen?: () => void) =>
      renderToStaticMarkup(createElement(ChatContextRing, { usage, onOpen }));
    expect(html(null)).toContain("Context not reported");
    expect(html(null)).toContain('data-mark="none"');
    expect(html(null)).not.toContain("data-tokens");
    // No window: the ring stays empty rather than claiming a share of a window nobody reported.
    expect(html({ mark: "reported", tokens: 7 })).not.toContain("chat-context-value");
    expect(html({ mark: "reported", tokens: 7 })).not.toContain("data-window");
    expect(html({ mark: "estimated", tokens: 0, window: 100 })).toContain('data-tokens="0"');
    expect(html({ mark: "reported", tokens: 25, window: 100 })).toContain('stroke-dashoffset="75"');
    expect(html({ mark: "reported", tokens: 81_400, window: 1_000_000 })).toContain("Context 81.4K of 1M, 8%");
    expect(html({ mark: "reported", tokens: 80, window: 100 })).toContain("chat-context-ring warning");
    expect(html({ mark: "reported", tokens: 95, window: 100 })).toContain("chat-context-ring critical");
    expect(html({ mark: "estimated", tokens: 9900, window: 15000 })).toContain("estimated");
    // The ring opens Session context only when there is one to open.
    expect(html({ mark: "reported", tokens: 25, window: 100 })).not.toContain("<button");
    expect(html({ mark: "reported", tokens: 25, window: 100 }, () => {})).toContain('<button type="button" class="chat-context"');
    // With the look its label is the header tools' tooltip, not the system's.
    const tip = renderToStaticMarkup(createElement(ChatContextRing, { usage: { mark: "reported", tokens: 25, window: 100 }, onOpen: () => {}, tooltip: true }));
    expect(tip).toContain('<span class="pane-name" aria-hidden="true">Context 25 of 100, 25%</span>');
    expect(tip).not.toContain("title=");
    const limits = renderToStaticMarkup(createElement(PlanWindowList, { windows: [recordedWindow, { id: "unknown", label: "Secondary", resetsAt: 1234000 }] }));
    expect(limits.match(/<meter/g)).toHaveLength(1);
    expect(limits).toContain("15% used");
    expect(limits).toContain("Not reported");
  });
});
