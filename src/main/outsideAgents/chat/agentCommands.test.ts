/**
 * The chat host keeps each outside chat's own commands (the chat look): the agent's latest list with the chat, kept
 * across a restart, for the open chat to ask for, each change marked in the chat's state; and a listed command sent
 * alone.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OutsideChatHost } from "./chatHost.js";
import { Emitter, type OutsideAgentEngine, type OutsideAgentEvent, type OutsideModelCatalog } from "./engine.js";
import { listedCommand, outsideCommands, type OutsideCommand } from "../../../shared/outsideAgents.js";

type Json = Record<string, unknown>;
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

class ListingEngine implements OutsideAgentEngine {
  readonly events = new Emitter<OutsideAgentEvent>();
  readonly sent: string[] = [];
  busy = false;
  agentSessionId: string | null = null;
  constructor(readonly harness: "claude-code") {}
  onEvent(listener: (event: OutsideAgentEvent) => void) { return this.events.on(listener); }
  async send(text: string) { this.sent.push(text); this.busy = true; this.events.emit({ type: "turn_started", turnId: `t-${this.sent.length}` }); }
  answer() { return false; }
  async interrupt() {}
  async stop() {}
  setChoice() {}
  async models(): Promise<OutsideModelCatalog> { return { harness: "claude-code", models: [], source: "documented", offersDefault: true }; }
  end() { this.busy = false; this.events.emit({ type: "turn_completed", turnId: `t-${this.sent.length}`, status: "completed" }); }
}

describe("the chat host keeps each chat's list", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
  const listed: OutsideCommand[] = [{ name: "context", description: "Show current context usage" }, { name: "greet", hint: "<name>" }];
  const prompt = (sessionId: string, content: string, n: number) => ({ sessionId, content, operationId: `op-${n}`, clientMessageId: `cm-${n}` });

  it("keeps the agent's latest list for the open chat to ask for, marks each change in the chat's state, switch on only", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agenc-slash-"));
    dirs.push(dir);
    const storePath = join(dir, "outside-chats.json");
    const engines: ListingEngine[] = [];
    let pushes = 0;
    const make = (timeline: boolean) => new OutsideChatHost({ push: () => {}, storePath, timeline,
      engine: () => { const engine = new ListingEngine("claude-code"); engines.push(engine); return engine; } });
    const host = make(true);
    host.onSessionsChanged(() => { pushes += 1; });
    const chat = host.create({ harness: "claude-code", cwd: "/work/project" });
    // Not listed yet: the state says nothing, so the menu lists nothing.
    expect(host.state(chat.sessionId)?.commandsSeq).toBeUndefined();
    expect(host.commands(chat.sessionId)).toBeNull();
    await host.prompt(prompt(chat.sessionId, "hello", 1));
    const before = pushes;
    engines[0]!.events.emit({ type: "commands", commands: listed });
    expect(host.commands(chat.sessionId)).toEqual(listed);
    const first = host.state(chat.sessionId)?.commandsSeq;
    expect(first).toEqual(expect.any(Number));
    expect(pushes).toBe(before + 1);
    // The same list again is not news; another one is, with a new mark.
    engines[0]!.events.emit({ type: "commands", commands: listed.map(command => ({ ...command })) });
    expect(pushes).toBe(before + 1);
    engines[0]!.events.emit({ type: "commands", commands: listed.slice(1) });
    expect(pushes).toBe(before + 2);
    expect(host.state(chat.sessionId)?.commandsSeq).not.toBe(first);
    engines[0]!.events.emit({ type: "commands", commands: listed });
    // The list itself never rides on the sessions every window gets.
    expect(JSON.stringify(host.sessions())).not.toContain("Show current context usage");
    await host.dispose();
    // Reopened: the list is there before the agent says anything.
    const again = make(true);
    expect(again.commands(chat.sessionId)).toEqual(listed);
    expect(again.state(chat.sessionId)?.commandsSeq).toEqual(expect.any(Number));
    await again.dispose();
    // The switch off: nothing of it reaches the renderer.
    const off = make(false);
    expect(off.state(chat.sessionId)?.commandsSeq).toBeUndefined();
    expect(off.commands(chat.sessionId)).toBeNull();
    await off.dispose();
  });

  it("drops a damaged list and keeps only names that type as one word", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agenc-slash-"));
    dirs.push(dir);
    const storePath = join(dir, "outside-chats.json");
    const host = new OutsideChatHost({ push: () => {}, storePath, timeline: true, engine: () => new ListingEngine("claude-code") });
    const one = host.create({ harness: "claude-code", cwd: "/work/project" });
    const two = host.create({ harness: "claude-code", cwd: "/work/project" });
    await host.dispose();
    const saved = JSON.parse(readFileSync(storePath, "utf8")) as { chats: Json[] };
    saved.chats.find(chat => chat.sessionId === one.sessionId)!.commands = "not a list";
    saved.chats.find(chat => chat.sessionId === two.sessionId)!.commands = [{ name: "fine", description: 7 }, { name: "two words" }, null];
    writeFileSync(storePath, JSON.stringify(saved));
    const reopened = new OutsideChatHost({ push: () => {}, storePath, timeline: true, engine: () => new ListingEngine("claude-code") });
    expect(reopened.commands(one.sessionId)).toBeNull();
    expect(reopened.state(one.sessionId)?.commandsSeq).toBeUndefined();
    expect(reopened.commands(two.sessionId)).toEqual([{ name: "fine" }]);
    await reopened.dispose();
  });

  it("sends a listed command alone and keeps the earlier conversation for the next message", async () => {
    const engine = new ListingEngine("claude-code");
    const host = new OutsideChatHost({ push: () => {}, storePath: null, timeline: true, engine: () => engine });
    const chat = host.create({ harness: "claude-code", cwd: "/work/project" });
    await host.prompt(prompt(chat.sessionId, "hello", 1));
    engine.events.emit({ type: "commands", commands: listed });
    engine.end();
    await flush();
    // A chat moved here from another agent: its first message carries the earlier messages.
    await host.prompt(prompt(chat.sessionId, "/context", 2), undefined, "Earlier: the person asked for a plan.");
    await flush();
    engine.end();
    await flush();
    await host.prompt(prompt(chat.sessionId, "and now?", 3));
    await flush();
    expect(engine.sent).toEqual(["hello", "/context", "Earlier: the person asked for a plan.\n\nand now?"]);
    await host.dispose();
  });
});

describe("the shared helpers", () => {
  it("keeps names that type as one word, once each, on one line without long dashes", () => {
    expect(outsideCommands([{ name: "/init", description: "Initialize \u2014 a new\nCLAUDE.md" }, { name: "init" },
      { name: "two words" }, { name: 3 }, { name: "__remote-workflow", hint: "" }, { name: "skill:release-notes", description: "x".repeat(300) }]))
      .toEqual([{ name: "init", description: "Initialize, a new CLAUDE.md" }, { name: "__remote-workflow" },
        { name: "skill:release-notes", description: `${"x".repeat(199)}…` }]);
  });

  it("finds the listed command a message runs", () => {
    const commands: OutsideCommand[] = [{ name: "context" }, { name: "greet" }];
    expect(listedCommand(commands, "/greet Ada")?.name).toBe("greet");
    expect(listedCommand(commands, "  /context")?.name).toBe("context");
    expect(listedCommand(commands, "/contextual")).toBeNull();
    expect(listedCommand(commands, "say /greet")).toBeNull();
    expect(listedCommand(undefined, "/greet")).toBeNull();
  });
});
