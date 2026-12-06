/** Rollback in the two engines with their own way back: Claude Code's resume-at with a fork, Codex's thread/fork. */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CodexEngine } from "./codexEngine.js";
import { ClaudeEngine } from "./claudeEngine.js";
import { FakeProcess, readFixture } from "./fakeProcess.js";
import { chatArgs } from "../harnesses.js";

const codexLines = readFixture(readFileSync(join(import.meta.dirname, "fixtures", "codex-app-server.jsonl"), "utf8"));
const claudeLines = readFixture(readFileSync(join(import.meta.dirname, "fixtures", "claude-stream-json.jsonl"), "utf8"));
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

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

describe("Claude Code", () => {
  it("passes --resume-session-at with --fork-session only with a session to resume", () => {
    const id = "0b9c7a52-1f0e-4d8e-9a77-3c1d2e4f5a6b";
    expect(chatArgs("claude-code", { resume: "sess-12345678", resumeAt: id })).toEqual(expect.arrayContaining(
      ["--resume", "sess-12345678", "--resume-session-at", id, "--fork-session"]));
    expect(chatArgs("claude-code", { resume: "sess-12345678" })).not.toContain("--fork-session");
    expect(() => chatArgs("claude-code", { resume: null, resumeAt: id })).toThrow();
    expect(() => chatArgs("claude-code", { resume: "sess-12345678", resumeAt: "--evil" })).toThrow();
  });

  it("resumes at the anchor once, then the forked session whole; reports the last message as its anchor", async () => {
    const spawned: Array<Record<string, unknown>> = [];
    const processes: FakeProcess[] = [];
    const engine = new ClaudeEngine({
      sessionId: "sess-old-0001", resumeAt: "anchor-uuid-0001",
      spawn: async (options) => {
        spawned.push({ ...options });
        const process = new FakeProcess((message, p) => {
          if (message.type !== "user") return;
          p.emit({ type: "system", subtype: "init", session_id: "sess-fork-0002", model: "claude-haiku-5-5" });
          p.emit({ type: "assistant", uuid: "assistant-uuid-0003", message: { id: "msg-1", content: [{ type: "text", text: "done" }] } });
          p.emit({ type: "result", subtype: "success", uuid: "result-uuid", usage: {} });
        });
        processes.push(process);
        return process;
      },
    });
    await engine.send("again");
    await flush();
    expect(spawned[0]).toMatchObject({ resume: "sess-old-0001", resumeAt: "anchor-uuid-0001" });
    expect(engine.agentSessionId).toBe("sess-fork-0002");
    expect(engine.rewindAnchor).toBe("assistant-uuid-0003");
    // A later process resumes the fork whole.
    processes[0]!.exit(0);
    await engine.send("more");
    await flush();
    expect(spawned[1]).toEqual({ resume: "sess-fork-0002" });
  });

  it("the recorded stream carries message uuids", () => {
    expect(claudeLines.some(line => (line.type === "assistant") && typeof line.uuid === "string")).toBe(true);
  });
});

describe("Codex", () => {
  it("forks the saved thread through the anchor turn instead of resuming it", async () => {
    const process = codexReplay(codexLines);
    const engine = new CodexEngine({ spawn: async () => process, cwd: "/work/project", threadId: "thread-saved",
      forkThroughTurn: "turn-2", externallySandboxed: false, clientVersion: "0.0.0" });
    await engine.send("hello");
    const written = process.written as Array<Record<string, unknown>>;
    expect(written.find(message => message.method === "thread/resume")).toBeUndefined();
    expect(written.find(message => message.method === "thread/fork")?.params)
      .toEqual({ threadId: "thread-saved", lastTurnId: "turn-2", excludeTurns: true, cwd: "/work/project" });
  });

  it("never takes the fork's own thread for a sub-agent when it speaks before Codex answers the fork", async () => {
    // codex-cli 0.167.1 announced the forked thread before its thread/fork answer named it: the chat then showed a
    // "Sub-agent · running" card, with the fork's own id, that never ended (measured 2026-11-18).
    const process = new FakeProcess((message, p) => {
      if (message.method === "initialize") p.emit({ id: message.id, result: {} });
      if (message.method === "thread/fork") {
        p.emit({ method: "thread/started", params: { threadId: "thread-fork", thread: { id: "thread-fork" } } });
        p.emit({ method: "thread/tokenUsage/updated", params: { threadId: "thread-fork", tokenUsage: { total: { totalTokens: 10 } } } });
        p.emit({ id: message.id, result: { thread: { id: "thread-fork" }, model: "gpt-6-luna" } });
      }
      if (message.method === "turn/start") {
        p.emit({ id: message.id, result: { turn: { id: "turn-3" } } });
        p.emit({ method: "turn/completed", params: { threadId: "thread-fork", turn: { id: "turn-3", status: "completed" } } });
      }
    });
    const engine = new CodexEngine({ spawn: async () => process, cwd: "/work/project", threadId: "thread-saved",
      forkThroughTurn: "turn-2", externallySandboxed: true, clientVersion: "0.0.0" });
    const events: string[] = [];
    engine.onEvent(event => events.push(event.type));
    await engine.send("again");
    for (let i = 0; i < 20 && engine.busy; i += 1) await flush();
    expect(engine.agentSessionId).toBe("thread-fork");
    expect(events.filter(type => type === "child" || type === "child_event")).toEqual([]);
    expect(events).toContain("turn_completed");
  });

  it("reports the last finished turn as its anchor", async () => {
    const process = codexReplay(codexLines);
    const engine = new CodexEngine({ spawn: async () => process, cwd: "/work/project", externallySandboxed: true, clientVersion: "0.0.0" });
    await engine.send("hello");
    for (let i = 0; i < 20 && engine.busy; i += 1) await flush();
    const completed = codexLines.find(line => line.method === "turn/completed") as { params: { turn: { id: string } } } | undefined;
    expect(engine.rewindAnchor).toBe(completed?.params.turn.id);
  });
});
