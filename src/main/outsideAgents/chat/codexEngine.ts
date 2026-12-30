/**
 * Codex as a chat's agent, through `codex app-server` (JSON-RPC over stdio,
 * one JSON message per line). Written from the app-server docs and the schema
 * the installed CLI generates (`codex app-server generate-ts`, codex-cli
 * 0.162.1), and checked against recorded runs.
 *
 *   initialize, then initialized
 *   thread/start (or thread/resume with the saved thread id)
 *   turn/start per message; turn/interrupt to stop
 *   notifications: turn/started, turn/completed, item/started,
 *     item/completed, item/agentMessage/delta, thread/tokenUsage/updated, error
 *   requests from Codex: item/commandExecution/requestApproval,
 *     item/fileChange/requestApproval, mcpServer/elicitation/request,
 *     item/permissions/requestApproval, item/tool/requestUserInput, and the
 *     older execCommandApproval and applyPatchApproval
 *
 * Timeline chats set Codex permissions for each turn. "Allow once" answers one request.
 * With the timeline switch on, Codex's own questions (`item/tool/requestUserInput`,
 * which its plan mode uses) go to the question card; off, they are declined as before.
 *
 * Model and effort: `model/list` gives the models and their efforts; a pick
 * goes in the `model` and `effort` fields of the next `turn/start` (Codex
 * applies them to that turn and the ones after). The model shown is the one
 * Codex reports: `thread/start` and `thread/resume` answers,
 * `thread/settings/updated` and `model/rerouted`.
 *
 * Speed: a model's `serviceTiers` in `model/list` are the speeds it takes
 * (codex-cli 0.167.1: "priority", named Fast, on every model; "ultrafast" on
 * some). A pick goes in `serviceTier` on the next `turn/start`, "default" for
 * standard speed (the schema's word, and what Codex reports for a thread
 * started without a tier). Codex reports the thread's tier in the same
 * answers and notice as its model.
 *
 * Usage limit resets: `account/rateLimits/read` counts the resets the account
 * can use now (`rateLimitResetCredits.availableCount`), and
 * `account/rateLimitResetCredit/consume` uses one.
 *
 * History: `thread/turns/list` (or `thread/read` with its turns) gives the
 * conversation back, so a chat can catch up with turns made in Codex's own
 * screen.
 *
 * Modes (timeline switch on): Codex's collaboration presets, as
 * `collaborationMode/list` names them (codex-cli 0.167.1: "Plan" and
 * "Default"). The app server offers them only to a client that opts into its
 * experimental API at `initialize`, so with the switch on Desktop does. A
 * picked preset rides on each `turn/start` as `collaborationMode`, with the
 * turn's model and effort and Codex's own instructions for that mode.
 *
 * Commands (timeline switch on): the app server has no list of Codex's TUI
 * commands and lists no custom prompts, so the chat offers the two its TUI
 * runs through an app-server method (the schema codex-cli 0.169.0
 * generates): `/compact` as `thread/compact/start`, and `/review` as
 * `review/start` on the uncommitted changes, or with instructions after it on
 * those (its custom target, as `codex review <instructions>` takes them).
 * Their words are the TUI's own (0.169.0). Each runs as a turn of Codex's
 * own: a compaction's only item is `contextCompaction`, shown in the TUI's
 * words; a review's findings come as its final message, from a turn inside
 * the one `review/start` answers with (its `rootTurnId`), which is the one an
 * interrupt must name while the outer one is the one that completes
 * (measured on 0.169.0).
 */

import { commandLine } from "../../../shared/exactText.js";
import type { PermissionMode } from "../../../shared/types.js";
import { emitPictures, generatedPicture } from "../../chatPictures.js";
import { fileTextBlocks, type PromptFiles } from "./attachments.js";
import { codexMarketAsk } from "./marketToolAsk.js";
import {
  Emitter, OutsideAuthRequired, finiteCount, isRecord, toolOutputText,
  safeCliName,
  type AgentProcess, type OutsideAgentEngine, type OutsideAgentEvent, type OutsideHistoryTurn, type PermissionAnswer,
  type OutsideModelCatalog, type OutsideModelChoice, type OutsideFileChange,
} from "./engine.js";
import { NO_OUTSIDE_MODES, outsideModeLabel, outsideModelLabel, type OutsideChatModes, type OutsideCommand, type OutsideLimitResetOutcome, type OutsideModelOption, type OutsideSpeedOption } from "../../../shared/outsideAgents.js";
import { markdownSteps, planStepState } from "../../../shared/chatTurn.js";
import { codexAccountWindows, codexResetCredits, codexWindows } from "./planLimits.js";
import { randomUUID } from "node:crypto";
import type { PlanWindow } from "../../../shared/chatUsage.js";
export { markdownSteps };

export interface CodexEngineOptions {
  /** Starts `codex <options> app-server` confined, with the bridge attached. */
  readonly spawn: () => Promise<AgentProcess>;
  readonly cwd: string;
  /** A thread to resume (from an earlier run of this chat). */
  readonly threadId?: string;
  /** Rollback: open a fork of `threadId` through this turn (`thread/fork` with `lastTurnId`) instead of resuming it. */
  readonly forkThroughTurn?: string;
  /**
   * Desktop's wall is around Codex, whose own sandbox cannot start inside it,
   * so its commands run with `danger-full-access` (see harnesses.ts).
   */
  readonly externallySandboxed: boolean;
  /** The no-window ChatGPT route must never spend a stored API key or silently use a different provider. */
  readonly requireChatGPT?: boolean;
  readonly clientVersion: string;
  readonly requestTimeoutMs?: number;
  readonly timeline?: boolean;
}

type Json = Record<string, unknown>;

/** The app-server's CodexErrorInfo union carries the transport's HTTP status. */
function codexAuthRequired(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const info = error.codexErrorInfo;
  if (info === "unauthorized") return true;
  if (!isRecord(info)) return false;
  return [info.httpConnectionFailed, info.responseStreamConnectionFailed, info.responseStreamDisconnected,
    info.responseTooManyFailedAttempts].some(detail => isRecord(detail) && detail.httpStatusCode === 401);
}

interface PendingAsk { readonly rpcId: number | string; readonly method: string; readonly params: Json; readonly allowsChatScope: boolean }

const CLIENT_NAME = "agenc_desktop";
/** How long the picker waits for Codex's effective settings (`config/read`). */
const CONFIG_READ_MS = 5_000;

/** Codex's own way of working when no preset is picked (its `ModeKind` "default"). */
const CODEX_USUAL_MODE = "default";

/** One collaboration preset, as `collaborationMode/list` gives it. */
export interface CodexPreset {
  readonly name: string;
  readonly mode: string;
  readonly model: string | null;
  readonly effort: string | null;
}

/** The presets in a `collaborationMode/list` answer, one per mode. */
export function codexPresets(result: Json): CodexPreset[] {
  const presets: CodexPreset[] = [];
  for (const entry of Array.isArray(result.data) ? result.data.slice(0, 16) : []) {
    if (!isRecord(entry) || typeof entry.mode !== "string" || safeCliName(entry.mode) === null) continue;
    if (presets.some(preset => preset.mode === entry.mode)) continue;
    const name = typeof entry.name === "string" ? outsideModeLabel(entry.name) : "";
    presets.push({ name: name.length > 0 ? name : entry.mode, mode: entry.mode,
      model: safeCliName(typeof entry.model === "string" ? entry.model : null),
      effort: safeCliName(typeof entry.reasoning_effort === "string" ? entry.reasoning_effort : null) });
  }
  return presets;
}

/** A request that got no answer (a timeout, or Codex ended): it may still have taken effect. */
class NoAnswer extends Error {}

/** The Codex TUI commands an app-server method runs, in its TUI's own words (codex-cli 0.169.0). */
export const CODEX_COMMANDS: readonly OutsideCommand[] = [
  { name: "compact", description: "summarize conversation to prevent hitting the context limit" },
  { name: "review", description: "review my current changes and find issues" },
];

/** What the TUI shows once a compaction is done (codex-cli 0.169.0). */
const COMPACTED = "Context compacted";

/** A message that is one of Codex's commands, as the app-server request that runs it. Null for any other message. */
export function codexCommand(text: string): { readonly method: "thread/compact/start" } | { readonly method: "review/start"; readonly target: Json } | null {
  const message = text.trim();
  if (message === "/compact") return { method: "thread/compact/start" };
  const review = /^\/review(?:\s+([\s\S]*))?$/.exec(message);
  if (review === null) return null;
  const instructions = review[1]?.trim() ?? "";
  return { method: "review/start", target: instructions.length > 0 ? { type: "custom", instructions } : { type: "uncommittedChanges" } };
}

/** Standard speed, in Codex's own word for it. */
export const CODEX_STANDARD_TIER = "default";

/**
 * A model's speeds from its `serviceTiers` ({ id, name, description }):
 * standard first, then each tier by its own name, lowercase ("priority" reads
 * "fast"). Empty when the model lists no tier: it has no speed choice.
 */
export function codexSpeeds(tiers: unknown): OutsideSpeedOption[] {
  if (!Array.isArray(tiers)) return [];
  const speeds: OutsideSpeedOption[] = [];
  for (const tier of tiers.slice(0, 8)) {
    if (!isRecord(tier)) continue;
    const id = typeof tier.id === "string" ? safeCliName(tier.id) : null;
    if (id === null || id === CODEX_STANDARD_TIER || speeds.some(speed => speed.id === id)) continue;
    const name = typeof tier.name === "string" ? tier.name.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 24) : "";
    speeds.push({ id, label: name.length > 0 ? name : id.toLowerCase() });
  }
  return speeds.length > 0 ? [{ id: CODEX_STANDARD_TIER, label: "standard" }, ...speeds] : [];
}

/** The tier a thread runs at, from an answer or notice that names it (`serviceTier`; null is standard). */
function reportedTier(record: Json): string | null {
  if (!("serviceTier" in record)) return null;
  const tier = record.serviceTier;
  return tier === null ? CODEX_STANDARD_TIER : typeof tier === "string" ? safeCliName(tier) : null;
}

function codexPermissions(mode: PermissionMode, external: boolean) {
  if (external) {
    // Codex's own sandbox cannot start inside Desktop's wall (macOS refuses a nested sandbox): every command and patch
    // it ran sandboxed failed and asked "retry without sandbox?", in Edits too (measured 2026-11-18, codex-cli 0.167.1).
    // The wall keeps its writes in the project, so Codex runs without its own and the mode is its approval policy alone:
    // Ask (and an older chat's plan) asks before an edit and before a command it does not know as safe; Edits works in
    // the project without asking, as its own Auto does in its workspace; Bypass never asks.
    const approvalPolicy = mode === "acceptEdits" ? "on-request" : mode === "bypassPermissions" ? "never" : "untrusted";
    return { approvalPolicy, sandbox: "danger-full-access", sandboxPolicy: { type: "dangerFullAccess" } };
  }
  const approvalPolicy = mode === "default" || mode === "acceptEdits" ? "on-request" : "never";
  if (mode === "acceptEdits" || mode === "bypassPermissions") {
    return { approvalPolicy, sandbox: "workspace-write", sandboxPolicy: {
      type: "workspaceWrite", writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true,
    } };
  }
  return { approvalPolicy, sandbox: "read-only", sandboxPolicy: { type: "readOnly", networkAccess: false } };
}

export class CodexEngine implements OutsideAgentEngine {
  readonly harness = "codex" as const;
  readonly #events = new Emitter<OutsideAgentEvent>();
  readonly #options: CodexEngineOptions;
  #process: AgentProcess | null = null;
  #starting: Promise<AgentProcess> | null = null;
  #threadId: string | null;
  #threadLive = false;
  #openaiProvider = false;
  #windows: PlanWindow[] = [];
  // Notifications can arrive while the full account snapshot is in flight.
  #rollingLimits: Map<string, PlanWindow> | null = null;
  #readingLimits: Promise<void> | null = null;
  /** Usage limit resets the account can use now, from the last full read. */
  #resetCredits = 0;
  /** The reset attempt whose answer never came: a retry sends the same key, so one reset is never used twice. */
  #resetKey: string | null = null;
  #threadModel: string | null = null;
  readonly #visionModels = new Map<string, boolean>();
  #defaultModel: string | null = null;
  #nextId = 1;
  readonly #calls = new Map<number, { resolve: (value: Json) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  readonly #asks = new Map<string, PendingAsk>();
  readonly #fileTargets = new Map<string, readonly string[]>();
  #askSeq = 0;
  #turnId: string | null = null;
  #busy = false;
  /** Item ids whose text already streamed, so the completed item does not repeat it. */
  readonly #streamed = new Set<string>();
  #mode: PermissionMode | null = null;
  #choice: OutsideModelChoice | null = null;
  /** The effort Codex last reported for the thread. */
  #threadEffort: string | null = null;
  /** The collaboration presets of the running app server, once listed. */
  #presets: readonly CodexPreset[] | null = null;
  /** The preset the person picked (its mode), sent on every turn from then on; null: never picked. */
  #collaboration: string | null = null;
  /** The collaboration mode Codex last reported for the thread. */
  #reportedCollaboration: string | null = null;
  /** A pick's settings could not be read back yet: read them when the turn ends. */
  #settingsUnread = false;
  /** The agent's own sub-agents, by their thread: what is known of each. */
  readonly #children = new Map<string, { callId: string; ended: boolean; lastText?: string }>();
  /** The child thread whose notification is being read: its events go to its own timeline. */
  #routeTo: string | null = null;
  /** Rollback: fork through this turn when the thread is first opened. */
  #forkThroughTurn: string | null;
  /** The last finished turn (a rollback anchor). */
  #lastTurn: string | null = null;
  /** thread/start, resume or fork is under way: the thread it opens may speak before the answer names it. */
  #openingThread = false;
  /** The command the running turn is (timeline switch on), for what its items mean. */
  #commandTurn: "thread/compact/start" | "review/start" | null = null;
  /** A turn Codex runs inside the chat's turn (a review's), the one an interrupt names. */
  #innerTurn: string | null = null;
  /** The outer turn of one its inner turn already ended: its own completion is not said again. */
  #endedRoot: string | null = null;

  constructor(options: CodexEngineOptions) {
    this.#options = options;
    this.#threadId = options.threadId ?? null;
    this.#forkThroughTurn = options.threadId !== undefined ? options.forkThroughTurn ?? null : null;
  }

  /** Where the conversation stands: the last turn Codex finished. */
  get rewindAnchor(): string | null { return this.#lastTurn; }

  get agentSessionId(): string | null { return this.#threadId; }
  get planning(): boolean {
    return this.#mode === "plan" || this.#collaboration === "plan" || this.#reportedCollaboration === "plan";
  }
  get busy(): boolean { return this.#busy; }

  onEvent(listener: (event: OutsideAgentEvent) => void): () => void { return this.#events.on(listener); }

  async acceptsImages(): Promise<boolean> {
    if (!this.#visionModels.size) await this.models();
    const id = this.#choice?.model ?? this.#threadModel ?? this.#defaultModel;
    return id !== null && this.#visionModels.get(id) === true;
  }

  async send(text: string, attachments?: PromptFiles): Promise<void> {
    const images = attachments?.images ?? [];
    if (this.#busy) throw new Error("Codex is still answering. Wait for it, or stop it first.");
    this.#busy = true;
    try {
      await this.#ensureThread();
      if (this.#options.requireChatGPT) {
        const status = await this.#request("account/read", { refreshToken: false }, 5000);
        if (!this.#openaiProvider || !isRecord(status.account) || status.account.type !== "chatgpt") {
          throw new OutsideAuthRequired("Sign in to Codex with ChatGPT on this computer.");
        }
      }
      const command = this.#options.timeline && attachments === undefined ? codexCommand(text) : null;
      if (command !== null) { await this.#runCommand(command); return; }
      if (attachments && !await this.acceptsImages()) throw new Error("This Codex model does not accept pictures.");
      const choice = this.#choice;
      const policy = this.#mode && codexPermissions(this.#mode, this.#options.externallySandboxed);
      const collaboration = await this.#collaborationMode(choice);
      // A picked preset overrides the resumed thread. A later settings event can put it back in Plan.
      if (collaboration) this.#readCollaboration(collaboration);
      const result = await this.#request("turn/start", {
        ...(policy && { approvalPolicy: policy.approvalPolicy, approvalsReviewer: "user", sandboxPolicy: policy.sandboxPolicy }),
        threadId: this.#threadId,
        input: [...(text ? [{ type: "text", text, text_elements: [] }] : []),
          ...fileTextBlocks(attachments?.files).map(block => ({ ...block, text_elements: [] })),
          ...images.map(image => ({ type: "image", url: `data:${image.mimeType};base64,${image.data}` }))],
        ...(choice?.model != null ? { model: choice.model } : {}),
        ...(choice?.effort != null ? { effort: choice.effort } : {}),
        ...(collaboration !== null ? { collaborationMode: collaboration } : {}),
        ...(choice?.speed != null ? { serviceTier: choice.speed } : {}),
      });
      const turn = isRecord(result.turn) ? result.turn : null;
      // Codex may have ended the turn, or exited, before this answer was read.
      if (turn !== null && typeof turn.id === "string" && this.#busy && this.#process !== null) this.#beginTurn(turn.id);
      // Codex sends no notice when a turn's override changes the thread's model: read back what it now runs on.
      if (choice !== null) void this.#reportSettings();
    } catch (error) {
      this.#busy = false;
      throw error;
    }
  }

  /** One of Codex's commands, through its app-server method: Codex runs it as a turn, reported like any other. */
  async #runCommand(command: NonNullable<ReturnType<typeof codexCommand>>): Promise<void> {
    this.#commandTurn = command.method;
    try {
      if (command.method === "thread/compact/start") {
        await this.#request("thread/compact/start", { threadId: this.#threadId });
        return;
      }
      const result = await this.#request("review/start", { threadId: this.#threadId, target: command.target, delivery: "inline" });
      const turn = isRecord(result.turn) ? result.turn : null;
      if (turn === null || typeof turn.id !== "string" || !this.#busy || this.#process === null) return;
      // The review's own turn may have started before this answer was read: it is the inner one.
      if (this.#turnId !== null && this.#turnId !== turn.id) { this.#innerTurn = this.#turnId; this.#turnId = turn.id; }
      else this.#beginTurn(turn.id);
    } catch (error) {
      this.#commandTurn = null;
      throw error;
    }
  }

  refreshLimits(): Promise<void> {
    if (this.#readingLimits !== null) return this.#readingLimits;
    this.#readingLimits = this.#readLimits().finally(() => { this.#readingLimits = null; });
    return this.#readingLimits;
  }

  async #readLimits(): Promise<void> {
    try { await this.#ensureProcess(); } catch { return; }
    const updates = new Map<string, PlanWindow>();
    this.#rollingLimits = updates;
    let windows: PlanWindow[] = [];
    let resets = 0;
    try {
      const answer = await this.#request("account/rateLimits/read", {});
      windows = codexAccountWindows(answer);
      resets = codexResetCredits(answer);
    } catch { /* An account or CLI may not support this request. */ }
    if (this.#rollingLimits !== updates) return;
    this.#rollingLimits = null;
    const merged = new Map(windows.map(row => [row.id, row]));
    for (const [id, row] of updates) merged.set(id, { ...merged.get(id), ...row });
    this.#windows = [...merged.values()];
    this.#resetCredits = resets;
    this.#events.emit({ type: "plan_limits", windows: this.#windows, resets });
  }

  /** Uses one of the account's usage limit resets (Codex picks which), then reads the limits again. */
  async resetLimit(): Promise<OutsideLimitResetOutcome> {
    await this.#ensureProcess();
    const idempotencyKey = this.#resetKey ?? randomUUID();
    this.#resetKey = idempotencyKey;
    let result: Json;
    try {
      result = await this.#request("account/rateLimitResetCredit/consume", { idempotencyKey });
    } catch (error) {
      // Codex answered no: the next try is a new attempt. No answer: it may have been used, so keep the key.
      if (!(error instanceof NoAnswer)) this.#resetKey = null;
      throw error;
    }
    this.#resetKey = null;
    // A read already under way began before the reset: let it end, then read again.
    await this.#readingLimits?.catch(() => undefined);
    await this.refreshLimits();
    const outcome = result.outcome;
    if (outcome === "reset" || outcome === "nothingToReset" || outcome === "noCredit" || outcome === "alreadyRedeemed") return outcome;
    throw new Error("Codex did not say whether the limit was reset.");
  }

  setPermissionMode(mode: PermissionMode): void { this.#mode = mode; }

  /** A collaboration preset by its mode ("plan"); null: Codex's usual mode. Sent with the next turn and every one after. */
  setMode(id: string | null): void {
    if (id !== null && safeCliName(id) === null) return;
    this.#collaboration = id ?? CODEX_USUAL_MODE;
  }

  /** Codex's collaboration presets beside its usual mode, as its app server lists them (switch on only). */
  async modes(): Promise<OutsideChatModes> {
    if (!this.#options.timeline) return NO_OUTSIDE_MODES;
    const presets = await this.#listPresets();
    const modes = presets.filter(preset => preset.mode !== CODEX_USUAL_MODE).map(preset => ({ id: preset.mode, label: preset.name }));
    const current = this.#collaboration ?? this.#reportedCollaboration;
    return { modes, current: current !== null && modes.some(mode => mode.id === current) ? current : null, toggles: true };
  }

  /** Lists the presets once per app server. An app server that does not offer them has none. */
  async #listPresets(): Promise<readonly CodexPreset[]> {
    if (this.#presets !== null) return this.#presets;
    await this.#ensureProcess();
    try {
      this.#presets = codexPresets(await this.#request("collaborationMode/list", {}));
    } catch {
      this.#presets = [];
    }
    return this.#presets;
  }

  /**
   * The picked preset for `turn/start`: its mode, with the turn's model (the
   * field is required) and effort, and `developer_instructions` null, which
   * is Codex's own instructions for that mode. Null when nothing was picked.
   */
  async #collaborationMode(choice: OutsideModelChoice | null): Promise<Json | null> {
    const mode = this.#collaboration;
    if (mode === null || !this.#options.timeline) return null;
    // Only a mode this app server lists: an older one would refuse the whole turn.
    const preset = (await this.#listPresets()).find(entry => entry.mode === mode);
    if (preset === undefined) return null;
    if (choice?.model == null && this.#threadModel === null && this.#defaultModel === null) await this.models().catch(() => undefined);
    const model = choice?.model ?? this.#threadModel ?? this.#defaultModel;
    if (model == null) return null;
    return { mode, settings: { model, reasoning_effort: choice?.effort ?? this.#threadEffort ?? preset.effort, developer_instructions: null } };
  }

  /** The collaboration mode Codex reports for the thread (`thread/resume`, `thread/settings/updated`). */
  #readCollaboration(value: unknown): void {
    if (isRecord(value) && typeof value.mode === "string" && safeCliName(value.mode) !== null) this.#reportedCollaboration = value.mode;
  }

  setChoice(choice: OutsideModelChoice | null): void {
    const model = safeCliName(choice?.model);
    const effort = safeCliName(choice?.effort);
    const speed = safeCliName(choice?.speed);
    this.#choice = model === null && effort === null && speed === null ? null : { model, effort, ...(speed !== null ? { speed } : {}) };
  }

  /** Codex's own list (`model/list`), without the models it hides from its picker. */
  async models(): Promise<OutsideModelCatalog> {
    await this.#ensureProcess();
    const models: OutsideModelOption[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page += 1) {
      const result = await this.#request("model/list", cursor !== null ? { cursor } : {});
      const data = Array.isArray(result.data) ? result.data : [];
      for (const entry of data) {
        if (!isRecord(entry) || entry.hidden === true) continue;
        const id = typeof entry.model === "string" ? entry.model : typeof entry.id === "string" ? entry.id : null;
        if (id === null || safeCliName(id) === null) continue;
        this.#visionModels.set(id, Array.isArray(entry.inputModalities) && entry.inputModalities.includes("image"));
        if (entry.isDefault === true) this.#defaultModel = id;
        const efforts = Array.isArray(entry.supportedReasoningEfforts)
          ? entry.supportedReasoningEfforts.map(option => isRecord(option) && typeof option.reasoningEffort === "string" ? option.reasoningEffort : null)
            .filter((value): value is string => value !== null && safeCliName(value) !== null)
          : [];
        const speeds = codexSpeeds(entry.serviceTiers);
        const defaultSpeed = typeof entry.defaultServiceTier === "string" ? safeCliName(entry.defaultServiceTier) : null;
        models.push({ id, label: outsideModelLabel(typeof entry.displayName === "string" && entry.displayName.length > 0 ? entry.displayName : id),
          efforts, ...(typeof entry.defaultReasoningEffort === "string" ? { defaultEffort: entry.defaultReasoningEffort } : {}),
          ...(entry.isDefault === true ? { isDefault: true } : {}),
          ...(speeds.length > 0 ? { speeds } : {}), ...(speeds.length > 0 && defaultSpeed !== null ? { defaultSpeed } : {}) });
      }
      cursor = typeof result.nextCursor === "string" && result.nextCursor.length > 0 ? result.nextCursor : null;
      if (cursor === null) break;
    }
    return { harness: "codex", models: await this.#withConfigured(models), source: "cli", offersDefault: false };
  }

  /**
   * The model Codex will really run before a thread reports one (rt14-b: the picker said Codex's catalog default
   * "gpt 6.2 sol" while the turns ran on "gpt 6 astra" from the person's Codex settings). `config/read` with the
   * chat's folder gives Codex's effective settings (`config.model`, `config.model_reasoning_effort`); that model is
   * the default, not the catalog's `isDefault`. An app server without `config/read`, or settings that name no model,
   * keep the catalog's default.
   */
  async #withConfigured(models: OutsideModelOption[]): Promise<OutsideModelOption[]> {
    let config: Record<string, unknown> | null = null;
    try {
      // Bounded: an app server that never answers it keeps the catalog's default, not a picker that waits.
      const result = await this.#request("config/read", { cwd: this.#options.cwd }, CONFIG_READ_MS);
      config = isRecord(result.config) ? result.config : null;
    } catch {
      return models;
    }
    const model = typeof config?.model === "string" ? safeCliName(config.model) : null;
    if (model === null) return models;
    const effort = typeof config?.model_reasoning_effort === "string" ? safeCliName(config.model_reasoning_effort) : null;
    this.#defaultModel = model;
    const listed = models.some(entry => entry.id === model);
    const marked = models.map(entry => {
      const { isDefault: _catalogDefault, ...rest } = entry;
      if (entry.id !== model) return rest;
      return { ...rest, isDefault: true, ...(effort !== null && (entry.efforts.length === 0 || entry.efforts.includes(effort)) ? { defaultEffort: effort } : {}) };
    });
    return listed ? marked : [{ id: model, label: outsideModelLabel(model), efforts: effort !== null ? [effort] : [], ...(effort !== null ? { defaultEffort: effort } : {}), isDefault: true }, ...marked];
  }

  /** Asks Codex which model and effort the thread runs on now (`thread/read`, no turns) and says so. */
  async #reportSettings(): Promise<void> {
    const threadId = this.#threadId;
    if (threadId === null || this.#process === null) return;
    this.#settingsUnread = false;
    try {
      const result = await this.#request("thread/read", { threadId });
      const thread = isRecord(result.thread) ? result.thread : null;
      if (thread === null || this.#threadId !== threadId) return;
      if (typeof thread.model === "string") this.#threadModel = thread.model;
      if (typeof thread.reasoningEffort === "string") this.#threadEffort = thread.reasoningEffort;
      this.#events.emit({ type: "session", agentSessionId: threadId,
        ...(typeof thread.model === "string" ? { model: thread.model } : {}),
        ...(typeof thread.reasoningEffort === "string" ? { effort: thread.reasoningEffort } : {}) });
    } catch {
      // Not readable yet (codex-cli 0.162.1 refuses it until the turn is written): asked again at the turn's end.
      this.#settingsUnread = true;
    }
  }

  /** The thread as Codex keeps it, oldest turn first. */
  readonly history = async (): Promise<readonly OutsideHistoryTurn[]> => {
    if (this.#threadId === null) return [];
    await this.#ensureProcess();
    const threadId = this.#threadId;
    const turns: unknown[] = [];
    try {
      let cursor: string | null = null;
      for (let page = 0; page < 10; page += 1) {
        const result = await this.#request("thread/turns/list", { threadId, limit: 50, sortDirection: "desc", itemsView: "full",
          ...(cursor !== null ? { cursor } : {}) });
        if (Array.isArray(result.data)) turns.push(...result.data);
        cursor = typeof result.nextCursor === "string" && result.nextCursor.length > 0 ? result.nextCursor : null;
        if (cursor === null) break;
      }
      turns.reverse();
    } catch {
      // An older app server: the whole thread with its turns.
      const result = await this.#request("thread/read", { threadId, includeTurns: true });
      const thread = isRecord(result.thread) ? result.thread : null;
      if (thread !== null && Array.isArray(thread.turns)) turns.push(...thread.turns);
    }
    return turns.flatMap((turn): OutsideHistoryTurn[] => {
      if (!isRecord(turn) || typeof turn.id !== "string") return [];
      const items = Array.isArray(turn.items) ? turn.items.filter(isRecord) : [];
      const userTexts = items.filter(item => item.type === "userMessage" && Array.isArray(item.content))
        .map(item => (item.content as unknown[]).map(part => isRecord(part) && part.type === "text" && typeof part.text === "string" ? part.text : "")
          .filter(Boolean).join("\n"))
        .filter(text => text.trim().length > 0);
      const agentTexts = items.filter(item => item.type === "agentMessage" && typeof item.text === "string" && item.text.trim().length > 0)
        .map(item => item.text as string);
      return [{ turnId: turn.id, userTexts, agentTexts }];
    });
  };

  /** `questionAnswers`: the question card's answers to Codex's own questions, by each question's words. */
  answer(askId: string, answer: PermissionAnswer, _feedback?: string, questionAnswers?: Readonly<Record<string, string>>): boolean {
    const ask = this.#asks.get(askId);
    if (ask === undefined || this.#process === null) return false;
    this.#asks.delete(askId);
    this.#respond(ask.rpcId, ask.method === "item/tool/requestUserInput" && answer === "allow" && questionAnswers !== undefined
      ? codexAnswers(ask.params, questionAnswers)
      : approvalResult(ask.method, ask.params, answer === "allow-session" && !ask.allowsChatScope ? "deny" : answer));
    this.#events.emit({ type: "permission_closed", askId });
    return true;
  }

  async interrupt(): Promise<void> {
    if (this.#threadId === null || this.#turnId === null || this.#process === null) return;
    // A review runs in a turn inside the chat's: Codex stops only the one running.
    await this.#request("turn/interrupt", { threadId: this.#threadId, turnId: this.#innerTurn ?? this.#turnId });
  }

  async stop(): Promise<void> {
    const process = this.#process;
    this.#process = null;
    if (process === null) return;
    process.closeInput();
    process.kill("SIGTERM");
  }

  async #ensureThread(): Promise<void> {
    await this.#ensureProcess();
    if (this.#threadLive && this.#threadId !== null) return;
    const policy = this.#mode && codexPermissions(this.#mode, this.#options.externallySandboxed);
    const common = {
      cwd: this.#options.cwd,
      ...(policy ? { sandbox: policy.sandbox, approvalPolicy: policy.approvalPolicy, approvalsReviewer: "user" }
        : this.#options.externallySandboxed ? { sandbox: "danger-full-access" } : {}),
    };
    const fork = this.#forkThroughTurn;
    this.#openingThread = true;
    let result: Json;
    try {
      result = this.#threadId !== null && fork !== null
        ? await this.#request("thread/fork", { threadId: this.#threadId, lastTurnId: fork, excludeTurns: true, ...common })
        : this.#threadId !== null
          ? await this.#request("thread/resume", { threadId: this.#threadId, excludeTurns: true, ...common })
          : await this.#request("thread/start", common);
    } finally {
      this.#openingThread = false;
    }
    const thread = isRecord(result.thread) ? result.thread : null;
    if (thread === null || typeof thread.id !== "string") throw new Error("Codex did not open a conversation.");
    this.#openaiProvider = (result.modelProvider ?? thread.modelProvider) === "openai";
    if (this.#options.timeline && this.#openaiProvider && !this.#options.requireChatGPT) {
      // Codex cannot resume a new thread until its first turn. Keep the old identity until this local check passes.
      const account = await this.#request("account/read", { refreshToken: false }, 1500).catch(() => null);
      if (account?.requiresOpenaiAuth === true && account.account === null) throw new OutsideAuthRequired("Not signed in");
    }
    this.#forkThroughTurn = null;
    this.#threadId = thread.id;
    if (typeof result.model === "string") this.#threadModel = result.model;
    if (typeof result.reasoningEffort === "string") this.#threadEffort = result.reasoningEffort;
    this.#readCollaboration(result.collaborationMode);
    this.#threadLive = true;
    const speed = reportedTier(result);
    this.#events.emit({ type: "session", agentSessionId: thread.id,
      ...(typeof result.model === "string" ? { model: result.model } : {}),
      ...(typeof result.reasoningEffort === "string" ? { effort: result.reasoningEffort } : {}),
      ...(speed !== null ? { speed } : {}) });
    // A thread named elsewhere (Codex's own screen names its threads) comes back with its name.
    if (typeof thread.name === "string" && thread.name.trim().length > 0) this.#events.emit({ type: "title", title: thread.name });
  }

  async #ensureProcess(): Promise<AgentProcess> {
    if (this.#starting !== null) return this.#starting;
    if (this.#process !== null) return this.#process;
    this.#starting = (async () => {
      const process = await this.#options.spawn();
      this.#process = process;
      this.#threadLive = false;
      this.#presets = null;
      process.onLine(line => this.#onLine(line));
      process.onExit((code) => this.#onExit(process, code));
      await this.#request("initialize", {
        clientInfo: { name: CLIENT_NAME, title: "AgenC Desktop", version: this.#options.clientVersion },
        // The collaboration presets (plan mode) are part of the app server's experimental API.
        capabilities: this.#options.timeline ? { experimentalApi: true } : null,
      });
      this.#notify("initialized");
      if (this.#options.timeline) this.#events.emit({ type: "commands", commands: CODEX_COMMANDS });
      return process;
    })();
    try { return await this.#starting; } finally { this.#starting = null; }
  }

  #onExit(process: AgentProcess, code: number | null): void {
    if (this.#process === process) this.#process = null;
    this.#threadLive = false;
    this.#fileTargets.clear();
    for (const [id, call] of this.#calls) {
      clearTimeout(call.timer);
      call.reject(new NoAnswer(exitMessage(process)));
      this.#calls.delete(id);
    }
    for (const askId of [...this.#asks.keys()]) {
      this.#asks.delete(askId);
      this.#events.emit({ type: "permission_closed", askId });
    }
    if (this.#busy) {
      this.#busy = false;
      this.#events.emit({ type: "turn_completed", turnId: this.#turnId ?? "codex-turn", status: "failed", error: exitMessage(process) });
    }
    this.#turnId = null;
    this.#events.emit({ type: "exited", code });
  }

  #write(message: Json): void {
    this.#process?.write(JSON.stringify(message));
  }

  #notify(method: string, params?: Json): void {
    this.#write({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) });
  }

  #respond(id: number | string, result: Json): void {
    this.#write({ jsonrpc: "2.0", id, result });
  }

  #request(method: string, params: Json, timeoutMs = this.#options.requestTimeoutMs ?? 120_000): Promise<Json> {
    const id = this.#nextId++;
    return new Promise<Json>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#calls.delete(id);
        reject(new NoAnswer(`Codex did not answer ${method} in time.`));
      }, timeoutMs);
      this.#calls.set(id, { resolve, reject, timer });
      this.#write({ jsonrpc: "2.0", id, method, params });
    });
  }

  #beginTurn(turnId: string): void {
    if (this.#turnId === turnId) return;
    this.#turnId = turnId;
    this.#events.emit({ type: "turn_started", turnId });
  }

  #onLine(line: string): void {
    let message: unknown;
    try { message = JSON.parse(line); } catch { return; }
    if (!isRecord(message)) return;
    const method = typeof message.method === "string" ? message.method : null;
    if (method === null && (typeof message.id === "number")) {
      const call = this.#calls.get(message.id);
      if (call === undefined) return;
      this.#calls.delete(message.id);
      clearTimeout(call.timer);
      if (isRecord(message.error)) call.reject(new Error(typeof message.error.message === "string" ? message.error.message : "Codex refused the request."));
      else call.resolve(isRecord(message.result) ? message.result : {});
      return;
    }
    if (method === null) return;
    const params = isRecord(message.params) ? message.params : {};
    if (message.id !== undefined && (typeof message.id === "number" || typeof message.id === "string")) {
      this.#onServerRequest(message.id, method, params);
      return;
    }
    this.#onNotification(method, params);
  }

  #onServerRequest(rpcId: number | string, method: string, params: Json): void {
    const inTurn = this.#options.timeline && params.threadId === this.#threadId && params.turnId === this.#turnId;
    const paths = inTurn && typeof params.itemId === "string" ? this.#fileTargets.get(params.itemId) : undefined;
    const ask = describeAsk(method, params, this.#options.timeline, paths);
    if (ask === null) {
      // Nothing Desktop can answer for the person (a sign-in refresh, a question form): say no, never yes.
      this.#write({ jsonrpc: "2.0", id: rpcId, error: { code: -32601, message: "AgenC Desktop cannot answer this request." } });
      return;
    }
    if (ask === "decline") {
      this.#respond(rpcId, approvalResult(method, params, "deny"));
      return;
    }
    // This chat's own Market server: reading needs no card, words to other people are shown in one (marketToolAsk.ts).
    const market = codexMarketAsk(method, params);
    if (market === "run" || (market && this.#mode === "bypassPermissions" && !this.planning)) {
      this.#respond(rpcId, approvalResult(method, params, "allow"));
      return;
    }
    this.#askSeq += 1;
    const askId = `codex-ask-${this.#askSeq}`;
    this.#asks.set(askId, { rpcId, method, params, allowsChatScope: ask.allowsChatScope === true });
    this.#events.emit({ type: "permission", askId, ...ask, ...market });
  }

  /** An event of the turn, or of the child thread being read. */
  #emit(event: OutsideAgentEvent): void {
    const thread = this.#routeTo;
    if (thread === null) { this.#events.emit(event); return; }
    const child = this.#children.get(thread);
    if (event.type === "message" && child !== undefined && event.text.trim().length > 0) child.lastText = event.text;
    this.#events.emit({ type: "child_event", childId: codexChildId(thread), event });
  }

  /** A sub-agent's thread: what it says and does is its own timeline, and its turn's end is its own. */
  #onChildNotification(thread: string, method: string, params: Json): void {
    if (!this.#children.has(thread)) {
      // Codex names the child before its first notification (subAgentActivity or a spawn call); one it did not is still its.
      this.#children.set(thread, { callId: thread, ended: false });
      this.#events.emit({ type: "child", childId: codexChildId(thread), callId: thread, agent: { kind: "codex" }, state: "running" });
    }
    const child = this.#children.get(thread)!;
    if (method === "turn/completed") {
      const turn = isRecord(params.turn) ? params.turn : null;
      const state = turn?.status === "failed" ? "failed" as const : turn?.status === "interrupted" ? "stopped" as const : "done" as const;
      // The child's asks end with its turn.
      for (const [askId, ask] of this.#asks) {
        if (turn !== null && ask.params.turnId === turn.id) { this.#asks.delete(askId); this.#events.emit({ type: "permission_closed", askId }); }
      }
      child.ended = true;
      this.#events.emit({ type: "child", childId: codexChildId(thread), callId: child.callId, state,
        ...(child.lastText !== undefined ? { result: child.lastText } : {}) });
      return;
    }
    if (method === "turn/started" && child.ended) {
      // Codex gave the child more to do (send input, a follow-up task).
      child.ended = false;
      this.#events.emit({ type: "child", childId: codexChildId(thread), callId: child.callId, state: "running" });
      return;
    }
    if (method === "item/started" && isRecord(params.item)) {
      const step = codexChildStep(params.item);
      if (step !== null) this.#events.emit({ type: "child", childId: codexChildId(thread), callId: child.callId, step });
    }
    if (!CHILD_METHODS.has(method)) return;
    this.#routeTo = thread;
    try { this.#onNotification(method, params); } finally { this.#routeTo = null; }
  }

  /** Codex's own reports on its sub-agents, from the parent thread. */
  #onSubAgentItem(item: Json, completed: boolean): void {
    if (item.type === "subAgentActivity") {
      const thread = typeof item.agentThreadId === "string" ? item.agentThreadId : null;
      const callId = typeof item.id === "string" ? item.id : null;
      if (thread === null || callId === null || completed) return;
      const known = this.#children.get(thread);
      const state = item.kind === "completed" ? "done" as const : item.kind === "interrupted" ? "stopped" as const : "running" as const;
      if (known === undefined) this.#children.set(thread, { callId, ended: state !== "running" });
      else known.ended = state !== "running";
      const name = typeof item.agentPath === "string" ? item.agentPath.split("/").filter(Boolean).at(-1) : undefined;
      this.#events.emit({ type: "child", childId: codexChildId(thread), callId: known?.callId ?? callId,
        agent: { kind: "codex", ...(typeof item.model === "string" ? { model: item.model } : {}),
          ...(typeof item.reasoningEffort === "string" ? { effort: item.reasoningEffort } : {}),
          ...(name !== undefined && name !== "root" ? { name: name.slice(0, 60) } : {}) },
        ...(known === undefined && name !== undefined ? { description: name.replace(/[_-]+/g, " ") } : {}),
        state, ...(state !== "running" && known?.lastText !== undefined ? { result: known.lastText } : {}) });
      return;
    }
    // A collaboration call: a spawn names its child and its prompt; a wait reports their states.
    const states = isRecord(item.agentsStates) ? item.agentsStates : {};
    const receivers = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds.filter((id): id is string => typeof id === "string") : [];
    for (const thread of new Set([...receivers, ...Object.keys(states)])) {
      const reported = isRecord(states[thread]) ? states[thread] as Json : null;
      const state = codexAgentState(reported?.status);
      const known = this.#children.get(thread);
      const callId = known?.callId ?? (typeof item.id === "string" ? item.id : thread);
      if (known === undefined) this.#children.set(thread, { callId, ended: state !== null && state !== "running" });
      else if (state !== null) known.ended = state !== "running";
      const spawn = item.tool === "spawnAgent";
      this.#events.emit({ type: "child", childId: codexChildId(thread), callId,
        ...(spawn ? { agent: { kind: "codex", ...(typeof item.model === "string" ? { model: item.model } : {}),
          ...(typeof item.reasoningEffort === "string" ? { effort: item.reasoningEffort } : {}) } } : {}),
        ...(spawn && typeof item.prompt === "string" ? { prompt: item.prompt } : {}),
        ...(state !== null ? { state } : known === undefined ? { state: "running" as const } : {}),
        ...(typeof reported?.message === "string" && reported.message.length > 0 && state !== "running" ? { result: reported.message } : {}) });
    }
  }

  #onNotification(method: string, params: Json): void {
    const thread = typeof params.threadId === "string" ? params.threadId : null;
    // A withdrawn request is named by its own id, whichever thread raised it.
    if (this.#routeTo === null && thread !== null && this.#threadId !== null && thread !== this.#threadId && method !== "serverRequest/resolved") {
      // A fork's own thread speaks before the thread/fork answer names it: that is the chat's thread, never a sub-agent.
      if (this.#openingThread && !this.#children.has(thread)) return;
      this.#onChildNotification(thread, method, params);
      return;
    }
    switch (method) {
      case "account/updated":
        this.#rollingLimits = null;
        this.#windows = [];
        this.#resetCredits = 0;
        this.#resetKey = null;
        this.#events.emit({ type: "plan_limits", windows: [], resets: 0 });
        return;
      case "account/rateLimits/updated": {
        const bucket = params.rateLimits;
        if (!isRecord(bucket)) return;
        const merged = new Map(this.#windows.map(row => [row.id, row]));
        for (const row of codexWindows(bucket)) {
          const window = { ...merged.get(row.id), ...row };
          merged.set(row.id, window);
          this.#rollingLimits?.set(row.id, window);
        }
        this.#windows = [...merged.values()];
        // A rolling update carries no reset count: the last full read's stands.
        this.#events.emit({ type: "plan_limits", windows: this.#windows, resets: this.#resetCredits });
        return;
      }
      case "turn/started": {
        const turn = isRecord(params.turn) ? params.turn : null;
        if (turn === null || typeof turn.id !== "string") return;
        // A turn inside another (a review's): the outer one is the chat's turn, whose id its items carry and which
        // completes; the inner one is the one an interrupt names. It may come before review/start's answer is read.
        const root = typeof turn.rootTurnId === "string" && turn.rootTurnId !== turn.id ? turn.rootTurnId : null;
        if (this.#options.timeline && root !== null && (this.#turnId === null || this.#turnId === root)) {
          this.#beginTurn(root);
          this.#innerTurn = turn.id;
          return;
        }
        this.#beginTurn(turn.id);
        return;
      }
      case "item/agentMessage/delta": {
        if (typeof params.itemId !== "string" || typeof params.delta !== "string") return;
        this.#streamed.add(params.itemId);
        this.#emit({ type: "text_delta", messageId: params.itemId, delta: params.delta });
        return;
      }
      case "item/commandExecution/outputDelta": {
        if (typeof params.itemId !== "string" || typeof params.delta !== "string") return;
        this.#emit({ type: "tool_output", callId: params.itemId, delta: params.delta });
        return;
      }
      case "item/reasoning/summaryTextDelta": {
        if (typeof params.itemId !== "string" || typeof params.delta !== "string") return;
        // Each summary part is a block of its own.
        const index = typeof params.summaryIndex === "number" ? params.summaryIndex : 0;
        this.#emit({ type: "reasoning_delta", id: `${params.itemId}#${index}`, delta: params.delta });
        return;
      }
      case "turn/plan/updated": {
        this.#emitPlan(params);
        return;
      }
      case "thread/name/updated":
        // Codex 0.167.1 names no thread of its own in the app server; a name set on it arrives here (measured 2026-11-19).
        if (typeof params.threadName === "string") this.#events.emit({ type: "title", title: params.threadName });
        return;
      case "thread/goal/updated": {
        // Codex's goal for the thread (its own planning, set by the model): one card with its objective.
        const goal = isRecord(params.goal) ? params.goal : null;
        if (goal === null || typeof goal.objective !== "string" || goal.objective.trim().length === 0) return;
        const state = goal.status === "complete" ? "done" as const : goal.status === "active" ? "running" as const : "pending" as const;
        this.#emit({ type: "plan", id: "goal", origin: "plan", title: "Goal", steps: [{ text: goal.objective.trim().slice(0, 400), state }] });
        return;
      }
      case "item/started":
      case "item/completed": {
        const item = isRecord(params.item) ? params.item : null;
        if (this.#options.timeline && this.#routeTo === null && item?.type === "fileChange" && typeof item.id === "string"
          && params.threadId === this.#threadId && params.turnId === this.#turnId) {
          if (method === "item/completed") this.#fileTargets.delete(item.id);
          else this.#fileTargets.set(item.id, codexFileChanges(item.changes).flatMap(file => file.movedTo ? [file.path, file.movedTo] : [file.path]));
        }
        if (item !== null) this.#onItem(item, method === "item/completed");
        return;
      }
      case "thread/tokenUsage/updated": {
        // Another thread's usage is its own: a routed child's goes to its timeline, any other is dropped.
        if (this.#routeTo === null && typeof params.threadId === "string" && params.threadId !== this.#threadId) return;
        const usage = isRecord(params.tokenUsage) ? params.tokenUsage : null;
        const last = usage !== null && isRecord(usage.last) ? usage.last : null;
        if (last === null) return;
        // `last` is the latest model call; Desktop sums the calls of a turn itself.
        const input = finiteCount(last.inputTokens);
        const output = finiteCount(last.outputTokens);
        const context = finiteCount(last.totalTokens) ?? (input !== undefined && output !== undefined ? input + output : undefined);
        if (input === undefined && output === undefined && context === undefined) return;
        this.#emit({ type: "usage", usage: {
          ...(typeof params.turnId === "string" ? { turnId: params.turnId } : {}),
          ...(input !== undefined ? { inputTokens: input } : {}),
          ...(context !== undefined ? { contextTokens: context } : {}),
          ...(output !== undefined ? { outputTokens: output } : {}),
          ...(finiteCount(last.cachedInputTokens) !== undefined ? { cachedInputTokens: finiteCount(last.cachedInputTokens) } : {}),
          ...(finiteCount(last.reasoningOutputTokens) !== undefined ? { reasoningOutputTokens: finiteCount(last.reasoningOutputTokens) } : {}),
          ...(finiteCount(usage?.modelContextWindow) !== undefined ? { contextWindow: finiteCount(usage?.modelContextWindow) } : {}),
        } });
        return;
      }
      case "turn/completed": {
        const turn = isRecord(params.turn) ? params.turn : null;
        if (turn === null || typeof turn.id !== "string") return;
        // The outer turn of one whose inner turn already ended it: said once.
        if (turn.id === this.#endedRoot) { this.#endedRoot = null; return; }
        // Codex 0.169.0 completes only the outer turn; should the inner one end first, it ends the chat's turn.
        const inner = this.#innerTurn !== null && turn.id === this.#innerTurn && this.#turnId !== null && turn.id !== this.#turnId;
        const outer = inner ? this.#turnId : null;
        if (inner) this.#endedRoot = outer;
        const status = turn.status === "interrupted" ? "interrupted" : turn.status === "failed" ? "failed" : "completed";
        const error = isRecord(turn.error) && typeof turn.error.message === "string" ? turn.error.message : undefined;
        for (const [askId, ask] of this.#asks) {
          if (ask.params.turnId === turn.id || (outer !== null && ask.params.turnId === outer)) { this.#asks.delete(askId); this.#emit({ type: "permission_closed", askId }); }
        }
        if (this.#turnId === turn.id || this.#turnId === null || inner) {
          this.#turnId = null; this.#busy = false; this.#innerTurn = null; this.#commandTurn = null;
        }
        this.#lastTurn = outer ?? turn.id;
        this.#fileTargets.clear();
        this.#streamed.clear();
        if (this.#settingsUnread) { this.#settingsUnread = false; void this.#reportSettings(); }
        this.#emit({ type: "turn_completed", turnId: outer ?? turn.id, status, ...(error !== undefined ? { error } : {}),
          ...(status === "failed" && this.#options.timeline && this.#openaiProvider && codexAuthRequired(turn.error)
            ? { authRequired: true } : {}) });
        return;
      }
      case "thread/settings/updated": {
        // Codex says which model and effort the thread now runs on (after a turn/start with a pick).
        const settings = isRecord(params.threadSettings) ? params.threadSettings : null;
        if (settings === null || this.#threadId === null || (typeof params.threadId === "string" && params.threadId !== this.#threadId)) return;
        if (typeof settings.model === "string") this.#threadModel = settings.model;
        if (typeof settings.effort === "string") this.#threadEffort = settings.effort;
        this.#readCollaboration(settings.collaborationMode);
        const speed = reportedTier(settings);
        this.#emit({ type: "session", agentSessionId: this.#threadId,
          ...(typeof settings.model === "string" ? { model: settings.model } : {}),
          ...(typeof settings.effort === "string" ? { effort: settings.effort } : {}),
          ...(speed !== null ? { speed } : {}) });
        return;
      }
      case "model/rerouted": {
        if (this.#threadId === null || typeof params.toModel !== "string") return;
        this.#threadModel = params.toModel;
        this.#emit({ type: "session", agentSessionId: this.#threadId, model: params.toModel });
        this.#emit({ type: "notice", text: `Codex moved this turn to ${outsideModelLabel(params.toModel)}.` });
        return;
      }
      case "serverRequest/resolved": {
        // Codex withdrew a request itself (for example the turn was interrupted).
        const id = params.requestId;
        for (const [askId, ask] of this.#asks) {
          if (ask.rpcId === id) { this.#asks.delete(askId); this.#emit({ type: "permission_closed", askId }); }
        }
        return;
      }
      case "error": {
        if (this.#options.timeline && this.#openaiProvider && codexAuthRequired(params.error)) return;
        const error = isRecord(params.error) && typeof params.error.message === "string" ? params.error.message : null;
        if (error !== null && params.willRetry === true) this.#emit({ type: "notice", text: `Codex is retrying: ${error}` });
        return;
      }
      default:
        return;
    }
  }

  #emitPlan(params: Json): void {
    const steps = Array.isArray(params.plan) ? params.plan.slice(0, 64).flatMap((entry) => {
      if (!isRecord(entry) || typeof entry.step !== "string" || entry.step.trim().length === 0) return [];
      const state = planStepState(entry.status);
      return [{ text: entry.step.trim().slice(0, 400), state }];
    }) : [];
    if (steps.length === 0) return;
    const explanation = typeof params.explanation === "string" && params.explanation.trim().length > 0 ? params.explanation.trim().slice(0, 200) : undefined;
    this.#emit({ type: "plan", id: "todo", origin: "todo", steps, ...(explanation !== undefined ? { title: explanation } : {}) });
  }

  #onItem(item: Json, completed: boolean): void {
    const id = typeof item.id === "string" ? item.id : null;
    if (id === null) return;
    if (this.#routeTo === null && (item.type === "subAgentActivity" || item.type === "collabAgentToolCall")) {
      this.#onSubAgentItem(item, completed);
      return;
    }
    switch (item.type) {
      case "agentMessage":
        if (completed && typeof item.text === "string") {
          if (!this.#streamed.has(id) && item.text.length > 0) this.#emit({ type: "text_delta", messageId: id, delta: item.text });
          this.#emit({ type: "message", messageId: id, text: item.text });
        }
        return;
      case "commandExecution": {
        const command = typeof item.command === "string" ? unwrapShell(item.command) : "";
        if (!completed) { this.#emit({ type: "tool_started", callId: id, toolName: "exec_command", input: { command } }); return; }
        const output = toolOutputText(typeof item.aggregatedOutput === "string" ? item.aggregatedOutput : undefined, 64_000);
        const exitCode = typeof item.exitCode === "number" && Number.isInteger(item.exitCode) ? item.exitCode : undefined;
        const durationMs = finiteCount(item.durationMs);
        this.#emit({ type: "tool_finished", callId: id, toolName: "exec_command",
          ...(output !== undefined ? { output } : {}),
          isError: item.status === "failed" || item.status === "declined" || (exitCode !== undefined && exitCode !== 0),
          ...(item.status === "declined" ? { denied: true } : {}),
          ...(exitCode !== undefined ? { exitCode } : {}), ...(durationMs !== undefined ? { durationMs } : {}) });
        return;
      }
      case "fileChange": {
        const files = codexFileChanges(item.changes);
        const paths = files.map(file => file.path);
        if (!completed) { this.#emit({ type: "tool_started", callId: id, toolName: "apply_patch", input: { paths } }); return; }
        const failed = item.status === "failed" || item.status === "declined";
        this.#emit({ type: "tool_finished", callId: id, toolName: "apply_patch",
          isError: failed, ...(item.status === "declined" ? { denied: true } : {}) });
        if (!failed && files.length > 0) this.#emit({ type: "file_changes", callId: id, files });
        return;
      }
      case "reasoning": {
        if (!completed) return;
        const summary = Array.isArray(item.summary) ? item.summary.filter((part): part is string => typeof part === "string") : [];
        const content = Array.isArray(item.content) ? item.content.filter((part): part is string => typeof part === "string") : [];
        const blocks = summary.length > 0 ? summary : content.length > 0 ? [content.join("\n")] : [];
        blocks.forEach((text, index) => {
          if (text.trim().length > 0) this.#emit({ type: "reasoning", id: `${id}#${index}`, text });
        });
        return;
      }
      case "plan": {
        // A proposed plan (Codex's plan mode): its own card, whole.
        if (!completed || typeof item.text !== "string" || item.text.trim().length === 0) return;
        this.#emit({ type: "plan", id: `plan-${id}`, origin: "plan", steps: markdownSteps(item.text) });
        return;
      }
      case "imageView": {
        const path = typeof item.path === "string" ? item.path : null;
        if (path === null) return;
        if (!completed) { this.#emit({ type: "tool_started", callId: id, toolName: "view_image", input: { path } }); return; }
        this.#emit({ type: "tool_finished", callId: id, toolName: "view_image" });
        this.#emit({ type: "media", id: `opened-${id}`, paths: [path], origin: "opened" });
        return;
      }
      case "imageGeneration": {
        if (!completed) { this.#emit({ type: "tool_started", callId: id, toolName: "image_generation", input: {} }); return; }
        const saved = typeof item.savedPath === "string" ? item.savedPath : null;
        const failed = item.failure !== null && item.failure !== undefined;
        this.#emit({ type: "tool_finished", callId: id, toolName: "image_generation", isError: failed,
          ...(typeof item.revisedPrompt === "string" ? { input: { prompt: item.revisedPrompt } } : {}) });
        if (!failed && !saved && typeof item.result === "string") {
          const picture = generatedPicture(item.result);
          if (picture) this.#emit(picture);
        }
        if (saved !== null && !failed) this.#emit({ type: "media", id: `made-${id}`, paths: [saved], origin: "made" });
        return;
      }
      case "mcpToolCall": {
        if (this.#mode && item.server === "agenc_plan" && item.tool === "update_plan") {
          if (completed && item.status === "completed" && isRecord(item.result) && item.result.isError !== true && isRecord(item.arguments)) {
            this.#emitPlan(item.arguments);
            return;
          }
          if (!completed) return;
        }
        const toolName = `mcp.${typeof item.server === "string" ? item.server : "tool"}.${typeof item.tool === "string" ? item.tool : "call"}`;
        if (!completed) { this.#emit({ type: "tool_started", callId: id, toolName, input: item.arguments }); return; }
        const result = isRecord(item.result) ? item.result : null;
        const errorText = isRecord(item.error) && typeof item.error.message === "string" ? item.error.message : undefined;
        if (item.status !== "failed" && !errorText && result?.isError !== true) {
          emitPictures(result?.content, /screenshot|read|view_image/i.test(toolName) ? "opened" : "made", event => this.#emit(event));
        }
        const output = errorText ?? toolOutputText(result?.content);
        const durationMs = finiteCount(item.durationMs);
        this.#emit({ type: "tool_finished", callId: id, toolName, ...(output !== undefined ? { output } : {}),
          isError: item.status === "failed" || result?.isError === true, ...(durationMs !== undefined ? { durationMs } : {}) });
        return;
      }
      case "webSearch":
        if (!completed) this.#emit({ type: "tool_started", callId: id, toolName: "web_search", input: { query: item.query } });
        else this.#emit({ type: "tool_finished", callId: id, toolName: "web_search" });
        return;
      case "contextCompaction":
        // The person's /compact answers with nothing but this item: said in the TUI's words, as its answer.
        if (completed && this.#routeTo === null && this.#commandTurn === "thread/compact/start") {
          this.#emit({ type: "text_delta", messageId: id, delta: COMPACTED });
          this.#emit({ type: "message", messageId: id, text: COMPACTED });
        }
        return;
      default:
        return;
    }
  }
}

/** What a child thread's notifications may add to its own timeline. */
const CHILD_METHODS = new Set([
  "item/agentMessage/delta", "item/commandExecution/outputDelta", "item/reasoning/summaryTextDelta",
  "item/started", "item/completed", "thread/tokenUsage/updated", "turn/plan/updated",
]);

/** A Codex sub-agent's lineage id: its own thread. */
export function codexChildId(threadId: string): string {
  return `codex:${threadId}`.slice(0, 200);
}

/** Codex's collab agent status to a child's state. Null when it says nothing. */
export function codexAgentState(status: unknown): "running" | "done" | "failed" | "stopped" | null {
  switch (status) {
    case "pendingInit": case "running": return "running";
    case "completed": return "done";
    case "errored": return "failed";
    case "interrupted": case "shutdown": return "stopped";
    default: return null;
  }
}

/** A child's live step line from one of its items as it starts. */
export function codexChildStep(item: Json): string | null {
  switch (item.type) {
    case "commandExecution": return typeof item.command === "string" ? `Running ${unwrapShell(item.command)}`.slice(0, 200) : null;
    case "fileChange": return "Editing files";
    case "mcpToolCall": return typeof item.tool === "string" ? `Calling ${item.tool}`.slice(0, 200) : null;
    case "webSearch": return "Searching the web";
    case "reasoning": return "Thinking";
    default: return null;
  }
}

/** Codex's file changes (path, kind, diff), with a move kept as where the file went. */
export function codexFileChanges(changes: unknown): OutsideFileChange[] {
  if (!Array.isArray(changes)) return [];
  return changes.flatMap((change): OutsideFileChange[] => {
    if (!isRecord(change) || typeof change.path !== "string") return [];
    const kind = isRecord(change.kind) ? change.kind : null;
    const op = kind?.type === "add" ? "add" as const : kind?.type === "delete" ? "delete" as const : "update" as const;
    const movedTo = typeof kind?.move_path === "string" ? kind.move_path : undefined;
    const diff = typeof change.diff === "string" ? change.diff.slice(0, 200_000) : undefined;
    return [{ path: change.path, op, ...(diff !== undefined ? { diff } : {}), ...(movedTo !== undefined ? { movedTo } : {}) }];
  });
}

/** `/bin/bash -lc 'cat notes.txt'` (or with double quotes, or a bare word) reads better as `cat notes.txt`. */
export function unwrapShell(command: string): string {
  const match = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh -l?c (?:'([\s\S]*)'|"([\s\S]*)"|([^\s'"]+))$/.exec(command);
  if (match === null) return command;
  if (match[1] !== undefined) return match[1].replace(/'\\''/g, "'");
  if (match[2] !== undefined) return match[2].replace(/\\(["\\$`])/g, "$1");
  return match[3] ?? command;
}

function exitMessage(process: AgentProcess): string {
  const tail = process.stderrTail().trim().split("\n").filter(line => line.trim().length > 0).at(-1);
  return tail !== undefined ? `Codex stopped: ${tail.replace(/\x1b\[[0-9;]*m/g, "").slice(0, 300)}` : "Codex stopped.";
}

const REQUEST_IDS: ReadonlySet<string> = new Set(["threadId", "turnId", "itemId", "approvalId", "startedAtMs", "reason", "availableDecisions"]);

/** What a card shows for one of Codex's requests; "decline" for one Desktop refuses without asking; null for one it cannot answer. */
export function describeAsk(method: string, params: Json, timeline = false, paths?: readonly string[]):
  { toolName: string; input?: unknown; reason?: string; callId?: string; allowsChatScope?: true } | "decline" | null {
  const reason = typeof params.reason === "string" && params.reason.length > 0 ? { reason: params.reason } : {};
  const callId = typeof params.itemId === "string" ? { callId: params.itemId } : {};
  switch (method) {
    case "item/commandExecution/requestApproval":
      return { toolName: "exec_command", input: {
        // A request that names no command is shown as Codex sent it, without its ids.
        ...(typeof params.command === "string" ? { command: unwrapShell(params.command) }
          : Object.fromEntries(Object.entries(params).filter(([key, value]) => value !== null && !REQUEST_IDS.has(key)))),
        ...(typeof params.cwd === "string" ? { cwd: params.cwd } : {}),
        ...(isRecord(params.additionalPermissions) ? { additionalPermissions: params.additionalPermissions } : {}),
      }, ...reason, ...callId };
    case "execCommandApproval":
      return { toolName: "exec_command", input: {
        ...(Array.isArray(params.command) ? { command: commandLine(params.command.filter((word): word is string => typeof word === "string")) } : {}),
        ...(typeof params.cwd === "string" ? { cwd: params.cwd } : {}),
      }, ...reason };
    case "item/fileChange/requestApproval": {
      const root = typeof params.grantRoot === "string" ? params.grantRoot : undefined;
      const files = timeline && paths?.length ? paths : undefined;
      const input = timeline ? { ...(files ? { paths: files } : {}), ...(root ? { grantRoot: root } : {}) } : root ? { path: root } : {};
      return { toolName: "apply_patch", input, ...(timeline && (files || root) ? { allowsChatScope: true } : {}), ...reason, ...callId };
    }
    case "applyPatchApproval": {
      const files = isRecord(params.fileChanges) ? Object.entries(params.fileChanges).flatMap(([path, change]) =>
        timeline && isRecord(change) && typeof change.move_path === "string" ? [path, change.move_path] : [path]) : undefined;
      const root = timeline && typeof params.grantRoot === "string" ? params.grantRoot : undefined;
      return { toolName: "apply_patch", input: files ? { paths: files, ...(root ? { grantRoot: root } : {}) } : {},
        ...(timeline && files?.length ? { allowsChatScope: true } : {}), ...reason };
    }
    case "item/permissions/requestApproval":
      return { toolName: "permissions", input: params.permissions, ...reason, ...callId };
    case "mcpServer/elicitation/request":
      // An MCP tool asking for a yes. A form with fields or a link to open is not a yes-or-no: decline it.
      if (params.mode !== "form" || !emptySchema(params.requestedSchema)) return "decline";
      return { toolName: `mcp.${String(params.serverName ?? "tool")}`,
        ...(typeof params.message === "string" ? { reason: params.message } : {}) };
    case "item/tool/requestUserInput": {
      // Codex's own questions (its plan mode asks them): with the switch on, the question card the
      // timeline draws for an agent's questions. Off, or a question Desktop should not take: declined.
      const questions = timeline ? codexQuestions(params) : null;
      return questions === null ? "decline" : { toolName: "AskUserQuestion", input: { questions }, ...callId };
    }
    default:
      return null;
  }
}

/** One of Codex's questions as the question card reads it (Claude Code's AskUserQuestion shape). */
export interface CodexCardQuestion {
  readonly question: string;
  readonly header?: string;
  readonly options?: readonly { readonly label: string; readonly description?: string }[];
  readonly multiSelect: false;
  /** Codex takes an answer of the person's own words ("Other"); a question with no options takes only that. */
  readonly isOther: boolean;
}

/**
 * Codex's `item/tool/requestUserInput` questions for the card, or null when
 * the request is one Desktop declines as before: no questions, a malformed
 * one, a secret one (its answer would be typed and shown in the chat), or two
 * with the same words (the card keys its answers by the question's words).
 */
export function codexQuestions(params: Json): CodexCardQuestion[] | null {
  const raw = Array.isArray(params.questions) ? params.questions : [];
  if (raw.length === 0 || raw.length > 8) return null;
  const questions: CodexCardQuestion[] = [];
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.question !== "string" || entry.question.trim().length === 0) return null;
    if (entry.isSecret === true) return null;
    const options = (Array.isArray(entry.options) ? entry.options : []).flatMap(option =>
      isRecord(option) && typeof option.label === "string" && option.label.trim().length > 0
        ? [{ label: option.label, ...(typeof option.description === "string" && option.description.trim().length > 0 ? { description: option.description } : {}) }]
        : []);
    questions.push({ question: entry.question, ...(typeof entry.header === "string" && entry.header.trim().length > 0 ? { header: entry.header } : {}),
      ...(options.length > 0 ? { options } : {}), multiSelect: false, isOther: entry.isOther === true || options.length === 0 });
  }
  return new Set(questions.map(question => question.question)).size === questions.length ? questions : null;
}

/**
 * The answer Codex expects for its questions, from the card's answers (keyed
 * by each question's words): each question's id with the option picked, or
 * the person's own words as Codex's own clients send them (`user_note: ...`).
 * A question left without an answer, or with own words where Codex offered
 * only its options, is left out.
 */
export function codexAnswers(params: Json, answers: Readonly<Record<string, string>>): Json {
  const result: Record<string, { answers: string[] }> = {};
  for (const entry of Array.isArray(params.questions) ? params.questions : []) {
    if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.question !== "string" || !Object.hasOwn(answers, entry.question)) continue;
    const value = answers[entry.question]!.trim();
    if (value.length === 0) continue;
    const labels = (Array.isArray(entry.options) ? entry.options : []).flatMap(option => isRecord(option) && typeof option.label === "string" ? [option.label] : []);
    if (labels.includes(value)) result[entry.id] = { answers: [value] };
    else if (entry.isOther === true || labels.length === 0) result[entry.id] = { answers: [`user_note: ${value}`] };
  }
  return { answers: result };
}

function emptySchema(schema: unknown): boolean {
  if (!isRecord(schema)) return true;
  return !isRecord(schema.properties) || Object.keys(schema.properties).length === 0;
}

/** The answer Codex expects for each request kind. "allow" is always the narrowest yes. */
export function approvalResult(method: string, params: Json, answer: PermissionAnswer): Json {
  if (answer === "allow-session") {
    if (method === "item/fileChange/requestApproval") return { decision: "acceptForSession" };
    if (method === "applyPatchApproval" && isRecord(params.fileChanges) && Object.keys(params.fileChanges).length) return { decision: "approved_for_session" };
  }
  const allow = answer === "allow";
  switch (method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
      return { decision: allow ? "accept" : "decline" };
    case "execCommandApproval":
    case "applyPatchApproval":
      return { decision: allow ? "approved" : { denied: { rejection: "The person said no in AgenC Desktop." } } };
    case "item/permissions/requestApproval":
      return allow ? { permissions: isRecord(params.permissions) ? params.permissions : {}, scope: "turn" } : { permissions: {}, scope: "turn" };
    case "mcpServer/elicitation/request":
      return { action: allow ? "accept" : "decline", content: allow ? {} : null, _meta: null };
    case "item/tool/requestUserInput":
      return { answers: {} };
    default:
      return {};
  }
}
