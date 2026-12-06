import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { IpcEvent } from "../../../shared/types.js";
import { OutsideChatHost } from "./chatHost.js";
import { AcpEngine } from "./acpEngine.js";
import { ClaudeEngine } from "./claudeEngine.js";
import { CodexEngine } from "./codexEngine.js";
import { FakeProcess, readFixture } from "./fakeProcess.js";
import { isRecord } from "./engine.js";

type Agent = "claude-code" | "codex" | "opencode";
type Line = Record<string, unknown>;
const dir = join(import.meta.dirname, "fixtures", "corpus");
const steps: Record<Agent, Record<string, string>> = {
  "claude-code": { command: "command", create: "write", deny: "write", edit: "read edit", error: "read", list: "search", read: "read" },
  codex: { command: "command", create: "command", deny: "command", edit: "command", error: "command", list: "command", read: "command", cancel: "command" },
  opencode: { command: "command", create: "edit", deny: "command", edit: "search read edit", error: "read", list: "read", read: "read" },
};

// Read the expected words from one authoritative source per protocol, independent of the adapter's delta handling.
function transcriptText(agent: Agent, wire: Line[]): string {
  return wire.flatMap(line => {
    if (agent === "claude-code" && line.type === "assistant" && isRecord(line.message) && Array.isArray(line.message.content)) {
      return line.message.content.filter(isRecord).flatMap(block => block.type === "text" ? [block.text] : []);
    }
    if (!isRecord(line.params)) return [];
    const { item, update } = line.params;
    if (agent === "codex" && line.method === "item/completed" && isRecord(item) && item.type === "agentMessage") return [item.text];
    if (agent === "opencode" && isRecord(update) && update.sessionUpdate === "agent_message_chunk" && isRecord(update.content)) return [update.content.text];
    return [];
  }).join("");
}

async function replay(agent: Agent, scenario: string, wire: Line[], mutate: boolean) {
  const events: IpcEvent[] = [];
  let cancel = () => {};
  function deliver(line: Line) {
    if (mutate) {
      proc.emit({ method: "future/event", type: "future_event", params: { extension: ["unused"] } });
      proc.emit({ method: "session/update", params: { update: { sessionUpdate: "future_update" } } });
      proc.emit({ method: "item/completed", params: { item: { type: "future_item", id: "extra" } } });
    }
    proc.emit(mutate ? { ...line, future_field: { nested: 1 }, ...(isRecord(line.params) ? { params: { ...line.params, extra: null } } : {}) } : line);
  }
  let cursor = 0;
  const proc = new FakeProcess(message => {
    if (agent === "claude-code") {
      if (message.type !== "user") return;
      for (const line of wire) {
        // The live capture used Claude's stdio permission channel. Desktop normally receives the same request on its MCP binding.
        if (line.type === "control_request" && isRecord(line.request) && typeof line.request.tool_name === "string") {
          void claude.askPermission({ tool_name: line.request.tool_name, input: line.request.input,
            ...(typeof line.request.tool_use_id === "string" ? { tool_use_id: line.request.tool_use_id } : {}) });
        }
        if (scenario === "cancel" && line.type === "user") cancel();
        deliver(line);
      }
      return;
    }
    if (message.id === undefined || typeof message.method !== "string") return;
    // These recordings precede the optional local account check. Replay the recorded turn on its own.
    if (agent === "codex" && message.method === "account/read") {
      proc.emit({ id: message.id, error: { code: -32601, message: "Method not found" } });
      return;
    }
    // Codex sends updates after the turn/start acknowledgement. ACP responds after its updates.
    const isReply = (line: Line) => line.id !== undefined && line.method === undefined;
    while (cursor < wire.length) {
      const line = wire[cursor++]!;
      if (!isReply(line)) { deliver(line); continue; }
      deliver({ ...line, id: message.id });
      break;
    }
    if (agent === "codex") {
      while (cursor < wire.length && !isReply(wire[cursor]!)) deliver(wire[cursor++]!);
      if (scenario === "cancel" && message.method === "turn/start") cancel();
    }
  });
  const claude = new ClaudeEngine({ spawn: async () => proc, agentTurns: true });
  const engine = agent === "claude-code" ? claude : agent === "codex"
    ? new CodexEngine({ spawn: async () => proc, cwd: "/work/project", externallySandboxed: true, clientVersion: "test", timeline: true })
    : new AcpEngine({ harness: agent, label: "OpenCode", cwd: "/work/project", clientVersion: "test", spawn: async () => ({ process: proc, mcpServers: [] }) });
  const host = new OutsideChatHost({ engine: () => engine, timeline: true, storePath: null, push(event) {
    events.push(event);
    if (event.kind === "permission-request") host.respondPermission(event.permission.pendingId, { behavior: scenario === "deny" ? "deny" : "allow" });
  } });
  const { sessionId } = host.create({ harness: agent, cwd: "/work/project" });
  cancel = () => { void host.cancel({ sessionId, operationId: "op" }); };
  try {
    await host.prompt({ sessionId, operationId: "op", clientMessageId: "msg", content: scenario });
    await expect.poll(() => events.filter(event => event.kind === "turn-result").length, { interval: 5, timeout: 1000 }).toBe(1);
    const turns = host.turns(sessionId);
    expect(turns).toHaveLength(1);
    return turns[0]!;
  } finally { proc.exit(0); await host.dispose(); }
}

for (const agent of ["claude-code", "codex", "opencode"] as const) {
  const files = readdirSync(join(dir, agent)).filter(name => name.endsWith(".jsonl"));
  describe(agent, () => {
    it("has at least ten distinct recorded turns", () => expect(files.length).toBeGreaterThanOrEqual(10));
    for (const file of files) {
      const name = file.replace(".jsonl", "");
      const wire = readFixture(readFileSync(join(dir, agent, file), "utf8"));
      it.each([false, true])(`${name}, extended wire = %s`, async mutated => {
        const turn = await replay(agent, name, wire, mutated);
        expect(turn.end?.state).toBe(name === "cancel" ? "stopped" : name === "sign-in-error" ? "failed" : "done");
        expect(turn.parts.filter(p => p.type === "step").map(p => p.kind).join(" ")).toBe(steps[agent][name] ?? "");
        const words = turn.parts.flatMap(p => p.type === "message" && p.role === "agent" ? [p.text] : []).join("");
        if (name === "sign-in-error") {
          expect(turn.end).toMatchObject({ code: "OUTSIDE_AUTH_REQUIRED", message: "Not signed in", retry: "now" });
          expect(words).toBe("");
          expect(turn.parts.some(part => part.type === "notice")).toBe(false);
        } else expect(words).toBe(transcriptText(agent, wire));
        if (name === "deny") expect(turn.parts.filter(p => p.type === "ask").map(p => p.answer)).toContain("deny");
      });
    }
  });
}

it.each([
  ["claude-code", '"error":"authentication_failed"', '"error":"billing_error"'],
  ["codex", '"httpStatusCode":401', '"httpStatusCode":403'],
  ["codex", '"modelProvider":"openai"', '"modelProvider":"local"'],
] as const)("keeps the recorded %s diagnostic ordinary when its structured signal changes to %s", async (agent, before, after) => {
  const recording = readFileSync(join(dir, agent, "sign-in-error.jsonl"), "utf8");
  expect(recording).toContain(before);
  const turn = await replay(agent, "sign-in-error", readFixture(recording.replaceAll(before, after)), false);
  expect(turn.end?.state).toBe("failed");
  expect(turn.end).not.toHaveProperty("code");
  expect(turn.end).not.toHaveProperty("canSignIn");
});
