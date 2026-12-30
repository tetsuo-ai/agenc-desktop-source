import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IpcEvent } from "../../../shared/types.js";
import { OutsideChatHost, isOutsideSessionId, type OpenInCli } from "./chatHost.js";
import { askEndedWithoutAnswer } from "../../../shared/askOutcome.js";
import { markComposerRequest } from "../../messageChat.js";
import { AcpEngine } from "./acpEngine.js";
import { FakeProcess } from "./fakeProcess.js";
import {
  Emitter, type OutsideAgentEngine, type OutsideAgentEvent, type OutsideHistoryTurn, type OutsideModelCatalog, type OutsideModelChoice,
  type PermissionAnswer,
} from "./engine.js";

class FakeEngine implements OutsideAgentEngine {
  readonly events = new Emitter<OutsideAgentEvent>();
  readonly sent: string[] = [];
  readonly answers: Array<[string, PermissionAnswer]> = [];
  interrupted = 0;
  stopped = 0;
  busy = false;
  agentSessionId: string | null = null;
  constructor(readonly harness: import("../../../shared/outsideAgents.js").OutsideAgentId) {}
  onEvent(listener: (event: OutsideAgentEvent) => void) { return this.events.on(listener); }
  async send(text: string) { this.sent.push(text); this.busy = true; }
  answer(askId: string, answer: PermissionAnswer) { this.answers.push([askId, answer]); this.events.emit({ type: "permission_closed", askId }); return true; }
  async interrupt() { this.interrupted += 1; this.events.emit({ type: "turn_completed", turnId: "x", status: "interrupted" }); }
  async stop() { this.stopped += 1; }
  emit(event: OutsideAgentEvent) { this.events.emit(event); }
  choices: Array<OutsideModelChoice | null> = [];
  setChoice(choice: OutsideModelChoice | null) { this.choices.push(choice); }
  catalog: OutsideModelCatalog = { harness: "codex", models: [], source: "documented", offersDefault: true };
  listed = 0;
  async models() { this.listed += 1; return this.catalog; }
  turns: OutsideHistoryTurn[] | null = null;
  get history(): (() => Promise<readonly OutsideHistoryTurn[]>) | undefined {
    return this.turns === null ? undefined : async () => this.turns ?? [];
  }
}

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function setup(storePath: string | null = null, extra: { timeline?: boolean; openInCli?: OpenInCli; history?: OutsideHistoryTurn[][]; catalog?: OutsideModelCatalog;
  dshLogin?: (signedIn: boolean) => void;
  signInChanged?: (harness: string) => void } = {}) {
  const pushed: IpcEvent[] = [];
  const engines: FakeEngine[] = [];
  const made: Array<{ harness: string; agentSessionId: string | null }> = [];
  const host = new OutsideChatHost({ push: event => pushed.push(event), storePath, timeline: extra.timeline ?? false,
    ...(extra.openInCli !== undefined ? { openInCli: extra.openInCli } : {}),
    ...(extra.dshLogin && { dshLogin: extra.dshLogin }),
    ...(extra.signInChanged !== undefined ? { signInChanged: extra.signInChanged } : {}),
    engine: chat => {
      made.push(chat);
      const engine = new FakeEngine(chat.harness);
      // Codex gives its thread back; each engine made answers with the next recorded history.
      if (chat.harness === "codex" && extra.history !== undefined) engine.turns = extra.history[Math.min(engines.length, extra.history.length - 1)] ?? [];
      if (extra.catalog !== undefined) engine.catalog = extra.catalog;
      engines.push(engine);
      return engine;
    } });
  return { host, pushed, engines, made };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const prompt = (sessionId: string, content: string, n = 1) => ({ sessionId, content, operationId: `op-${n}`, clientMessageId: `cm-${n}` });

describe("outside chat host", () => {
  it("cancels the idle draft synchronously before sending an accepted local turn", async () => {
    const { host, engines } = setup(null, { timeline: true });
    const { sessionId } = host.create({ harness: "claude-code", cwd: "/fixture" });
    await host.prompt(prompt(sessionId, "Arrange a meeting"));
    const engine = engines[0]!;
    engine.emit({ type: "turn_completed", status: "completed", turnId: "t1" });
    const starts: { id: string; sent: string[] }[] = [];
    host.setMessagesControls({
      holds: id => id === sessionId, close() {}, disconnect() {},
      starting(id) { starts.push({ id, sent: [...engine.sent] }); },
    });

    expect((await host.prompt(prompt(sessionId, " ", 2))).accepted).toBe(false);
    engine.emit({ type: "agent_turn_started", turnId: "background", reason: "child_finished" });
    expect((await host.prompt(prompt(sessionId, "Too soon", 3))).accepted).toBe(false);
    engine.emit({ type: "turn_completed", status: "completed", turnId: "background" });
    expect(starts).toEqual([]);

    const admission = host.prompt(prompt(sessionId, "Try Friday", 4));
    expect(starts).toEqual([{ id: sessionId, sent: ["Arrange a meeting"] }]);
    expect((await admission).accepted).toBe(true);
    expect(engine.sent).toEqual(["Arrange a meeting", "Try Friday"]);
    await host.dispose();
  });

  it("uses only fresh human input for Messages and keeps the idle answer out of the engine and history", async () => {
    const { host, engines, pushed } = setup(null, { timeline: true });
    const { sessionId } = host.create({ harness: "codex", cwd: "/fixture" });
    let allowed = true;
    const starting = vi.fn();
    host.setMessagesControls({ holds: id => allowed && id === sessionId, starting, close() {}, disconnect() {} });
    const composerText = "Discuss a meeting time";
    const request = { ...prompt(sessionId, composerText + "\n\nAttached file: /fixture/chart"), composerText };
    const replies: IpcEvent[] = [];
    markComposerRequest(request, e => replies.push(e));
    await host.prompt(request, undefined, "Previous conversation");
    expect(starting).toHaveBeenCalledWith(sessionId, true);
    const engine = engines[0]!;
    engine.emit({ type: "message", messageId: "a1", text: "Peer text" });
    expect(host.messageGoal(sessionId)).toBe(composerText);
    expect(host.messageGoal("other")).toBeUndefined();
    host.showMessageReply(sessionId, "Too early");
    engine.emit({ type: "turn_completed", status: "completed", turnId: "t1" });
    expect(host.messageGoal(sessionId)).toBeUndefined();
    const entries = structuredClone(host.transcript(sessionId));
    const count = pushed.length;
    host.showMessageReply(sessionId, "Tuesday works.", true);
    allowed = false;
    host.showMessageReply(sessionId, "Too late");
    expect(replies).toEqual([{ kind: "message-reply", sessionId, text: "Tuesday works.", idlePaused: true }]);
    expect(pushed).toHaveLength(count);
    expect(host.transcript(sessionId)).toEqual(entries);
    expect(JSON.stringify(host.turns(sessionId))).not.toContain("Tuesday works.");
    expect(engine.sent).toEqual(["Previous conversation\n\n" + request.content]);
    engine.emit({ type: "agent_turn_started", turnId: "background", reason: "child_finished" });
    expect(host.messageGoal(sessionId)).toBeUndefined();
    engine.emit({ type: "turn_completed", status: "completed", turnId: "background" });
    await host.prompt({ ...prompt(sessionId, "Job text", 2), composerText: "Job text" });
    expect(host.messageGoal(sessionId)).toBeUndefined();
    await host.dispose();
  });

  it("keeps the no an agent got, not the yes it could not be given", async () => {
    for (const [options, outcome] of [
      [[{ optionId: "always", kind: "allow_always" }, { optionId: "no", kind: "reject_once" }], { outcome: "selected", optionId: "no" }],
      [[{ optionId: "always", kind: "allow_always" }], { outcome: "cancelled" }],
    ] as const) {
      const pushed: IpcEvent[] = [];
      const proc = new FakeProcess((message, process) => {
        if (message.method === "initialize") process.emit({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
        if (message.method === "session/new") process.emit({ jsonrpc: "2.0", id: message.id, result: { sessionId: "s1" } });
        if (message.method === "session/prompt") process.emit({ jsonrpc: "2.0", id: 5, method: "session/request_permission",
          params: { sessionId: "s1", toolCall: { toolCallId: "c1", title: "Edit a.ts" }, options } });
      });
      const host = new OutsideChatHost({ push: event => pushed.push(event), storePath: null, timeline: true,
        engine: () => new AcpEngine({ harness: "grok", label: "Grok Build", cwd: "/work/project", clientVersion: "0.0.0", timeline: true,
          spawn: async () => ({ process: proc, mcpServers: [] }) }) });
      const { sessionId } = host.create({ harness: "grok", cwd: "/work/project" });
      await host.prompt(prompt(sessionId, "edit"));
      await flush();
      const card = pushed.flatMap(event => event.kind === "permission-request" ? [event.permission] : [])[0]!;
      expect(card).toMatchObject({ cannotAllow: true, reason: "Grok Build offers no way to allow this only once, so it cannot be allowed here." });
      host.respondPermission(card.pendingId, { behavior: "allow", scope: "once" });
      expect(proc.written.at(-1)).toEqual({ jsonrpc: "2.0", id: 5, result: { outcome } });
      expect(pushed.filter(event => event.kind === "permission-resolved")).toMatchObject([{ decision: { behavior: "deny" } }]);
      expect(host.turns(sessionId)[0]!.parts.filter(part => part.type === "ask")).toMatchObject([{ state: "answered", answer: "deny" }]);
      await host.dispose();
    }
  });

  it("keeps no answer when the agent no longer waited for it", async () => {
    const { host, pushed, engines } = setup(null, { timeline: true });
    const { sessionId } = host.create({ harness: "grok", cwd: "/work/project" });
    await host.prompt(prompt(sessionId, "edit"));
    engines[0]!.emit({ type: "permission", askId: "a1", toolName: "edit" });
    engines[0]!.answer = () => false;
    const card = pushed.flatMap(event => event.kind === "permission-request" ? [event.permission] : [])[0]!;
    expect(host.respondPermission(card.pendingId, { behavior: "allow", scope: "once" })).toBe(false);
    const [resolved] = pushed.flatMap(event => event.kind === "permission-resolved" ? [event.decision] : []);
    expect(askEndedWithoutAnswer(resolved!)).toBe(true);
    const [part] = host.turns(sessionId)[0]!.parts.filter(entry => entry.type === "ask");
    expect(part).toMatchObject({ state: "expired" });
    expect(part).not.toHaveProperty("answer");
    await host.dispose();
  });

  it("keeps Claude mode and response detail with the selected chat", async () => {
    const engine = new FakeEngine("claude-code");
    const host = new OutsideChatHost({ timeline: true, storePath: null, push: () => {}, engine: () => engine });
    const a = host.create({ harness: "claude-code", cwd: "/work", permissionMode: "plan" });
    const b = host.create({ harness: "claude-code", cwd: "/work" });
    expect(a.permissionMode).toBe("plan");
    expect(b.permissionMode).toBe("default");
    // A new chat runs Claude Code's own default model until the person picks one.
    expect(a.outsideChat?.pick).toBeNull();
    // Outside agents take no verbosity setting: a stray level adds nothing to the person's words.
    await host.prompt({ ...prompt(a.sessionId, "Continue"), modelVerbosity: "low" });
    expect(engine.sent).toEqual(["Continue"]);
    expect(engine.choices).toEqual([null]);
    expect(host.transcript(a.sessionId).entries[0]?.text).toBe("Continue");
    await host.dispose();
  });

  it("starts a new Claude chat on the model picked before its first message", async () => {
    const { host, engines } = setup(null, { timeline: true });
    const { sessionId } = host.create({ harness: "claude-code", cwd: "/work" });
    expect(host.pick(sessionId, { model: "sonnet", effort: "low" })).toEqual({ ok: true });
    await host.prompt(prompt(sessionId, "hi"));
    expect(engines[0]!.choices).toEqual([{ model: "sonnet", effort: "low" }]);
    expect(host.state(sessionId)).toMatchObject({ pick: { model: "sonnet", effort: "low" } });
    await host.dispose();
  });

  it("checks Claude Write targets in its own project before asking", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "outside-approval-"));
    dirs.push(cwd);
    writeFileSync(join(cwd, "old.txt"), "old");
    symlinkSync(join(cwd, "nowhere"), join(cwd, "link"));
    const { host, pushed, engines } = setup(null, { timeline: true });
    const { sessionId } = host.create({ harness: "claude-code", cwd });
    await host.prompt(prompt(sessionId, "write a note"));
    await flush();
    for (const path of ["new.txt", "old.txt", "link/note", "../other/note"]) {
      engines[0]!.emit({ type: "permission", askId: path, toolName: "Write", allowsChatScope: true, input: { file_path: join(cwd, path), content: "new" } });
    }
    const asks = pushed.flatMap(event => event.kind === "permission-request" ? [event.permission] : []);
    expect(asks.map(ask => ask.fileWritePreview?.kind ?? ask.existingWriteTarget)).toEqual(["missing", true, undefined, undefined]);
    expect(asks.map(ask => ask.allowsChatScope)).toEqual([true, true, undefined, undefined]);
  });

  it("reports a dsh login after a completed prompt and clears it on a missing login", async () => {
    const states: boolean[] = [];
    const { host, engines } = setup(null, { timeline: true, dshLogin: value => states.push(value) });
    const { sessionId } = host.create({ harness: "dsh", cwd: "/work/project" });
    await host.prompt(prompt(sessionId, "hello"));
    expect(states).toEqual([]);
    engines[0]!.emit({ type: "turn_completed", turnId: "a", status: "completed" });
    await host.prompt(prompt(sessionId, "hello again", 2));
    engines[0]!.emit({ type: "turn_completed", turnId: "b", status: "failed", authRequired: true });
    expect(states).toEqual([true, false]);
  });

  it("starts a fresh dsh session when the preset changes, even after restart and undo", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dsh-mode-"));
    dirs.push(dir);
    const file = join(dir, "sessions.json");
    const { host, engines } = setup(file, { timeline: true });
    const { sessionId } = host.create({ harness: "dsh", cwd: dir, permissionMode: "bypassPermissions" });
    await host.prompt(prompt(sessionId, "Review the cart"));
    const first = engines[0]!;
    first.emit({ type: "session", agentSessionId: "bypass" });
    expect(host.setPermissionMode({ sessionId, mode: "default" }).applied).toBe(false);
    first.emit({ type: "turn_completed", turnId: "x", status: "completed" });
    await flush();
    expect(host.setPermissionMode({ sessionId, mode: "plan" }).applied).toBe(false);
    expect(host.setPermissionMode({ sessionId, mode: "bypassPermissions" }).applied).toBe(true);
    expect(first.stopped).toBe(0);
    expect((await host.rewind(sessionId, "cm-1")).ok).toBe(true);
    await host.dispose();
    const restored = setup(file, { timeline: true });
    expect(restored.host.setPermissionMode({ sessionId, mode: "default" }).applied).toBe(true);
    expect((await restored.host.undoRewind(sessionId)).ok).toBe(true);
    await restored.host.prompt(prompt(sessionId, "And the totals?", 2));
    expect(restored.made[0]?.agentSessionId).toBeNull();
    const second = restored.engines[0]!;
    expect(second.sent[0]).toContain("Review the cart");
    second.emit({ type: "session", agentSessionId: "ask" });
    second.emit({ type: "turn_completed", turnId: "y", status: "completed" });
    await flush();
    expect(restored.host.setPermissionMode({ sessionId, mode: "acceptEdits" }).applied).toBe(true);
    expect(second.stopped).toBe(1);
    await restored.host.prompt(prompt(sessionId, "Fix it", 3));
    expect(restored.made[1]?.agentSessionId).toBeNull();
    expect(restored.engines[1]!.sent[0]).toContain("And the totals?");
    await restored.host.dispose();
  });

  it("does not restore dsh Full access with the permission control switched off", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dsh-layout-"));
    dirs.push(dir);
    const file = join(dir, "sessions.json");
    const { host, engines } = setup(file, { timeline: true });
    const { sessionId } = host.create({ harness: "dsh", cwd: dir, permissionMode: "bypassPermissions" });
    await host.prompt(prompt(sessionId, "Review the cart"));
    engines[0]!.emit({ type: "session", agentSessionId: "bypass" });
    engines[0]!.emit({ type: "turn_completed", turnId: "x", status: "completed" });
    await host.dispose();
    const legacy = setup(file);
    await legacy.host.prompt(prompt(sessionId, "Next", 2));
    expect(legacy.made[0]?.agentSessionId).toBeNull();
    expect(legacy.engines[0]!.sent[0]).toContain("Review the cart");
    await legacy.host.dispose();
  });

  it("restores the last idle Codex mode and holds it throughout a turn", async () => {
    const dir = mkdtempSync(join(tmpdir(), "codex-mode-"));
    dirs.push(dir);
    const file = join(dir, "sessions.json");
    const { host } = setup(file, { timeline: true });
    const { sessionId } = host.create({ harness: "codex", cwd: dir });
    expect(host.setPermissionMode({ sessionId, mode: "plan" }).applied).toBe(true);
    await host.dispose();
    const restored = setup(file, { timeline: true }).host;
    expect(restored.sessions()[0]?.permissionMode).toBe("plan");
    await restored.prompt(prompt(sessionId, "Review the cart"));
    expect(restored.setPermissionMode({ sessionId, mode: "bypassPermissions" }).applied).toBe(false);
    expect(restored.sessions()[0]?.permissionMode).toBe("plan");
    await restored.dispose();
    const legacy = setup(file).host;
    expect(legacy.sessions()[0]).not.toHaveProperty("permissionMode");
    expect(legacy.setPermissionMode({ sessionId, mode: "plan" }).applied).toBe(false);
  });

  it("a plan to approve: the sheet gets the plan; Yes is an allow, No, keep planning is a no", async () => {
    const { host, pushed, engines } = setup();
    const session = host.create({ harness: "claude-code", cwd: "/work/project" });
    await host.prompt(prompt(session.sessionId, "plan it"));
    await flush();
    const plan = "1. Create notes.txt\n2. Edit it";
    engines[0]!.emit({ type: "permission", askId: "a1", toolName: "ExitPlanMode", input: { plan } });
    engines[0]!.emit({ type: "permission", askId: "a2", toolName: "ExitPlanMode", input: { plan } });
    const asks = pushed.flatMap(event => event.kind === "permission-request" ? [event.permission] : []);
    expect(asks.map(ask => ask.planContent)).toEqual([plan, plan]);
    host.respondPermission(asks[0]!.pendingId, { behavior: "allow", scope: "once", exitPlan: { action: "revise" } });
    host.respondPermission(asks[1]!.pendingId, { behavior: "allow", scope: "once", exitPlan: { action: "approve" } });
    expect(engines[0]!.answers).toEqual([["a1", "deny"], ["a2", "allow"]]);
  });

  it("lists a new chat as a session of its own, with an id the daemon never uses", () => {
    const { host } = setup();
    const session = host.create({ harness: "codex", cwd: "/work/project" });
    expect(isOutsideSessionId(session.sessionId)).toBe(true);
    expect(session).toMatchObject({ cwd: "/work/project", status: "active", objective: "Codex" });
    expect(host.sessions().map(entry => entry.sessionId)).toEqual([session.sessionId]);
    expect(host.chats()).toEqual([{ sessionId: session.sessionId, harness: "codex" }]);
    expect(host.owns(session.sessionId)).toBe(true);
    expect(host.owns("a-core-session")).toBe(false);
  });

  it("turns one turn into the renderer's own events, and keeps the conversation", async () => {
    const { host, pushed, engines } = setup();
    const { sessionId } = host.create({ harness: "codex", cwd: "/work/project" });
    const admission = await host.prompt(prompt(sessionId, "find poems"));
    expect(admission).toMatchObject({ accepted: true, operationId: "op-1" });
    await flush();
    const engine = engines[0]!;
    expect(engine.sent).toEqual(["find poems"]);
    engine.emit({ type: "session", agentSessionId: "thread-1", model: "gpt-6-astra" });
    engine.emit({ type: "turn_started", turnId: "u1" });
    engine.emit({ type: "text_delta", messageId: "m1", delta: "Looking" });
    engine.emit({ type: "tool_started", callId: "c1", toolName: "mcp.agenc_market.market_find", input: { query: "poems" } });
    engine.emit({ type: "tool_finished", callId: "c1", toolName: "mcp.agenc_market.market_find", output: "Stub Lighthouse Poems" });
    engine.emit({ type: "message", messageId: "m1", text: "Looking. Found Stub Lighthouse Poems." });
    engine.emit({ type: "usage", usage: { inputTokens: 100, outputTokens: 20, contextTokens: 120 } });
    engine.emit({ type: "usage", usage: { inputTokens: 110, outputTokens: 5, contextTokens: 115 } });
    engine.emit({ type: "turn_completed", turnId: "u1", status: "completed" });

    const kinds = pushed.map(event => event.kind === "turn-event" ? `turn-event:${event.event.type}` : event.kind);
    expect(kinds).toEqual([
      "turn-state", "turn-event:user_message_committed", "turn-state",
      "turn-event:text_delta", "turn-event:tool_call", "turn-event:tool_result", "turn-event:message_committed",
      "turn-event:context_usage", "turn-event:context_usage", "turn-result",
    ]);
    const all = pushed.filter(event => event.kind === "turn-event" || event.kind === "turn-result" || event.kind === "turn-state");
    // Every event names this chat and this turn, so the transcript places it.
    for (const event of all) {
      const turnId = event.kind === "turn-state" ? event.turn.turnId : event.turnId;
      const id = event.kind === "turn-state" ? event.turn.sessionId : event.sessionId;
      expect(id).toBe(sessionId);
      expect(turnId).toBeDefined();
    }
    const delta = pushed.find(event => event.kind === "turn-event" && event.event.type === "text_delta");
    const committed = pushed.find(event => event.kind === "turn-event" && event.event.type === "message_committed");
    expect(delta?.kind === "turn-event" && delta.event.messageId).toBe(committed?.kind === "turn-event" && committed.event.messageId);
    const result = pushed.at(-1);
    expect(result).toMatchObject({ kind: "turn-result", result: { stopReason: "completed", finalMessage: "Looking. Found Stub Lighthouse Poems." } });
    // Codex reports no cost: tokens only, and the cost is not known (never a zero shown as a price).
    expect(result?.kind === "turn-result" && result.result.usage).toEqual({ inputTokens: 210, outputTokens: 25, totalTokens: 235, costUsd: 0, costKnown: false });
    expect(host.usage(sessionId)).toMatchObject({ costKnown: false, totalTokens: 235 });

    const transcript = host.transcript(sessionId);
    expect(transcript.entries.map(entry => [entry.role, entry.text])).toEqual([["user", "find poems"], ["assistant", "Looking. Found Stub Lighthouse Poems."]]);
    expect(transcript.turnResults).toEqual([expect.objectContaining({ outcome: "completed", inputTokens: 210, outputTokens: 25 })]);
    expect(host.sessions()[0]).toMatchObject({ model: "gpt-6-astra" });

    // The next turn goes to the same engine (one agent session per chat).
    await host.prompt(prompt(sessionId, "again", 2));
    expect(engines).toHaveLength(1);
  });

  it("shows a reported cost as the agent's own estimate", async () => {
    const { host, pushed, engines } = setup();
    const { sessionId } = host.create({ harness: "claude-code", cwd: "/work/project" });
    await host.prompt(prompt(sessionId, "hi"));
    engines[0]!.emit({ type: "usage", usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.01, costSource: "Claude Code's own estimate" } });
    engines[0]!.emit({ type: "turn_completed", turnId: "t", status: "completed" });
    const result = pushed.at(-1);
    expect(result?.kind === "turn-result" && result.result.usage).toEqual({ inputTokens: 10, outputTokens: 2, totalTokens: 12, costUsd: 0.01, costKnown: true, costEstimated: true });
    // No usage reported at all: no usage claimed.
    await host.prompt(prompt(sessionId, "again", 2));
    engines[0]!.emit({ type: "turn_completed", turnId: "t2", status: "completed" });
    expect(pushed.at(-1)).toMatchObject({ kind: "turn-result" });
  });

  it("puts a permission ask on a card and passes the answer back, once", async () => {
    const { host, pushed, engines } = setup();
    const { sessionId } = host.create({ harness: "claude-code", cwd: "/work/project" });
    await host.prompt(prompt(sessionId, "hire"));
    engines[0]!.emit({ type: "permission", askId: "ask-1", toolName: "Bash", input: { command: "ls" }, callId: "toolu_1" });
    const request = pushed.find(event => event.kind === "permission-request");
    expect(request).toMatchObject({ kind: "permission-request", permission: { sessionId, toolName: "Bash", input: { command: "ls" },
      operationId: "op-1", clientMessageId: "cm-1", permissions: [] } });
    const state = pushed.filter(event => event.kind === "turn-state").at(-1);
    expect(state?.kind === "turn-state" && state.turn.phase).toBe("awaiting_user");
    const pendingId = request?.kind === "permission-request" ? request.permission.pendingId : "";
    expect(host.ownsPending(pendingId)).toBe(true);
    // Even "for the whole session" from the card is a yes to this one call only.
    expect(host.respondPermission(pendingId, { behavior: "allow", scope: "session" })).toBe(true);
    expect(engines[0]!.answers).toEqual([["ask-1", "allow"]]);
    expect(pushed.at(-1)).toMatchObject({ kind: "permission-resolved", pendingId });
    expect(host.respondPermission(pendingId, { behavior: "allow" })).toBe(false);
  });

  it("returns the Codex patch scope to the engine and records the same decision in the turn", async () => {
    const { host, pushed, engines } = setup(null, { timeline: true });
    const { sessionId } = host.create({ harness: "codex", cwd: "/work/project" });
    await host.prompt(prompt(sessionId, "edit cart"));
    engines[0]!.emit({ type: "permission", askId: "patch", toolName: "apply_patch", allowsChatScope: true,
      input: { paths: ["src/cart.js"] } });
    const event = pushed.find(event => event.kind === "permission-request");
    expect(event?.permission.allowsChatScope).toBe(true);
    const decision = { behavior: "allow", scope: "session" } as const;
    expect(host.respondPermission(event!.permission.pendingId, decision)).toBe(true);
    expect(engines[0]!.answers).toEqual([["patch", "allow-session"]]);
    expect(pushed.at(-1)).toMatchObject({ kind: "permission-resolved", decision });
  });

  it("stops a turn, refuses a second message while one runs, and refuses pictures", async () => {
    const { host, pushed, engines } = setup();
    const { sessionId } = host.create({ harness: "codex", cwd: "/work/project" });
    await host.prompt(prompt(sessionId, "long job"));
    expect(await host.prompt(prompt(sessionId, "more", 2))).toMatchObject({ accepted: false, code: "TURN_IN_PROGRESS", activeOperationId: "op-1" });
    expect(await host.cancel({ sessionId, operationId: "op-9" })).toMatchObject({ accepted: false, code: "STALE_OPERATION" });
    expect(await host.cancel({ sessionId, operationId: "op-1" })).toMatchObject({ accepted: true });
    expect(engines[0]!.interrupted).toBe(1);
    expect(pushed.at(-1)).toMatchObject({ kind: "turn-result", result: { stopReason: "stopped" } });
    expect(await host.prompt({ ...prompt(sessionId, "look", 3), imageAttachments: ["/x.png"] })).toMatchObject({ accepted: false, code: "INVALID_REQUEST" });
  });

  it("closes a stopped turn's open ask as ended unanswered, never as the person's no, and takes no late answer", async () => {
    // A tester's Mac test, 2026-11-25: a Claude Code card from a stopped turn kept its buttons above the next turn's card.
    const { host, pushed, engines } = setup(null, { timeline: true });
    const { sessionId } = host.create({ harness: "claude-code", cwd: "/work/project" });
    const resolved = () => pushed.flatMap(event => event.kind === "permission-resolved" ? [event] : []);
    const asked = () => pushed.flatMap(event => event.kind === "permission-request" ? [event.permission] : []);
    // Stop while the ask waits: the host ends the turn and closes the ask with it.
    await host.prompt(prompt(sessionId, "edit"));
    engines[0]!.emit({ type: "permission", askId: "ask-1", toolName: "Bash", input: { command: "ls" } });
    const first = asked()[0]!;
    expect(await host.cancel({ sessionId, operationId: "op-1" })).toMatchObject({ accepted: true });
    expect(resolved()).toEqual([{ kind: "permission-resolved", pendingId: first.pendingId, decision: { behavior: "deny", reason: "This turn ended before you answered." } }]);
    expect(askEndedWithoutAnswer(resolved()[0]!.decision)).toBe(true);
    expect(host.ownsPending(first.pendingId)).toBe(false);
    expect(host.respondPermission(first.pendingId, { behavior: "allow" })).toBe(false);
    expect(engines[0]!.answers).toEqual([]);
    // The engine itself closes an ask (Claude Code's interrupt does, before its turn ends): the same words.
    await host.prompt(prompt(sessionId, "edit again", 2));
    engines[0]!.emit({ type: "permission", askId: "ask-2", toolName: "Bash", input: { command: "pwd" } });
    const second = asked()[1]!;
    expect(second.turnId).not.toBe(first.turnId);
    engines[0]!.emit({ type: "permission_closed", askId: "ask-2" });
    expect(resolved().at(-1)).toMatchObject({ pendingId: second.pendingId, decision: { behavior: "deny", reason: "This turn ended before you answered." } });
    // An ask the person answered keeps the answer.
    engines[0]!.emit({ type: "permission", askId: "ask-3", toolName: "Bash", input: { command: "id" } });
    const third = asked()[2]!;
    expect(host.respondPermission(third.pendingId, { behavior: "deny" })).toBe(true);
    expect(resolved().at(-1)).toMatchObject({ pendingId: third.pendingId, decision: { behavior: "deny" } });
    expect(askEndedWithoutAnswer(resolved().at(-1)!.decision)).toBe(false);
    await host.dispose();
  });

  it("says why a turn failed, and the next message starts the agent again", async () => {
    const { host, pushed, engines } = setup();
    const { sessionId } = host.create({ harness: "codex", cwd: "/work/project" });
    await host.prompt(prompt(sessionId, "hi"));
    engines[0]!.emit({ type: "exited", code: 1 });
    expect(pushed.find(event => event.kind === "turn-error")).toMatchObject({ message: "Codex stopped." });
    expect(pushed.at(-1)).toMatchObject({ kind: "turn-result", result: { stopReason: "errored" } });
    await host.prompt(prompt(sessionId, "again", 2));
    expect(engines).toHaveLength(2);
  });

  it("an agent that stops before it takes the message: the turn ends once, failed, with the agent's own reason", async () => {
    // Gemini CLI 0.29.3 on this Mac, given --acp: "Unknown argument: acp", then its usage text, exit 1.
    const usage = readFileSync(join(import.meta.dirname, "fixtures", "gemini-0.29.3-acp-usage.txt"), "utf8");
    const pushed: IpcEvent[] = [];
    const host = new OutsideChatHost({ push: event => pushed.push(event), storePath: null, timeline: true,
      engine: chat => new AcpEngine({ timeline: true, harness: chat.harness, label: "Gemini CLI", cwd: "/work", clientVersion: "test",
        spawn: async () => ({ mcpServers: [], process: new FakeProcess((message, process) => {
          if (message.method === "initialize") { process.stderr = usage; process.exit(1); }
        }) }) }) });
    const { sessionId } = host.create({ harness: "gemini", cwd: "/work" });
    await host.prompt(prompt(sessionId, "hi"));
    await flush();
    const reason = "Gemini CLI stopped: Unknown argument: acp";
    expect(pushed.filter(event => event.kind === "turn-error").map(event => event.kind === "turn-error" && event.message)).toEqual([reason]);
    expect(pushed.filter(event => event.kind === "turn-result")).toHaveLength(1);
    expect(host.turns(sessionId).map(turn => turn.end)).toEqual([{ state: "failed", message: reason, retry: "now", chatUsable: true }]);
    expect(host.transcript(sessionId).turnResults).toHaveLength(1);
  });

  it("ends a turn whose agent stopped before taking the message, even when the send never says why", async () => {
    const engine = new FakeEngine("gemini");
    engine.send = () => new Promise<void>(() => undefined);
    const pushed: IpcEvent[] = [];
    const host = new OutsideChatHost({ storePath: null, timeline: true, exitGraceMs: 20, engine: () => engine, push: event => pushed.push(event) });
    const { sessionId } = host.create({ harness: "gemini", cwd: "/work" });
    await host.prompt(prompt(sessionId, "hi"));
    engine.emit({ type: "exited", code: 1 });
    expect(pushed.filter(event => event.kind === "turn-result")).toHaveLength(0);
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(pushed.filter(event => event.kind === "turn-result")).toHaveLength(1);
    expect(host.turns(sessionId).map(turn => turn.end)).toEqual([{ state: "interrupted", cause: "process_exit", resumable: false }]);
  });

  it("ends a turn once, even when another end arrives while the first is being sent", async () => {
    const engine = new FakeEngine("claude-code");
    const results: IpcEvent[] = [];
    let host: OutsideChatHost | null = null;
    host = new OutsideChatHost({ storePath: null, timeline: true, engine: () => engine, push: event => {
      if (event.kind === "turn-result") results.push(event);
      // In the app, sending the end to the window lets a pending promise settle: here, the engine's own end.
      if (event.kind === "turn-error") engine.emit({ type: "turn_completed", turnId: "t", status: "failed", error: "Claude Code stopped: late" });
    } });
    const { sessionId } = host.create({ harness: "claude-code", cwd: "/work" });
    await host.prompt(prompt(sessionId, "hi"));
    await flush();
    engine.emit({ type: "turn_completed", turnId: "t", status: "failed", error: "Claude Code stopped: first" });
    expect(results).toHaveLength(1);
    expect(host.turns(sessionId).map(turn => turn.end)).toEqual([expect.objectContaining({ state: "failed", message: "Claude Code stopped: first" })]);
    expect(host.transcript(sessionId).turnResults).toHaveLength(1);
  });

  it("shows and keeps an agent's own error text without the key in it", async () => {
    const { host, engines, pushed } = setup(null, { timeline: true });
    const { sessionId } = host.create({ harness: "opencode", cwd: "/p" });
    void host.prompt(prompt(sessionId, "go"));
    await flush();
    engines[0]!.emit({ type: "turn_completed", turnId: "t", status: "failed", error: "401 Incorrect API key provided: sk-1234567890abcdefghijkl" });
    expect(pushed.find(event => event.kind === "turn-error")).toMatchObject({ message: "401 Incorrect API key provided: [redacted]" });
    expect(host.turns(sessionId).map(turn => turn.end)).toEqual([expect.objectContaining({ state: "failed", message: "401 Incorrect API key provided: [redacted]" })]);
  });

  it("keeps chats across restarts in a private file and continues the CLI's own session", async () => {
    const dir = mkdtempSync(join(tmpdir(), "oa-chats-")); dirs.push(dir);
    const storePath = join(dir, "outside-chats.json");
    const first = setup(storePath);
    const { sessionId } = first.host.create({ harness: "claude-code", cwd: "/work/project" });
    await first.host.prompt(prompt(sessionId, "remember this"));
    first.engines[0]!.emit({ type: "session", agentSessionId: "11111111-2222-3333-4444-555555555555" });
    first.engines[0]!.emit({ type: "message", messageId: "m", text: "Noted." });
    first.engines[0]!.emit({ type: "turn_completed", turnId: "t", status: "completed" });
    await first.host.dispose();
    expect(statSync(storePath).mode & 0o777).toBe(0o600);
    expect(readFileSync(storePath, "utf8")).toContain("remember this");

    const second = setup(storePath);
    expect(second.host.sessions().map(entry => entry.sessionId)).toEqual([sessionId]);
    expect(second.host.transcript(sessionId).entries.map(entry => entry.text)).toEqual(["remember this", "Noted."]);
    await second.host.prompt(prompt(sessionId, "what did I say?", 2));
    expect(second.made).toEqual([{ sessionId, harness: "claude-code", cwd: "/work/project",
      agentSessionId: "11111111-2222-3333-4444-555555555555",
      review: { notice: expect.any(Function), limitClaude: expect.any(Function) } }]);
  });
});

/** A terminal tab that records what it was opened with and ends when asked. */
function fakeTerminal() {
  const opened: Array<Parameters<OpenInCli>[0]> = [];
  const openInCli: OpenInCli = async request => {
    opened.push(request);
    return { close: () => request.onEnd() };
  };
  return { opened, openInCli };
}

async function oneTurn(host: OutsideChatHost, engines: FakeEngine[], sessionId: string, text: string, n: number, agentSessionId: string) {
  await host.prompt(prompt(sessionId, text, n));
  await flush();
  const engine = engines.at(-1)!;
  engine.emit({ type: "session", agentSessionId, model: "gpt-6-astra", effort: "xhigh" });
  engine.emit({ type: "turn_started", turnId: `codex-turn-${n}` });
  engine.emit({ type: "message", messageId: `m${n}`, text: `answer ${n}` });
  engine.emit({ type: "turn_completed", turnId: `codex-turn-${n}`, status: "completed" });
}

describe("model and effort picks", () => {
  it("shows only what the CLI reported, keeps the pick with the chat, and uses it from the next message", async () => {
    const dir = mkdtempSync(join(tmpdir(), "oa-chats-")); dirs.push(dir);
    const storePath = join(dir, "outside-chats.json");
    const { host, engines } = setup(storePath);
    const { sessionId } = host.create({ harness: "codex", cwd: "/work/project" });
    expect(host.state(sessionId)).toMatchObject({ reportedModel: null, pick: null, pickPending: false, hasConversation: false, openInCli: false });

    await host.prompt(prompt(sessionId, "hi"));
    const engine = engines[0]!;
    engine.emit({ type: "session", agentSessionId: "thread-1", model: "gpt-6-astra", effort: "xhigh" });
    // A pick made while a turn runs waits: the engine gets it now, and applies it only when the next message is sent.
    expect(host.pick(sessionId, { model: "gpt-6-luna", effort: "low" })).toEqual({ ok: true });
    expect(engine.choices.at(-1)).toEqual({ model: "gpt-6-luna", effort: "low" });
    expect(engine.sent).toEqual(["hi"]);
    expect(host.state(sessionId)).toMatchObject({ reportedModel: "gpt-6-astra", reportedEffort: "xhigh", pickPending: true,
      pick: { model: "gpt-6-luna", effort: "low" } });
    engine.emit({ type: "turn_completed", turnId: "t1", status: "completed" });
    // Still the model Codex reported, never the pick.
    expect(host.sessions()[0]).toMatchObject({ model: "gpt-6-astra" });

    await host.prompt(prompt(sessionId, "again", 2));
    engine.emit({ type: "turn_started", turnId: "t2" });
    engine.emit({ type: "session", agentSessionId: "thread-1", model: "gpt-6-luna", effort: "low" });
    expect(host.state(sessionId)).toMatchObject({ reportedModel: "gpt-6-luna", reportedEffort: "low", pickPending: false });
    engine.emit({ type: "turn_completed", turnId: "t2", status: "completed" });
    await host.dispose();

    // After a restart the pick is still the chat's, and the new engine starts with it.
    const second = setup(storePath);
    expect(second.host.state(sessionId)).toMatchObject({ pick: { model: "gpt-6-luna", effort: "low" }, reportedModel: "gpt-6-luna" });
    await second.host.prompt(prompt(sessionId, "after restart", 3));
    expect(second.engines[0]!.choices).toEqual([{ model: "gpt-6-luna", effort: "low" }]);
  });

  it("refuses a model the CLI did not list, an effort that model does not take, and an option-like name", async () => {
    const catalog = { harness: "codex" as const, source: "cli" as const, offersDefault: false,
      models: [{ id: "gpt-6-luna", label: "gpt 6 luna", efforts: ["low", "medium"] }] };
    const { host, engines } = setup(null, { catalog });
    const { sessionId } = host.create({ harness: "codex", cwd: "/work/project" });
    expect((await host.models(sessionId)).models.map(model => model.id)).toEqual(["gpt-6-luna"]);
    // Kept a few minutes: the CLI is not asked twice.
    await host.models(sessionId);
    expect(engines[0]!.listed).toBe(1);
    expect(host.pick(sessionId, { model: "gpt-9", effort: null })).toMatchObject({ ok: false });
    expect(host.pick(sessionId, { model: "gpt-6-luna", effort: "max" })).toMatchObject({ ok: false });
    expect(host.pick(sessionId, { model: "--yolo", effort: null })).toMatchObject({ ok: false });
    expect(host.pick(sessionId, { model: "gpt-6-luna", effort: "medium" })).toEqual({ ok: true });
    expect(host.state(sessionId)?.pick).toEqual({ model: "gpt-6-luna", effort: "medium" });
  });
});

describe("the CLI's own screen", () => {
  it.each(["gemini", "codex", "claude-code"] as const)("opens %s login for the latest failed turn and waits for an explicit retry", async harness => {
    const terminal = fakeTerminal();
    const { host, engines, made } = setup(null, { timeline: true, openInCli: terminal.openInCli, history: [[]] });
    const { sessionId } = host.create({ harness, cwd: "/work/project" });
    await host.prompt(prompt(sessionId, "same prompt"));
    await flush();
    if (harness === "codex") engines[0]!.emit({ type: "session", agentSessionId: "existing-thread" });
    engines[0]!.emit({ type: "turn_completed", turnId: "t", status: "failed", authRequired: true });
    const turn = host.turns(sessionId)[0]!;
    expect(turn.end).toEqual({ state: "failed", code: "OUTSIDE_AUTH_REQUIRED", canSignIn: true,
      message: "Not signed in", retry: "now", chatUsable: true });
    expect(await host.openInCli(sessionId, 7, "a different turn")).toMatchObject({ ok: false });
    expect(terminal.opened).toHaveLength(0);
    expect(await host.openInCli(sessionId, 7, turn.id)).toEqual({ ok: true });
    expect(engines[0]!.stopped).toBe(1);
    expect(terminal.opened).toEqual([expect.objectContaining({ harness, windowId: 7, cwd: "/work/project",
      login: { args: harness === "codex" ? ["login"] : harness === "claude-code" ? ["auth", "login"] : [] } })]);
    expect(terminal.opened[0]).not.toHaveProperty("agentSessionId");
    expect(host.state(sessionId)).toMatchObject({ openInCli: true, signingIn: true });
    expect((await host.prompt(prompt(sessionId, "while signing in", 2))).accepted).toBe(false);
    expect(host.backToChat(sessionId)).toEqual({ ok: true });
    await flush();
    expect(host.state(sessionId)).toMatchObject({ openInCli: false });
    expect(host.state(sessionId)).not.toHaveProperty("note");
    expect(engines).toHaveLength(1);
    expect(host.turns(sessionId)).toHaveLength(1);
    await host.prompt(prompt(sessionId, "same prompt", 3));
    await flush();
    expect(engines[1]?.sent).toEqual(["same prompt"]);
    expect(made[1]?.agentSessionId).toBe(harness === "codex" ? "existing-thread" : null);
    engines[1]!.emit({ type: "message", messageId: "a", text: "ready" });
    engines[1]!.emit({ type: "turn_completed", turnId: "t2", status: "completed" });
    expect(host.turns(sessionId)[1]?.end).toEqual({ state: "done" });
    expect(await host.openInCli(sessionId, 7, turn.id)).toMatchObject({ ok: false });
  });

  it.each([true, false])("accepts a sign-in request only on a marked timeline turn (timeline %s)", async timeline => {
    const terminal = fakeTerminal();
    const { host, engines } = setup(null, { timeline, openInCli: terminal.openInCli });
    const { sessionId } = host.create({ harness: "codex", cwd: "/work/project" });
    await host.prompt(prompt(sessionId, "hello"));
    await flush();
    engines[0]!.emit({ type: "turn_completed", turnId: "t", status: "failed", error: "Please sign in",
      ...(!timeline ? { authRequired: true } : {}) });
    const turn = host.turns(sessionId)[0];
    if (turn) expect(turn.end).not.toHaveProperty("code");
    expect(await host.openInCli(sessionId, 1, turn?.id ?? "t")).toMatchObject({ ok: false });
    expect(terminal.opened).toHaveLength(0);
  });

  it("tells the Agent list to check again when a turn says the agent is signed out and when the chat's own login ends", async () => {
    const changed: string[] = [];
    const terminal = fakeTerminal();
    const { host, engines } = setup(null, { timeline: true, openInCli: terminal.openInCli, signInChanged: harness => changed.push(harness) });
    const { sessionId } = host.create({ harness: "codex", cwd: "/work/project" });
    await host.prompt(prompt(sessionId, "hello"));
    await flush();
    engines[0]!.emit({ type: "turn_completed", turnId: "t1", status: "failed", error: "The model failed" });
    expect(changed).toEqual([]);
    await host.prompt(prompt(sessionId, "hello again", 2));
    await flush();
    engines[0]!.emit({ type: "turn_completed", turnId: "t2", status: "failed", authRequired: true });
    expect(changed).toEqual(["codex"]);
    expect(await host.openInCli(sessionId, 1, host.turns(sessionId).at(-1)!.id)).toEqual({ ok: true });
    host.backToChat(sessionId);
    await flush();
    expect(changed).toEqual(["codex", "codex"]);
  });

  it("starts an idle chat's CLI again after the agent's login from the Agent list, and leaves busy chats and other agents alone", async () => {
    const { host, engines, made } = setup(null, { timeline: true });
    const idle = host.create({ harness: "claude-code", cwd: "/work/project" }).sessionId;
    const busy = host.create({ harness: "claude-code", cwd: "/work/project" }).sessionId;
    const other = host.create({ harness: "codex", cwd: "/work/project" }).sessionId;
    const fresh = host.create({ harness: "claude-code", cwd: "/work/project" }).sessionId;
    for (const [n, sessionId] of [idle, busy, other].entries()) {
      await host.prompt(prompt(sessionId, "hello", n + 1));
      await flush();
      engines[n]!.emit({ type: "session", agentSessionId: `session-${n}` });
    }
    engines[0]!.emit({ type: "turn_completed", turnId: "a", status: "failed", authRequired: true });
    engines[2]!.emit({ type: "turn_completed", turnId: "c", status: "completed" });
    await host.afterSignIn("claude-code");
    expect(engines.map(engine => engine.stopped)).toEqual([1, 0, 0]);
    expect(host.state(fresh)).toMatchObject({ openInCli: false });
    // The next message starts Claude Code again on the same conversation.
    await host.prompt(prompt(idle, "hello", 9));
    await flush();
    expect(engines).toHaveLength(4);
    expect(made.at(-1)).toMatchObject({ harness: "claude-code", agentSessionId: "session-0" });
    expect(engines[3]!.sent).toEqual(["hello"]);
  });

  it("starts the agent again after its sign-in failed, so the next message reads a sign-in made since", async () => {
    // Grok Build 1.0.89 kept the sign-in it started with and answered 401 to every message after the person signed in again.
    const { host, engines, made } = setup(null, { timeline: true });
    const { sessionId } = host.create({ harness: "grok", cwd: "/work/project" });
    await host.prompt(prompt(sessionId, "hi", 1));
    await flush();
    engines[0]!.emit({ type: "session", agentSessionId: "grok-session" });
    engines[0]!.emit({ type: "turn_completed", turnId: "t", status: "failed", authRequired: true });
    expect(engines[0]!.stopped).toBe(1);
    await host.prompt(prompt(sessionId, "again", 2));
    await flush();
    expect(engines).toHaveLength(2);
    expect(made.at(-1)).toMatchObject({ harness: "grok", agentSessionId: "grok-session" });
    expect(engines[1]!.sent).toEqual(["again"]);
  });

  it("stops the chat's process, opens the same conversation, pauses the chat, and catches up from Codex's thread when back", async () => {
    const terminal = fakeTerminal();
    const before = [{ turnId: "codex-turn-1", userTexts: ["remember ORCHID"], agentTexts: ["answer 1"] }];
    const after = [...before, { turnId: "tui-turn-1", userTexts: ["what is 2+2"], agentTexts: ["4"] }];
    const { host, engines, pushed } = setup(null, { openInCli: terminal.openInCli, history: [before, after] });
    const { sessionId } = host.create({ harness: "codex", cwd: "/work/project" });
    expect(await host.openInCli(sessionId, 1)).toMatchObject({ ok: false, message: expect.stringContaining("first message") });

    await oneTurn(host, engines, sessionId, "remember ORCHID", 1, "thread-1");
    host.pick(sessionId, { model: "gpt-6-luna", effort: "low" });
    await host.prompt(prompt(sessionId, "long", 2));
    expect(await host.openInCli(sessionId, 1)).toMatchObject({ ok: false, message: expect.stringContaining("still answering") });
    engines[0]!.emit({ type: "turn_completed", turnId: "x", status: "completed" });

    expect(await host.openInCli(sessionId, 7)).toEqual({ ok: true });
    expect(engines[0]!.stopped).toBe(1);
    expect(terminal.opened).toEqual([expect.objectContaining({ harness: "codex", cwd: "/work/project", agentSessionId: "thread-1",
      choice: { model: "gpt-6-luna", effort: "low" }, windowId: 7 })]);
    expect(host.state(sessionId)).toMatchObject({ openInCli: true });
    // Only one of the two runs at a time.
    expect(await host.prompt(prompt(sessionId, "from the chat", 3))).toMatchObject({ accepted: false, message: expect.stringContaining("own screen") });

    expect(host.backToChat(sessionId)).toEqual({ ok: true });
    await flush(); await flush();
    expect(host.state(sessionId)).toMatchObject({ openInCli: false, note: "Caught up with 1 turn from Codex's own screen." });
    const entries = host.transcript(sessionId).entries.map(entry => [entry.role, entry.text]);
    expect(entries.slice(-2)).toEqual([["user", "what is 2+2"], ["assistant", "4"]]);
    expect(pushed.some(event => event.kind === "transcript-updated" && event.snapshot.sessionId === sessionId)).toBe(true);

    // The next message continues the same thread, and clears the line.
    expect(await host.prompt(prompt(sessionId, "and now?", 4))).toMatchObject({ accepted: true });
    expect(host.state(sessionId)?.note).toBeUndefined();
    expect(engines.at(-1)!.sent).toEqual(["and now?"]);
  });

  it("says in one line that a Claude Code conversation went on in its own screen", async () => {
    const terminal = fakeTerminal();
    const { host, engines } = setup(null, { openInCli: terminal.openInCli });
    const { sessionId } = host.create({ harness: "claude-code", cwd: "/work/project" });
    await host.prompt(prompt(sessionId, "remember LANTERN"));
    engines[0]!.emit({ type: "session", agentSessionId: "4359a591-36f3-4c5b-8017-9d82d6ead33b", model: "claude-opus-5-5" });
    engines[0]!.emit({ type: "turn_completed", turnId: "t", status: "completed" });
    expect(await host.openInCli(sessionId, 1)).toEqual({ ok: true });
    expect(terminal.opened[0]).toMatchObject({ harness: "claude-code", agentSessionId: "4359a591-36f3-4c5b-8017-9d82d6ead33b", choice: null });
    // The person quits Claude Code in the tab: the chat takes messages again.
    terminal.opened[0]!.onEnd();
    await flush();
    expect(host.state(sessionId)).toMatchObject({ openInCli: false,
      note: "The conversation went on in Claude Code's own screen. Your next message continues it." });
    expect(await host.prompt(prompt(sessionId, "what was the word?", 2))).toMatchObject({ accepted: true });
    expect(engines).toHaveLength(2);
    expect(engines[1]!.agentSessionId).toBeNull();
  });

  it("stays a chat when the terminal could not open", async () => {
    const { host, engines } = setup(null, { openInCli: async () => { throw new Error("Claude Code is not installed on this computer."); } });
    const { sessionId } = host.create({ harness: "claude-code", cwd: "/work/project" });
    await host.prompt(prompt(sessionId, "hi"));
    engines[0]!.emit({ type: "session", agentSessionId: "4359a591-36f3-4c5b-8017-9d82d6ead33b" });
    engines[0]!.emit({ type: "turn_completed", turnId: "t", status: "completed" });
    expect(await host.openInCli(sessionId, 1)).toEqual({ ok: false, message: "Claude Code is not installed on this computer." });
    expect(host.state(sessionId)).toMatchObject({ openInCli: false });
    expect(await host.prompt(prompt(sessionId, "still here?", 2))).toMatchObject({ accepted: true });
  });
});


describe("the window an agent switch is fitted to", () => {
  it("is what a CLI reported for the model the chat's next turn runs on: this chat's own, else the latest on the same agent", async () => {
    let clock = Date.parse("2026-11-18T10:00:00Z");
    const engines = new Map<string, FakeEngine>();
    let made: FakeEngine | null = null;
    const catalog: OutsideModelCatalog = { harness: "claude-code", source: "cli", offersDefault: true,
      models: [{ id: "opus", label: "opus 5.5", efforts: [], resolvedModel: "claude-opus-5-5" },
        { id: "haiku", label: "haiku 5.5", efforts: [], resolvedModel: "claude-haiku-5-5" }],
      defaultModel: { resolvedModel: "claude-opus-5-5", label: "opus 5.5", efforts: [] } };
    const host = new OutsideChatHost({ push: () => {}, storePath: null, timeline: true, now: () => new Date(clock),
      engine: chat => { made = new FakeEngine(chat.harness); made.catalog = catalog; return made; } });
    /** One turn whose usage report names the window the model worked in. */
    const turn = async (sessionId: string, n: number, model: string, window: number) => {
      await host.prompt(prompt(sessionId, `message ${n}`, n));
      await flush();
      const engine = engines.get(sessionId) ?? made!;
      engines.set(sessionId, engine);
      engine.emit({ type: "session", agentSessionId: `session-${sessionId}`, model });
      engine.emit({ type: "turn_started", turnId: `t${n}` });
      engine.emit({ type: "message", messageId: `m${n}`, text: `answer ${n}` });
      engine.emit({ type: "usage", usage: { inputTokens: 5_000, outputTokens: 10, contextTokens: 5_010, contextWindow: window } });
      engine.emit({ type: "turn_completed", turnId: `t${n}`, status: "completed" });
    };
    const older = host.create({ harness: "claude-code", cwd: "/work/a" }).sessionId;
    host.pick(older, { model: "opus", effort: null });
    await turn(older, 1, "claude-opus-5-5", 200_000);
    clock += 60_000;
    const recent = host.create({ harness: "claude-code", cwd: "/work/a" }).sessionId;
    host.pick(recent, { model: "opus", effort: null });
    await turn(recent, 2, "claude-opus-5-5", 1_000_000);
    expect(host.contextWindow(recent)).toBe(1_000_000);
    expect(host.contextWindow(older)).toBe(200_000);

    // A new chat starts on Claude Code's own setting, which has no name until the CLI's list is read.
    const next = host.create({ harness: "claude-code", cwd: "/work/b" }).sessionId;
    expect(host.contextWindow(next)).toBeNull();
    // Picked by its alias, matched by the full name the CLI's list gives: the latest report wins.
    await host.models(next);
    expect(host.pick(next, { model: "opus", effort: null })).toEqual({ ok: true });
    expect(host.contextWindow(next)).toBe(1_000_000);
    // The CLI's own setting: the model its list says that is now.
    host.pick(next, null);
    expect(host.contextWindow(next)).toBe(1_000_000);
    // Another agent never borrows a window.
    const codex = host.create({ harness: "codex", cwd: "/work/b" }).sessionId;
    host.pick(codex, { model: "claude-opus-5-5", effort: null });
    expect(host.contextWindow(codex)).toBeNull();
    // A new pick on a chat: its own report was for the old model.
    host.pick(recent, { model: "haiku", effort: null });
    expect(host.contextWindow(recent)).toBeNull();
    expect(host.contextWindow("oa-chat-gone")).toBeNull();
    await host.dispose();
  });
});

describe("what Desktop keeps for a chat elsewhere", () => {
  it("names the chat to its engine, and after a deleted chat's agent stopped, says which chat went", async () => {
    const asked: Array<{ sessionId: string; harness: string }> = [];
    const removed: Array<{ sessionId: string; harness: string }> = [];
    let made: FakeEngine | null = null;
    const host = new OutsideChatHost({ push: () => {}, storePath: null, timeline: true,
      engine: chat => { asked.push({ sessionId: chat.sessionId, harness: chat.harness }); made = new FakeEngine(chat.harness); return made; },
      removed: chat => { removed.push({ sessionId: chat.sessionId, harness: chat.harness }); } });
    const chat = host.create({ harness: "hermes", cwd: "/work/a" }).sessionId;
    await host.prompt(prompt(chat, "hello"));
    await flush();
    expect(asked).toEqual([{ sessionId: chat, harness: "hermes" }]);
    await host.remove(chat);
    expect(made!.stopped).toBe(1);
    expect(removed).toEqual([{ sessionId: chat, harness: "hermes" }]);
    await host.remove(chat);
    expect(removed).toHaveLength(1);
    await host.dispose();
  });

  it("offers no terminal sign-in for a Hermes Agent turn: its key is Desktop's, in Settings > Providers", async () => {
    const terminal = fakeTerminal();
    const { host, engines } = setup(null, { timeline: true, openInCli: terminal.openInCli, history: [[]] });
    const { sessionId } = host.create({ harness: "hermes", cwd: "/work/project" });
    await host.prompt(prompt(sessionId, "hello"));
    await flush();
    engines[0]!.emit({ type: "turn_completed", turnId: "t", status: "failed", authRequired: true });
    const turn = host.turns(sessionId)[0]!;
    expect(turn.end).toMatchObject({ state: "failed", code: "OUTSIDE_AUTH_REQUIRED" });
    expect(turn.end).not.toHaveProperty("canSignIn");
    expect(await host.openInCli(sessionId, 7, turn.id)).toEqual({ ok: false, message: "Sign-in unavailable." });
    expect(terminal.opened).toEqual([]);
    await host.dispose();
  });

  it("does not open Hermes Agent's own screen: the chat's home is Desktop's", async () => {
    const host = new OutsideChatHost({ push: () => {}, storePath: null, timeline: true, engine: chat => new FakeEngine(chat.harness),
      openInCli: async () => ({ close: () => {} }) });
    const chat = host.create({ harness: "hermes", cwd: "/work/a" }).sessionId;
    expect(await host.openInCli(chat, 1)).toEqual({ ok: false, message: "No resume command." });
    await host.dispose();
  });
});

it("Messages isolation cancels an outside permission and rejects a late answer", async () => {
  const {chatWallet} = await import("../../chatWallet.js");
  const {host,engines,pushed} = setup(null,{timeline:true});
  const {sessionId} = host.create({harness:"claude-code",cwd:"/fixture"});
  await host.prompt(prompt(sessionId,"write"));
  engines[0]!.emit({type:"permission",askId:"a",toolName:"mcp.agenc_market.market_job",onceOnly:true});
  const card = pushed.flatMap(event => event.kind === "permission-request" ? [event.permission] : [])[0]!;
  chatWallet.mark(sessionId,"messages");
  expect(host.respondPermission(card.pendingId,{behavior:"allow"})).toBe(false);
  expect(engines[0]!.answers).toEqual([["a","deny"]]);
  await host.dispose();
});
