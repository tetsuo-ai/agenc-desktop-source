/**
 * One outside agent (the person's own Claude Code or Codex) as the agent of a
 * Desktop chat. Each CLI speaks its own documented protocol (Codex:
 * `codex app-server`, JSON-RPC over stdio; Claude Code: `claude -p` with
 * stream-json in and out). An adapter turns that into the small event shape
 * below, which the chat host maps onto the renderer's existing turn events.
 *
 * Nothing here routes through the Core daemon.
 */

/** What an adapter reports. Ids are the CLI's own where it has them. */
export type OutsideAgentEvent =
  | { readonly type: "context"; readonly usage: import("../../../shared/chatUsage.js").ChatContextUsage | null }
  /**
   * The account's usage windows, and how many usage limit resets the account
   * can use now when the CLI counts them (Codex's reset credits; absent: not known).
   */
  | { readonly type: "plan_limits"; readonly windows: readonly import("../../../shared/chatUsage.js").PlanWindow[]; readonly resets?: number }
  /**
   * The CLI's own session (Claude Code session id, Codex thread id), and the
   * model, effort and speed it reports, once known. Only what the CLI said.
   */
  | { readonly type: "session"; readonly agentSessionId: string; readonly model?: string; readonly effort?: string; readonly speed?: string }
  /** The agent's own commands for the chat's session, whole each time the agent lists them. */
  | { readonly type: "commands"; readonly commands: readonly import("../../../shared/outsideAgents.js").OutsideCommand[] }
  /**
   * The agent's own title for the chat's session, as its stream said it (ACP `session_info_update`, Claude Code's
   * `session_title_changed`, Codex's thread name, Pi's session name). Never made up by Desktop.
   */
  | { readonly type: "title"; readonly title: string }
  | { readonly type: "turn_started"; readonly turnId: string }
  /** Streaming assistant text. `messageId` groups the deltas of one message. */
  | { readonly type: "text_delta"; readonly messageId: string; readonly delta: string }
  /** A whole assistant message, after its deltas (or instead of them). */
  | { readonly type: "message"; readonly messageId: string; readonly text: string }
  /** The model the stream names for one of the turn's own assistant messages (Claude Code's stream-json). */
  | { readonly type: "message_model"; readonly model: string }
  | {
      readonly type: "tool_started";
      readonly callId: string;
      readonly toolName: string;
      readonly input?: unknown;
      /** The step's kind when the protocol says it (ACP's tool kind); else read from the tool's role. */
      readonly kind?: StepKind;
      /** The agent's own short title (ACP tool calls carry one). */
      readonly title?: string;
    }
  | {
      readonly type: "tool_finished";
      readonly callId: string;
      readonly toolName?: string;
      readonly output?: string;
      readonly isError?: boolean;
      /** The person said no on its card, or the CLI's own settings refused it. */
      readonly denied?: boolean;
      /** Only what the CLI reported. */
      readonly durationMs?: number;
      readonly exitCode?: number;
      /** A later, fuller title or input (ACP tool call updates). */
      readonly title?: string;
      readonly input?: unknown;
    }
  /** Live output of a running step (a command's stdout), as it comes. */
  | { readonly type: "tool_output"; readonly callId: string; readonly delta: string }
  /** Files a step changed, with the diff the CLI gave (Codex file changes, ACP diffs). */
  | { readonly type: "file_changes"; readonly callId: string; readonly files: readonly OutsideFileChange[] }
  /** The agent's thinking. Deltas grow one block; a whole block replaces it. */
  | { readonly type: "reasoning_delta"; readonly id: string; readonly delta: string }
  | { readonly type: "reasoning"; readonly id: string; readonly text: string; readonly redacted?: boolean }
  /** The agent's plan or to-do list, whole each time. */
  | {
      readonly type: "plan";
      readonly id: string;
      readonly origin: "todo" | "plan";
      readonly title?: string;
      readonly steps: readonly { readonly text: string; readonly state: "pending" | "running" | "done" }[];
    }
  | import("../../chatPictures.js").PictureOutput
  /** A picture the agent made (Codex image generation) or looked at (Codex image view, a read of a picture). */
  | { readonly type: "media"; readonly id: string; readonly paths: readonly string[]; readonly origin: "made" | "opened" }
  /** The CLI asks before it does something. Answer with `answer(askId, ...)`. */
  | {
      readonly type: "permission";
      readonly askId: string;
      readonly allowsChatScope?: true;
      /** A yes counts for this one call, and `reason` stands whole on the card: an agent's words to other people. */
      readonly onceOnly?: true;
      /** Nothing can say yes to this ask: `reason` says why. */
      readonly cannotAllow?: true;
      readonly toolName: string;
      readonly input?: unknown;
      readonly reason?: string;
      readonly callId?: string;
    }
  /** The CLI withdrew an ask (the turn ended, or it was answered elsewhere). */
  | { readonly type: "permission_closed"; readonly askId: string }
  /** What the CLI itself reports. Never filled in by Desktop. */
  | { readonly type: "usage"; readonly usage: OutsideAgentUsage }
  | {
      readonly type: "turn_completed";
      readonly turnId: string;
      readonly status: "completed" | "interrupted" | "failed";
      readonly error?: string;
      readonly authRequired?: true;
    }
  /** Something to tell the person that is not the agent's own words (a warning, a retry). */
  | { readonly type: "notice"; readonly text: string }
  /**
   * One of the agent's own sub-agents, as its stream reported it: started,
   * a progress line, ended. Fields absent in an update keep what was said.
   */
  | {
      readonly type: "child";
      readonly childId: string;
      readonly callId: string;
      readonly agent?: { readonly kind: string; readonly model?: string; readonly effort?: string; readonly role?: string; readonly name?: string };
      readonly description?: string;
      readonly prompt?: string;
      readonly state?: ChildState;
      readonly step?: string;
      readonly result?: string;
      /** What the CLI counted for the child: a total, or the split. */
      readonly usage?: { readonly totalTokens?: number; readonly toolUses?: number; readonly durationMs?: number };
      readonly background?: boolean;
    }
  /** Something the child itself did (its words, steps, usage), for its own timeline. */
  | { readonly type: "child_event"; readonly childId: string; readonly event: OutsideAgentEvent }
  /**
   * The agent started a turn on its own, with no message from the person (a
   * background sub-agent finished and Claude Code answers it).
   */
  | { readonly type: "agent_turn_started"; readonly turnId: string; readonly reason: "child_finished" }
  /** The CLI process ended. A later send starts it again and resumes the session. */
  | { readonly type: "exited"; readonly code: number | null; readonly message?: string };

/**
 * Token counts and cost as the CLI reported them for one turn. A field the CLI
 * did not report is absent, never zero.
 */
export interface OutsideAgentUsage {
  readonly turnId?: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly cacheCreationInputTokens?: number;
  readonly reasoningOutputTokens?: number;
  /** What the latest model call weighed (the context), when reported. */
  readonly contextTokens?: number;
  readonly contextWindow?: number;
  /** The CLI's own dollar estimate for this turn, only when it reports one. */
  readonly costUsd?: number;
  /** Who made the estimate, in words for the person ("Claude Code's estimate"). */
  readonly costSource?: string;
  readonly model?: string;
  /**
   * The CLI's own split of the turn by model (Claude Code, Pi), counted the
   * same way: prompt tokens with what the cache served and stored. Claude
   * Code's split also holds its sub-agents' calls, which its cost covers.
   */
  readonly models?: readonly OutsideModelTally[];
}

/** One model's part of a turn, as the CLI counted it. A field it did not report is absent. */
export interface OutsideModelTally {
  readonly model: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly costUsd?: number;
}

export type PermissionAnswer = "allow" | "allow-session" | "deny";

/**
 * One file a step changed. `diff` is a unified diff or apply_patch text, when the CLI gave one. A write the
 * CLI said made the file is "add", one whose old text it gave is "update"; "write" is a write over a file
 * the CLI did not say it made and gave no old text of: what changed in it is not known line by line.
 */
export interface OutsideFileChange {
  readonly path: string;
  readonly op: "add" | "update" | "delete" | "write";
  readonly diff?: string;
  /** When the CLI gave the old and new text instead of a diff (ACP). */
  readonly oldText?: string | null;
  readonly newText?: string;
  readonly movedTo?: string;
}

/** Probe the approval while starting. Consume it only when writing the line. */
export type ShareAllowed = (delivering?: boolean) => boolean;
export type ExitForMessages = "stopped" | "crashed" | "unconfirmed";

/** A running CLI process, one JSON message per line each way. */
export interface AgentProcess {
  write(line: string): void;
  /** Only a restricted Claude process can accept transferred words. */
  writeChecked?(line: string, allowed: ShareAllowed): Promise<Record<string, unknown>>;
  closeInput(): void;
  onLine(listener: (line: string) => void): void;
  onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  /** Lines the CLI wrote on stderr (bounded), for a failure message. */
  stderrTail(): string;
  kill(signal?: NodeJS.Signals): void;
}

import type { PromptFiles } from "./attachments.js";

export interface OutsideAgentEngine {
  /** The live agent may enter Plan independently of the permission chip. */
  readonly planning?: boolean;
  readonly harness: import("../../../shared/outsideAgents.js").OutsideAgentId;
  /** A custom ACP agent may advertise a terminal login at initialize, before it can open a session. */
  readonly hasTerminalLogin?: boolean;
  readTerminalLogin?(): Promise<import("../signIn.js").TerminalLogin | undefined>;
  /** The CLI's own session id, once known (kept to resume the conversation). */
  readonly agentSessionId: string | null;
  onEvent(listener: (event: OutsideAgentEvent) => void): () => void;
  /** Sends one message from the person. Starts the CLI if needed. Resolves when the CLI took it. */
  acceptsImages?(): Promise<boolean>;
  send(text: string, attachments?: PromptFiles, allowed?: ShareAllowed): Promise<void>;
  stopForMessages?(): Promise<ExitForMessages>;
  /** `feedback` goes back with a plan revision; `questionAnswers` fill an AskUserQuestion by question text. */
  answer(askId: string, answer: PermissionAnswer, feedback?: string, questionAnswers?: Readonly<Record<string, string>>): boolean;
  /** Stops the turn under way, keeping the session. */
  interrupt(): Promise<void>;
  /** Ends the CLI process. */
  stop(): Promise<void>;
  readonly busy: boolean;
  /**
   * The model, effort and speed for the next turn. Never applied to a turn
   * under way: it takes effect when the next message is sent.
   */
  setPermissionMode?(mode: import("../../../shared/types.js").PermissionMode): void;
  setChoice(choice: OutsideModelChoice | null): void;
  /**
   * The agent's own modes (Claude Code's plan permission mode, Codex's
   * collaboration presets, an ACP agent's session modes), as the agent names
   * them. Absent: the agent offers none.
   */
  modes?(): Promise<import("../../../shared/outsideAgents.js").OutsideChatModes>;
  /**
   * The mode for the next turn, by the agent's own id (null: its usual way),
   * through the agent's own mechanism. Never applied to a turn under way.
   */
  setMode?(id: string | null): void;
  /** The models and efforts this CLI offers, from the CLI itself where it can list them. */
  models(): Promise<OutsideModelCatalog>;
  /** Read account limits without starting a turn, where the CLI supports it. */
  refreshLimits?(): Promise<void>;
  /**
   * Uses one of the account's usage limit resets, where the CLI offers them
   * (Codex's `account/rateLimitResetCredit/consume`), then reads the limits again.
   */
  resetLimit?(): Promise<import("../../../shared/outsideAgents.js").OutsideLimitResetOutcome>;
  /**
   * The conversation as the CLI keeps it, oldest turn first, when the CLI
   * gives it back through its documented interface (Codex). Absent otherwise.
   */
  readonly history?: () => Promise<readonly OutsideHistoryTurn[]>;
  /**
   * Rollback: where the conversation stands after the last finished turn, in
   * the CLI's own terms (Claude Code: the last message's uuid; Codex: the last
   * turn's id). A chat started again with this anchor continues from there,
   * as a new session, leaving the old one as it was. Absent: the CLI has no
   * such way, and a rollback starts a new session seeded with the transcript.
   */
  readonly rewindAnchor?: string | null;
}

/** Rollback: start the chat's session again only up to `anchor`, as a new session (the old one stays). */
export interface OutsideRewindStart {
  readonly anchor: string;
}

/** One turn of the CLI's own record of the conversation. */
export interface OutsideHistoryTurn {
  readonly turnId: string;
  readonly userTexts: readonly string[];
  readonly agentTexts: readonly string[];
}

/** The model and effort a turn is started with. Null fields mean the CLI's own setting. */
export type { OutsideModelChoice, OutsideModelCatalog } from "../../../shared/outsideAgents.js";
import type { OutsideModelChoice, OutsideModelCatalog } from "../../../shared/outsideAgents.js";
import type { ChildState, StepKind } from "../../../shared/chatTurn.js";

export function sameChoice(a: OutsideModelChoice | null, b: OutsideModelChoice | null): boolean {
  return (a?.model ?? null) === (b?.model ?? null) && (a?.effort ?? null) === (b?.effort ?? null)
    && (a?.speed ?? null) === (b?.speed ?? null);
}

/** A model or effort name handed to a CLI: plain, short, never an option. */
export function safeCliName(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  return /^[A-Za-z0-9][A-Za-z0-9._:/\[\]-]{0,99}$/.test(value) ? value : null;
}

/** A line that says what went wrong: an error, or a usage complaint (which leads a CLI's usage text). */
const SAYS_WHY = /^(?:[\w.]*error\b|fatal\b|unknown (?:argument|option|flag|command)|invalid\b|missing\b|unrecognized\b|unexpected\b|[\w.-]+: error\b)/i;

/**
 * What a CLI that stopped said about it, in one line: the first line of its
 * error output that says what went wrong, else its last line. Node's own
 * warnings are skipped. Gemini CLI 0.29.3 given `--acp` writes "Unknown
 * argument: acp" and then its whole usage text, whose end says nothing.
 */
export function stopReason(stderr: string): string | undefined {
  const lines = stderr.replace(/\x1b\[[0-9;]*m/g, "").split("\n").map(line => line.trim())
    .filter(line => line.length > 0 && !/^\(node:\d+\)|^\(Use `node --trace/.test(line));
  return (lines.find(line => SAYS_WHY.test(line)) ?? lines.at(-1))?.slice(0, 300);
}

/** A protocol request failed before the agent could start a turn. */
export class OutsideAuthRequired extends Error {}

/** A small typed event fan-out. */
export class Emitter<T> {
  readonly #listeners = new Set<(value: T) => void>();
  on(listener: (value: T) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  emit(value: T): void {
    for (const listener of [...this.#listeners]) {
      try { listener(value); } catch (error) { console.error("[outside-agent] listener failed", error); }
    }
  }
}

/** Plain text from a tool result's content (a string, or MCP-style blocks), bounded. */
export function toolOutputText(content: unknown, max = 4000): string | undefined {
  let text: string | undefined;
  if (typeof content === "string") text = content;
  else if (Array.isArray(content)) {
    text = content.map(block => (block !== null && typeof block === "object" && typeof (block as { text?: unknown }).text === "string")
      ? (block as { text: string }).text : "").filter(Boolean).join("\n");
  }
  if (text === undefined || text.length === 0) return undefined;
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function finiteCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}
