/** Test helpers: recorded CLI streams replayed through a fake process, an engine and the chat host. */
import type { IpcEvent } from "../../../shared/types.js";
import { OutsideChatHost } from "./chatHost.js";
import { ClaudeEngine } from "./claudeEngine.js";
import { CodexEngine } from "./codexEngine.js";
import type { OutsideAgentEngine } from "./engine.js";
import type { OutsideAgentId } from "../../../shared/outsideAgents.js";
import { FakeProcess } from "./fakeProcess.js";

/** Codex: the n-th request gets the n-th recorded answer, then the notifications that followed it. */
export function codexReplay(lines: Record<string, unknown>[]) {
  const responses: number[] = lines.flatMap((line, index) => ("id" in line && !("method" in line)) ? [index] : []);
  let requestCount = 0;
  return new FakeProcess((message, process) => {
    if (typeof message.method !== "string" || message.id === undefined) return;
    if (message.method === "account/read") {
      process.emit({ id: message.id, error: { code: -32601, message: "Method not found" } });
      return;
    }
    const at = responses[requestCount];
    requestCount += 1;
    if (at === undefined) return;
    process.emit({ ...lines[at], id: message.id });
    const end = responses[requestCount] ?? lines.length;
    for (const line of lines.slice(at + 1, end)) process.emit(line);
  });
}

/** Claude Code: each user message gets the recorded lines of one turn, up to its result. */
export function claudeReplay(lines: Record<string, unknown>[]) {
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

/** A host with the timeline on, one chat, the recorded process behind it. */
export async function hostRun(harness: "codex" | "claude-code", process: FakeProcess, prompt: string) {
  const events: IpcEvent[] = [];
  const host = new OutsideChatHost({ push: event => events.push(event), storePath: null, timeline: true, flushMs: 5,
    engine: (): OutsideAgentEngine => harness === "codex"
      ? new CodexEngine({ spawn: async () => process, cwd: "/work/project", externallySandboxed: true, clientVersion: "0.0.0" })
      : new ClaudeEngine({ spawn: async () => process }) });
  const session = host.create({ harness, cwd: "/work/project" });
  // As recorded: a model picked first (Codex then reads the thread's settings once the turn started).
  host.pick(session.sessionId, harness === "codex" ? { model: "gpt-6-luna", effort: "low" } : { model: "haiku", effort: "medium" });
  await host.prompt({ sessionId: session.sessionId, content: prompt, operationId: "op-1", clientMessageId: "cm-1" });
  for (let i = 0; i < 50 && !events.some(event => event.kind === "turn-result"); i += 1) await new Promise(resolve => setTimeout(resolve, 10));
  const turns = host.turns(session.sessionId);
  await host.dispose();
  return { events, turns, sessionId: session.sessionId };
}


/**
 * An ACP recording ({dir: "in"|"out", line} per line, from
 * scripts/outside-acp/record-handshake.mjs): each request the client writes
 * gets the notifications recorded since the previous answer, then the next
 * recorded answer under the client's own id.
 */
export function acpReplay(recording: Record<string, unknown>[]) {
  const incoming = recording.filter(entry => entry.dir === "in").map(entry => JSON.parse(String(entry.line)) as Record<string, unknown>);
  const answers = incoming.flatMap((line, index) => ("id" in line && !("method" in line)) ? [index] : []);
  let count = 0;
  return new FakeProcess((message, process) => {
    if (typeof message.method !== "string" || message.id === undefined) return;
    const at = answers[count];
    count += 1;
    if (at === undefined) return;
    // An ACP agent streams a request's updates before its answer (session/prompt answers when the turn ends).
    const from = count === 1 ? 0 : answers[count - 2]! + 1;
    for (const line of incoming.slice(from, at)) process.emit(line);
    process.emit({ ...incoming[at], id: message.id });
  });
}

/** A host with the timeline on and one chat whose engine the caller makes. */
export async function hostRunEngine(harness: OutsideAgentId, engine: () => OutsideAgentEngine, prompt: string,
  pick?: { model: string | null; effort: string | null }) {
  const events: IpcEvent[] = [];
  const host = new OutsideChatHost({ push: event => events.push(event), storePath: null, timeline: true, flushMs: 5, engine });
  const session = host.create({ harness, cwd: "/work/project" });
  if (pick !== undefined) host.pick(session.sessionId, pick);
  await host.prompt({ sessionId: session.sessionId, content: prompt, operationId: "op-1", clientMessageId: "cm-1" });
  for (let i = 0; i < 50 && !events.some(event => event.kind === "turn-result"); i += 1) await new Promise(resolve => setTimeout(resolve, 10));
  const turns = host.turns(session.sessionId);
  await host.dispose();
  return { events, turns, sessionId: session.sessionId };
}
