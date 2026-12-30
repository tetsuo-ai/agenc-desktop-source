/**
 * Any agent that speaks the Agent Client Protocol (ACP) over stdio as a chat's
 * agent: Grok Build (`grok agent --no-leader stdio`), Antigravity CLI (`agy acp`), Gemini
 * CLI (`gemini --acp`, `--experimental-acp` before 0.33), OpenCode (`opencode acp`), Hermes Agent
 * (`hermes acp`) and DeepSeek Harness (`dsh acp`). JSON-RPC 2.0, one message per line. Written from the
 * protocol's public schema and the handshakes recorded from these CLIs on
 * this PC (fixtures/acp-*.jsonl).
 *
 *   initialize (protocol version 1; Desktop offers no file system and no
 *     terminal, so the agent uses its own tools under its own rules)
 *   session/new, or session/resume or session/load for a saved session
 *     (only where the agent says it can), with the Market bridge as the one
 *     MCP server
 *   session/set_config_option or session/set_model for a pick, before the
 *     next prompt only
 *   session/set_mode, or session/set_config_option for a config option of
 *     the mode category, for a session mode the agent advertised, before the
 *     next prompt only
 *   a permission choice: as the session option `_meta.yoloMode` on
 *     session/new, session/load and session/resume where the agent documents
 *     it (Grok Build), a new one sent with session/resume (or session/load) of
 *     the running session before the next prompt; else, for an agent that
 *     takes it only as it starts (Antigravity CLI's approve-all option,
 *     harnesses.ts), the process ends before the next prompt and starts again
 *     with it, and the session goes on through session/resume or session/load
 *   session/prompt per message; session/cancel to stop
 *   session/update notifications: message and thought chunks, tool calls
 *     and their updates (with diffs), plans, usage, and with the timeline
 *     switch the agent's own commands (available_commands_update, which may
 *     come before the session/new answer names its session); every other
 *     kind is tolerated and dropped. A command runs as `/name input` in the
 *     prompt's text, as the protocol's slash command page says
 *   session/request_permission: a card. Allow answers with the agent's
 *     "allow once" choice and nothing wider; if the agent offers no such
 *     choice, the card says so and offers only Deny.
 *
 * Desktop never signs in for the person: an agent that wants a sign-in says
 * so, and the chat tells the person to open the agent's own screen.
 */

import { emitPictures } from "../../chatPictures.js";
import { pathToFileURL } from "node:url";
import { acpTerminalLogin, type TerminalLogin } from "../signIn.js";
import { fileTextBlocks, type PromptFiles } from "./attachments.js";
import { acpMarketAsk } from "./marketToolAsk.js";
import {
  Emitter, OutsideAuthRequired, finiteCount, isRecord, safeCliName, stopReason, toolOutputText,
  type AgentProcess, type OutsideAgentEngine, type OutsideAgentEvent, type OutsideFileChange,
  type OutsideModelCatalog, type OutsideModelChoice, type PermissionAnswer,
} from "./engine.js";
import {
  DSH_SIGN_IN, NO_OUTSIDE_MODES, outsideCommands, outsideModeLabel, outsideModelLabel, type OutsideAgentId, type OutsideChatModes, type OutsideCommand,
  type OutsideModelOption,
} from "../../../shared/outsideAgents.js";
import type { StepKind } from "../../../shared/chatTurn.js";
import type { PermissionMode } from "../../../shared/types.js";

/** The ACP version this client speaks. */
export const ACP_PROTOCOL_VERSION = 1;

/** An MCP server handed to the agent in session/new (ACP's stdio form). */
export interface AcpMcpServer {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: readonly { readonly name: string; readonly value: string }[];
}

export interface AcpEngineOptions {
  readonly timeline?: boolean;
  readonly harness: OutsideAgentId;
  /** The agent's name for the person ("Grok Build"). */
  readonly label: string;
  /**
   * Starts the agent's ACP mode confined, with the chat's permission choice when it has one (the launcher adds the
   * option the agent documents for it, if any). `mcpServers` are what this process may hand on.
   */
  readonly spawn: (options: { readonly permissionMode?: PermissionMode }) => Promise<{ readonly process: AgentProcess; readonly mcpServers: readonly AcpMcpServer[] }>;
  readonly cwd: string;
  /**
   * The agent takes the permission choice as the session option its docs name `_meta.yoloMode` (Grok Build): true
   * on Bypass, false on Ask, which makes it ask even where its own settings say always-approve. Then a new choice
   * switches the running session (session/resume, or session/load) and never restarts the agent.
   */
  readonly yoloMeta?: boolean;
  /** A session to continue (from an earlier run of this chat). */
  readonly sessionId?: string;
  readonly clientVersion: string;
  readonly requestTimeoutMs?: number;
}

type Json = Record<string, unknown>;

/** What the agent said it can do, from its initialize answer. */
export interface AcpCapabilities {
  readonly protocolVersion: number;
  readonly loadSession: boolean;
  readonly resume: boolean;
  readonly image: boolean;
  readonly embeddedContext?: boolean;
  /** The agent lists its sessions (session/list), each with the title it keeps. */
  readonly list?: true;
  readonly agentName?: string;
  readonly agentVersion?: string;
  readonly authMethods: readonly string[];
}

/** The model and effort choices an ACP agent reports for a session. */
interface SessionOptions {
  /** "config": session/set_config_option with this option id; "models": session/set_model. */
  readonly modelVia: { readonly kind: "config"; readonly id: string } | { readonly kind: "models" } | null;
  readonly models: readonly { readonly id: string; readonly configValue?: string; readonly name: string; readonly description?: string }[];
  readonly currentModel?: string;
  readonly effortVia: { readonly id: string } | null;
  readonly efforts: readonly string[];
  readonly currentEffort?: string;
  /** "config": session/set_config_option with this option id (category "mode"); "modes": session/set_mode. */
  readonly modeVia: { readonly kind: "config"; readonly id: string } | { readonly kind: "modes" } | null;
  readonly modes: readonly { readonly id: string; readonly name: string }[];
  readonly currentMode?: string;
}

const EMPTY_OPTIONS: SessionOptions = { modelVia: null, models: [], effortVia: null, efforts: [], modeVia: null, modes: [] };

interface PendingAsk {
  readonly rpcId: number | string;
  readonly allow: string | null;
  readonly reject: string | null;
}

/**
 * A turn's prompt tokens as Core counts them (what the cache served and
 * stored included), from an ACP `usage`. ACP's `totalTokens` sums every kind
 * of token, so when it shows the cache's tokens outside `inputTokens`
 * (OpenCode: 541 fresh, 8,192 cached, 8,747 in all) they are added back.
 * Without that proof the agent's `inputTokens` is taken as it came.
 */
export function acpPromptTokens(input: number, output: number | undefined, cached: number | undefined,
  written: number | undefined, thought: number | undefined, total: number | undefined): number {
  const cache = (cached ?? 0) + (written ?? 0);
  if (cache === 0) return input;
  const apart = (cached ?? 0) > input || (total !== undefined && output !== undefined
    && (total === input + output + cache || total === input + output + cache + (thought ?? 0)));
  return apart ? input + cache : input;
}

/** ACP's tool kinds to the timeline's step kinds. */
export function acpStepKind(kind: unknown): StepKind | undefined {
  switch (kind) {
    case "read": return "read";
    case "edit": case "delete": case "move": return "edit";
    case "search": return "search";
    case "execute": return "command";
    case "fetch": return "fetch";
    case "think": case "switch_mode": case "other": return "other";
    default: return undefined;
  }
}

/** A title that is only a file path ("/Users/me/work/notes.txt", "src/a.ts"). */
export function acpTitleIsPath(title: string): boolean {
  return /^(?:~[\\/]|\/|[A-Za-z]:[\\/])/u.test(title) || (/[\\/]/u.test(title) && !/\s/u.test(title));
}

/** The card's tool for an ACP ask's kind, in the ids toolNames.ts knows. */
export function acpPermissionToolForKind(kind: unknown): string {
  switch (kind) {
    case "read": return "read";
    case "edit": return "edit";
    case "delete": return "system.delete";
    case "move": return "system.move";
    case "execute": return "bash";
    case "fetch": return "webfetch";
    case "search": return "grep";
    default: return "a step";
  }
}

function text(value: unknown, max = 400): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim().slice(0, max) : undefined;
}

/** What the agent can do, from its initialize answer. Tolerates the snake-case spellings some agents add. */
export function acpCapabilities(result: Json): AcpCapabilities {
  const caps = isRecord(result.agentCapabilities) ? result.agentCapabilities : {};
  const session = isRecord(caps.sessionCapabilities) ? caps.sessionCapabilities
    : isRecord(caps.session_capabilities) ? caps.session_capabilities : {};
  const prompt = isRecord(caps.promptCapabilities) ? caps.promptCapabilities : {};
  const info = isRecord(result.agentInfo) ? result.agentInfo : {};
  const methods = Array.isArray(result.authMethods) ? result.authMethods : [];
  const version = typeof result.protocolVersion === "number" ? result.protocolVersion : ACP_PROTOCOL_VERSION;
  return {
    protocolVersion: version,
    loadSession: caps.loadSession === true || caps.load_session === true || isRecord(session.load),
    resume: isRecord(session.resume),
    image: prompt.image === true,
    ...(prompt.embeddedContext === true ? { embeddedContext: true } : {}),
    ...(isRecord(session.list) ? { list: true as const } : {}),
    ...(text(info.name, 80) !== undefined ? { agentName: text(info.name, 80)! } : {}),
    ...(text(info.version, 40) !== undefined ? { agentVersion: text(info.version, 40)! } : {}),
    authMethods: methods.flatMap(method => isRecord(method) && typeof method.id === "string" ? [method.id] : []),
  };
}

function selectOptions(option: Json): { value: string; name: string; description?: string }[] {
  const raw = Array.isArray(option.options) ? option.options : [];
  // Options may be grouped: { group, name, options: [...] }.
  return raw.flatMap((entry): { value: string; name: string; description?: string }[] => {
    if (!isRecord(entry)) return [];
    if (Array.isArray(entry.options)) return selectOptions(entry);
    const value = typeof entry.value === "string" ? entry.value : null;
    if (value === null) return [];
    const description = text(entry.description, 160);
    return [{ value, name: text(entry.name, 80) ?? value, ...(description !== undefined ? { description } : {}) }];
  });
}

/** dsh's select value is a JSON pair. Keep the exact wire value for set_config_option.
 * Desktop stores a safe provider/model id, the same shape as OpenCode's. */
function dshModelId(value: string): string | null {
  try {
    const pair: unknown = JSON.parse(value);
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || typeof pair[1] !== "string"
      || pair[0].includes("/") || !safeCliName(pair[0]) || !safeCliName(pair[1])) return null;
    return safeCliName(`${pair[0]}/${pair[1]}`);
  } catch { return null; }
}

/**
 * The model, effort and mode choices in a session/new (or load, or resume)
 * answer, a config_option_update or a current_mode_update. Modes come from a
 * config option of the mode category when the agent offers one (the newer
 * form), else from its `modes` state (`availableModes`, `currentModeId`).
 */
export function acpSessionOptions(result: Json, previous: SessionOptions = EMPTY_OPTIONS, harness?: OutsideAgentId): SessionOptions {
  let next: SessionOptions = previous;
  const config = Array.isArray(result.configOptions) ? result.configOptions.filter(isRecord) : null;
  if (config !== null) {
    const mode = config.find(option => option.category === "mode" || option.id === "mode");
    if (mode !== undefined && typeof mode.id === "string") {
      next = { ...next, modeVia: { kind: "config", id: mode.id }, modes: selectOptions(mode).map(option => ({ id: option.value, name: option.name })),
        ...(typeof mode.currentValue === "string" ? { currentMode: mode.currentValue } : {}) };
    }
  }
  const modes = isRecord(result.modes) ? result.modes : null;
  if (modes !== null && next.modeVia?.kind !== "config" && Array.isArray(modes.availableModes)) {
    next = {
      ...next, modeVia: { kind: "modes" },
      modes: modes.availableModes.flatMap(entry => isRecord(entry) && typeof entry.id === "string"
        ? [{ id: entry.id, name: text(entry.name, 80) ?? entry.id }] : []),
      ...(typeof modes.currentModeId === "string" ? { currentMode: modes.currentModeId } : {}),
    };
  }
  // A current_mode_update names the mode the agent switched to.
  if (typeof result.currentModeId === "string" && next.modeVia?.kind === "modes") next = { ...next, currentMode: result.currentModeId };
  if (config !== null) {
    const model = config.find(option => option.category === "model" || option.id === "model");
    const effort = config.find(option => option.category === "thought_level" || option.id === "reasoning_effort" || option.id === "effort");
    if (model !== undefined && typeof model.id === "string") {
      const modelId = (value: string) => harness === "dsh" ? dshModelId(value) : value;
      const models = selectOptions(model).flatMap(option => {
        const id = modelId(option.value);
        return id === null ? [] : [{ id, name: option.name, ...(harness === "dsh" ? { configValue: option.value } : {}),
          ...(option.description !== undefined ? { description: option.description } : {}) }];
      });
      const currentModel = typeof model.currentValue === "string" ? modelId(model.currentValue) : null;
      next = { ...next, modelVia: { kind: "config", id: model.id }, models,
        ...(currentModel !== null ? { currentModel } : {}) };
    }
    if (effort !== undefined && typeof effort.id === "string") {
      next = { ...next, effortVia: { id: effort.id }, efforts: selectOptions(effort).map(option => option.value),
        ...(typeof effort.currentValue === "string" ? { currentEffort: effort.currentValue } : {}) };
    }
  }
  const models = isRecord(result.models) ? result.models : null;
  if (models !== null && next.modelVia?.kind !== "config" && Array.isArray(models.availableModels)) {
    next = {
      ...next, modelVia: { kind: "models" },
      models: models.availableModels.flatMap(entry => isRecord(entry) && typeof entry.modelId === "string"
        ? [{ id: entry.modelId, name: text(entry.name, 80) ?? entry.modelId, ...(text(entry.description, 160) !== undefined ? { description: text(entry.description, 160)! } : {}) }] : []),
      ...(typeof models.currentModelId === "string" ? { currentModel: models.currentModelId } : {}),
    };
  }
  return next;
}

/**
 * Models an agent lists in its initialize answer's `_meta` before any
 * session (Grok Build's `modelState`, with each model's efforts). An agent's
 * own extension: read when present, never required.
 */
export function acpInitModels(result: Json): SessionOptions | null {
  const meta = isRecord(result._meta) ? result._meta : null;
  const state = meta !== null && isRecord(meta.modelState) ? meta.modelState : null;
  if (state === null || !Array.isArray(state.availableModels)) return null;
  const efforts = new Set<string>();
  const models = state.availableModels.flatMap(entry => {
    if (!isRecord(entry) || typeof entry.modelId !== "string") return [];
    const own = isRecord(entry._meta) && Array.isArray(entry._meta.reasoningEfforts) ? entry._meta.reasoningEfforts : [];
    for (const effort of own) if (isRecord(effort) && typeof effort.value === "string") efforts.add(effort.value);
    const description = text(entry.description, 160);
    return [{ id: entry.modelId, name: text(entry.name, 80) ?? entry.modelId, ...(description !== undefined ? { description } : {}) }];
  });
  if (models.length === 0) return null;
  return { ...EMPTY_OPTIONS, modelVia: { kind: "models" }, models, ...(typeof state.currentModelId === "string" ? { currentModel: state.currentModelId } : {}),
    effortVia: null, efforts: [...efforts] };
}

/** The commands of an `available_commands_update` (name, description, input hint). Null when it holds no list. */
export function acpCommands(value: unknown): OutsideCommand[] | null {
  if (!Array.isArray(value)) return null;
  return outsideCommands(value.filter(isRecord).map(entry => ({
    name: entry.name, description: entry.description, hint: isRecord(entry.input) ? entry.input.hint : undefined,
  })));
}

/** Text of an ACP content block list (tool call content, prompt blocks), bounded. */
function contentText(content: unknown, max = 64_000): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const parts = content.flatMap((entry): string[] => {
    if (!isRecord(entry)) return [];
    const inner = entry.type === "content" && isRecord(entry.content) ? entry.content : entry;
    return inner.type === "text" && typeof inner.text === "string" ? [inner.text] : [];
  });
  return parts.length > 0 ? toolOutputText(parts.join("\n"), max) : undefined;
}

/** The diffs in a tool call's content, as file changes. */
export function acpDiffs(content: unknown): OutsideFileChange[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((entry): OutsideFileChange[] => {
    if (!isRecord(entry) || entry.type !== "diff" || typeof entry.path !== "string" || typeof entry.newText !== "string") return [];
    const oldText = typeof entry.oldText === "string" ? entry.oldText : null;
    return [{ path: entry.path, op: oldText === null ? "add" : "update", oldText, newText: entry.newText.slice(0, 200_000) }];
  });
}

/**
 * What an edit tool changed, read from its input when the agent sent no diff:
 * a written file's content, or an old and new string. A write replaces the
 * whole file: its lines are all new only when the agent said the file was not
 * there (`existed` false: OpenCode's `exists`); otherwise its old text is not
 * known, and neither is what changed.
 */
export function acpInputChanges(input: Json, existed?: boolean): OutsideFileChange[] {
  const path = [input.filePath, input.file_path, input.path].find((value): value is string => typeof value === "string" && value.length > 0);
  if (path === undefined) return [];
  const oldText = [input.oldString, input.old_string, input.oldText].find((value): value is string => typeof value === "string");
  const newText = [input.newString, input.new_string, input.newText].find((value): value is string => typeof value === "string");
  if (oldText !== undefined && newText !== undefined) return [{ path, op: "update", oldText, newText }];
  const content = [input.content, input.contents].find((value): value is string => typeof value === "string");
  if (content === undefined) return [];
  return [existed === false ? { path, op: "add", oldText: null, newText: content.slice(0, 200_000) } : { path, op: "write" }];
}

/** The calls that start or reopen an ACP session, where an agent answers a missing sign-in. */
const SESSION_START_METHODS: ReadonlySet<string> = new Set(["session/new", "session/load"]);

export class AcpEngine implements OutsideAgentEngine {
  readonly harness: OutsideAgentId;
  readonly #events = new Emitter<OutsideAgentEvent>();
  readonly #options: AcpEngineOptions;
  #process: AgentProcess | null = null;
  #mcpServers: readonly AcpMcpServer[] = [];
  #starting: Promise<AgentProcess> | null = null;
  #capabilities: AcpCapabilities | null = null;
  #terminalLogin: TerminalLogin | undefined;
  #sessionId: string | null;
  #sessionLive = false;
  /** Sessions whose own title came, or was asked for once, so it is never asked for again. */
  readonly #titled = new Set<string>();
  #opening: Promise<void> | null = null;
  /** Updates of a session being loaded are its old history: not this turn. */
  #loading = false;
  #nextId = 1;
  readonly #calls = new Map<number, { method: string; resolve: (value: Json) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  readonly #asks = new Map<string, PendingAsk>();
  #askSeq = 0;
  #turnSeq = 0;
  #turnId: string | null = null;
  #busy = false;
  #choice: OutsideModelChoice | null = null;
  /** The session mode the person picked, set before the next prompt whenever the agent is in another one. */
  #modePick: string | null = null;
  /** The chat's permission choice (null: none given), and the one the running process was started with. */
  #permission: PermissionMode | null = null;
  #launchedPermission: PermissionMode | null = null;
  /** The choice the live session was opened or switched with, as `_meta.yoloMode` (`yoloMeta` agents). */
  #sessionPermission: PermissionMode | null = null;
  /** Set while a process is being ended between turns: nothing starts the next one before it went. */
  #retiring: Promise<void> | null = null;
  /** The choice the session already runs on, so a pick is sent once. */
  #applied: OutsideModelChoice | null = null;
  #options2: SessionOptions = EMPTY_OPTIONS;
  /** Models from the initialize answer, for the picker when no session can be opened yet. */
  #initModels: SessionOptions | null = null;
  /** The message or thought being written, and how many came before it. */
  #segment: { kind: "message" | "thought"; id: string; text: string } | null = null;
  #segmentSeq = 0;
  /** Each running tool call's last content text, to send only what is new. */
  readonly #toolText = new Map<string, string>();
  /** Each running tool call's name (its first title) and whether a later title described the step. */
  readonly #tools = new Map<string, { name: string; titled: boolean }>();
  readonly #inputs = new Map<string, Json>();
  readonly #paths = new Map<string, string>();
  readonly #kinds = new Map<string, StepKind>();
  /** The session's cost so far as the agent reported it (ACP usage_update, US dollars); null until known. */
  #sessionCost: number | null = null;
  /** The session's cost when the running turn started, and whether the agent reported one during it. */
  #turnCost: { from: number | null; seen: boolean } = { from: null, seen: false };
  /** Commands listed for a session not yet named by its answer (session/new), until it is. */
  #pendingCommands: { readonly sessionId: string; readonly commands: readonly OutsideCommand[] } | null = null;

  constructor(options: AcpEngineOptions) {
    this.#options = options;
    this.harness = options.harness;
    this.#sessionId = options.sessionId ?? null;
  }

  get agentSessionId(): string | null { return this.#sessionId; }
  get planning(): boolean {
    return this.#permission === "plan" || this.#modePick?.toLowerCase() === "plan" || this.#options2.currentMode?.toLowerCase() === "plan";
  }
  get busy(): boolean { return this.#busy; }
  /** What the agent said it can do, once it answered initialize. */
  get capabilities(): AcpCapabilities | null { return this.#capabilities; }
  get hasTerminalLogin(): boolean { return this.#terminalLogin !== undefined; }

  async readTerminalLogin(): Promise<TerminalLogin | undefined> {
    await this.#ensureProcess();
    return this.#terminalLogin;
  }

  onEvent(listener: (event: OutsideAgentEvent) => void): () => void { return this.#events.on(listener); }

  setChoice(choice: OutsideModelChoice | null): void {
    const model = safeCliName(choice?.model);
    const effort = safeCliName(choice?.effort);
    this.#choice = model === null && effort === null ? null : { model, effort };
  }

  async acceptsImages(): Promise<boolean> {
    await this.#ensureProcess();
    return this.#capabilities?.image === true;
  }

  /**
   * The chat's permission choice, for the next message, never during a turn. A `yoloMeta` agent (Grok Build) gets it
   * as its session option, the running session switched with it. Any other agent takes it only as it starts
   * (Antigravity CLI's approve-all option), so a different one ends the process and starts it again with it,
   * continuing the same session.
   */
  setPermissionMode(mode: PermissionMode): void {
    this.#permission = mode;
  }

  /** One of the session modes the agent advertised, by its id. ACP names no usual mode: null leaves the agent's. */
  setMode(id: string | null): void {
    this.#modePick = id !== null && safeCliName(id) !== null ? id : null;
  }

  /** The agent's session modes, from its session answer and its updates. None when no session can be opened. */
  async modes(): Promise<OutsideChatModes> {
    try {
      await this.#ensureSession();
    } catch {
      return NO_OUTSIDE_MODES;
    }
    const options = this.#options2;
    const modes = options.modes.filter(mode => safeCliName(mode.id) !== null)
      .map(mode => ({ id: mode.id, label: outsideModeLabel(mode.name) || mode.id }));
    const current = this.#modePick ?? options.currentMode ?? null;
    return { modes, current: current !== null && modes.some(mode => mode.id === current) ? current : null, toggles: false };
  }

  async send(content: string, attachments?: PromptFiles): Promise<void> {
    const images = attachments?.images ?? [];
    if (this.#busy) throw new Error(`${this.#options.label} is still answering. Wait for it, or stop it first.`);
    this.#busy = true;
    this.#turnSeq += 1;
    const turnId = `acp-turn-${this.#turnSeq}`;
    try {
      await this.#ensureSession();
      if (this.#options.yoloMeta === true) {
        // A choice the live session does not have yet: the same session again, with the agent's own session option.
        if (this.#permission !== null && this.#permission !== this.#sessionPermission) {
          this.#sessionLive = false;
          this.#applied = null;
          await this.#ensureSession();
        }
      } else if (this.#permission !== this.#launchedPermission) {
        // A permission choice the running process was not started with: start it again with it, in the same session.
        await this.#retire();
        await this.#ensureSession();
      }
      if (attachments && !this.#capabilities?.image) throw new Error("This agent does not accept pictures.");
      await this.#applyChoice();
      await this.#applyMode();
    } catch (error) {
      this.#busy = false;
      throw error;
    }
    this.#turnId = turnId;
    this.#segment = null;
    this.#turnCost = { from: this.#sessionCost, seen: false };
    this.#events.emit({ type: "turn_started", turnId });
    // The prompt's answer comes when the turn ends; the send itself is done once it is written.
    const files = attachments?.files ?? [];
    const context = this.#capabilities?.embeddedContext
      ? files.map(file => ({ type: "resource", resource: { uri: pathToFileURL(file.path).href, mimeType: "text/plain", text: file.text } }))
      : fileTextBlocks(files);
    const prompt = [...(content ? [{ type: "text", text: content }] : []), ...context, ...images.map(image => ({ type: "image", ...image }))];
    void this.#request("session/prompt", { sessionId: this.#sessionId, prompt }, 0)
      .then(result => this.#endTurn(turnId, result), (error: unknown) => this.#failTurn(turnId, error));
  }

  answer(askId: string, answer: PermissionAnswer): boolean {
    const ask = this.#asks.get(askId);
    if (ask === undefined) return false;
    this.#asks.delete(askId);
    const optionId = answer === "allow" ? ask.allow : ask.reject;
    // Never wider than asked: no "allow once" on offer means no.
    this.#respond(ask.rpcId, optionId !== null ? { outcome: { outcome: "selected", optionId } } : { outcome: { outcome: "cancelled" } });
    this.#events.emit({ type: "permission_closed", askId });
    return true;
  }

  async interrupt(): Promise<void> {
    if (this.#sessionId === null || this.#process === null) return;
    // ACP: the client answers its own open permission requests as cancelled, then cancels.
    for (const [askId, ask] of this.#asks) {
      this.#respond(ask.rpcId, { outcome: { outcome: "cancelled" } });
      this.#events.emit({ type: "permission_closed", askId });
    }
    this.#asks.clear();
    this.#notify("session/cancel", { sessionId: this.#sessionId });
  }

  async stop(): Promise<void> {
    const process = this.#process;
    if (process === null) return;
    process.closeInput();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => { process.kill("SIGTERM"); resolve(); }, 1500);
      process.onExit(() => { clearTimeout(timer); resolve(); });
    });
  }

  /**
   * Ends the running process between turns without telling the host it stopped (its exit is not this chat's news):
   * the next call starts the agent again and continues the session. Its input is closed first, as `stop` does, and
   * it is ended if it does not go; the next one starts once it went, or after a few seconds.
   */
  async #retire(): Promise<void> {
    const process = this.#process;
    if (process === null) return;
    this.#process = null;
    this.#sessionLive = false;
    for (const [id, call] of this.#calls) {
      clearTimeout(call.timer);
      call.reject(new Error(`${this.#options.label} is starting again.`));
      this.#calls.delete(id);
    }
    this.#retiring = new Promise<void>((resolve) => {
      const kill = setTimeout(() => process.kill("SIGTERM"), 1500);
      const giveUp = setTimeout(resolve, 3000);
      process.onExit(() => { clearTimeout(kill); clearTimeout(giveUp); resolve(); });
      process.closeInput();
    });
    try { await this.#retiring; } finally { this.#retiring = null; }
  }

  /** The agent's own models and efforts, from its session answer (no model call). */
  async models(): Promise<OutsideModelCatalog> {
    let options: SessionOptions;
    try {
      await this.#ensureSession();
      options = this.#options2.models.length > 0 ? this.#options2 : this.#initModels ?? this.#options2;
    } catch (error) {
      // No session yet (the agent wants its own sign-in): the list it gave at hello, if it gave one.
      if (this.#initModels === null) throw error;
      options = this.#initModels;
    }
    const models: OutsideModelOption[] = options.models.filter(model => safeCliName(model.id) !== null).map(model => ({
      id: model.id,
      label: outsideModelLabel(model.name),
      efforts: [...options.efforts.filter(effort => safeCliName(effort) !== null)],
      ...(model.description !== undefined ? { note: model.description.replace(/\s*[–—]\s*/g, ", ") } : {}),
      ...(model.id === options.currentModel ? { isDefault: true } : {}),
    }));
    return { harness: this.harness, models,
      capabilities: { setModel: options.modelVia !== null, setEffort: options.effortVia !== null },
      source: models.length > 0 ? "cli" : "documented", offersDefault: this.harness !== "dsh",
      ...(options.currentModel !== undefined ? { defaultModel: { resolvedModel: options.currentModel,
        label: outsideModelLabel(options.models.find(model => model.id === options.currentModel)?.name ?? options.currentModel),
        efforts: [...options.efforts] } } : {}) };
  }

  async #ensureProcess(): Promise<AgentProcess> {
    // A model list or a mode asked for while the process is ended between turns waits, so two never overlap.
    while (this.#retiring !== null) await this.#retiring;
    if (this.#starting !== null) return this.#starting;
    if (this.#process !== null) return this.#process;
    this.#starting = (async () => {
      const permission = this.#permission;
      const { process, mcpServers } = await this.#options.spawn(permission !== null ? { permissionMode: permission } : {});
      this.#launchedPermission = permission;
      this.#process = process;
      this.#mcpServers = mcpServers;
      this.#sessionLive = false;
      this.#applied = null;
      process.onLine(line => this.#onLine(line));
      process.onExit(code => this.#onExit(process, code));
      try {
        const result = await this.#request("initialize", {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false,
            ...(this.#options.timeline && this.harness.startsWith("acp:") ? { auth: { terminal: true } } : {}) },
          clientInfo: { name: "agenc_desktop", title: "AgenC Desktop", version: this.#options.clientVersion },
        });
        const capabilities = acpCapabilities(result);
        if (capabilities.protocolVersion !== ACP_PROTOCOL_VERSION) {
          throw new Error(`${this.#options.label} speaks a version of its chat protocol (${capabilities.protocolVersion}) this AgenC does not know yet.`);
        }
        this.#capabilities = capabilities;
        this.#terminalLogin = this.#options.timeline && this.harness.startsWith("acp:") ? acpTerminalLogin(result.authMethods) : undefined;
        this.#initModels = acpInitModels(result);
        return process;
      } catch (error) {
        process.kill("SIGTERM");
        this.#process = null;
        throw error;
      }
    })();
    try { return await this.#starting; }
    finally { this.#starting = null; }
  }

  async #ensureSession(): Promise<void> {
    if (!this.#opening) this.#opening = this.#openSession().finally(() => { this.#opening = null; });
    return this.#opening;
  }

  async #openSession(): Promise<void> {
    await this.#ensureProcess();
    if (this.#sessionLive && this.#sessionId !== null) return;
    const capabilities = this.#capabilities!;
    const mcpServers = this.#mcpServers.map(server => ({ name: server.name, command: server.command, args: [...server.args], env: server.env.map(entry => ({ ...entry })) }));
    // The chat's permission choice as the agent's documented session option, on every open (`yoloMeta` agents).
    const permission = this.#permission;
    const meta = this.#options.yoloMeta === true && permission !== null ? { _meta: { yoloMode: permission === "bypassPermissions" } } : {};
    const base = { cwd: this.#options.cwd, mcpServers, ...meta };
    let result: Json | null = null;
    try {
      if (this.#sessionId !== null && capabilities.resume) {
        result = await this.#request("session/resume", { sessionId: this.#sessionId, ...base });
      } else if (this.#sessionId !== null && capabilities.loadSession) {
        this.#loading = true;
        try { result = await this.#request("session/load", { sessionId: this.#sessionId, ...base }); } finally { this.#loading = false; }
      }
    } catch (error) {
      if (error instanceof OutsideAuthRequired) throw error;
      // The saved session is gone (or cannot be continued here): a new one starts.
      result = null;
    }
    // A continued session's cost so far is unknown until the agent reports it; a new one has spent nothing.
    this.#sessionCost = null;
    if (result === null) {
      result = await this.#request("session/new", base);
      if (typeof result.sessionId !== "string" || result.sessionId.length === 0) throw new Error(`${this.#options.label} did not open a conversation.`);
      this.#sessionId = result.sessionId;
      this.#sessionCost = 0;
    }
    this.#sessionLive = true;
    this.#sessionPermission = this.#options.yoloMeta === true ? permission : null;
    const pending = this.#pendingCommands;
    this.#pendingCommands = null;
    if (pending !== null && pending.sessionId === this.#sessionId) this.#events.emit({ type: "commands", commands: pending.commands });
    this.#options2 = acpSessionOptions(result, EMPTY_OPTIONS, this.harness);
    this.#events.emit({ type: "session", agentSessionId: this.#sessionId!,
      ...(this.#options2.currentModel !== undefined ? { model: this.#options2.currentModel } : {}),
      ...(this.#options2.currentEffort !== undefined ? { effort: this.#options2.currentEffort } : {}) });
  }

  /** A pick goes to the session before the next prompt, once. */
  async #applyChoice(): Promise<void> {
    const choice = this.#choice;
    const options = this.#options2;
    if (choice === null || this.#sessionId === null) return;
    const model = choice.model;
    if (model !== null && model !== (this.#applied?.model ?? options.currentModel ?? null)) {
      if (options.modelVia?.kind === "config") {
        const value = this.harness === "dsh" ? options.models.find(option => option.id === model)?.configValue : model;
        if (value === undefined) throw new Error("Choose a model that DeepSeek Harness offers.");
        const result = await this.#request("session/set_config_option", { sessionId: this.#sessionId, configId: options.modelVia.id, value });
        this.#options2 = acpSessionOptions(result, this.#options2, this.harness);
      } else if (options.modelVia?.kind === "models") {
        await this.#request("session/set_model", { sessionId: this.#sessionId, modelId: model });
        this.#options2 = { ...this.#options2, currentModel: model };
      }
    }
    const effort = choice.effort;
    const updated = this.harness === "dsh" ? this.#options2 : options;
    // A dsh model switch may reset effort. Its fresh config takes precedence over the last pick.
    const currentEffort = this.harness === "dsh" ? updated.currentEffort : this.#applied?.effort ?? updated.currentEffort;
    if (effort !== null && updated.effortVia !== null && effort !== currentEffort) {
      const result = await this.#request("session/set_config_option", { sessionId: this.#sessionId, configId: updated.effortVia.id, value: effort });
      this.#options2 = acpSessionOptions(result, this.#options2, this.harness);
    }
    this.#applied = choice;
    this.#events.emit({ type: "session", agentSessionId: this.#sessionId,
      ...(this.#options2.currentModel !== undefined ? { model: this.#options2.currentModel } : {}),
      ...(this.#options2.currentEffort !== undefined ? { effort: this.#options2.currentEffort } : {}) });
  }

  /**
   * The picked session mode goes to the session before the next prompt, once,
   * through the way the agent advertised it. From then on the agent's own
   * updates say which mode it is in: a mode it leaves by itself stays left.
   */
  async #applyMode(): Promise<void> {
    const id = this.#modePick;
    const options = this.#options2;
    if (id === null || this.#sessionId === null) return;
    if (id === options.currentMode || !options.modes.some(mode => mode.id === id)) { this.#modePick = null; return; }
    if (options.modeVia?.kind === "config") {
      const result = await this.#request("session/set_config_option", { sessionId: this.#sessionId, configId: options.modeVia.id, value: id });
      this.#options2 = { ...acpSessionOptions(result, this.#options2, this.harness), currentMode: id };
    } else if (options.modeVia?.kind === "modes") {
      await this.#request("session/set_mode", { sessionId: this.#sessionId, modeId: id });
      this.#options2 = { ...this.#options2, currentMode: id };
    }
    this.#modePick = null;
  }

  #endTurn(turnId: string, result: Json): void {
    if (this.#turnId !== turnId) return;
    this.#closeSegment();
    // Older Gemini replies count the whole turn in _meta.quota.token_count.
    const meta = isRecord(result._meta) ? result._meta : null;
    const quota = this.#options.timeline && this.harness === "gemini" && isRecord(meta?.quota) ? meta.quota : null;
    const count = isRecord(quota?.token_count) ? quota.token_count : null;
    const usage: Json | null = isRecord(result.usage) ? result.usage : count === null ? null
      : { inputTokens: count.input_tokens, outputTokens: count.output_tokens };
    if (usage !== null) {
      const input = finiteCount(usage.inputTokens);
      const output = finiteCount(usage.outputTokens);
      const cached = finiteCount(usage.cachedReadTokens);
      const written = this.#options.timeline ? finiteCount(usage.cachedWriteTokens) : undefined;
      const thought = finiteCount(usage.thoughtTokens);
      // With the timeline the prompt is counted as every other agent's is; off, as before.
      const prompt = input === undefined || !this.#options.timeline ? input
        : acpPromptTokens(input, output, cached, written, thought, finiteCount(usage.totalTokens));
      // What the session's cost grew by in this turn, when the agent reported it before and during the turn.
      const { from, seen } = this.#turnCost;
      const spent = seen && from !== null && this.#sessionCost !== null && this.#sessionCost >= from ? this.#sessionCost - from : undefined;
      if (input !== undefined || output !== undefined) {
        this.#events.emit({ type: "usage", usage: { turnId,
          ...(prompt !== undefined ? { inputTokens: prompt } : {}), ...(output !== undefined ? { outputTokens: output } : {}),
          ...(cached !== undefined ? { cachedInputTokens: cached } : {}), ...(written !== undefined ? { cacheCreationInputTokens: written } : {}),
          ...(thought !== undefined ? { reasoningOutputTokens: thought } : {}),
          ...(spent !== undefined ? { costUsd: spent, costSource: `${this.#options.label}'s own estimate` } : {}) } });
      }
    }
    this.#turnId = null;
    this.#busy = false;
    this.#toolText.clear();
    this.#tools.clear();
    this.#inputs.clear();
    this.#paths.clear();
    this.#kinds.clear();
    const stop = result.stopReason;
    if (stop === "cancelled") this.#events.emit({ type: "turn_completed", turnId, status: "interrupted" });
    else if (stop === "refusal") this.#events.emit({ type: "turn_completed", turnId, status: "failed", error: `${this.#options.label} refused to go on.` });
    else {
      if (stop === "max_tokens" || stop === "max_turn_requests") {
        this.#events.emit({ type: "notice", text: `${this.#options.label} stopped at its own limit for one answer.` });
      }
      this.#events.emit({ type: "turn_completed", turnId, status: "completed" });
      this.#readTitle();
    }
  }

  /**
   * The title an agent keeps without saying it in its stream (OpenCode 2.3.2 names its sessions this way), read
   * once from its own session list after the session's first turn. One request, no model call; timeline switch only.
   */
  #readTitle(): void {
    const sessionId = this.#sessionId;
    if (!this.#options.timeline || this.#capabilities?.list !== true || sessionId === null || this.#titled.has(sessionId)) return;
    this.#titled.add(sessionId);
    void this.#request("session/list", { cwd: this.#options.cwd }, 15_000).then(result => {
      const sessions = Array.isArray(result.sessions) ? result.sessions.filter(isRecord) : [];
      const own = sessions.find(entry => entry.sessionId === sessionId);
      if (own !== undefined && typeof own.title === "string" && this.#sessionId === sessionId) this.#events.emit({ type: "title", title: own.title });
    }, () => { /* No list this time: the chat keeps the title it has. */ });
  }

  #failTurn(turnId: string, error: unknown): void {
    if (this.#turnId !== turnId) return;
    this.#closeSegment();
    this.#turnId = null;
    this.#busy = false;
    this.#events.emit({ type: "turn_completed", turnId, status: "failed",
      error: (error instanceof Error ? error.message : String(error)).slice(0, 600),
      ...(error instanceof OutsideAuthRequired ? { authRequired: true } : {}) });
  }

  #onExit(process: AgentProcess, code: number | null): void {
    if (this.#process !== process) return;
    this.#process = null;
    this.#sessionLive = false;
    // A provider can echo credential details in its diagnostics. Keep them out of the chat and its history.
    const reason = this.harness === "dsh" ? undefined : stopReason(process.stderrTail());
    for (const [id, call] of this.#calls) {
      clearTimeout(call.timer);
      call.reject(new Error(reason !== undefined ? `${this.#options.label} stopped: ${reason}` : `${this.#options.label} stopped.`));
      this.#calls.delete(id);
    }
    for (const askId of [...this.#asks.keys()]) {
      this.#asks.delete(askId);
      this.#events.emit({ type: "permission_closed", askId });
    }
    if (this.#busy && this.#turnId === null) this.#busy = false;
    this.#events.emit({ type: "exited", code });
  }

  #write(message: Json): void { this.#process?.write(JSON.stringify(message)); }
  #notify(method: string, params: Json): void { this.#write({ jsonrpc: "2.0", method, params }); }
  #respond(id: number | string, result: Json): void { this.#write({ jsonrpc: "2.0", id, result }); }

  /** A request; `timeoutMs` 0 waits as long as the turn takes. */
  #request(method: string, params: Json, timeoutMs = this.#options.requestTimeoutMs ?? 120_000): Promise<Json> {
    const id = this.#nextId++;
    return new Promise<Json>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (timeoutMs === 0) return;
        this.#calls.delete(id);
        reject(new Error(`${this.#options.label} did not answer ${method} in time.`));
      }, timeoutMs === 0 ? 2_147_000_000 : timeoutMs);
      timer.unref?.();
      this.#calls.set(id, { method, resolve, reject, timer });
      this.#write({ jsonrpc: "2.0", id, method, params });
    });
  }

  #onLine(line: string): void {
    let message: unknown;
    try { message = JSON.parse(line); } catch { return; }
    if (!isRecord(message)) return;
    const method = typeof message.method === "string" ? message.method : null;
    if (method === null && typeof message.id === "number") {
      const call = this.#calls.get(message.id);
      if (call === undefined) return;
      this.#calls.delete(message.id);
      clearTimeout(call.timer);
      if (isRecord(message.error)) {
        // An agent's own service error rides in `data`: Grok Build 1.0.89 (measured 2026-11-19) answers any of its
        // API's errors as -32603 "Internal error" with { message, http_status }, a stale sign-in included (401).
        const data = message.error.data;
        const reason = typeof data === "string" ? data : isRecord(data) && typeof data.message === "string" ? data.message : null;
        const httpStatus = isRecord(data) && typeof data.http_status === "number" ? data.http_status : null;
        // The tested dsh previews open sessions without a key. Only the prompt reports the missing
        // DeepSeek login. Never inspect .credentials.yaml or infer a login from a model list.
        const said = typeof message.error.message === "string" ? message.error.message : null;
        const missingDeepSeek = this.harness === "dsh" && call.method === "session/prompt" && message.error.code === -32603
          && (said?.startsWith('Internal error: turn failed: llm-deepseek: no API key for provider route "deepseek-official"')
            || said === "Internal error: turn failed: DeepSeek Messages request failed (401)");
        // ACP v1 reserves -32000 for authentication. Advertising methods alone is normal even when signed in.
        // Gemini CLI before ACP v1's code (0.29.3, measured 2026-11-19) answers a signed-out session start
        // with code 401 ("Interactive consent could not be obtained"); only there does 401 mean signed out.
        // A 401 from the agent's own service means its sign-in is no longer good, on any call.
        if (missingDeepSeek || message.error.code === -32000 || (message.error.code === 401 && SESSION_START_METHODS.has(call.method)) || httpStatus === 401) {
          call.reject(new OutsideAuthRequired(this.harness === "dsh" ? DSH_SIGN_IN : this.#options.timeline ? "Not signed in"
            : `${this.#options.label} needs its own sign-in first. Open it in its own screen, sign in there, then come back.`));
          return;
        }
        if (this.harness === "dsh") {
          // dsh forwards upstream error messages verbatim. Keep provider text out of logs and saved turns.
          const failure = call.method === "session/prompt" ? "DeepSeek Harness could not finish this request."
            : call.method === "session/set_config_option" ? "DeepSeek Harness could not change this setting."
            : "DeepSeek Harness could not open this chat.";
          call.reject(new Error(failure));
          return;
        }
        // The agent's own reason replaces a bare "Internal error"; any other message keeps it beside.
        const generic = said === null || /^internal error\.?$/i.test(said.trim());
        call.reject(new Error(generic && reason !== null ? reason
          : `${said ?? "The agent refused the request."}${reason !== null ? ` (${reason})` : ""}`));
      } else call.resolve(isRecord(message.result) ? message.result : {});
      return;
    }
    if (method === null) return;
    const params = isRecord(message.params) ? message.params : {};
    if (typeof message.id === "number" || typeof message.id === "string") {
      this.#onAgentRequest(message.id, method, params);
      return;
    }
    if (method === "session/update") this.#onUpdate(params);
    // Anything else (an agent's own `_` extensions, newer notices) is not for Desktop.
  }

  #onAgentRequest(rpcId: number | string, method: string, params: Json): void {
    if (method !== "session/request_permission" || this.#turnId === null ||
      (params.sessionId !== undefined && params.sessionId !== this.#sessionId)) {
      // Desktop offers no file system, no terminal, and answers nothing else: a no, never a yes.
      if (method === "session/request_permission") this.#respond(rpcId, { outcome: { outcome: "cancelled" } });
      else this.#write({ jsonrpc: "2.0", id: rpcId, error: { code: -32601, message: "AgenC Desktop does not offer this." } });
      return;
    }
    const tool = isRecord(params.toolCall) ? params.toolCall : {};
    const options = Array.isArray(params.options) ? params.options.filter(isRecord) : [];
    const pick = (kind: string) => {
      const option = options.find(entry => entry.kind === kind && typeof entry.optionId === "string");
      return option === undefined ? null : String(option.optionId);
    };
    this.#askSeq += 1;
    const askId = `acp-ask-${this.#askSeq}`;
    const once = pick("allow_once");
    this.#asks.set(askId, { rpcId, allow: once, reject: pick("reject_once") });
    const callId = typeof tool.toolCallId === "string" ? tool.toolCallId : undefined;
    // dsh-acp sends just toolCallId. The preceding tool_call carries its title and input.
    const pending = this.harness === "dsh" ? callId : undefined;
    const said = text(tool.title, 200) ?? (pending ? this.#tools.get(pending)?.name : undefined);
    // OpenCode 2.3 titles a file ask with the file's full path. A path is not
    // a tool name (the card spelled it out, lowercased, as words): the card is
    // named by the step's kind, and the path is what it acts on.
    const pathTitle = said !== undefined && acpTitleIsPath(said);
    // OpenCode titles a command ask with the command itself ("date"): the card is named "Run a command", as Pi's and
    // Claude Code's are, and the command is what it runs.
    const commandAsk = tool.kind === "execute";
    // The person says yes to all of it: whole, however long, and also where the agent's own input names no command.
    const whole = typeof tool.title === "string" && said !== undefined ? tool.title.trim() : said;
    const raw = tool.rawInput;
    const unnamed = commandAsk && whole !== undefined && (raw === undefined || isRecord(raw) && raw.command === undefined && raw.cmd === undefined);
    const title = pathTitle || commandAsk ? acpPermissionToolForKind(tool.kind) : said ?? text(tool.kind, 40) ?? "a step";
    const input = unnamed ? { ...(isRecord(raw) ? raw : {}), command: whole } : raw !== undefined ? raw : pathTitle ? { path: whole }
      : pending ? this.#inputs.get(pending) : undefined;
    const market = acpMarketAsk(title, input);
    if (market === "run" || (market && this.#permission === "bypassPermissions" && !this.planning)) {
      this.answer(askId, "allow");
      return;
    }
    this.#events.emit({ type: "permission", askId, toolName: title,
      ...(input !== undefined ? { input } : {}),
      ...(callId !== undefined ? { callId } : {}),
      // The agent's words to other people stand on the card (marketToolAsk.ts).
      ...market,
      // A yes the agent would never get is not offered, or the chat would keep it as given.
      ...(once === null ? { cannotAllow: true, reason: `${this.#options.label} offers no way to allow this only once, so it cannot be allowed here.` } : {}) });
  }

  #closeSegment(): void {
    const segment = this.#segment;
    this.#segment = null;
    if (segment === null || segment.text.length === 0) return;
    if (segment.kind === "message") this.#events.emit({ type: "message", messageId: segment.id, text: segment.text });
    else this.#events.emit({ type: "reasoning", id: segment.id, text: segment.text });
  }

  #chunk(kind: "message" | "thought", content: unknown, messageId: unknown): void {
    if (kind === "message") emitPictures(content, "made", event => this.#events.emit(event));
    const value = isRecord(content) && content.type === "text" && typeof content.text === "string" ? content.text : null;
    if (value === null || value.length === 0) return;
    const named = typeof messageId === "string" && messageId.length > 0 ? `${kind}-${messageId}` : null;
    if (this.#segment === null || this.#segment.kind !== kind || (named !== null && this.#segment.id !== named)) {
      this.#closeSegment();
      this.#segmentSeq += 1;
      this.#segment = { kind, id: named ?? `${kind}-${this.#turnSeq}-${this.#segmentSeq}`, text: "" };
    }
    this.#segment.text += value;
    if (kind === "message") this.#events.emit({ type: "text_delta", messageId: this.#segment.id, delta: value });
    else this.#events.emit({ type: "reasoning_delta", id: this.#segment.id, delta: value });
  }

  #onUpdate(params: Json): void {
    const listed = isRecord(params.update) && params.update.sessionUpdate === "available_commands_update" ? params.update : null;
    // The agent's commands are its session's state, not history: kept while a saved session loads too.
    if (this.#options.timeline && listed !== null) { this.#onCommands(params.sessionId, listed.availableCommands); return; }
    const update = isRecord(params.update) ? params.update : null;
    // The agent's own title for the session, state like its commands: Grok Build 1.0.89 and Hermes Agent 0.23.2 send
    // one in the first turn (measured 2026-11-19). An update with no title (OpenCode's retry notes) says nothing of it.
    if (update?.sessionUpdate === "session_info_update" && typeof update.title === "string"
      && (typeof params.sessionId !== "string" || this.#sessionId === null || params.sessionId === this.#sessionId)) {
      if (this.#sessionId !== null) this.#titled.add(this.#sessionId);
      this.#events.emit({ type: "title", title: update.title });
      return;
    }
    if (this.#loading || (typeof params.sessionId === "string" && params.sessionId !== this.#sessionId)) return;
    if (update === null) return;
    const kind = update.sessionUpdate;
    if (kind === "config_option_update" || kind === "current_mode_update") {
      this.#options2 = acpSessionOptions(update, this.#options2, this.harness);
      return;
    }
    // The session's cost so far (ACP's usage_update carries it whole), in or between turns.
    const cost = this.#options.timeline && kind === "usage_update" && isRecord(update.cost) && update.cost.currency === "USD"
      ? finiteCount(update.cost.amount) : undefined;
    if (cost !== undefined) {
      this.#sessionCost = cost;
      if (this.#turnId !== null) this.#turnCost.seen = true;
    }
    if (this.#turnId === null) return;
    switch (kind) {
      case "agent_message_chunk": this.#chunk("message", update.content, update.messageId); return;
      case "agent_thought_chunk": this.#chunk("thought", update.content, update.messageId); return;
      case "tool_call": this.#closeSegment(); this.#toolCall(update, true); return;
      case "tool_call_update": this.#closeSegment(); this.#toolCall(update, false); return;
      case "plan": {
        const entries = Array.isArray(update.entries) ? update.entries.filter(isRecord) : [];
        const steps = entries.flatMap(entry => {
          const content = text(entry.content);
          if (content === undefined) return [];
          const state = entry.status === "completed" ? "done" as const : entry.status === "in_progress" ? "running" as const : "pending" as const;
          return [{ text: content, state }];
        });
        if (steps.length > 0) this.#events.emit({ type: "plan", id: "plan", origin: "todo", steps });
        return;
      }
      case "usage_update": {
        const used = finiteCount(update.used);
        const size = finiteCount(update.size);
        if (used !== undefined) {
          this.#events.emit({ type: "usage", usage: { contextTokens: used, ...(size !== undefined ? { contextWindow: size } : {}) } });
        }
        return;
      }
      default:
        // user_message_chunk (history), available_commands_update with the switch off, a session_info_update with no title
        // and kinds added later.
        return;
    }
  }

  /** The agent's whole list of commands for a session. One for a session still opening waits for its answer. */
  #onCommands(sessionId: unknown, value: unknown): void {
    const commands = acpCommands(value);
    if (commands === null) return;
    if (typeof sessionId === "string" && sessionId !== this.#sessionId) { this.#pendingCommands = { sessionId, commands }; return; }
    this.#pendingCommands = null;
    this.#events.emit({ type: "commands", commands });
  }

  #toolCall(update: Json, created: boolean): void {
    const callId = typeof update.toolCallId === "string" ? update.toolCallId : null;
    if (callId === null) return;
    const status = update.status;
    const final = status === "completed" || status === "failed";
    const locations = Array.isArray(update.locations) ? update.locations.filter(isRecord) : [];
    const location = locations.find(location => typeof location.path === "string")?.path as string | undefined;
    const title = text(update.title, 200);
    // dsh-acp/src/updates.ts labels every step "other". Let the timeline infer the kind from the tool name.
    const kind = this.harness === "dsh" && update.kind === "other" ? undefined : acpStepKind(update.kind);
    const rawInput = isRecord(update.rawInput) && Object.keys(update.rawInput).length > 0 ? update.rawInput : undefined;
    const inputPath = rawInput?.path ?? rawInput?.filePath ?? rawInput?.file_path;
    const path = location ?? (typeof inputPath === "string" ? inputPath : undefined);
    const input = rawInput ?? (path !== undefined ? { path } : undefined);
    const known = this.#tools.get(callId);
    // The first title names the tool ("bash", "edit"); later ones describe the step ("cat notes.txt").
    const tool = known ?? { name: title ?? (typeof update.kind === "string" ? update.kind : "tool"), titled: false };
    if (known === undefined) this.#tools.set(callId, tool);
    if (!final && (created || known === undefined || title !== undefined || input !== undefined || kind !== undefined)) {
      const describe = title !== undefined && (title !== tool.name || tool.titled);
      if (describe) tool.titled = true;
      this.#events.emit({ type: "tool_started", callId, toolName: tool.name,
        ...(kind !== undefined ? { kind } : {}), ...(describe ? { title } : {}), ...(input !== undefined ? { input } : {}) });
    }
    if (rawInput !== undefined && Array.isArray(rawInput.todos)) {
      // A to-do tool (OpenCode's todowrite and the like): its list is the turn's plan.
      const steps = rawInput.todos.flatMap(entry => {
        const content = isRecord(entry) ? text(entry.content) : undefined;
        if (content === undefined || !isRecord(entry)) return [];
        const state = entry.status === "completed" ? "done" as const : entry.status === "in_progress" ? "running" as const : "pending" as const;
        return [{ text: content, state }];
      });
      if (steps.length > 0) this.#events.emit({ type: "plan", id: "plan", origin: "todo", steps });
    }
    const rawOutput = isRecord(update.rawOutput) ? update.rawOutput : null;
    const output = contentText(update.content) ?? (typeof update.rawOutput === "string" ? toolOutputText(update.rawOutput, 64_000)
      : rawOutput !== null && typeof rawOutput.output === "string" ? toolOutputText(rawOutput.output, 64_000) : undefined);
    const read = kind === "read" || this.#kinds.get(callId) === "read";
    const openedPath = path ?? this.#paths.get(callId);
    if (status !== "failed" && !(read && openedPath && /\.(png|jpe?g|gif|webp)$/i.test(openedPath))) {
      emitPictures(update.content, read || /screenshot/i.test(tool.name) ? "opened" : "made", event => this.#events.emit(event));
    }
    if (final) {
      this.#toolText.delete(callId);
      this.#tools.delete(callId);
      const metadata = rawOutput !== null && isRecord(rawOutput.metadata) ? rawOutput.metadata : null;
      const exitCode = typeof metadata?.exit === "number" && Number.isInteger(metadata.exit) ? metadata.exit
        : typeof rawOutput?.exitCode === "number" && Number.isInteger(rawOutput.exitCode) ? rawOutput.exitCode : undefined;
      this.#events.emit({ type: "tool_finished", callId, ...(output !== undefined ? { output } : {}),
        isError: status === "failed" || (exitCode !== undefined && exitCode !== 0),
        ...(exitCode !== undefined ? { exitCode } : {}),
        ...(!tool.titled && title !== undefined && title !== tool.name ? { title } : {}) });
      if (status === "completed") {
        const diffs = acpDiffs(update.content);
        const existed = typeof metadata?.exists === "boolean" ? metadata.exists : undefined;
        const changes = diffs.length > 0 ? diffs : this.#inputs.get(callId) !== undefined ? acpInputChanges(this.#inputs.get(callId)!, existed) : [];
        if (changes.length > 0) this.#events.emit({ type: "file_changes", callId, files: changes });
        const opened = path ?? this.#paths.get(callId);
        if (kind === "read" || this.#kinds.get(callId) === "read") {
          if (opened !== undefined && /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(opened)) {
            this.#events.emit({ type: "media", id: `opened-${callId}`, paths: [opened], origin: "opened" });
          }
        }
      }
      this.#inputs.delete(callId);
      this.#paths.delete(callId);
      this.#kinds.delete(callId);
      return;
    }
    if (rawInput !== undefined) this.#inputs.set(callId, rawInput);
    if (path !== undefined) this.#paths.set(callId, path);
    if (kind !== undefined) this.#kinds.set(callId, kind);
    if (output !== undefined) {
      // Content is replaced whole on each update: send only what is new.
      const before = this.#toolText.get(callId) ?? "";
      this.#toolText.set(callId, output);
      if (output.startsWith(before) && output.length > before.length) this.#events.emit({ type: "tool_output", callId, delta: output.slice(before.length) });
    }
  }
}
