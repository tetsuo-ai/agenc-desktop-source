/**
 * Test helpers for the agents' own modes: a Codex app server and an ACP agent
 * answering by method, with what the real ones answered. Codex: the presets
 * `collaborationMode/list` gave on codex-cli 0.167.1 (with the experimental
 * API). OpenCode: its own session/new answer (fixtures/acp-opencode-handshake.jsonl).
 * Grok Build, Antigravity CLI and Hermes Agent: theirs, signed in (fixtures/acp-*-session.jsonl).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AcpEngine } from "./acpEngine.js";
import { ClaudeEngine } from "./claudeEngine.js";
import { CodexEngine } from "./codexEngine.js";
import { FakeProcess, readFixture } from "./fakeProcess.js";
import { NO_OUTSIDE_MODES, type OutsideAgentId, type OutsideChatModes } from "../../../shared/outsideAgents.js";

type Json = Record<string, unknown>;

/** What `collaborationMode/list` answered on codex-cli 0.167.1 (initialize with experimentalApi). */
export const CODEX_PRESETS: Json = { data: [
  { name: "Plan", mode: "plan", model: null, reasoning_effort: "medium" },
  { name: "Default", mode: "default", model: null, reasoning_effort: null },
] };

/** A Codex app server that answers each request by its method. */
export function codexServer(options: { presets?: Json | "refuse"; resume?: Json } = {}): FakeProcess {
  let turn = 0;
  return new FakeProcess((message, process) => {
    if (typeof message.method !== "string" || message.id === undefined) return;
    const answer = (result: Json) => process.emit({ id: message.id, result });
    switch (message.method) {
      case "initialize": answer({ userAgent: "codex" }); return;
      case "collaborationMode/list":
        if (options.presets === "refuse") process.emit({ id: message.id, error: { code: -32600, message: "collaborationMode/list requires experimentalApi capability" } });
        else answer(options.presets ?? CODEX_PRESETS);
        return;
      case "thread/start": answer({ thread: { id: "thread-1" }, model: "gpt-6-astra", reasoningEffort: "high" }); return;
      case "thread/resume": answer({ thread: { id: "thread-1" }, model: "gpt-6-astra", reasoningEffort: "high", ...(options.resume ?? {}) }); return;
      case "turn/start": turn += 1; answer({ turn: { id: `turn-${turn}`, status: "inProgress" } }); return;
      case "model/list": answer({ data: [{ id: "gpt-6-astra", model: "gpt-6-astra", isDefault: true, inputModalities: ["text", "image"] }] }); return;
      default: answer({});
    }
  });
}

/** An agent's own initialize and session/new answers, from a recording in fixtures/. */
export function recordedSession(file: string): { readonly initialize: Json; readonly session: Json } {
  const recording = readFixture(readFileSync(join(import.meta.dirname, "fixtures", file), "utf8"));
  const answers = recording.filter(entry => entry.dir === "in").map(entry => JSON.parse(String(entry.line)) as Json)
    .filter(line => "id" in line && !("method" in line));
  return { initialize: answers[0]!.result as Json, session: answers[1]!.result as Json };
}

/** OpenCode's own initialize and session/new answers, recorded on this PC. */
export const opencodeSession = recordedSession("acp-opencode-handshake.jsonl");
/** Grok Build 1.0.89 and Antigravity CLI 1.4.12, signed in, recorded on this Mac (2026-11-19): neither offers a mode. */
export const grokSession = recordedSession("acp-grok-1.0.89-session.jsonl");
export const antigravitySession = recordedSession("acp-antigravity-1.4.12-session.jsonl");
/**
 * Hermes Agent 0.23.2 (recorded on this Mac 2026-11-19, its 60 models cut to three): its edit approval modes twice,
 * as `modes` (default, accept_edits, dont_ask) and as the config option `edit_approval_policy` of the mode category
 * (ask, workspace_session, session) under the same names. The client takes the config option, ACP's newer form.
 */
export const hermesSession = recordedSession("acp-hermes-0.23.2-session.jsonl");
/** OpenCode 2.3.2 (recorded on this Mac 2026-11-19, its models cut to three): its config option `mode`, Build and Plan. */
export const opencode232Session = recordedSession("acp-opencode-2.3.2-session.jsonl");

/** An ACP agent answering by method with the given session answer; every other request succeeds. */
export function acpAgent(session: Json, init: Json = opencodeSession.initialize): FakeProcess {
  return new FakeProcess((message, process) => {
    if (typeof message.method !== "string" || message.id === undefined) return;
    const answer = (result: Json) => process.emit({ jsonrpc: "2.0", id: message.id, result });
    switch (message.method) {
      case "initialize": answer(init); return;
      case "session/new": answer(session); return;
      case "session/set_config_option": {
        const params = message.params as Json;
        const options = Array.isArray(session.configOptions) ? session.configOptions as Json[] : [];
        answer({ configOptions: options.map(option => option.id === params.configId ? { ...option, currentValue: params.value } : option) });
        return;
      }
      case "session/prompt": answer({ stopReason: "end_turn" }); return;
      default: answer({});
    }
  });
}

export function codexModesEngine(process: FakeProcess, timeline = true, threadId?: string): CodexEngine {
  return new CodexEngine({ spawn: async () => process, cwd: "/work/project", externallySandboxed: true, clientVersion: "0.0.0", timeline,
    ...(threadId !== undefined ? { threadId } : {}) });
}

export function acpModesEngine(harness: OutsideAgentId, process: FakeProcess): AcpEngine {
  return new AcpEngine({ harness, label: harness, cwd: "/work/project", clientVersion: "0.0.0", timeline: true,
    spawn: async () => ({ process, mcpServers: [] }) });
}

/**
 * What each agent's engine answers for its modes, before any pick: Claude Code, Codex, Pi, and on their own recorded
 * answers OpenCode 2.3.2 (Build, Plan), Grok Build and Antigravity CLI (none) and Hermes Agent (its edit approval modes).
 */
export async function recordedModes(): Promise<Record<"claude-code" | "codex" | "opencode" | "pi" | "grok" | "antigravity" | "hermes", OutsideChatModes>> {
  const claude = new ClaudeEngine({ spawn: async () => new FakeProcess() });
  claude.setPermissionMode("default");
  const recorded = (harness: OutsideAgentId, session: { initialize: Json; session: Json }) =>
    acpModesEngine(harness, acpAgent(session.session, session.initialize)).modes();
  return {
    "claude-code": await claude.modes(),
    codex: await codexModesEngine(codexServer()).modes(),
    opencode: await recorded("opencode", opencode232Session),
    // Pi's engine has no modes: the host answers none.
    pi: NO_OUTSIDE_MODES,
    grok: await recorded("grok", grokSession),
    antigravity: await recorded("antigravity", antigravitySession),
    hermes: await recorded("hermes", hermesSession),
  };
}
