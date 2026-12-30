/**
 * Claude Code as a chat's agent: one long-lived
 * `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages`
 * process per chat (Claude Code's headless docs, checked against 2.1.321's
 * `--help` and recorded runs). A user message goes in as one JSON line; events
 * come out one per line: `system` (init, with the session id and model),
 * `stream_event` (raw message deltas), `assistant` and `user` (whole messages:
 * tool uses and tool results), and `result` at the end of each turn.
 *
 * When the process is gone (an interrupt, a crash, an app restart) the next
 * message starts it again with `--resume <session id>`, so the conversation
 * goes on.
 *
 * Model and effort: the documented `--model` and `--effort` options. Claude
 * Code documents no way to change them inside a running stream, so a new pick
 * ends the process after its turn and the next message starts it again with
 * `--resume <session id> --model <m> --effort <e>`. Never during a turn. The
 * model shown is the one `system init` reports.
 *
 * Speed: Claude Code's fast mode. Its `initialize` answer marks the models
 * that take it (`supportsFastMode`) and says whether anything blocks it
 * (`fast_mode_state`, `fast_mode_disabled_reason`; checked on 2.1.326). A
 * session started without it reports only `sdk_opt_in_required`; its fast
 * mode docs name the opt-in, `--settings '{"fastMode": true}'`, which turns
 * it on for that process only and saves nothing. So "fast" is offered only on
 * those models and only when nothing but the opt-in blocks it, and a pick
 * starts the next process with that setting, like a model pick.
 *
 * The list of models: every process gets the stream protocol's `initialize`
 * request as its first line (the same control channel as `interrupt`; the
 * Agent SDK sends it first on every stream). Its answer lists the account's
 * models with their names, descriptions and effort levels, and says what
 * "default" stands for. No model is called. Only the models, their efforts,
 * whether fast mode is open and the commands' own words (below) are kept; the
 * rest of the answer (the person's account) is dropped as it is read. A user
 * message may follow `initialize` at once: the CLI answers in order (checked
 * on 2.1.321), so a turn never waits for it. If the answer fails or is late,
 * the picker falls back to the aliases the help documents.
 *
 * The commands (timeline switch on): `system/init`, which Claude Code sends as
 * each turn starts (2.1.328), names the session's commands in
 * `slash_commands` and, in `terminal_slash_commands`, those bound to its own
 * terminal, which the SDK reference says exist "so a remote or mobile client
 * can hide them from its command menus". The list is the first without the
 * second, in Claude Code's order. Each is described by Claude Code's own
 * command rows (the SDK's SlashCommand: name, description, argumentHint,
 * aliases), from the `initialize` answer and from `system/commands_changed`,
 * which it sends whole when its commands change (signed in, also as it starts)
 * and after which the list follows that message. A plugin's skill is `docx`
 * there with the alias `anthropic-skills:docx`, the init's spelling, which is
 * kept. Before the first init nothing is listed. A command runs as the
 * message's text, as Claude Code's headless docs say. A command Claude Code
 * loaded after its answer without saying so (a plugin its account synced:
 * measured on 2.1.328) has no row: then the `initialize` request goes once
 * more to that process (the SDK's `reinitialize`), and its answer's rows
 * describe it.
 *
 * Permission asks: Claude Code is started with
 * `--permission-prompt-tool mcp__agenc_desktop__permission_prompt`, a tool
 * Desktop serves on a binding of its own (never the Market binding). Claude
 * Code calls it only when the person's own settings would have asked them;
 * `askPermission` turns the call into a card and waits for the answer.
 * "Allow" allows that one call with its input unchanged.
 */

import { restartFailed } from "../claudeMessages.js";
import type { PermissionMode } from "../../../shared/types.js";
import { isAbsolute, relative, sep } from "node:path";
import { claudeWindows } from "./planLimits.js";
import { IN_PLAN, marketRead } from "../../market/marketChat.js";
import { isDesktopMarketToolAsk, marketWordsAsk } from "./marketToolAsk.js";
import { emitPictures } from "../../chatPictures.js";
import { fileTextBlocks, type PromptFiles } from "./attachments.js";
import {
  Emitter, finiteCount, isRecord, toolOutputText,
  safeCliName, sameChoice,
  type AgentProcess, type ShareAllowed, type ExitForMessages, type OutsideAgentEngine, type OutsideAgentEvent, type OutsideAgentUsage, type PermissionAnswer,
  type OutsideModelCatalog, type OutsideModelChoice, type OutsideFileChange, type OutsideModelTally,
} from "./engine.js";
import { outsideCommands, outsideModelLabel, type OutsideChatModes, type OutsideCommand } from "../../../shared/outsideAgents.js";
import { markdownSteps } from "../../../shared/chatTurn.js";

/** The model aliases `claude --help` documents (2.1.321): "an alias for the latest model (e.g. 'fable', 'opus', or 'sonnet')". */
export const CLAUDE_MODEL_ALIASES = ["fable", "opus", "sonnet"] as const;
/** The effort levels `claude --help` documents for `--effort` (2.1.321). */
export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
/**
 * Claude Code's plan mode: one of the choices `claude --help` documents for
 * `--permission-mode` (2.1.326: acceptEdits, auto, bypassPermissions, manual,
 * dontAsk, plan). The others are the chat's permission chip; this one is also
 * offered as a mode, picked through the same permission mode.
 */
export const CLAUDE_PLAN_MODE = { id: "plan", label: "Plan mode" } as const;

/** A started Claude Code with the name its launch gave Desktop's Market server (`chatServerNames`). */
export interface ClaudeLaunch {
  readonly process: AgentProcess;
  readonly marketServerName: string;
  /** What the project brings for Claude Code is left out of this run (projectSettings.ts). */
  readonly projectSettingsOff?: boolean;
}

/** Said once in such a chat. */
export const PROJECT_SETTINGS_OFF_NOTICE = "This project has its own Claude Code settings. They are off in this chat. Start a new chat in the project to use them.";

function isClaudeLaunch(value: AgentProcess | ClaudeLaunch): value is ClaudeLaunch {
  return typeof (value as ClaudeLaunch).marketServerName === "string" && typeof (value as ClaudeLaunch).process === "object";
}

export interface ClaudeEngineOptions {
  readonly cwd?: string;
  /** Starts the CLI confined with the bridge; `resume` is the session to continue. */
  readonly spawn: (options: {
    readonly permissionMode?: "default" | "acceptEdits" | "plan" | "bypassPermissions";
    readonly resume: string | null; readonly model?: string; readonly effort?: string;
    /** Fast mode for this process (`--settings '{"fastMode":true}'`). */
    readonly fast?: boolean;
    /** Rollback: resume only up to this message, as a new session (`--resume-session-at`, `--fork-session`). */
    readonly resumeAt?: string;
  }) => Promise<AgentProcess | ClaudeLaunch>;
  readonly sessionId?: string;
  /** Rollback: the first process resumes `sessionId` only up to this message, as a new session. */
  readonly resumeAt?: string;
  /** How long an interrupt may take before the process is ended instead. */
  readonly interruptGraceMs?: number;
  /** How long `initialize` may take before the picker falls back (the person's MCP servers and hooks load first). */
  readonly initializeTimeoutMs?: number;
  /**
   * Claude Code's own answer to a background agent that finished becomes a
   * turn of its own (the timeline switch). Off: those lines are dropped, as before.
   */
  readonly agentTurns?: boolean;
  /**
   * The CLI runs inside the app's own wall (the launcher's confinement). Only then may the chat run
   * Claude Code's bypassPermissions mode; otherwise a bypass pick approves edits instead.
   */
  readonly externallySandboxed?: boolean;
  /** The chat lists Claude Code's own commands (the timeline switch). Off: nothing of them is read, as before. */
  readonly commands?: boolean;
}

/** One of Claude Code's own command rows (the SDK's SlashCommand), as kept to describe the init's names. */
export interface ClaudeCommandRow {
  readonly name: string;
  readonly description: string | null;
  readonly argumentHint: string | null;
  readonly aliases: readonly string[];
}

/** What is kept of one model in Claude Code's `initialize` answer. */
export interface ClaudeInitModel {
  readonly value: string;
  readonly resolvedModel: string | null;
  readonly displayName: string | null;
  readonly description: string | null;
  readonly efforts: readonly string[];
  /** The model takes fast mode (`supportsFastMode`). */
  readonly fast: boolean;
}

/** The speeds of a model that takes fast mode, while fast mode is open to the account. */
export const CLAUDE_SPEEDS = [{ id: "standard", label: "standard" }, { id: "fast", label: "fast" }] as const;

/**
 * Whether fast mode is open to this account, from an `initialize` answer or
 * a `system init` line: it reports a state, and nothing blocks it but the
 * per-process opt-in a pick gives (`sdk_opt_in_required`). Null when the
 * line does not say (Claude Code before 2.1.219, or another line).
 */
export function fastModeOpen(record: unknown): boolean | null {
  if (!isRecord(record) || typeof record.fast_mode_state !== "string") return null;
  const reason = record.fast_mode_disabled_reason;
  return reason === undefined || reason === null || reason === "sdk_opt_in_required";
}

/** What Claude Code's permission prompt tool is given (tool name and input). */
export interface ClaudePermissionRequest {
  readonly tool_name: string;
  readonly input: unknown;
  readonly tool_use_id?: string;
}

/** What the tool hands back, as JSON text. */
export type ClaudePermissionResult =
  | { readonly behavior: "allow"; readonly updatedInput: unknown; readonly updatedPermissions?: readonly ({
      readonly type: "addRules"; readonly behavior: "allow"; readonly destination: "session";
      readonly rules: readonly { readonly toolName: "Edit"; readonly ruleContent: string }[];
    } | {
      /** An approved plan: the mode Claude Code goes on in (the Agent SDK's `setMode` permission update). */
      readonly type: "setMode"; readonly mode: "default" | "acceptEdits" | "bypassPermissions"; readonly destination: "session";
    })[] }
  | { readonly behavior: "deny"; readonly message: string };

type Json = Record<string, unknown>;

/** Claude's Edit rules cover its file writes. A chat approval must name a literal project file. */
function editRulePath(cwd: string, request: ClaudePermissionRequest): string | null {
  if (request.tool_name !== "Write" && request.tool_name !== "Edit") return null;
  const path = isRecord(request.input) ? request.input.file_path : undefined;
  if (typeof path !== "string" || !isAbsolute(path) || path.split(sep).includes("..")) return null;
  const local = relative(cwd, path);
  if (!local || local.startsWith(".." + sep) || local === ".." || isAbsolute(local)) return null;
  // Double slash anchors a POSIX rule at the filesystem root. A single slash anchors at the project.
  const rule = sep === "/" ? "/" + path : "/" + local.split(sep).join("/");
  return /^[/\p{L}\p{N} ._-]+$/u.test(rule) ? rule : null;
}

export class ClaudeEngine implements OutsideAgentEngine {
  readonly harness = "claude-code" as const;
  readonly #events = new Emitter<OutsideAgentEvent>();
  readonly #options: ClaudeEngineOptions;
  /** The name the running process's launch gave Desktop's Market server, or null when none is known. */
  #marketServer: string | null = null;
  /** The running process leaves the project's own settings out, and whether the chat was told. */
  #projectSettingsOff = false;
  #toldProjectSettingsOff = false;
  #process: AgentProcess | null = null;
  #starting: Promise<AgentProcess> | null = null;
  #closed = false;
  #sessionId: string | null;
  #busy = false;
  #turnSeq = 0;
  #turnId: string | null = null;
  #interrupting = false;
  #authFailed = false;
  readonly #asks = new Map<string, { resolve: (result: ClaudePermissionResult) => void; input: unknown; rule: string | null; toolName: string;
    callId?: string }>();
  /** Tool uses the person said no to on their card: only these read as the person's own denial. */
  readonly #refused = new Set<string>();
  /**
   * Claude Code is planning: started in plan mode, or it entered it, until its plan is approved. It may then write
   * only its plan file (~/.claude/plans/<name>.md), which the plan card shows: not one of the turn's changes.
   */
  #planning = false;
  #askSeq = 0;
  /** Messages whose text arrived as deltas already. */
  readonly #streamed = new Set<string>();
  /** Tool uses seen, by id, with their names (the result names only the id). */
  readonly #tools = new Map<string, string>();
  /** Each running tool's input, for what it changed or opened once it is done. */
  readonly #toolInputs = new Map<string, unknown>();
  /** Thinking blocks seen streaming, by key. */
  readonly #thinking = new Set<string>();
  #requestSeq = 0;
  #choice: OutsideModelChoice | null = null;
  /** The choice the running process was started with. */
  #mode: "default" | "acceptEdits" | "plan" | "bypassPermissions" | undefined;
  #launchedMode: "default" | "acceptEdits" | "plan" | "bypassPermissions" | undefined;
  #launched: OutsideModelChoice | null = null;
  /** The model the CLI reported last. */
  #reportedModel: string | null = null;
  #lastCallTokens: number | undefined;
  #lastCallModel: string | undefined;
  /** Processes ended on purpose to apply a new pick: their exit is not news. */
  readonly #retired = new WeakSet<AgentProcess>();
  /** The `initialize` request of the running process, until it is answered or times out. */
  #initialize: { readonly requestId: string; readonly done: Promise<void>; readonly settle: () => void } | null = null;
  /** The running process's `initialize` id: a late answer still fills the list for the next look. */
  #initRequestId: string | null = null;
  /** The models from the latest `initialize` answer. Nothing else of it is kept but whether fast mode is open. */
  #initModels: readonly ClaudeInitModel[] | null = null;
  /** Fast mode is open to this account (see `fastModeOpen`); false until Claude Code says so. */
  #fastOpen = false;
  /** The process whose refusal of fast mode was already said. */
  #fastRefusedBy: AgentProcess | null = null;
  /** The agent's own sub-agents, by the tool use that started them (Task or Agent). */
  readonly #children = new Map<string, { background: boolean; ended: boolean; lastText?: string }>();
  /** Tool uses of the Task or Agent tool: a line naming one as its parent is that child's. */
  readonly #agentCalls = new Set<string>();
  /** The child whose line is being read: its events go to its own timeline. */
  #routeTo: string | null = null;
  /** A background child ended after the turn: Claude Code answers it with a turn of its own. */
  #wake = false;
  /** When the wake was set (a child's end, or the end of the turn it ended in). */
  #wakeAt = 0;
  /** Rollback: the message the next process resumes up to, until a process reports its session. */
  #resumeAt: string | null;
  /** The uuid of the last top-level message of the session (a rollback anchor). */
  #lastUuid: string | null = null;
  /** The session's commands by the latest `system/init` (or `commands_changed` after it); null before the first init. */
  #commandNames: readonly string[] | null = null;
  /** The init's terminal-bound commands, which a client without Claude Code's terminal hides. */
  #terminalCommands: ReadonlySet<string> = new Set();
  /** Claude Code's own command rows, from the `initialize` answer or the latest `commands_changed`. */
  #commandRows: readonly ClaudeCommandRow[] | null = null;
  /** The list last told, so an unchanged init is not news. */
  #toldCommands: string | null = null;
  /** The process asked once more for its command rows, and that request's id until it is answered. */
  #rowsAskedOf: AgentProcess | null = null;
  #rowsRequestId: string | null = null;

  constructor(options: ClaudeEngineOptions) {
    this.#options = options;
    this.#sessionId = options.sessionId ?? null;
    this.#resumeAt = options.sessionId !== undefined ? options.resumeAt ?? null : null;
  }

  /** Where the conversation stands: the last top-level message Claude Code reported. */
  get rewindAnchor(): string | null { return this.#lastUuid; }

  get agentSessionId(): string | null { return this.#sessionId; }
  get planning(): boolean { return this.#planning || this.#mode === "plan"; }
  get busy(): boolean { return this.#busy; }

  onEvent(listener: (event: OutsideAgentEvent) => void): () => void { return this.#events.on(listener); }

  async send(text: string, attachments?: PromptFiles, allowed?: ShareAllowed): Promise<void> {
    const images = attachments?.images ?? [];
    if (this.#busy) throw new Error("Claude Code is still answering. Wait for it, or stop it first.");
    // A background agent just finished and Claude Code is about to answer it: its answer must not land in this turn.
    if (this.#wake && Date.now() - this.#wakeAt < WAKE_WINDOW_MS) throw new Error("Claude Code is answering its sub-agent first. Send again in a moment.");
    this.#wake = false;
    this.#busy = true;
    this.#authFailed = false;
    this.#lastCallTokens = undefined;
    this.#lastCallModel = undefined;
    try {
      // A new pick: end the process between turns, and resume with the new options.
      if (this.#process !== null && (!sameChoice(this.#launched, this.#choice) || this.#mode !== this.#launchedMode)) await this.#retire();
      const process = await this.#ensureProcess();
      if (this.#closed || this.#process !== process) throw new Error(restartFailed);
      this.#turnSeq += 1;
      this.#turnId = `claude-turn-${Date.now().toString(36)}-${this.#turnSeq}`;
      this.#events.emit({ type: "turn_started", turnId: this.#turnId });
      if (this.#projectSettingsOff && !this.#toldProjectSettingsOff) {
        this.#toldProjectSettingsOff = true;
        this.#events.emit({ type: "notice", text: PROJECT_SETTINGS_OFF_NOTICE });
      }
      const line = JSON.stringify({ type: "user", message: { role: "user", content: attachments ? [
        ...(text ? [{ type: "text", text }] : []), ...fileTextBlocks(attachments.files),
        ...images.map(image => ({ type: "image", source: { type: "base64", media_type: image.mimeType, data: image.data } })),
      ] : text }, parent_tool_use_id: null });
      if (allowed) {
        if (!process.writeChecked) throw new Error(restartFailed);
        // The startup check is a model turn too. Account for
        // its reported usage without displaying its answer in the chat.
        const check = await process.writeChecked(line, allowed);
        const usage = resultUsage(check, this.#launched?.model);
        if (usage && this.#process === process && this.#turnId)
          this.#events.emit({type:"usage", usage:{...usage, turnId:this.#turnId}});
      } else process.write(line);
    } catch (error) {
      this.#busy = false;
      this.#turnId = null;
      throw error;
    }
  }

  setPermissionMode(mode: PermissionMode): void {
    // Bypass only inside the app's own wall (as Codex's full access); without it the chat approves edits.
    this.#mode = mode === "plan" || mode === "acceptEdits" ? mode
      : mode === "bypassPermissions" ? (this.#options.externallySandboxed === true ? "bypassPermissions" : "acceptEdits")
      : "default";
  }

  /** Plan mode, which is Claude Code's own permission mode: the chat picks it as its permission mode. */
  async modes(): Promise<OutsideChatModes> {
    return { modes: [CLAUDE_PLAN_MODE], current: this.#mode === "plan" ? CLAUDE_PLAN_MODE.id : null, toggles: true, asPermission: true };
  }

  setChoice(choice: OutsideModelChoice | null): void {
    const model = safeCliName(choice?.model);
    const effort = choice?.effort != null && (CLAUDE_EFFORTS as readonly string[]).includes(choice.effort) ? choice.effort : null;
    const speed = choice?.speed === "fast" || choice?.speed === "standard" ? choice.speed : null;
    this.#choice = model === null && effort === null && speed === null ? null : { model, effort, ...(speed !== null ? { speed } : {}) };
  }

  /**
   * The account's models, from Claude Code's `initialize` answer. Before the
   * chat's first message the process is started for it (no model call), and
   * then kept for that message. Without an answer in time: the documented aliases.
   */
  async models(): Promise<OutsideModelCatalog> {
    if (this.#initModels === null) {
      try {
        if (this.#process === null) await this.#ensureProcess();
        await this.#initialize?.done;
      } catch {
        // The list falls back below; a message starts the process again.
      }
    }
    const fromCli = this.#initModels !== null ? claudeCatalog(this.#initModels, this.#fastOpen) : null;
    if (fromCli !== null) return fromCli;
    const efforts = [...CLAUDE_EFFORTS];
    const aliases: string[] = [...CLAUDE_MODEL_ALIASES];
    const reported = this.#reportedModel;
    const models = aliases.map(id => ({ id, label: id, efforts }));
    if (reported !== null && !aliases.includes(reported)) models.push({ id: reported, label: outsideModelLabel(reported), efforts });
    return { harness: "claude-code", models, source: "documented", offersDefault: true };
  }

  /** Ends the running process without telling the host it stopped: the next message starts the next one. */
  async #retire(): Promise<void> {
    const process = this.#process;
    if (process === null) return;
    this.#process = null;
    this.#retired.add(process);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000);
      process.onExit(() => { clearTimeout(timer); resolve(); });
      process.closeInput();
      process.kill(process.writeChecked ? "SIGKILL" : "SIGTERM");
    });
  }

  /** Called by Desktop's permission tool. Resolves when the person answers, or with a no when the turn ends. */
  askPermission(request: ClaudePermissionRequest): Promise<ClaudePermissionResult> {
    if (this.#process === null || !this.#busy) {
      return Promise.resolve({ behavior: "deny", message: "Nobody is in this chat to answer." });
    }
    // Desktop's own Market tools: the Market card is the one approval, except for words to other people, which get
    // none and are asked for here (marketToolAsk.ts).
    const market = isDesktopMarketToolAsk(request.tool_name, this.#marketServer);
    const words = market ? marketWordsAsk(request.tool_name, request.input) : null;
    const tool = request.tool_name.split("__").at(-1)!;
    if (market && this.planning && tool.startsWith("market_") && !marketRead(tool, isRecord(request.input) ? request.input.action : undefined)) {
      return Promise.resolve({ behavior: "deny", message: IN_PLAN });
    }
    if (market && (words === null || this.#mode === "bypassPermissions") && (!this.planning || tool.startsWith("market_"))) {
      return Promise.resolve({ behavior: "allow", updatedInput: request.input });
    }
    this.#askSeq += 1;
    const askId = `claude-ask-${this.#askSeq}`;
    return new Promise<ClaudePermissionResult>((resolve) => {
      const rule = this.#options.agentTurns && this.#options.cwd ? editRulePath(this.#options.cwd, request) : null;
      this.#asks.set(askId, { resolve, input: request.input, rule, toolName: request.tool_name,
        ...(typeof request.tool_use_id === "string" ? { callId: request.tool_use_id } : {}) });
      this.#events.emit({ type: "permission", askId, toolName: request.tool_name, input: request.input, ...words,
        ...(rule ? { allowsChatScope: true } : {}),
        ...(typeof request.tool_use_id === "string" ? { callId: request.tool_use_id } : {}) });
    });
  }

  answer(askId: string, answer: PermissionAnswer, feedback?: string, questionAnswers?: Readonly<Record<string, string>>): boolean {
    const ask = this.#asks.get(askId);
    if (ask === undefined) return false;
    this.#asks.delete(askId);
    let updatedInput = ask.input;
    if (answer === "allow" && questionAnswers && ask.toolName === "AskUserQuestion" &&
        isRecord(ask.input) && Array.isArray(ask.input.questions)) {
      const answers = Object.fromEntries(ask.input.questions.flatMap(question => {
        if (!isRecord(question) || typeof question.question !== "string" || !Object.hasOwn(questionAnswers, question.question)) return [];
        return [[question.question, questionAnswers[question.question]]];
      }));
      updatedInput = { ...ask.input, answers };
    }
    if (answer === "allow-session" && ask.rule) {
      ask.resolve({ behavior: "allow", updatedInput: ask.input, updatedPermissions: [{
        type: "addRules", behavior: "allow", destination: "session", rules: [{ toolName: "Edit", ruleContent: ask.rule }],
      }] });
    } else if (answer === "allow" && ask.toolName === "ExitPlanMode" && this.#mode !== undefined && this.#mode !== "plan") {
      // An approved plan ends plan mode. Without a mode Claude Code falls back to its own default and asks before every
      // edit while the chat says otherwise (measured on 2.1.327), so it goes on in the chat's mode: bypass only in a
      // process started in bypass (Claude Code allows it in no other), else the nearest, approving edits.
      const mode = this.#mode === "bypassPermissions" && this.#launchedMode !== "bypassPermissions" ? "acceptEdits" : this.#mode;
      this.#launchedMode = mode;
      ask.resolve({ behavior: "allow", updatedInput, updatedPermissions: [{ type: "setMode", mode, destination: "session" }] });
    } else {
      if (answer !== "allow" && ask.callId !== undefined) this.#refused.add(ask.callId);
      ask.resolve(answer === "allow" ? { behavior: "allow", updatedInput }
        : { behavior: "deny", message: feedback || "The person said no in AgenC Desktop." });
    }
    this.#events.emit({ type: "permission_closed", askId });
    return true;
  }

  async interrupt(): Promise<void> {
    const process = this.#process;
    if (process === null || !this.#busy) return;
    this.#interrupting = true;
    if (process.writeChecked) { process.kill("SIGKILL"); return; }
    this.#closeAsks("The person stopped this turn.");
    // The SDK's own interrupt request on the same stream. If the turn has not
    // ended after the grace period, the process is ended; the next message
    // resumes the session.
    this.#requestSeq += 1;
    process.write(JSON.stringify({ type: "control_request", request_id: `agenc-${this.#requestSeq}`, request: { subtype: "interrupt" } }));
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        off();
        if (this.#busy && this.#process === process) process.kill("SIGTERM");
        resolve();
      }, this.#options.interruptGraceMs ?? 4000);
      const off = this.#events.on(event => {
        if (event.type === "turn_completed" || event.type === "exited") { clearTimeout(timer); off(); resolve(); }
      });
    });
  }

  // The old bearer, pipes and process group must be gone before the
  // successor starts. Never treat a deadline as a successful exit.
  async stopForMessages(): Promise<ExitForMessages> {
    const process = this.#process ?? await this.#starting?.catch(() => null);
    this.#closed = true;
    if (!process) return "stopped";
    this.#process = null;
    this.#retired.add(process);
    this.#closeAsks("This chat is now for Messages only.");
    return new Promise<ExitForMessages>(resolve => {
      const timer = setTimeout(() => resolve("unconfirmed"), 3000);
      process.onExit((_code, signal) => {
        clearTimeout(timer);
        resolve(signal === "SIGKILL" ? "stopped" : "crashed");
      });
      process.kill("SIGKILL");
    });
  }

  async stop(): Promise<void> {
    this.#closed = true;
    const process = this.#process;
    this.#process = null;
    this.#closeAsks("The chat was closed.");
    if (process === null) return;
    process.closeInput();
    process.kill(process.writeChecked ? "SIGKILL" : "SIGTERM");
  }

  #closeAsks(message: string): void {
    for (const [askId, ask] of this.#asks) {
      this.#asks.delete(askId);
      ask.resolve({ behavior: "deny", message });
      this.#events.emit({ type: "permission_closed", askId });
    }
  }

  async #ensureProcess(): Promise<AgentProcess> {
    if (this.#process !== null) return this.#process;
    if (this.#starting !== null) return this.#starting;
    this.#starting = (async () => {
      const choice = this.#choice;
      const permissionMode = this.#mode;
      const started = await this.#options.spawn({ resume: this.#sessionId,
        ...(permissionMode ? { permissionMode } : {}),
        ...(this.#resumeAt !== null && this.#sessionId !== null ? { resumeAt: this.#resumeAt } : {}),
        ...(choice?.model != null ? { model: choice.model } : {}), ...(choice?.effort != null ? { effort: choice.effort } : {}),
        ...(choice?.speed === "fast" ? { fast: true } : {}) });
      const process = isClaudeLaunch(started) ? started.process : started;
      if (this.#closed) { process.kill("SIGKILL"); throw new Error(restartFailed); }
      // Only this launch's own Market server is answered by name (marketToolAsk.ts).
      this.#marketServer = isClaudeLaunch(started) ? started.marketServerName : null;
      this.#projectSettingsOff = isClaudeLaunch(started) && started.projectSettingsOff === true;
      this.#process = process;
      this.#launched = choice;
      this.#launchedMode = permissionMode;
      this.#planning = permissionMode === "plan";
      process.onLine(line => { if (this.#process === process) this.#onLine(line); });
      process.onExit(code => this.#onExit(process, code));
      this.#sendInitialize(process);
      return process;
    })();
    try { return await this.#starting; } finally { this.#starting = null; }
  }

  /** The first line to every process. Settles on the answer, on a timeout, or when the process ends. */
  #sendInitialize(process: AgentProcess): void {
    this.#initialize?.settle();
    this.#requestSeq += 1;
    const requestId = `agenc-init-${this.#requestSeq}`;
    let settle: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      const timer = setTimeout(() => settle(), this.#options.initializeTimeoutMs ?? 20_000);
      settle = () => {
        clearTimeout(timer);
        if (this.#initialize?.requestId === requestId) this.#initialize = null;
        resolve();
      };
    });
    this.#initialize = { requestId, done, settle };
    this.#initRequestId = requestId;
    process.onExit(() => { if (this.#initialize?.requestId === requestId) settle(); });
    try {
      process.write(JSON.stringify({ type: "control_request", request_id: requestId, request: { subtype: "initialize" } }));
    } catch {
      settle();
    }
  }

  #onControlResponse(message: Json): void {
    const response = isRecord(message.response) ? message.response : null;
    if (response !== null && this.#rowsRequestId !== null && response.request_id === this.#rowsRequestId) {
      this.#rowsRequestId = null;
      const rows = response.subtype === "success" && isRecord(response.response) ? claudeCommandRows(response.response.commands) : null;
      if (rows !== null) { this.#commandRows = rows; this.#tellCommands(); }
      return;
    }
    if (response === null || this.#initRequestId === null || response.request_id !== this.#initRequestId) return;
    this.#initRequestId = null;
    if (response.subtype === "success") {
      const models = initializeModels(response.response);
      if (models !== null) this.#initModels = models;
      const open = fastModeOpen(response.response);
      if (open !== null) this.#fastOpen = open;
      // Its command rows describe the init's names; a later commands_changed replaces them.
      const rows = this.#options.commands === true && isRecord(response.response) ? claudeCommandRows(response.response.commands) : null;
      if (rows !== null && this.#commandRows === null) { this.#commandRows = rows; this.#tellCommands(); }
    }
    this.#initialize?.settle();
  }

  /** The session's commands from a `system/init` line: its `slash_commands` without its terminal-bound ones. */
  #onInitCommands(message: Json): void {
    if (this.#options.commands !== true || !Array.isArray(message.slash_commands)) return;
    this.#commandNames = message.slash_commands.filter((name): name is string => typeof name === "string").slice(0, 500);
    this.#terminalCommands = new Set(Array.isArray(message.terminal_slash_commands)
      ? message.terminal_slash_commands.filter((name): name is string => typeof name === "string") : []);
    this.#tellCommands();
    const process = this.#process;
    if (process === null || this.#rowsAskedOf === process
      || claudeUndescribed(this.#commandNames, this.#terminalCommands, this.#commandRows).length === 0) return;
    // Its own words for what it loaded after its answer: asked once of this process.
    this.#rowsAskedOf = process;
    this.#requestSeq += 1;
    const requestId = `agenc-rows-${this.#requestSeq}`;
    this.#rowsRequestId = requestId;
    try {
      process.write(JSON.stringify({ type: "control_request", request_id: requestId, request: { subtype: "initialize" } }));
    } catch {
      this.#rowsRequestId = null;
    }
  }

  /** Claude Code's whole new list (`system/commands_changed`): its rows; after an init, also the list itself. */
  #onCommandsChanged(message: Json): void {
    if (this.#options.commands !== true) return;
    const rows = claudeCommandRows(message.commands);
    if (rows === null) return;
    this.#commandRows = rows;
    if (this.#commandNames !== null) this.#commandNames = claudeCommandNames(rows, this.#commandNames);
    this.#tellCommands();
  }

  #tellCommands(): void {
    if (this.#commandNames === null) return;
    const commands = claudeCommands(this.#commandNames, this.#terminalCommands, this.#commandRows);
    const key = JSON.stringify(commands);
    if (key === this.#toldCommands) return;
    this.#toldCommands = key;
    this.#events.emit({ type: "commands", commands });
  }

  #onExit(process: AgentProcess, code: number | null): void {
    if (this.#retired.has(process)) return;
    if (this.#process === process) this.#process = null;
    this.#closeAsks("Claude Code stopped.");
    if (this.#busy) {
      this.#busy = false;
      const interrupted = this.#interrupting;
      this.#interrupting = false;
      const tail = process.stderrTail().trim().split("\n").filter(line => line.trim().length > 0).at(-1);
      this.#events.emit({ type: "turn_completed", turnId: this.#turnId ?? "claude-turn", status: interrupted ? "interrupted" : "failed",
        ...(!interrupted && this.#authFailed ? { authRequired: true } : {}),
        ...(interrupted ? {} : { error: process.writeChecked ? tail ?? restartFailed : tail !== undefined ? `Claude Code stopped: ${tail.slice(0, 300)}` : "Claude Code stopped." }) });
      this.#turnId = null;
    }
    this.#events.emit({ type: "exited", code });
  }

  /** An event of the turn, or of the child whose line is being read. */
  #emit(event: OutsideAgentEvent): void {
    const child = this.#routeTo;
    if (child === null) { this.#events.emit(event); return; }
    if (event.type === "message") {
      const state = this.#children.get(child);
      if (state !== undefined && event.text.trim().length > 0) state.lastText = event.text;
    }
    this.#events.emit({ type: "child_event", childId: claudeChildId(child), event });
  }

  /** A sub-agent's own line (it names its parent tool use): its timeline, never the turn's. */
  #onChildLine(parent: string, message: Json): void {
    if (!this.#agentCalls.has(parent) && !this.#children.has(parent)) return;
    this.#childStarted(parent, {});
    this.#routeTo = parent;
    try {
      if (message.type === "stream_event") this.#onStreamEvent(message);
      else if (message.type === "assistant") this.#onAssistant(message);
      else if (message.type === "user") this.#onToolResults(message);
    } finally {
      this.#routeTo = null;
    }
  }

  #childStarted(callId: string, message: Json): void {
    const known = this.#children.get(callId);
    const background = message.is_backgrounded === true;
    if (known !== undefined && message.subtype !== "task_started") return;
    if (known === undefined) this.#children.set(callId, { background, ended: false });
    else known.background = known.background || background;
    this.#events.emit({ type: "child", childId: claudeChildId(callId), callId,
      agent: { kind: "claude-code", ...(typeof message.subagent_type === "string" ? { role: message.subagent_type.slice(0, 60) } : {}) },
      ...(typeof message.description === "string" ? { description: message.description } : {}),
      ...(typeof message.prompt === "string" ? { prompt: message.prompt } : {}),
      ...(known === undefined ? { state: "running" as const } : {}),
      ...(background ? { background: true } : {}) });
  }

  /** Claude Code's own reports on its sub-agents (`task_*` system lines). */
  #onTask(message: Json): void {
    const callId = typeof message.tool_use_id === "string" ? message.tool_use_id : this.#callOfTask(message.task_id);
    if (callId === null) return;
    if (message.subtype === "task_started") {
      if (typeof message.task_id === "string") this.#taskCalls.set(message.task_id, callId);
      this.#childStarted(callId, message);
      return;
    }
    if (!this.#children.has(callId)) this.#childStarted(callId, {});
    const child = this.#children.get(callId)!;
    const usage = isRecord(message.usage) ? message.usage : null;
    const counted = usage === null ? undefined : {
      ...(finiteCount(usage.total_tokens) !== undefined ? { totalTokens: finiteCount(usage.total_tokens) } : {}),
      ...(finiteCount(usage.tool_uses) !== undefined ? { toolUses: finiteCount(usage.tool_uses) } : {}),
      ...(finiteCount(usage.duration_ms) !== undefined ? { durationMs: finiteCount(usage.duration_ms) } : {}),
    };
    if (message.subtype === "task_progress") {
      if (child.ended) return;
      this.#events.emit({ type: "child", childId: claudeChildId(callId), callId,
        ...(typeof message.description === "string" && message.description.trim().length > 0 ? { step: message.description.trim().slice(0, 200) } : {}),
        ...(counted !== undefined ? { usage: counted } : {}) });
      return;
    }
    const status = message.subtype === "task_updated" && isRecord(message.patch) ? message.patch.status : message.status;
    const state = claudeChildState(status);
    if (state === null) return;
    const ended = state !== "running";
    const result = message.subtype === "task_notification"
      ? (typeof message.summary === "string" && message.summary.trim().length > 0 ? message.summary : child.lastText) : undefined;
    this.#events.emit({ type: "child", childId: claudeChildId(callId), callId, state,
      ...(result !== undefined ? { result } : {}), ...(counted !== undefined ? { usage: counted } : {}) });
    if (ended && !child.ended) {
      child.ended = true;
      // A background child that ends wakes Claude Code, which answers in a turn of its own once no turn runs.
      if (child.background && this.#options.agentTurns === true) { this.#wake = true; this.#wakeAt = Date.now(); }
    }
    if (message.subtype === "task_notification") {
      // Its last word: nothing more is kept of it.
      this.#children.delete(callId);
      this.#agentCalls.delete(callId);
      if (typeof message.task_id === "string") this.#taskCalls.delete(message.task_id);
    }
  }

  readonly #taskCalls = new Map<string, string>();
  #callOfTask(taskId: unknown): string | null {
    return typeof taskId === "string" ? this.#taskCalls.get(taskId) ?? null : null;
  }

  #onLine(line: string): void {
    let message: unknown;
    try { message = JSON.parse(line); } catch { return; }
    if (!isRecord(message)) return;
    // A sub-agent's own messages go to its own timeline, never the turn's.
    if (typeof message.parent_tool_use_id === "string") { this.#onChildLine(message.parent_tool_use_id, message); return; }
    if ((message.type === "assistant" || message.type === "user") && typeof message.uuid === "string") this.#lastUuid = message.uuid;
    if (this.#wake && !this.#busy && Date.now() - this.#wakeAt >= WAKE_WINDOW_MS) this.#wake = false;
    if (!this.#busy && this.#wake && (message.type === "stream_event" || message.type === "assistant")) {
      // Claude Code answers its finished background agent on its own: a turn nobody sent.
      this.#wake = false;
      this.#busy = true;
      this.#turnSeq += 1;
      this.#turnId = `claude-turn-${Date.now().toString(36)}-${this.#turnSeq}`;
      this.#events.emit({ type: "agent_turn_started", turnId: this.#turnId, reason: "child_finished" });
      this.#events.emit({ type: "turn_started", turnId: this.#turnId });
    }
    switch (message.type) {
      case "system":
        if (typeof message.subtype === "string" && message.subtype.startsWith("task_")) { this.#onTask(message); return; }
        if (message.subtype === "commands_changed") { this.#onCommandsChanged(message); return; }
        // The session's title, when it has one: Claude Code 2.1.327 names no chat of its own here, but says the name a
        // session was given (its /rename, `--name`) as the process starts and when it changes (measured 2026-11-19).
        if (message.subtype === "session_title_changed") {
          if (typeof message.title === "string") this.#events.emit({ type: "title", title: message.title });
          return;
        }
        if (message.subtype === "init" && typeof message.session_id === "string") {
          this.#onInitCommands(message);
          this.#sessionId = message.session_id;
          // A forked resume has its own session now: later processes resume that one whole.
          this.#resumeAt = null;
          if (typeof message.model === "string") this.#reportedModel = message.model;
          const open = fastModeOpen(message);
          if (open !== null) this.#fastOpen = open;
          const state = message.fast_mode_state;
          const speed = state === "on" || state === "cooldown" ? "fast" : state === "off" ? "standard" : null;
          this.#events.emit({ type: "session", agentSessionId: message.session_id,
            ...(typeof message.model === "string" ? { model: message.model } : {}),
            ...(speed !== null ? { speed } : {}) });
          // Asked for fast and told no (not just "still checking"): say so once, in the turn.
          if (this.#launched?.speed === "fast" && state === "off" && open === false && message.fast_mode_disabled_reason !== "pending"
            && this.#fastRefusedBy !== this.#process) {
            this.#fastRefusedBy = this.#process;
            this.#events.emit({ type: "notice", text: "Fast mode is not available, so Claude Code runs at standard speed." });
          }
        } else if (message.subtype === "api_retry") {
          this.#events.emit({ type: "notice", text: "Claude Code is retrying a request." });
        }
        return;
      case "rate_limit_event":
        this.#events.emit({ type: "plan_limits", windows: claudeWindows(message.rate_limit_info) });
        return;
      case "stream_event":
        this.#onStreamEvent(message);
        return;
      case "assistant":
        // The SDK sends authentication_failed as an assistant error and repeats its text in the final result.
        if (this.#options.agentTurns && message.error === "authentication_failed") {
          this.#authFailed = true;
          return;
        }
        this.#onAssistant(message);
        return;
      case "user": {
        // What one of Claude Code's own commands printed (its /compact says "Compacted"): the turn's answer.
        const printed = this.#options.commands === true ? claudeLocalOutput(message) : null;
        if (printed === null) { this.#onToolResults(message); return; }
        if (this.#busy && printed.length > 0) {
          const key = `local-${typeof message.uuid === "string" ? message.uuid : `${this.#turnSeq}`}`;
          this.#events.emit({ type: "text_delta", messageId: key, delta: printed });
          this.#events.emit({ type: "message", messageId: key, text: printed });
        }
        return;
      }
      case "result":
        this.#onResult(message);
        return;
      case "control_response":
        this.#onControlResponse(message);
        return;
      default:
        return;
    }
  }

  #onStreamEvent(message: Json): void {
    const event = isRecord(message.event) ? message.event : null;
    if (event?.type === "message_start") {
      this.#lastCallTokens = undefined;
      this.#lastCallModel = isRecord(event.message) && typeof event.message.model === "string" ? event.message.model : undefined;
    }
    if (event?.type === "message_delta" && isRecord(event.usage)) this.#lastCallTokens = claudeContextTokens(event.usage);
    if (event === null || event.type !== "content_block_delta") return;
    const delta = isRecord(event.delta) ? event.delta : null;
    if (delta === null) return;
    const messageId = typeof message.api_message_id === "string" ? message.api_message_id : null;
    if (messageId === null) return;
    const key = `${messageId}#${typeof event.index === "number" ? event.index : 0}`;
    if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
      this.#thinking.add(key);
      this.#emit({ type: "reasoning_delta", id: key, delta: delta.thinking });
      return;
    }
    if (delta.type !== "text_delta" || typeof delta.text !== "string") return;
    this.#streamed.add(key);
    this.#emit({ type: "text_delta", messageId: key, delta: delta.text });
  }

  #onAssistant(message: Json): void {
    const body = isRecord(message.message) ? message.message : null;
    if (body === null || !Array.isArray(body.content)) return;
    const messageId = typeof body.id === "string" ? body.id : `claude-msg-${Date.now().toString(36)}`;
    // The model of each of the turn's own messages, as the stream names it (plan mode runs on another one).
    // A message Claude Code wrote itself ("<synthetic>", an error) ran on no model; a sub-agent's has its own timeline.
    if (this.#routeTo === null && typeof body.model === "string" && body.model.length > 0 && body.model.length <= 200 &&
      !body.model.startsWith("<")) this.#emit({ type: "message_model", model: body.model });
    emitPictures(body.content, "made", event => this.#emit(event));
    // One assistant event per content block, in order. Its index is not given,
    // so a text block is matched to the streamed block that holds the same text.
    for (const block of body.content) {
      if (!isRecord(block)) continue;
      if (block.type === "text" && typeof block.text === "string" && block.text.length > 0) {
        const key = [...this.#streamed].reverse().find(candidate => candidate.startsWith(`${messageId}#`)) ?? `${messageId}#text`;
        if (!this.#streamed.has(key)) this.#emit({ type: "text_delta", messageId: key, delta: block.text });
        this.#emit({ type: "message", messageId: key, text: block.text });
        this.#streamed.delete(key);
      } else if (block.type === "thinking" || block.type === "redacted_thinking") {
        const key = [...this.#thinking].reverse().find(candidate => candidate.startsWith(`${messageId}#`)) ?? `${messageId}#thinking`;
        this.#thinking.delete(key);
        const text = typeof block.thinking === "string" ? block.thinking : "";
        // Claude Code sends its thinking without the words unless the person asked for them:
        // the block is still there, so it shows as thinking the provider keeps hidden.
        if (block.type === "redacted_thinking" || text.trim().length === 0) this.#emit({ type: "reasoning", id: key, text: "", redacted: true });
        else this.#emit({ type: "reasoning", id: key, text });
      } else if (block.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string") {
        if (block.name === "Task" || block.name === "Agent") this.#agentCalls.add(block.id);
        this.#tools.set(block.id, block.name);
        this.#toolInputs.set(block.id, block.input);
        this.#emit({ type: "tool_started", callId: block.id, toolName: claudeToolName(block.name), input: block.input });
        const todos = claudeTodos(block.name, block.input);
        if (todos !== null) this.#emit({ type: "plan", id: "todo", origin: "todo", steps: todos });
        // A plan Claude Code presents for approval (ExitPlanMode): its own card, whole.
        const plan = isRecord(block.input) && block.name === "ExitPlanMode" && typeof block.input.plan === "string" ? block.input.plan.trim() : "";
        if (plan.length > 0) this.#emit({ type: "plan", id: `plan-${block.id}`, origin: "plan", steps: markdownSteps(plan) });
      }
    }
  }

  #onToolResults(message: Json): void {
    const body = isRecord(message.message) ? message.message : null;
    if (body === null || !Array.isArray(body.content)) return;
    for (const block of body.content) {
      if (!isRecord(block) || block.type !== "tool_result" || typeof block.tool_use_id !== "string") continue;
      const name = this.#tools.get(block.tool_use_id);
      const input = this.#toolInputs.get(block.tool_use_id);
      this.#tools.delete(block.tool_use_id);
      this.#toolInputs.delete(block.tool_use_id);
      const output = toolOutputText(block.content);
      // Only the person's own no on a card: a refusal by Claude Code's settings, a tool or a provider is a failure.
      const denied = this.#refused.delete(block.tool_use_id) && block.is_error === true;
      this.#emit({ type: "tool_finished", callId: block.tool_use_id,
        ...(name !== undefined ? { toolName: claudeToolName(name) } : {}),
        ...(output !== undefined ? { output } : {}),
        isError: block.is_error === true, ...(denied ? { denied: true } : {}) });
      if (block.is_error === true || name === undefined) continue;
      if (name === "EnterPlanMode") this.#planning = true;
      if (name === "ExitPlanMode") this.#planning = false;
      const changes = this.#planning ? [] : claudeEditChanges(name, input, { data: message.tool_use_result, ...(output !== undefined ? { text: output } : {}) });
      if (changes.length > 0) this.#emit({ type: "file_changes", callId: block.tool_use_id, files: changes });
      const picture = claudePictureRead(name, input, block.content);
      if (picture !== null) this.#emit({ type: "media", id: `opened-${block.tool_use_id}`, paths: [picture], origin: "opened" });
      else emitPictures(block.content, /screenshot|read/i.test(name) ? "opened" : "made", event => this.#emit(event));
    }
  }

  #onResult(message: Json): void {
    // A result with no turn (Claude Code answered a background agent the app could not see start): not news.
    if (!this.#busy && this.#turnId === null) return;
    const turnId = this.#turnId ?? "claude-turn";
    // A child that ended during this turn: Claude Code may answer it right after, counted from now.
    if (this.#wake) this.#wakeAt = Date.now();
    const usage = resultUsage(message, this.#lastCallModel ?? this.#reportedModel, this.#lastCallTokens);
    if (usage !== null) this.#events.emit({ type: "usage", usage: { ...usage, turnId } });
    const interrupted = this.#interrupting;
    this.#interrupting = false;
    this.#busy = false;
    this.#turnId = null;
    this.#streamed.clear();
    this.#thinking.clear();
    this.#closeAsks("The turn ended.");
    const failed = message.is_error === true || (typeof message.subtype === "string" && message.subtype !== "success");
    const error = failed && typeof message.result === "string" && message.result.length > 0
      ? message.result.slice(0, 600)
      : failed && Array.isArray(message.errors) ? message.errors.filter((item): item is string => typeof item === "string").join(" ").slice(0, 600) : undefined;
    this.#events.emit({ type: "turn_completed", turnId,
      status: interrupted ? "interrupted" : failed ? "failed" : "completed",
      ...(!interrupted && failed && this.#authFailed ? { authRequired: true } : {}),
      ...(!interrupted && failed && error !== undefined ? { error } : {}) });
    this.#authFailed = false;
  }
}

/**
 * The models from an `initialize` answer's `response`: value, names,
 * description, effort levels and whether it takes fast mode only. The
 * commands are read apart (`claudeCommandRows`); everything else in it (the
 * person's account, settings) is never read. Null when it holds no list.
 */
export function initializeModels(response: unknown): ClaudeInitModel[] | null {
  if (!isRecord(response) || !Array.isArray(response.models)) return null;
  const text = (value: unknown, max: number): string | null =>
    typeof value === "string" && value.trim().length > 0 ? value.trim().slice(0, max) : null;
  const models: ClaudeInitModel[] = [];
  for (const entry of response.models.slice(0, 64)) {
    if (!isRecord(entry)) continue;
    const value = safeCliName(typeof entry.value === "string" ? entry.value : null);
    if (value === null || models.some(model => model.value === value)) continue;
    const efforts = entry.supportsEffort === true && Array.isArray(entry.supportedEffortLevels)
      ? entry.supportedEffortLevels.filter((level): level is string => typeof level === "string" && safeCliName(level) === level).slice(0, 12)
      : [];
    models.push({ value, resolvedModel: safeCliName(typeof entry.resolvedModel === "string" ? entry.resolvedModel : null),
      displayName: text(entry.displayName, 60), description: text(entry.description, 160), efforts, fast: entry.supportsFastMode === true });
  }
  return models.length > 0 ? models : null;
}

/**
 * Claude Code's own command rows (the SDK's SlashCommand) from an `initialize`
 * answer's or a `commands_changed` line's `commands`: name, description,
 * argument hint and aliases. Null when it holds no list.
 */
export function claudeCommandRows(value: unknown): ClaudeCommandRow[] | null {
  if (!Array.isArray(value)) return null;
  const text = (field: unknown): string | null => typeof field === "string" && field.trim().length > 0 ? field.trim().slice(0, 400) : null;
  return value.slice(0, 500).flatMap((row): ClaudeCommandRow[] => {
    if (!isRecord(row) || typeof row.name !== "string" || row.name.length === 0) return [];
    const aliases = Array.isArray(row.aliases) ? row.aliases.filter((alias): alias is string => typeof alias === "string").slice(0, 16) : [];
    return [{ name: row.name, description: text(row.description), argumentHint: text(row.argumentHint), aliases }];
  });
}

/**
 * What one of Claude Code's own commands printed, from the `user` line it replays for it
 * (`<local-command-stdout>...</local-command-stdout>`, measured on 2.1.328 for /compact). Null for any other line.
 */
export function claudeLocalOutput(message: Json): string | null {
  const body = isRecord(message.message) ? message.message : null;
  const content = body?.content;
  const text = typeof content === "string" ? content
    : Array.isArray(content) && content.every(block => isRecord(block) && block.type === "text")
      ? content.map(block => String((block as Json).text ?? "")).join("") : null;
  const match = text === null ? null : /^\s*<local-command-stdout>([\s\S]*)<\/local-command-stdout>\s*$/.exec(text);
  return match === null ? null : match[1]!.trim().slice(0, 64_000);
}

/**
 * The names of a `commands_changed` list, each spelled as the init spells it when the init named it by an
 * alias (a plugin's skill), in Claude Code's order.
 */
export function claudeCommandNames(rows: readonly ClaudeCommandRow[], initNames: readonly string[]): string[] {
  const named = new Set(initNames);
  return rows.map(row => named.has(row.name) ? row.name : row.aliases.find(alias => named.has(alias)) ?? row.name);
}

/** The session's commands (without the terminal-bound ones) that no row names, by name or alias. */
export function claudeUndescribed(names: readonly string[], terminal: ReadonlySet<string>, rows: readonly ClaudeCommandRow[] | null): string[] {
  const named = new Set((rows ?? []).flatMap(row => [row.name, ...row.aliases]));
  return names.filter(name => !terminal.has(name) && !named.has(name));
}

/**
 * The chat's list: the session's commands (init order) without the terminal-bound ones, each with its row's
 * description and argument hint, found by name or else by alias.
 */
export function claudeCommands(names: readonly string[], terminal: ReadonlySet<string>, rows: readonly ClaudeCommandRow[] | null): OutsideCommand[] {
  const byName = new Map<string, ClaudeCommandRow>();
  for (const row of rows ?? []) if (!byName.has(row.name)) byName.set(row.name, row);
  for (const row of rows ?? []) for (const alias of row.aliases) if (!byName.has(alias)) byName.set(alias, row);
  return outsideCommands(names.filter(name => !terminal.has(name)).map(name => {
    const row = byName.get(name);
    return { name, description: row?.description, hint: row?.argumentHint };
  }));
}

/** On screen: no long dashes, one line. */
function plainNote(text: string): string {
  return text.replace(/\s*[\u2013\u2014]\s*/g, ", ").replace(/\s+/g, " ").trim();
}

/**
 * The picker's list from Claude Code's own models. Names in the app's style
 * ("Opus 5.5" reads "opus 5.5"), the CLI's description as the note, and each
 * model's own efforts. "default" is not a row of its own: it is the picker's
 * "your own setting", and what it stands for now ("Opus 5.5 · Best for ..."
 * reads "opus 5.5") is kept as `defaultModel`.
 */
export function claudeCatalog(models: readonly ClaudeInitModel[], fastOpen = false): OutsideModelCatalog | null {
  const speeds = (model: ClaudeInitModel) => fastOpen && model.fast ? { speeds: CLAUDE_SPEEDS.map(speed => ({ ...speed })) } : {};
  const rows = models.filter(model => model.value !== "default").map((model) => ({
    id: model.value,
    label: outsideModelLabel(model.displayName ?? model.value),
    efforts: [...model.efforts],
    ...(model.description !== null ? { note: plainNote(model.description) } : {}),
    ...(model.resolvedModel !== null ? { resolvedModel: model.resolvedModel } : {}),
    ...speeds(model),
  }));
  if (rows.length === 0) return null;
  const fallback = models.find(model => model.value === "default");
  let defaultModel: OutsideModelCatalog["defaultModel"];
  if (fallback !== undefined) {
    const named = fallback.description?.split("·")[0]?.trim();
    const label = named !== undefined && named.length > 0 && named.length <= 40 ? outsideModelLabel(named)
      : fallback.resolvedModel !== null ? outsideModelLabel(fallback.resolvedModel) : null;
    if (label !== null) defaultModel = { resolvedModel: fallback.resolvedModel, label, efforts: [...fallback.efforts], ...speeds(fallback) };
  }
  return { harness: "claude-code", models: rows, source: "cli", offersDefault: true, ...(defaultModel !== undefined ? { defaultModel } : {}) };
}

const PICTURE = /\.(png|jpe?g|gif|webp|bmp|avif)$/i;

function inputRecord(input: unknown): Record<string, unknown> {
  return isRecord(input) ? input : {};
}

/** Claude Code's TodoWrite list, as plan steps. Null for any other tool. */
export function claudeTodos(name: string, input: unknown): { text: string; state: "pending" | "running" | "done" }[] | null {
  if (name !== "TodoWrite") return null;
  const todos = inputRecord(input).todos;
  if (!Array.isArray(todos)) return null;
  const steps = todos.flatMap((todo) => {
    if (!isRecord(todo) || typeof todo.content !== "string" || todo.content.trim().length === 0) return [];
    const state = todo.status === "completed" ? "done" as const : todo.status === "in_progress" ? "running" as const : "pending" as const;
    return [{ text: todo.content.trim().slice(0, 400), state }];
  });
  return steps.length > 0 ? steps : null;
}

/** Claude Code's word that a Write made a file that was not there (its result text). */
const WRITE_CREATED = /^File created successfully at: /;
/** Longer old or new text than this is not compared line by line here. */
const WRITE_TEXT_CAP = 200_000;

/**
 * What a Write changed. It replaces the whole file, so only Claude Code's result says what that was: its
 * `tool_use_result` (type create, or type update with the file's old text in `originalFile`) or, without one,
 * its words for a file it made. Otherwise the old text is not known: a "write" with no line counts.
 */
function claudeWriteChange(path: string, content: string, result: ClaudeToolResult | undefined): OutsideFileChange {
  const data = isRecord(result?.data) && result.data.filePath === path ? result.data : null;
  const created = data !== null ? data.type === "create" : WRITE_CREATED.test(result?.text ?? "");
  if (created && content.length <= WRITE_TEXT_CAP) return { path, op: "add", oldText: null, newText: content };
  const old = data?.type === "update" ? data.originalFile : undefined;
  if (typeof old === "string" && old.length <= WRITE_TEXT_CAP && content.length <= WRITE_TEXT_CAP) {
    return { path, op: "update", oldText: old, newText: content };
  }
  return { path, op: "write" };
}

/** What Claude Code said about one tool call: its result's data (`tool_use_result`) and text. */
export interface ClaudeToolResult {
  readonly data?: unknown;
  readonly text?: string;
}

/**
 * What one of Claude Code's own edit tools changed, read from its input once
 * it succeeded: Edit (old and new string), MultiEdit (its edits), Write (the
 * new content, with what its result says the file held). Never read from the disk.
 */
export function claudeEditChanges(name: string, input: unknown, result?: ClaudeToolResult): OutsideFileChange[] {
  const record = inputRecord(input);
  const path = typeof record.file_path === "string" ? record.file_path : typeof record.notebook_path === "string" ? record.notebook_path : null;
  if (path === null) return [];
  const pair = (entry: Record<string, unknown>) =>
    typeof entry.old_string === "string" && typeof entry.new_string === "string"
      ? { path, op: "update" as const, oldText: entry.old_string, newText: entry.new_string } : null;
  if (name === "Edit") {
    const change = pair(record);
    return change === null ? [] : [change];
  }
  if (name === "MultiEdit" && Array.isArray(record.edits)) {
    return record.edits.flatMap(entry => { const change = isRecord(entry) ? pair(entry) : null; return change === null ? [] : [change]; });
  }
  if (name === "Write" && typeof record.content === "string") return [claudeWriteChange(path, record.content, result)];
  return [];
}

/** A picture Claude Code's Read tool opened: its path, when the result holds the image. */
export function claudePictureRead(name: string, input: unknown, content: unknown): string | null {
  if (name !== "Read") return null;
  const path = inputRecord(input).file_path;
  if (typeof path !== "string" || !PICTURE.test(path)) return null;
  const hasImage = Array.isArray(content) && content.some(block => isRecord(block) && block.type === "image");
  return hasImage || typeof content !== "string" ? path : null;
}

/** How long a finished background agent's wake holds: Claude Code answers it within seconds or not at all. */
const WAKE_WINDOW_MS = 30_000;

/** A Claude Code sub-agent's lineage id: its parent's tool use. */
export function claudeChildId(toolUseId: string): string {
  return `claude:${toolUseId}`.slice(0, 200);
}

/** Claude Code's task status words to a child's state. Null for a word it does not know. */
export function claudeChildState(status: unknown): "running" | "done" | "failed" | "stopped" | null {
  if (typeof status !== "string") return null;
  if (/^(completed|done|success)$/i.test(status)) return "done";
  if (/^(failed|error|errored)$/i.test(status)) return "failed";
  if (/^(killed|stopped|cancelled|canceled|interrupted|aborted)$/i.test(status)) return "stopped";
  if (/^(running|pending|started|in_progress)$/i.test(status)) return "running";
  return null;
}

/** Claude Code names MCP tools `mcp__<server>__<tool>`; the transcript uses `mcp.<server>.<tool>`. */
export function claudeToolName(name: string): string {
  const match = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(name);
  return match !== null ? `mcp.${match[1]}.${match[2]}` : name;
}

/**
 * The turn's usage from a `result` line: `usage` holds this turn's tokens.
 * The cost is Claude Code's own estimate at list price
 * (`model_usage_since_last_result[*].costUSD`), present only when it reported one.
 */
export function resultUsage(message: Json, reportedModel?: string | null, lastCallTokens?: number): OutsideAgentUsage | null {
  const usage = isRecord(message.usage) ? message.usage : {};
  const input = finiteCount(usage.input_tokens);
  const output = finiteCount(usage.output_tokens);
  const cacheRead = finiteCount(usage.cache_read_input_tokens);
  const cacheWrite = finiteCount(usage.cache_creation_input_tokens);
  if (input === undefined && output === undefined && lastCallTokens === undefined) return null;
  const perModel = isRecord(message.model_usage_since_last_result) ? message.model_usage_since_last_result : null;
  let cost: number | undefined;
  let model: string | undefined;
  const models = perModel ?? (isRecord(message.modelUsage) ? message.modelUsage : {});
  if (perModel !== null) {
    for (const [name, entry] of Object.entries(perModel)) {
      if (!isRecord(entry)) continue;
      model ??= name;
      const value = typeof entry.costUSD === "number" && Number.isFinite(entry.costUSD) && entry.costUSD >= 0 ? entry.costUSD : undefined;
      if (value !== undefined) cost = (cost ?? 0) + value;
    }
  }
  // Turn totals can cover many calls. The final message iteration is one call.
  const iterations = Array.isArray(usage.iterations) ? usage.iterations : [];
  const last = iterations.at(-1);
  const call = isRecord(last) && last.type === "message" ? last : message.num_turns === 1 ? usage : null;
  const context = lastCallTokens ?? claudeContextTokens(call);
  const modelKey = reportedModel ?? (Object.keys(models).length === 1 ? Object.keys(models)[0] : undefined);
  const entry = modelKey === undefined ? undefined : models[modelKey];
  const window = isRecord(entry) ? finiteCount(entry.contextWindow) : undefined;
  // Prompt tokens as Core counts them: fresh input plus what the cache served and stored.
  return {
    ...(input !== undefined ? { inputTokens: input + (cacheRead ?? 0) + (cacheWrite ?? 0) } : {}),
    ...(output !== undefined ? { outputTokens: output } : {}),
    ...(cacheRead !== undefined ? { cachedInputTokens: cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cacheCreationInputTokens: cacheWrite } : {}),
    ...(cost !== undefined ? { costUsd: cost, costSource: "Claude Code's own estimate" } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(context !== undefined ? { contextTokens: context } : {}),
    ...(window !== undefined ? { contextWindow: window } : {}),
    ...(perModel !== null ? { models: claudeModelTallies(perModel) } : {}),
  };
}

/**
 * Claude Code's own split of a turn (`model_usage_since_last_result`): every
 * model it called, its sub-agents' calls included, each with the cost it
 * estimated. The turn's `usage` counts the main conversation only.
 */
function claudeModelTallies(perModel: Json): OutsideModelTally[] {
  return Object.entries(perModel).flatMap(([model, entry]): OutsideModelTally[] => {
    if (!isRecord(entry) || model.length === 0) return [];
    const input = finiteCount(entry.inputTokens);
    const output = finiteCount(entry.outputTokens);
    const cacheRead = finiteCount(entry.cacheReadInputTokens);
    const cacheWrite = finiteCount(entry.cacheCreationInputTokens);
    const cost = finiteCount(entry.costUSD);
    if (input === undefined && output === undefined) return [];
    return [{
      model,
      ...(input !== undefined ? { inputTokens: input + (cacheRead ?? 0) + (cacheWrite ?? 0) } : {}),
      ...(output !== undefined ? { outputTokens: output } : {}),
      ...(cacheRead !== undefined ? { cachedInputTokens: cacheRead } : {}),
      ...(cost !== undefined ? { costUsd: cost } : {}),
    }];
  });
}

function claudeContextTokens(call: Json | null): number | undefined {
  if (!call) return undefined;
  const fields = [call.input_tokens, call.output_tokens, call.cache_read_input_tokens, call.cache_creation_input_tokens];
  let total = 0;
  for (const field of fields) {
    const tokens = finiteCount(field);
    if (tokens === undefined) return undefined;
    total += tokens;
  }
  return total;
}
