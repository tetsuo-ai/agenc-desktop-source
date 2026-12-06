/**
 * Each agent's own title for its chat, from what its real stream said on this Mac (2026-11-19), through its engine
 * and the chat host to the chat's row in the session list (`SessionInfo.title`), and from there into the chat's
 * saved title, over the one cut from the first message (`agentTitlePatch`, as the renderer applies it).
 *
 * First turns recorded through Desktop's own launcher (chat.live.test.ts, record-title-*), same first message:
 * Grok Build 1.0.89 and Hermes Agent 0.23.2 name the chat (ACP session_info_update); OpenCode 2.3.2 says no title.
 * Claude Code 2.1.327, Codex 0.167.1 and Pi 1.5.2 name no chat of their own; the lines they send when a
 * conversation has a name were recorded with no model call (a session renamed and resumed, a thread named and
 * resumed, a session named over RPC). Paths and names are replaced.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { IpcEvent, SessionInfo } from "../../../shared/types.js";
import type { OutsideAgentId } from "../../../shared/outsideAgents.js";
import { AcpEngine } from "./acpEngine.js";
import { ClaudeEngine } from "./claudeEngine.js";
import { CodexEngine } from "./codexEngine.js";
import { PiEngine } from "./piEngine.js";
import { OutsideChatHost } from "./chatHost.js";
import { Emitter, type OutsideAgentEngine, type OutsideAgentEvent } from "./engine.js";
import { FakeProcess, readFixture } from "./fakeProcess.js";
import { acpReplay, claudeReplay } from "./replay.js";
import { agentTitlePatch, renamedTitle, titleFromMessage, type ChatTitleMeta } from "../../../shared/chatTitle.js";

type Json = Record<string, unknown>;
const fixture = (name: string) => readFixture(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
/** A recorded process that ends when its input closes, as the CLIs do, so a chat stops at once. */
const ending = (process: FakeProcess): FakeProcess => { process.closeInput = () => { setTimeout(() => process.exit(0), 0); }; return process; };
const FIRST = "Create a file named grok-check.txt containing the word hello, then run the command ls in this folder and tell me what you see.";
/** A new chat's saved title once its first message went: "Create grok-check.txt and run ls". */
const SENT: ChatTitleMeta = { title: titleFromMessage(FIRST), titleSource: "prompt" };
/** The chat's saved title once the renderer read its row. */
const metaAfter = (row: SessionInfo, meta: ChatTitleMeta = SENT): ChatTitleMeta => ({ ...meta, ...agentTitlePatch(meta, row.title) });

/** One chat with this engine, one turn; the chat's row after it, and every title the row showed on the way. */
async function titledChat(harness: OutsideAgentId, engine: () => OutsideAgentEngine, timeline = true):
  Promise<{ readonly row: SessionInfo; readonly shown: readonly string[]; readonly first: string | null }> {
  const events: IpcEvent[] = [];
  const host = new OutsideChatHost({ push: event => events.push(event), storePath: null, timeline, flushMs: 5, engine });
  const shown: string[] = [];
  host.onSessionsChanged(() => {
    const title = host.sessions()[0]?.title;
    if (title !== undefined && shown.at(-1) !== title) shown.push(title);
  });
  const session = host.create({ harness, cwd: "/work/project" });
  await host.prompt({ sessionId: session.sessionId, content: FIRST, operationId: "op-1", clientMessageId: "cm-1" });
  for (let i = 0; i < 200 && !events.some(event => event.kind === "turn-result"); i += 1) await new Promise(resolve => setTimeout(resolve, 5));
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(events.some(event => event.kind === "turn-result")).toBe(true);
  const row = host.sessions()[0]!;
  const first = host.firstMessage(row.sessionId);
  await host.dispose();
  return { row, shown, first };
}

/** The ACP agents' recorded processes, kept to see what the client asked of them. */
const acpProcesses: FakeProcess[] = [];
const acpChat = (harness: OutsideAgentId, label: string, file: string) => () => new AcpEngine({ harness, label, timeline: true,
  cwd: "/work/project", clientVersion: "0.0.0", spawn: async () => {
    const process = ending(acpReplay(fixture(file)));
    acpProcesses.push(process);
    return { process, mcpServers: [] };
  } });
const asked = (process: FakeProcess | undefined) => (process?.written ?? []).map(message => (message as Json).method).filter(Boolean);

const [codexNamed, codexResumed] = fixture("codex-thread-name.jsonl") as [Json, Json];
const THREAD = String((codexNamed.params as Json).threadId);
/** Codex's app server: the recorded thread (named, or not yet), and a turn that may name it. */
function codexChat(thread: "named" | "unnamed", duringTurn: readonly Json[]) {
  return () => {
    const process = new FakeProcess((message, fake) => {
      if (message.method === "initialize") fake.emit({ id: message.id, result: {} });
      if (message.method === "account/read") fake.emit({ id: message.id, error: { code: -32601, message: "Method not found" } });
      if (message.method === "thread/resume") {
        const answer = structuredClone(codexResumed);
        if (thread === "unnamed") ((answer.result as Json).thread as Json).name = null;
        fake.emit({ ...answer, id: message.id });
      }
      if (message.method === "turn/start") {
        fake.emit({ id: message.id, result: { turn: { id: "u1" } } });
        fake.emit({ method: "turn/started", params: { threadId: THREAD, turn: { id: "u1" } } });
        for (const line of duringTurn) fake.emit(line);
        fake.emit({ method: "turn/completed", params: { threadId: THREAD, turn: { id: "u1", status: "completed", items: [] } } });
      }
    });
    return new CodexEngine({ timeline: true, spawn: async () => ending(process), cwd: "/work/project", threadId: THREAD,
      externallySandboxed: true, clientVersion: "0.0.0" });
  };
}

const [piChanged, piState] = fixture("pi-session-name.jsonl") as [Json, Json];
/** Pi's RPC mode: its recorded state (with the name it was given, or none yet), and a turn that may name it. */
function piChat(state: "named" | "unnamed", duringTurn: readonly Json[]) {
  return () => {
    const process = new FakeProcess((message, fake) => {
      if (message.type === "get_state") {
        const answer = structuredClone(piState);
        if (state === "unnamed") delete (answer.data as Json).sessionName;
        fake.emit({ ...answer, id: message.id });
      } else if (message.type === "prompt") {
        fake.emit({ id: message.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
        fake.emit({ type: "agent_start" });
        for (const line of duringTurn) fake.emit(line);
        fake.emit({ type: "agent_settled", aborted: false });
      } else fake.emit({ id: message.id, type: "response", command: message.type, success: false, error: "not in this test" });
    });
    return new PiEngine({ timeline: true, spawn: async () => ending(process) });
  };
}

const claudeNamed = fixture("claude-title.jsonl")[0]!;
/** Claude Code: a process that resumes a session renamed in Claude Code's own screen says its title, then a turn. */
const claudeChat = () => () => new ClaudeEngine({ spawn: async () => ending(claudeReplay([claudeNamed, ...fixture("claude-usage.jsonl")])) });

describe("an agent's own title for its chat reaches the chat's row", () => {
  it("Grok Build names the chat in its first turn (ACP session_info_update)", async () => {
    const { row, shown } = await titledChat("grok", acpChat("grok", "Grok Build", "acp-grok-1.0.89-title.jsonl"));
    expect(row.title).toBe("Create grok-check.txt then list directory contents");
    expect(shown).toEqual(["Create grok-check.txt then list directory contents"]);
    expect(metaAfter(row)).toEqual({ title: "Create grok-check.txt then list directory contents", titleSource: "agent" });
  });

  it("Hermes Agent's model title shows; its quick one, cut with an ellipsis, never does", async () => {
    const { row, shown } = await titledChat("hermes", acpChat("hermes", "Hermes Agent", "acp-hermes-0.23.2-title.jsonl"));
    expect(row.title).toBe("Create file and list folder");
    expect(shown).toEqual(["Create file and list folder"]);
    expect(metaAfter(row)).toEqual({ title: "Create file and list folder", titleSource: "agent" });
  });

  it("OpenCode keeps a title it does not stream: read once from its session list after the first turn", async () => {
    const { row, shown } = await titledChat("opencode", acpChat("opencode", "OpenCode", "acp-opencode-2.3.2-title.jsonl"));
    expect(row.title).toBe("Create grok-check.txt and list files");
    expect(shown).toEqual(["Create grok-check.txt and list files"]);
    expect(metaAfter(row)).toEqual({ title: "Create grok-check.txt and list files", titleSource: "agent" });
    // One request after the turn's answer, for this folder.
    expect(asked(acpProcesses.at(-1))).toEqual(["initialize", "session/new", "session/prompt", "session/list"]);
    expect(acpProcesses.at(-1)!.written.at(-1)).toMatchObject({ method: "session/list", params: { cwd: "/work/project" } });
  });

  it("an agent that streams its title is never asked for it (Grok Build and Hermes Agent list their sessions too)", async () => {
    await titledChat("grok", acpChat("grok", "Grok Build", "acp-grok-1.0.89-title.jsonl"));
    expect(asked(acpProcesses.at(-1))).not.toContain("session/list");
    await titledChat("hermes", acpChat("hermes", "Hermes Agent", "acp-hermes-0.23.2-title.jsonl"));
    expect(asked(acpProcesses.at(-1))).not.toContain("session/list");
  });

  it("Claude Code says the title of a session it resumes (session_title_changed)", async () => {
    const { row } = await titledChat("claude-code", claudeChat());
    expect(row.title).toBe("Probe name set in Claude Code");
    expect(metaAfter(row)).toEqual({ title: "Probe name set in Claude Code", titleSource: "agent" });
  });

  it("Codex: a thread's name comes back on resume, and a name set during the chat arrives (thread/name/updated)", async () => {
    expect((await titledChat("codex", codexChat("named", []))).row.title).toBe("Probe name from the app server");
    const unnamed = await titledChat("codex", codexChat("unnamed", []));
    expect(unnamed.row.title).toBeUndefined();
    expect(metaAfter(unnamed.row).title).toBe("Create grok-check.txt and run ls");
    const named = await titledChat("codex", codexChat("unnamed", [codexNamed]));
    expect(named.row.title).toBe("Probe name from the app server");
    expect(metaAfter(named.row)).toEqual({ title: "Probe name from the app server", titleSource: "agent" });
  });

  it("Pi: a session's name from get_state, and one set during the chat (session_info_changed)", async () => {
    expect((await titledChat("pi", piChat("named", []))).row.title).toBe("Probe name from RPC");
    expect((await titledChat("pi", piChat("unnamed", []))).row.title).toBeUndefined();
    const named = await titledChat("pi", piChat("unnamed", [piChanged]));
    expect(named.row.title).toBe("Probe name from RPC");
    expect(metaAfter(named.row)).toEqual({ title: "Probe name from RPC", titleSource: "agent" });
  });

  it("with the timeline switch off nothing changes: no title on the row", async () => {
    const { row } = await titledChat("grok", acpChat("grok", "Grok Build", "acp-grok-1.0.89-title.jsonl"), false);
    expect(row.title).toBeUndefined();
    expect(metaAfter(row)).toEqual(SENT);
  });

  it("a rename wins over every agent title that comes after it", async () => {
    const grok = (await titledChat("grok", acpChat("grok", "Grok Build", "acp-grok-1.0.89-title.jsonl"))).row;
    const hermes = (await titledChat("hermes", acpChat("hermes", "Hermes Agent", "acp-hermes-0.23.2-title.jsonl"))).row;
    // The first message's title, then the agent's own, then the person's rename (merged as updateSessionMeta does).
    const named = metaAfter(grok);
    expect(named.titleSource).toBe("agent");
    const renamed: ChatTitleMeta = { ...named, ...renamedTitle("  Login check  ") };
    expect(renamed).toEqual({ title: "Login check", titleSource: "person" });
    // The agent names it again (another title, or the chat moved to Hermes Agent): the person's name stays.
    expect(metaAfter(hermes, renamed)).toEqual(renamed);
    expect(metaAfter(grok, renamed)).toEqual(renamed);
    // Clearing the name hands the chat back to its automatic title: the next message's, then the agent's.
    const cleared: ChatTitleMeta = { ...renamed, ...renamedTitle("") };
    expect(cleared.title).toBeUndefined();
    expect(metaAfter(grok, { ...cleared, title: titleFromMessage(FIRST), titleSource: "prompt" }).titleSource).toBe("agent");
  });

  it("a session started again after a rollback does not rename the chat; the chat's own session still can", async () => {
    // Engine events as the chat's agent sends them; a rollback that cannot rewind the agent starts a new session,
    // seeded with the conversation so far, which the agent names after that seed.
    const events = new Emitter<OutsideAgentEvent>();
    const engine = { harness: "grok", agentSessionId: null, busy: false, onEvent: (listener: (event: OutsideAgentEvent) => void) => events.on(listener),
      send: async () => {}, answer: () => false, interrupt: async () => {}, stop: async () => {}, setChoice: () => {},
      models: async () => ({ harness: "grok", models: [], source: "documented", offersDefault: true }) } as unknown as OutsideAgentEngine;
    const host = new OutsideChatHost({ push: () => {}, storePath: null, timeline: true, engine: () => engine });
    const chat = host.create({ harness: "grok", cwd: "/work/project" });
    await host.models(chat.sessionId);
    const row = () => host.sessions()[0]!.title;
    events.emit({ type: "session", agentSessionId: "s1" });
    events.emit({ type: "title", title: "Create grok-check.txt then list directory contents" });
    events.emit({ type: "title", title: "List the new grok-check.txt" });
    expect(row()).toBe("List the new grok-check.txt");
    events.emit({ type: "session", agentSessionId: "s2" });
    events.emit({ type: "title", title: "Continue an earlier conversation" });
    expect(row()).toBe("List the new grok-check.txt");
    // Undone: the chat's own session again, which may still name it.
    events.emit({ type: "session", agentSessionId: "s1" });
    events.emit({ type: "title", title: "Check grok-check.txt" });
    expect(row()).toBe("Check grok-check.txt");
    await host.dispose();
  });

  it("a delegated job's chat named by its agent still says it is a job", async () => {
    const { row } = await titledChat("grok", acpChat("grok", "Grok Build", "acp-grok-1.0.89-title.jsonl"));
    const job: ChatTitleMeta = { title: `Grok Build job: ${titleFromMessage(FIRST)}`, titleSource: "prompt", titlePrefix: "Grok Build job: " };
    expect(metaAfter(row, job)).toEqual({ title: "Grok Build job: Create grok-check.txt then list directory contents",
      titleSource: "agent", titlePrefix: "Grok Build job: " });
  });

  it("the chat host gives a chat's first message, from which an older build cut its title", async () => {
    const { first } = await titledChat("grok", acpChat("grok", "Grok Build", "acp-grok-1.0.89-title.jsonl"));
    expect(first).toBe(FIRST);
  });

  it("a chat saved before titles kept where they came from keeps its title", async () => {
    const { row } = await titledChat("grok", acpChat("grok", "Grok Build", "acp-grok-1.0.89-title.jsonl"));
    const old: ChatTitleMeta = { title: "Create a file named grok-check.txt containing the word hello, then run the command ls in this" };
    expect(metaAfter(row, old)).toEqual(old);
    expect(agentTitlePatch(undefined, row.title)).toBeNull();
  });
});
