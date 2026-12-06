/**
 * Live check, off by default: Codex's plan mode asks the person through
 * `item/tool/requestUserInput`. With the timeline switch on the chat host puts
 * the question on the question card (an AskUserQuestion ask), the card's
 * answer goes back to Codex in its own shape, and Codex plans on it.
 *
 * The person's installed codex with its own login, started directly (no wall
 * and no Market bridge: this checks the question round trip only), in an empty
 * scratch folder, read-only, at low effort, on a thread Codex keeps out of its
 * history (`ephemeral`, added to thread/start on the way to the app server).
 *
 *   AGENC_OUTSIDE_AGENT_LIVE=questions-codex npx vitest run src/main/outsideAgents/chat/codexQuestions.live.test.ts
 *
 * AGENC_CODEX_QUESTIONS_RECORD=<file.jsonl> also writes what the app server
 * said, with paths, the machine and the account left out, for codexQuestions.test.ts.
 */
import { afterEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname, tmpdir } from "node:os";
import { join } from "node:path";
import type { IpcEvent, PendingPermission } from "../../../shared/types.js";
import { OutsideChatHost } from "./chatHost.js";
import { CodexEngine } from "./codexEngine.js";
import type { AgentProcess } from "./engine.js";

const wanted = (process.env.AGENC_OUTSIDE_AGENT_LIVE ?? "").split(",").map(item => item.trim()).filter(Boolean);
const PROMPT = "I want one config file in this empty folder for a small command line tool. Before you plan, use request_user_input " +
  "to ask me which format it should use: JSON, YAML or TOML. Then give the plan. Do not write anything.";
/**
 * Notifications about the account, this machine and the person's own Codex
 * setup (their MCP servers, hooks, skills, moderation): never in a recording.
 */
const PRIVATE = new Set(["remoteControl/status/changed", "account/updated", "account/rateLimits/updated", "mcpServer/startupStatus/updated",
  "hook/started", "hook/completed", "warning", "turn/moderationMetadata"]);

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** `codex app-server` as an AgentProcess; every line it writes is kept, and thread/start asks for an ephemeral thread. */
function appServer(cwd: string, lines: string[]): AgentProcess {
  const child = spawn("codex", ["app-server"], { cwd, stdio: ["pipe", "pipe", "pipe"] });
  let buffer = "";
  let stderr = "";
  const listeners: Array<(line: string) => void> = [];
  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let at: number;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (line.trim().length === 0) continue;
      lines.push(line);
      for (const listener of listeners) listener(line);
    }
  });
  child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString("utf8")).slice(-4000); });
  return {
    write(line) {
      const message = JSON.parse(line) as Record<string, unknown>;
      if (message.method === "thread/start") message.params = { ...(message.params as Record<string, unknown>), ephemeral: true };
      child.stdin.write(`${JSON.stringify(message)}\n`);
    },
    closeInput() { child.stdin.end(); },
    onLine(listener) { listeners.push(listener); },
    onExit(listener) { child.on("exit", (code, signal) => listener(code, signal)); },
    stderrTail() { return stderr; },
    kill(signal) { child.kill(signal ?? "SIGTERM"); },
  };
}

/** The recording: what the app server said, without the account, the machine or local paths. */
function recording(lines: readonly string[], cwd: string): string {
  const home = homedir();
  const scrub = (value: unknown): unknown => {
    if (typeof value === "string") return value.split(cwd).join("/work/project").split(home).join("/home/person").split(hostname()).join("host");
    if (Array.isArray(value)) return value.map(scrub);
    if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, scrub(entry)]));
    return value;
  };
  return lines.flatMap(line => {
    const message = JSON.parse(line) as Record<string, unknown>;
    if (typeof message.method === "string" && PRIVATE.has(message.method)) return [];
    const result = message.result as Record<string, unknown> | undefined;
    if (result !== undefined && typeof result.userAgent === "string") return [JSON.stringify({ ...message, result: { userAgent: "codex", platformFamily: "unix" } })];
    // Which instruction files the person keeps is theirs.
    if (result !== undefined && Array.isArray(result.instructionSources)) return [JSON.stringify(scrub({ ...message, result: { ...result, instructionSources: [] } }))];
    // Codex's own instructions for the mode are its text, not part of what is checked.
    const settings = message.method === "thread/settings/updated" ? (message.params as { threadSettings?: { collaborationMode?: { settings?: Record<string, unknown> } } }).threadSettings?.collaborationMode?.settings : undefined;
    if (settings !== undefined && typeof settings.developer_instructions === "string") settings.developer_instructions = "[left out of the recording]";
    return [JSON.stringify(scrub(message))];
  }).join("\n") + "\n";
}

describe.skipIf(!wanted.includes("questions-codex"))("Codex's questions on the card, live", () => {
  it("plan mode asks on the card, the answer goes back in Codex's shape, and the plan uses it", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "codex-questions-")); dirs.push(cwd);
    const lines: string[] = [];
    const events: IpcEvent[] = [];
    const sent: Array<Record<string, unknown>> = [];
    const host = new OutsideChatHost({ push: event => events.push(event), storePath: null, timeline: true, flushMs: 5,
      engine: () => new CodexEngine({ cwd, externallySandboxed: false, clientVersion: "0.0.0", timeline: true, requestTimeoutMs: 240_000,
        spawn: async () => {
          const process = appServer(cwd, lines);
          const write = process.write.bind(process);
          process.write = line => { sent.push(JSON.parse(line) as Record<string, unknown>); write(line); };
          return process;
        } }) });
    try {
      const { sessionId } = host.create({ harness: "codex", cwd, permissionMode: "default" });
      expect(host.pick(sessionId, { model: null, effort: "low" })).toEqual({ ok: true });
      expect(await host.setMode(sessionId, "plan")).toEqual({ ok: true });
      await host.prompt({ sessionId, content: PROMPT, operationId: "op-1", clientMessageId: "cm-1" });
      const answered: Array<{ readonly question: string; readonly answer: string }> = [];
      const deadline = Date.now() + 280_000;
      while (Date.now() < deadline && !events.some(event => event.kind === "turn-result")) {
        for (const event of events.splice(0)) {
          if (event.kind === "turn-result") { events.push(event); break; }
          if (event.kind !== "permission-request") continue;
          const permission: PendingPermission = event.permission;
          if (permission.toolName !== "AskUserQuestion") { host.respondPermission(permission.pendingId, { behavior: "deny" }); continue; }
          // What the card sends when the person picks: YAML where it is offered, else the first option, else own words.
          const questions = (permission.input as { questions: Array<{ question: string; options?: Array<{ label: string }> }> }).questions;
          const picks = Object.fromEntries(questions.map(question => {
            const label = question.options?.find(option => /yaml/i.test(option.label))?.label ?? question.options?.[0]?.label ?? "YAML, please";
            answered.push({ question: question.question, answer: label });
            return [question.question, label];
          }));
          host.respondPermission(permission.pendingId, { behavior: "allow", scope: "once",
            askUserQuestionInput: { ...(permission.input as Record<string, unknown>), answers: picks } });
        }
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      const record = process.env.AGENC_CODEX_QUESTIONS_RECORD;
      if (record) writeFileSync(record, recording(lines, cwd));
      // Codex asked, on the card.
      const asked = lines.map(line => JSON.parse(line) as Record<string, unknown>).filter(message => message.method === "item/tool/requestUserInput");
      expect(asked.length).toBeGreaterThan(0);
      expect(answered.length).toBeGreaterThan(0);
      // The answer went back under the request's own id, keyed by Codex's question id.
      const request = asked[0]!;
      const params = request.params as { questions: Array<{ id: string; question: string }> };
      const reply = sent.find(message => message.id === request.id && message.method === undefined);
      expect(reply).toMatchObject({ result: { answers: { [params.questions[0]!.id]: { answers: [answered[0]!.answer] } } } });
      // Codex finished the turn on it.
      const turns = host.turns(sessionId);
      expect(turns.at(-1)?.end).toMatchObject({ state: "done" });
      console.log(JSON.stringify({ asked: asked.map(message => message.params), answered, plan: JSON.stringify(turns.at(-1)?.parts.filter(part => part.type === "plan")).slice(0, 1200) }, null, 1));
    } finally {
      await host.dispose();
    }
  }, 320_000);
});
