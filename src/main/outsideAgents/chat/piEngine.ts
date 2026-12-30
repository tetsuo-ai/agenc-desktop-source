/**
 * Pi (`@earendil-works/pi-coding-agent`) as a chat's agent, through its RPC
 * mode: `pi --mode rpc`, JSON records one per line each way. Written from
 * Pi's own docs (docs/rpc.md, rpc-commands.md, json.md in the installed
 * package, 1.5.2) and checked against what Pi said on this PC.
 *
 *   prompt per message; abort to stop
 *   get_state for the session id and model; get_available_models and
 *   get_available_thinking_levels for the picker; set_model and
 *   set_thinking_level for a pick, before the next prompt only;
 *   get_commands (timeline switch on) for the composer's list, as the
 *   process starts and after each turn: extension commands, prompt
 *   templates and skills, each run as `/name` through `prompt`
 *   events: message_update (text and thinking deltas, with their final
 *   blocks), message_end (usage), tool_execution_start/update/end,
 *   auto_retry_start, agent_settled (the end of the person's turn)
 *
 * Pi asks no one before a tool call (docs/security.md). Desktop's wall around
 * the process is the boundary, and on every choice but Full access Desktop's
 * own extension asks before a step (agentPermissions.ts): its question comes
 * as an `extension_ui_request` (confirm, Desktop's title), shown on the card
 * and answered with an `extension_ui_response`. A new choice ends the process
 * before the next message and starts it again in the same session.
 * `--no-approve` keeps a project's own Pi resources unloaded for the run;
 * nothing is written to Pi's settings.
 */

import { emitPictures } from "../../chatPictures.js";
import { fileTextBlocks, type PromptFiles } from "./attachments.js";
import {
  Emitter, finiteCount, isRecord, safeCliName, stopReason, toolOutputText,
  type AgentProcess, type OutsideAgentEngine, type OutsideAgentEvent, type OutsideModelCatalog, type OutsideModelChoice,
  type OutsideModelTally, type PermissionAnswer,
} from "./engine.js";
import { acpInputChanges } from "./acpEngine.js";
import { outsideCommands, outsideModelLabel, type OutsideCommand, type OutsideModelOption } from "../../../shared/outsideAgents.js";
import type { PermissionMode } from "../../../shared/types.js";
import { marketWordsAsk } from "./marketToolAsk.js";
import { PI_PERMISSION_TITLE } from "../agentPermissions.js";
import { PI_NO_MARKET_NOTICE } from "./piMarket.js";

type Json = Record<string, unknown>;

export interface PiEngineOptions {
  readonly timeline?: boolean;
  /** Starts `pi --mode rpc` confined, continuing `session` when given, with the chat's permission choice when it has one. */
  readonly spawn: (options: { readonly session: string | null; readonly permissionMode?: PermissionMode }) => Promise<AgentProcess>;
  readonly sessionId?: string;
  readonly requestTimeoutMs?: number;
  /** Whether the person connected Pi in Market, so this chat has the Market tools. False: the chat says so once (piMarket.ts). */
  readonly marketConnected?: () => boolean;
}

const PICTURE = /\.(png|jpe?g|gif|webp|bmp|avif)$/i;
/** Pi's thinking levels (docs/rpc-commands.md), in order. */
export const PI_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** Whether an answer already tells the person Pi is not connected to Market here. */
function saysNotConnected(text: string): boolean {
  return /\bnot\s+connected\s+to\s+(?:agenc\s+)?market\b/iu.test(text.replace(/\s+/gu, " "));
}

/** Text of a Pi tool result (`{ content: [{ type: "text", text }] }`), bounded. */
export function piResultText(result: unknown, max = 64_000): string | undefined {
  if (!isRecord(result)) return typeof result === "string" ? toolOutputText(result, max) : undefined;
  return toolOutputText(result.content, max);
}

/** Pi's commands from a get_commands answer: name and description (an extension command may have none). Null without a list. */
export function piCommands(value: unknown): OutsideCommand[] | null {
  if (!Array.isArray(value)) return null;
  return outsideCommands(value.filter(isRecord).map(entry => ({ name: entry.name, description: entry.description })));
}

/** A model as the picker's id: `provider/id`, which set_model takes apart again. */
export function piModelId(model: unknown): string | null {
  if (!isRecord(model) || typeof model.id !== "string") return null;
  const id = typeof model.provider === "string" && model.provider.length > 0 ? `${model.provider}/${model.id}` : model.id;
  return safeCliName(id);
}

export class PiEngine implements OutsideAgentEngine {
  readonly harness = "pi" as const;
  readonly #events = new Emitter<OutsideAgentEvent>();
  readonly #options: PiEngineOptions;
  #process: AgentProcess | null = null;
  #starting: Promise<AgentProcess> | null = null;
  #sessionId: string | null;
  #nextId = 1;
  readonly #calls = new Map<string, { resolve: (value: Json) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  #busy = false;
  #turnId: string | null = null;
  #turnSeq = 0;
  #messageSeq = 0;
  #choice: OutsideModelChoice | null = null;
  #applied: OutsideModelChoice | null = null;
  #usage = emptyTurnUsage();
  #lastError: string | null = null;
  /** Each running tool's input and last partial output. */
  readonly #tools = new Map<string, { name: string; args: unknown; text: string }>();
  /** The chat's permission choice for the next message, and the one the running process was started with. */
  #permission: PermissionMode | null = null;
  #launchedPermission: PermissionMode | null = null;
  /** A process ending for a new choice: a model list or a check asked meanwhile waits for it, so two never overlap. */
  #retiring: Promise<void> | null = null;
  /**
   * Pi keeps a session on disk only once a turn ran in it (or it is one Desktop was given to continue). Before that,
   * `--session <id>` finds nothing ("No session found") and Pi stops, so a restart for a new choice starts a new one.
   */
  #sessionSaved: boolean;
  /** Desktop's questions waiting for the person: ask id to Pi's request id, and the step it is about. */
  readonly #asks = new Map<string, { uiId: string; callId?: string }>();
  #askSeq = 0;
  /** The chat said Pi is not connected to Market: once. */
  #marketNoted = false;
  /** Whether this turn should end with that line, unless Pi's own answer said it (rt14-b: the person reads it once). */
  #marketNoteDue = false;
  /** Pi's answer text in this turn, read only for that line. */
  #turnText = "";
  /** Steps the person said no to in this turn. */
  readonly #denied = new Set<string>();

  constructor(options: PiEngineOptions) {
    this.#options = options;
    this.#sessionId = options.sessionId ?? null;
    this.#sessionSaved = options.sessionId !== undefined;
  }

  get agentSessionId(): string | null { return this.#sessionId; }
  get busy(): boolean { return this.#busy; }
  onEvent(listener: (event: OutsideAgentEvent) => void): () => void { return this.#events.on(listener); }

  setChoice(choice: OutsideModelChoice | null): void {
    const model = safeCliName(choice?.model);
    const effort = safeCliName(choice?.effort);
    this.#choice = model === null && effort === null ? null : { model, effort };
  }

  /** The chat's permission choice, for the next message, never during a turn. */
  setPermissionMode(mode: PermissionMode): void {
    this.#permission = mode;
  }

  /**
   * The person's answer to Desktop's question: Allow lets this one step run, anything else blocks it. An ask that is
   * gone (answered, its turn over, Pi stopped) takes no answer.
   */
  answer(askId: string, answer: PermissionAnswer): boolean {
    const ask = this.#asks.get(askId);
    if (ask === undefined || this.#process === null) return false;
    this.#asks.delete(askId);
    const confirmed = answer === "allow";
    if (!confirmed && ask.callId !== undefined) this.#denied.add(ask.callId);
    this.#process.write(JSON.stringify({ type: "extension_ui_response", id: ask.uiId, confirmed }));
    // The answer is sent: the card closes now, not when the turn ends.
    this.#events.emit({ type: "permission_closed", askId });
    return true;
  }

  async acceptsImages(): Promise<boolean> {
    await this.#ensureProcess();
    const model = this.#choice?.model;
    if (model) {
      const available = await this.#request("get_available_models", {});
      const entry = Array.isArray(available.models) ? available.models.find(item => piModelId(item) === model) : null;
      return isRecord(entry) && Array.isArray(entry.input) && entry.input.includes("image");
    }
    const state = await this.#request("get_state", {});
    return isRecord(state.model) && Array.isArray(state.model.input) && state.model.input.includes("image");
  }

  async send(text: string, attachments?: PromptFiles): Promise<void> {
    const images = attachments?.images ?? [];
    if (this.#busy) throw new Error("Pi is still answering. Wait for it, or stop it first.");
    this.#busy = true;
    try {
      await this.#ensureProcess();
      if (this.#permission !== this.#launchedPermission) {
        // A choice the running process was not started with: start it again with it, in the same session once Pi
        // keeps one, else in a new one.
        await this.#retire();
        if (!this.#sessionSaved) this.#sessionId = null;
        await this.#ensureProcess();
      }
      await this.#applyChoice();
      if (attachments && !await this.acceptsImages()) throw new Error("This Pi model does not accept pictures.");
      this.#turnSeq += 1;
      const turnId = `pi-turn-${this.#turnSeq}`;
      this.#turnId = turnId;
      this.#usage = emptyTurnUsage();
      this.#lastError = null;
      this.#turnText = "";
      this.#events.emit({ type: "turn_started", turnId });
      if (!this.#marketNoted && this.#options.marketConnected !== undefined && !this.#options.marketConnected()) {
        this.#marketNoted = true;
        this.#marketNoteDue = true;
      }
      const result = await this.#request("prompt", { message: [text, ...fileTextBlocks(attachments?.files).map(block => block.text)].filter(Boolean).join("\n\n"), ...(images.length ? { images: images.map(image => ({ type: "image", ...image })) } : {}) }).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(/api key|log ?in|no model/i.test(message)
          ? "Pi has no model it can use yet. Open Pi in its own screen and sign in or add a key there (/login), then come back."
          : message);
      });
      if (isRecord(result) && result.disposition === "handled") this.#end("completed");
    } catch (error) {
      this.#busy = false;
      this.#turnId = null;
      throw error;
    }
  }

  /** Ends the running process quietly, between turns, so the next start takes the new permission choice. */
  async #retire(): Promise<void> {
    const process = this.#process;
    if (process === null) return;
    this.#process = null;
    this.#closeAsks();
    for (const [id, call] of this.#calls) {
      clearTimeout(call.timer);
      call.reject(new Error("Pi is starting again."));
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

  async interrupt(): Promise<void> {
    if (this.#process === null) return;
    await this.#request("abort", {});
  }

  async stop(): Promise<void> {
    const process = this.#process;
    if (process === null) return;
    process.closeInput();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => { process.kill("SIGTERM"); resolve(); }, 2000);
      process.onExit(() => { clearTimeout(timer); resolve(); });
    });
  }

  /** The models Pi is configured for, and the thinking levels of the one it runs now. */
  async models(): Promise<OutsideModelCatalog> {
    await this.#ensureProcess();
    const [available, levels, state] = await Promise.all([
      this.#request("get_available_models", {}),
      this.#request("get_available_thinking_levels", {}).catch(() => ({ levels: [] as unknown[] })),
      this.#request("get_state", {}).catch(() => ({} as Json)),
    ]);
    const efforts = Array.isArray(levels.levels)
      ? levels.levels.filter((level): level is string => typeof level === "string" && safeCliName(level) !== null) : [];
    const current = isRecord(state.model) && state.model.id === "unknown" ? null : piModelId(state.model);
    const models: OutsideModelOption[] = (Array.isArray(available.models) ? available.models : []).flatMap((model): OutsideModelOption[] => {
      const id = piModelId(model);
      if (id === null || !isRecord(model)) return [];
      return [{ id, label: outsideModelLabel(typeof model.name === "string" && model.name.length > 0 ? model.name : String(model.id)),
        efforts: model.reasoning === true ? [...efforts] : [], ...(id === current ? { isDefault: true } : {}),
        ...(typeof model.provider === "string" ? { note: model.provider } : {}) }];
    });
    return { harness: "pi", models, source: "cli", offersDefault: true,
      ...(current !== null ? { defaultModel: { resolvedModel: current, label: outsideModelLabel(isRecord(state.model) && typeof state.model.name === "string" ? state.model.name : current), efforts } } : {}) };
  }

  async #applyChoice(): Promise<void> {
    const choice = this.#choice;
    if (choice === null) return;
    if (choice.model !== null && choice.model !== this.#applied?.model) {
      const at = choice.model.indexOf("/");
      await this.#request("set_model", at > 0 ? { provider: choice.model.slice(0, at), modelId: choice.model.slice(at + 1) } : { modelId: choice.model });
    }
    if (choice.effort !== null && choice.effort !== this.#applied?.effort) {
      await this.#request("set_thinking_level", { level: choice.effort });
    }
    this.#applied = choice;
  }

  async #ensureProcess(): Promise<AgentProcess> {
    while (this.#retiring !== null) await this.#retiring;
    if (this.#starting !== null) return this.#starting;
    if (this.#process !== null) return this.#process;
    this.#starting = (async () => {
      const permission = this.#permission;
      const process = await this.#options.spawn({ session: this.#sessionId, ...(permission !== null ? { permissionMode: permission } : {}) });
      this.#launchedPermission = permission;
      this.#process = process;
      this.#applied = null;
      // A process ended for a new choice says nothing more to the chat.
      process.onLine(line => { if (this.#process === process) this.#onLine(line); });
      process.onExit(code => this.#onExit(process, code));
      await this.#reportState();
      if (this.#options.timeline && !this.#busy) void this.#reportContext(this.#turnSeq);
      if (this.#options.timeline) void this.#reportCommands();
      return process;
    })();
    try { return await this.#starting; } finally { this.#starting = null; }
  }

  async #reportState(): Promise<void> {
    try {
      const state = await this.#request("get_state", {});
      if (typeof state.sessionId === "string" && state.sessionId.length > 0) {
        this.#sessionId = state.sessionId;
        // Pi says "unknown" when no model is set up: that is not a model to show.
        const model = isRecord(state.model) && typeof state.model.id === "string" && state.model.id !== "unknown" ? state.model.id : undefined;
        const effort = typeof state.thinkingLevel === "string" ? state.thinkingLevel : undefined;
        this.#events.emit({ type: "session", agentSessionId: state.sessionId, ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}) });
      }
      // Pi names a session only when told to (its /name, set_session_name, an extension): that name is the chat's.
      if (typeof state.sessionName === "string" && state.sessionName.trim().length > 0) this.#events.emit({ type: "title", title: state.sessionName });
    } catch { /* an older Pi: the session id is learnt later or not at all */ }
  }

  #onExit(process: AgentProcess, code: number | null): void {
    // A process ended on purpose for a new choice (#retire) is no longer the chat's: its end says nothing.
    if (this.#process !== process) return;
    this.#process = null;
    this.#closeAsks();
    const reason = stopReason(process.stderrTail());
    for (const [id, call] of this.#calls) {
      clearTimeout(call.timer);
      call.reject(new Error(reason !== undefined ? `Pi stopped: ${reason}` : "Pi stopped."));
      this.#calls.delete(id);
    }
    if (this.#busy && this.#turnId === null) this.#busy = false;
    this.#events.emit({ type: "exited", code });
  }

  #request(type: string, fields: Json): Promise<Json> {
    const id = `agenc-${this.#nextId++}`;
    return new Promise<Json>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#calls.delete(id);
        reject(new Error(`Pi did not answer ${type} in time.`));
      }, this.#options.requestTimeoutMs ?? 120_000);
      timer.unref?.();
      this.#calls.set(id, { resolve, reject, timer });
      this.#process?.write(JSON.stringify({ id, type, ...fields }));
    });
  }

  #end(status: "completed" | "interrupted" | "failed", error?: string): void {
    const turnId = this.#turnId;
    if (turnId === null) return;
    if (this.#marketNoteDue) {
      // Said at the end of the first turn, and only when Pi's answer did not say it already.
      this.#marketNoteDue = false;
      if (!saysNotConnected(this.#turnText)) this.#events.emit({ type: "notice", text: PI_NO_MARKET_NOTICE });
    }
    this.#turnText = "";
    const usage = this.#usage;
    if (usage.seen) {
      this.#events.emit({ type: "usage", usage: { turnId, inputTokens: usage.input + usage.cacheRead + usage.cacheWrite, outputTokens: usage.output,
        ...(usage.cacheSeen ? { cachedInputTokens: usage.cacheRead } : {}),
        ...(usage.costSeen ? { costUsd: usage.cost, costSource: "Pi's own estimate" } : {}),
        ...(usage.models.size > 0 ? { models: [...usage.models.values()] } : {}) } });
    }
    this.#closeAsks();
    this.#denied.clear();
    this.#sessionSaved = true;
    this.#turnId = null;
    this.#busy = false;
    this.#tools.clear();
    this.#events.emit({ type: "turn_completed", turnId, status, ...(error !== undefined ? { error } : {}) });
    void this.#reportState();
    if (this.#options.timeline) { void this.#reportContext(this.#turnSeq); void this.#reportCommands(); }
  }

  /** Pi's own commands as it lists them now (a turn may have added a prompt template or a skill). */
  async #reportCommands(): Promise<void> {
    try {
      const listed = await this.#request("get_commands", {});
      const commands = piCommands(listed.commands);
      if (commands !== null) this.#events.emit({ type: "commands", commands });
    } catch { /* A Pi without get_commands lists none. */ }
  }

  async #reportContext(sequence: number): Promise<void> {
    try {
      const stats = await this.#request("get_session_stats", {});
      if (this.#busy || sequence !== this.#turnSeq) return;
      const usage = isRecord(stats.contextUsage) ? stats.contextUsage : null;
      const tokens = finiteCount(usage?.tokens);
      const window = finiteCount(usage?.contextWindow);
      this.#events.emit({ type: "context", usage: tokens === undefined ? null
        : { tokens, mark: "estimated", ...(window ? { window } : {}) } });
    } catch { /* Older Pi versions may omit session statistics. */ }
  }

  #onLine(line: string): void {
    let record: unknown;
    try { record = JSON.parse(line); } catch { return; }
    if (!isRecord(record)) return;
    if (record.type === "response") {
      const id = typeof record.id === "string" ? record.id : null;
      const call = id === null ? undefined : this.#calls.get(id);
      if (call === undefined || id === null) return;
      this.#calls.delete(id);
      clearTimeout(call.timer);
      if (record.success === true) call.resolve(isRecord(record.data) ? record.data : {});
      else call.reject(new Error(typeof record.error === "string" ? record.error.slice(0, 600) : "Pi refused the request."));
      return;
    }
    // A name set while the session runs, in a turn or between turns (Pi 1.5.2, measured 2026-11-19). A cleared name
    // (none given) leaves the chat's title as it is.
    if (record.type === "extension_ui_request") { this.#onUiRequest(record); return; }
    if (record.type === "session_info_changed") {
      if (typeof record.name === "string") this.#events.emit({ type: "title", title: record.name });
      return;
    }
    if (this.#turnId === null) return;
    switch (record.type) {
      case "message_start":
        if (isRecord(record.message) && record.message.role === "assistant") this.#messageSeq += 1;
        return;
      case "message_update": this.#onMessageUpdate(record); return;
      case "message_end": this.#onMessageEnd(record); return;
      case "tool_execution_start": {
        const callId = typeof record.toolCallId === "string" ? record.toolCallId : null;
        const name = typeof record.toolName === "string" ? record.toolName : "tool";
        if (callId === null) return;
        this.#tools.set(callId, { name, args: record.args, text: "" });
        this.#events.emit({ type: "tool_started", callId, toolName: name, ...(record.args !== undefined ? { input: record.args } : {}) });
        return;
      }
      case "tool_execution_update": {
        const callId = typeof record.toolCallId === "string" ? record.toolCallId : null;
        const tool = callId === null ? undefined : this.#tools.get(callId);
        const text = piResultText(record.partialResult);
        if (callId === null || tool === undefined || text === undefined) return;
        // A partial result may replace or extend the last one: only growth streams.
        if (text.startsWith(tool.text) && text.length > tool.text.length) this.#events.emit({ type: "tool_output", callId, delta: text.slice(tool.text.length) });
        tool.text = text;
        return;
      }
      case "tool_execution_end": {
        const callId = typeof record.toolCallId === "string" ? record.toolCallId : null;
        if (callId === null) return;
        const tool = this.#tools.get(callId);
        this.#tools.delete(callId);
        const output = piResultText(record.result);
        const failed = record.isError === true;
        const durationMs = finiteCount(record.durationMs);
        this.#events.emit({ type: "tool_finished", callId, toolName: typeof record.toolName === "string" ? record.toolName : tool?.name ?? "tool",
          ...(output !== undefined ? { output } : {}), isError: failed, ...(durationMs !== undefined ? { durationMs } : {}),
          ...(failed && this.#denied.has(callId) ? { denied: true } : {}) });
        if (failed) return;
        if (!tool || !isRecord(tool.args)) {
          if (isRecord(record.result)) emitPictures(record.result.content, "made", event => this.#events.emit(event));
          return;
        }
        if (/edit|write/i.test(tool.name)) {
          const changes = acpInputChanges(tool.args);
          if (changes.length > 0) this.#events.emit({ type: "file_changes", callId, files: changes });
        }
        const path = [tool.args.path, tool.args.file_path, tool.args.filePath].find((value): value is string => typeof value === "string");
        if (/read/i.test(tool.name) && path !== undefined && PICTURE.test(path)) {
          this.#events.emit({ type: "media", id: `opened-${callId}`, paths: [path], origin: "opened" });
        } else if (isRecord(record.result)) emitPictures(record.result.content, /screenshot|read/i.test(tool.name) ? "opened" : "made", event => this.#events.emit(event));
        return;
      }
      case "auto_retry_start":
        this.#events.emit({ type: "notice", text: `Pi is retrying${typeof record.errorMessage === "string" ? `: ${record.errorMessage.slice(0, 200)}` : "."}` });
        return;
      case "agent_settled":
        if (record.aborted === true) this.#end("interrupted");
        else if (this.#lastError !== null) this.#end("failed", this.#lastError);
        else this.#end("completed");
        return;
      default:
        // Queue, compaction, extension and later kinds: not part of the chat.
        return;
    }
  }

  /**
   * Desktop's own question from its extension (a confirm with Desktop's title), as a card. Outside a turn it is a no.
   * Every other extension question is left to Pi, as before.
   */
  #onUiRequest(record: Json): void {
    if (record.method !== "confirm" || record.title !== PI_PERMISSION_TITLE || typeof record.id !== "string") return;
    let about: Json = {};
    try {
      const parsed: unknown = JSON.parse(typeof record.message === "string" ? record.message : "");
      if (isRecord(parsed)) about = parsed;
    } catch { /* An unreadable question still asks, about "a step". */ }
    if (this.#turnId === null) {
      this.#process?.write(JSON.stringify({ type: "extension_ui_response", id: record.id, confirmed: false }));
      return;
    }
    const toolName = typeof about.tool === "string" && about.tool.length > 0 ? about.tool.slice(0, 120) : "a step";
    const callId = typeof about.callId === "string" && about.callId.length > 0 ? about.callId : undefined;
    this.#askSeq += 1;
    const askId = `pi-ask-${this.#askSeq}`;
    this.#asks.set(askId, { uiId: record.id, ...(callId !== undefined ? { callId } : {}) });
    const words = toolName.startsWith("mcp__agenc_market__") ? marketWordsAsk(toolName, about.input) : null;
    this.#events.emit({ type: "permission", askId, toolName, ...words, ...(about.input !== undefined ? { input: about.input } : {}),
      ...(callId !== undefined ? { callId } : {}) });
  }

  /** Withdraws every open question: the turn ended or Pi stopped, and Pi reads an unanswered one as no. */
  #closeAsks(): void {
    for (const askId of [...this.#asks.keys()]) {
      this.#asks.delete(askId);
      this.#events.emit({ type: "permission_closed", askId });
    }
  }

  #onMessageUpdate(record: Json): void {
    const event = isRecord(record.assistantMessageEvent) ? record.assistantMessageEvent : null;
    if (event === null) return;
    const index = typeof event.contentIndex === "number" ? event.contentIndex : 0;
    const key = `pi-${this.#turnSeq}-${this.#messageSeq}#${index}`;
    switch (event.type) {
      case "text_delta":
        if (typeof event.delta === "string" && event.delta.length > 0) {
          if (this.#marketNoteDue) this.#turnText += event.delta;
          this.#events.emit({ type: "text_delta", messageId: key, delta: event.delta });
        }
        return;
      case "text_end":
        if (typeof event.content === "string" && this.#marketNoteDue) this.#turnText += `\n${event.content}`;
        if (typeof event.content === "string") this.#events.emit({ type: "message", messageId: key, text: event.content });
        return;
      case "thinking_delta":
        if (typeof event.delta === "string" && event.delta.length > 0) this.#events.emit({ type: "reasoning_delta", id: key, delta: event.delta });
        return;
      case "thinking_end":
        if (typeof event.content === "string" && event.content.trim().length > 0) this.#events.emit({ type: "reasoning", id: key, text: event.content });
        return;
      default:
        return;
    }
  }

  #onMessageEnd(record: Json): void {
    const message = isRecord(record.message) ? record.message : null;
    if (message === null || message.role !== "assistant") return;
    emitPictures(message.content, "made", event => this.#events.emit(event));
    const usage = isRecord(message.usage) ? message.usage : null;
    if (usage !== null) {
      const input = finiteCount(usage.input);
      const output = finiteCount(usage.output);
      if (input !== undefined || output !== undefined) {
        const cacheRead = finiteCount(usage.cacheRead);
        const cacheWrite = finiteCount(usage.cacheWrite) ?? 0;
        const cost = isRecord(usage.cost) ? finiteCount(usage.cost.total) : undefined;
        this.#usage.seen = true;
        this.#usage.input += input ?? 0;
        this.#usage.output += output ?? 0;
        this.#usage.cacheRead += cacheRead ?? 0;
        if (cacheRead !== undefined) this.#usage.cacheSeen = true;
        this.#usage.cacheWrite += cacheWrite;
        if (cost !== undefined) { this.#usage.cost += cost; this.#usage.costSeen = true; }
        // Each assistant message names the model that wrote it: Pi's own split of the turn.
        if (typeof message.model === "string" && message.model.length > 0) {
          this.#usage.models.set(message.model, addPiTally(this.#usage.models.get(message.model), {
            model: message.model,
            ...(input !== undefined ? { inputTokens: input + (cacheRead ?? 0) + cacheWrite } : {}),
            ...(output !== undefined ? { outputTokens: output } : {}),
            ...(cacheRead !== undefined ? { cachedInputTokens: cacheRead } : {}),
            ...(cost !== undefined ? { costUsd: cost } : {}),
          }));
        }
      }
    }
    if (message.stopReason === "error" || message.stopReason === "aborted") {
      const text = typeof message.errorMessage === "string" ? message.errorMessage.slice(0, 600) : null;
      if (message.stopReason === "error") this.#lastError = text ?? "Pi could not finish.";
    }
  }
}

function emptyTurnUsage() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheSeen: false, cost: 0, costSeen: false, seen: false,
    models: new Map<string, OutsideModelTally>() };
}

/** One model's messages of a turn, summed. A field stays absent until a message reported it. */
function addPiTally(previous: OutsideModelTally | undefined, next: OutsideModelTally): OutsideModelTally {
  if (previous === undefined) return next;
  const add = (a?: number, b?: number) => a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);
  const sum = { inputTokens: add(previous.inputTokens, next.inputTokens), outputTokens: add(previous.outputTokens, next.outputTokens),
    cachedInputTokens: add(previous.cachedInputTokens, next.cachedInputTokens), costUsd: add(previous.costUsd, next.costUsd) };
  return { model: next.model, ...Object.fromEntries(Object.entries(sum).filter(([, value]) => value !== undefined)) };
}
