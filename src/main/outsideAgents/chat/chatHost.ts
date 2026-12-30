/**
 * Chats whose agent is the person's own Claude Code or Codex.
 *
 * To the renderer such a chat is a session like any other: it is listed with
 * the daemon's sessions, its turns arrive as the same `turn-state`,
 * `turn-event` and `turn-result` events, and its permission asks as
 * `permission-request` events, so the transcript, the composer, the live
 * ticker and the permission card work unchanged. Its id starts with
 * `OUTSIDE_SESSION_PREFIX`, and every IPC request for such an id is answered
 * here, never by the Core daemon.
 *
 * One CLI session per chat: the CLI's own session id (Claude Code) or thread
 * id (Codex) is kept, so a later turn, or the chat reopened after a restart,
 * continues the same conversation.
 *
 * Usage is what the CLI reports, nothing more: tokens when it counts them,
 * and a dollar figure only when the CLI gives one (marked as its estimate).
 *
 * Model, effort and speed: the person's pick is kept with the chat and handed
 * to the engine, which applies it when the next message is sent (never during
 * a turn). The model shown is only ever the one the CLI reported. A speed is
 * offered only where the CLI's own list gives one for the model.
 *
 * Usage: the windows the CLI reports, and a usage limit reset the person can
 * use when the CLI counts one for the account (Codex), never guessed.
 *
 * The CLI's own screen: `openInCli` ends the chat's process and opens the
 * same conversation in the CLI's full screen in a terminal tab. While it is
 * open, the chat takes no message. When the tab ends, the chat catches up
 * from the CLI's own record when the CLI gives one back (Codex), or says in
 * one line that the conversation went on there (Claude Code).
 */

import { approvedWords, IN_PLAN, type MarketChat } from "../../market/marketChat.js";
import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { keepPicture } from "../../chatPictures.js";
import { homedir } from "node:os";
import { chmodSync, existsSync, lstatSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import type {
  CancelTurnRequest, CancelTurnResult, IpcEvent, PendingPermission, PermissionMode, SetSessionPermissionRequest, PermissionDecisionPayload, PromptAdmission,
  PromptRequest, SessionInfo, TranscriptEntry, TranscriptSnapshot, TranscriptTurnResult, UiTurnEvent, UsageInfo,
} from "../../../shared/types.js";
import {
  DSH_SIGN_IN, OUTSIDE_SESSION_PREFIX, OUTSIDE_AUTH_REQUIRED, type OutsideAgentId, type OutsideChatActionResult, type OutsideChatInfo, type OutsideChatState, type OutsideLimitResetResult,
  findOutsideModel, type OutsideModelCatalog, type OutsideModelChoice, agentLabel, isOutsideAgentId, opensOwnScreen,
  NO_OUTSIDE_MODES, type OutsideChatModes, type OutsideCommand, listedCommand, outsideCommands, sameOutsideCommands,
  outsidePermissionChoices,
} from "../../../shared/outsideAgents.js";
import { isRecord, safeCliName, OutsideAuthRequired, type ShareAllowed, type ExitForMessages, type OutsideAgentEngine, type OutsideAgentEvent, type OutsideAgentUsage, type OutsideRewindStart } from "./engine.js";
import type { ChatContextUsage, PlanWindow } from "../../../shared/chatUsage.js";
import { chatUsage, countUsage, emptyLedger, newTurnCalls, recordTurn, seedLedger, validLedger, type TurnCalls, type UsageLedger } from "./usageLedger.js";
import type { OutsideInput } from "./attachments.js";
import type { TurnEnd, WireChatTurn, WirePart } from "../../../shared/chatTurn.js";
import { OutsideTurnBuilder } from "./turnBuilder.js";
import { builtinLogin, type TerminalLogin } from "../signIn.js";
import { agentTitle } from "../../../shared/chatTitle.js";
import { hideCredentials } from "../../logRedaction.js";

export { OUTSIDE_SESSION_PREFIX };

const MAX_ENTRIES = 600;
const MAX_CHATS = 200;
/** Turns kept with a chat for the timeline, and how much of a step's output is kept with them. */
const MAX_TURNS = 200;
const KEPT_OUTPUT = 8_000;
const LATER = /rate.?limit|quota|budget|credit|billing|429|overloaded|capacity|insufficient|usage limit/i;

/** The chat look offers a permission choice for this agent (`outsidePermissionChoices`). */
function hasChatMode(agent: OutsideAgentId): boolean {
  return outsidePermissionChoices(agent) !== null;
}

/**
 * The agent's CLI has a setting for this mode: any of the four for Claude Code and Codex (an older Codex chat's
 * plan included), only the offered ones for the others.
 */
function takesMode(agent: OutsideAgentId, mode: PermissionMode): boolean {
  return agent === "claude-code" || agent === "codex" || (outsidePermissionChoices(agent)?.includes(mode) ?? false);
}

function validMode(value: unknown): value is PermissionMode {
  return value === "default" || value === "acceptEdits" || value === "plan" || value === "bypassPermissions";
}

/** Claude's Write prompt has no preview. Check only project entries, without reading file contents. */
function writeTarget(cwd: string, input: unknown): Pick<PendingPermission, "existingWriteTarget" | "fileWritePreview"> {
  const path = input && typeof input === "object" && "file_path" in input ? input.file_path : null;
  if (typeof path !== "string" || !path || path.split(sep).includes("..")) return {};
  const local = relative(cwd, resolve(cwd, path));
  if (!local || local === ".." || local.startsWith(".." + sep) || isAbsolute(local)) return {};
  let entry = cwd;
  try {
    for (const segment of local.split(sep)) {
      entry = join(entry, segment);
      const stat = lstatSync(entry, { throwIfNoEntry: false });
      if (!stat) return { fileWritePreview: { kind: "missing" } };
      if (stat.isSymbolicLink()) return {};
      if (!stat.isDirectory()) return stat.isFile() && entry === resolve(cwd, path) ? { existingWriteTarget: true } : {};
    }
  } catch { /* An inaccessible target stays unchecked. */ }
  return {};
}

interface StoredChat {
  walletMark?: Entry;
  planWindows?: readonly PlanWindow[];
  /** What the CLI reported for each turn, summed for Session context (absent in chats saved before it). */
  ledger?: UsageLedger;
  /** Usage limit resets the account can use now, as the CLI last counted them. */
  resetCredits?: number;
  permissionMode?: PermissionMode;
  contextUsage?: ChatContextUsage;
  readonly sessionId: string;
  readonly harness: OutsideAgentId;
  readonly cwd: string;
  readonly createdAt: string;
  lastActiveAt: string;
  agentSessionId: string | null;
  model: string | null;
  entries: TranscriptEntry[];
  turnResults: TranscriptTurnResult[];
  sequence: number;
  usage: { inputTokens: number; outputTokens: number; costUsd: number; costTurns: number; turns: number; reported: boolean; costSource?: string };
  /** The effort the CLI last reported (absent in chats saved before this field). */
  effort?: string | null;
  /** The speed the CLI last reported, as a model's `speeds` id. */
  speed?: string | null;
  /** The person's model and effort for this chat. */
  pick?: OutsideModelChoice | null;
  /** The agent's own mode the person picked (null: its usual way; absent: never picked). */
  mode?: string | null;
  /** The agent's own commands, as it last listed them for this chat (timeline switch on; absent: never listed). */
  commands?: OutsideCommand[];
  /** The agent's own title for this chat, cleaned, as its stream last said it (timeline switch on; absent: none said). */
  title?: string;
  /** The agent's session that gave `title`: a session started again after a rollback does not rename the chat. */
  titleSession?: string | null;
  /** A pick not yet used by a turn. */
  pickPending?: boolean;
  /** One line about the CLI's own screen, shown until the next message. */
  note?: string | null;
  /** The chat's turns in the shared turn model (kept only with the timeline switch on). */
  turns?: WireChatTurn[];
  /** Rollback: where each turn started (the agent's session and anchor then), by the person's message id. */
  points?: RewindPoint[];
  /** Rollback: the engine's anchor after the last finished turn. */
  anchor?: string | null;
  /** Rollback: the engine starts the session again up to this point, as a new session. */
  rewind?: OutsideRewindStart | null;
  /** Rollback: the conversation so far, handed to a new session with the next message. */
  seed?: string | null;
  /** Rollback: the chat as it was before the last rollback, while it can be undone. */
  undo?: ChatRewindState | null;
}

interface RewindPoint {
  readonly clientMessageId: string;
  readonly agentSessionId: string | null;
  readonly anchor: string | null;
  readonly seed: string | null;
}

/** What a rollback changes in a chat, kept whole so it can be put back. */
interface ChatRewindState {
  readonly entries: TranscriptEntry[];
  readonly turnResults: TranscriptTurnResult[];
  readonly turns?: WireChatTurn[];
  readonly agentSessionId: string | null;
  readonly points?: RewindPoint[];
  readonly anchor?: string | null;
  readonly rewind?: OutsideRewindStart | null;
  readonly seed?: string | null;
}

/** How much of the transcript a seeded session gets. */
const MAX_SEED = 60_000;

/** The conversation as plain text for a new session that cannot load the old one. */
export function seedText(entries: readonly TranscriptEntry[], label: string, reason: "rollback" | "permissions" = "rollback"): string | null {
  const lines = entries.filter(entry => entry.text.trim().length > 0)
    .map(entry => `${entry.role === "user" ? "Person" : label}: ${entry.text.trim()}`);
  if (lines.length === 0) return null;
  let body = lines.join("\n\n");
  if (body.length > MAX_SEED) body = `[earlier part left out]\n\n${body.slice(body.length - MAX_SEED)}`;
  const intro = reason === "permissions" ? "The permissions changed. Here is the conversation so far"
    : "This conversation was taken back to an earlier point and goes on in a new session. Here it is up to that point";
  return `${intro}:\n\n${body}\n\n[end of the earlier conversation]`;
}

/** A resumed dsh session keeps its first permission preset, even across a process restart. */
function resetDshSession(stored: StoredChat): void {
  const label = agentLabel(stored.harness);
  if (stored.agentSessionId !== null) {
    stored.agentSessionId = null;
    stored.seed ??= seedText(stored.entries, label, "permissions");
    delete stored.contextUsage;
  }
  if (stored.undo?.agentSessionId) {
    stored.undo = { ...stored.undo, agentSessionId: null, seed: seedText(stored.undo.entries, label, "permissions") };
  }
}

interface LiveTurn {
  readonly composer?: ComposerRequest;
  readonly operationId: string;
  readonly clientMessageId: string;
  readonly turnId: string;
  readonly startedAt: string;
  readonly startedMs: number;
  phase: "submitting" | "streaming" | "awaiting_user" | "stopping";
  readonly permissionIds: Set<string>;
  /** Text of each assistant message, by id, as it streams. */
  readonly messages: Map<string, string>;
  usage: OutsideAgentUsage | null;
  /** The same reports, by the model each was for. */
  readonly calls: TurnCalls;
  stopRequested: boolean;
  /** The turn as ChatTurn snapshots (timeline switch on). */
  builder: OutsideTurnBuilder | null;
  pictureCount?: number;
  /** The person's answers on this turn's cards, by ask. */
  readonly answers: Map<string, "allow" | "deny">;
  /** The message on its way to the engine: settled once the engine took it, or could not. */
  sending?: Promise<void>;
  /** The turn is ending: whatever arrives meanwhile does not end it again. */
  ending?: boolean;
}

type Continuation = { content: string; allowed: ShareAllowed };

interface LiveChat {
  readingWindows?: Promise<void>;
  readonly stored: StoredChat;
  engine: OutsideAgentEngine | null;
  limited?: boolean;
  retiring?: Promise<ExitForMessages>;
  turn: LiveTurn | null;
  /** askId -> pendingId */
  readonly asks: Map<string, string>;
  /** The conversation is open in the CLI's own screen. */
  cli: { readonly close: () => void; readonly knownTurns: ReadonlySet<string> | null; readonly signingIn: boolean } | null;
  /** Opening or coming back is under way. */
  switching: boolean;
  /** Ended turns whose sub-agents still run (background agents), by child id. */
  readonly late: Map<string, OutsideTurnBuilder>;
}

/** Opens a chat's conversation in the CLI's own full screen, in a terminal tab. */
export type OpenInCli = (request: {
  readonly chat: string;
  readonly harness: OutsideAgentId;
  readonly cwd: string;
  readonly windowId: number;
  /** Runs once, when the tab ends (the CLI exited, the tab was closed, or `close` was called). */
  readonly onEnd: () => void;
} & ({ readonly agentSessionId: string; readonly choice: OutsideModelChoice | null } | { readonly login: TerminalLogin })) => Promise<{ readonly close: () => void }>;

export interface OutsideChatHostOptions {
  /** Pushes an IPC event to every window. */
  readonly push: (event: IpcEvent) => void;
  /** Makes the engine for a chat. Called on its first message. */
  readonly engine: (chat: {
    readonly review: ChatReview;
    /** Desktop's id for the chat (a Hermes Agent chat's home is named by it). */
    readonly sessionId: string;
    readonly harness: OutsideAgentId; readonly cwd: string; readonly agentSessionId: string | null;
    /** Rollback: continue `agentSessionId` only up to this point, as a new session. */
    readonly rewind?: OutsideRewindStart | null;
  }) => OutsideAgentEngine;
  /** Where the chats are kept (0600). Null keeps them in memory only. */
  readonly storePath: string | null;
  /** A chat the person deleted, after its agent stopped: what Desktop kept for it elsewhere goes too. */
  readonly removed?: (chat: { readonly sessionId: string; readonly harness: OutsideAgentId }) => void;
  readonly now?: () => Date;
  readonly log?: (line: string) => void;
  /** Opens the CLI's own screen. Absent: the chat cannot be opened there. */
  readonly openInCli?: OpenInCli;
  /** How long a model list is kept before the CLI is asked again. */
  readonly catalogTtlMs?: number;
  /** How long a turn whose agent stopped before it took the message waits for the send to say why (default 3 s). */
  readonly exitGraceMs?: number;
  /**
   * The timeline switch (AGENC_DESKTOP_TIMELINE=1): turns go to the renderer
   * as whole ChatTurn snapshots (`outside-turn` events) instead of Core-like
   * turn events. Off: exactly as before.
   */
  readonly timeline?: boolean;
  readonly planWindows?: (agent: "antigravity" | "hermes") => Promise<readonly PlanWindow[]>;
  /** How often growing text is sent with the timeline on. */
  readonly flushMs?: number;
  /** The agent's login may have changed: a turn said it is signed out, or a chat's login tab ended (the Agent list asks again). */
  readonly dshLogin?: (signedIn: boolean) => void;
  readonly signInChanged?: (harness: OutsideAgentId) => void;
}

export function isOutsideSessionId(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(OUTSIDE_SESSION_PREFIX) && value.length <= 128;
}

const PENDING_PREFIX = "oa-perm-";
/**
 * An ask its turn closed before the person answered (Stop, the agent's exit, a failure): a no for the
 * agent, and for the window a request that ended without an answer (`askEndedWithoutAnswer`), never "Denied".
 */
const ENDED_UNANSWERED: PermissionDecisionPayload = { behavior: "deny", reason: "This turn ended before you answered." };
export function isOutsidePendingId(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(PENDING_PREFIX);
}

import { restartFailed, sendOnce } from "../claudeMessages.js";
import type { ChatReview } from "../launcher.js";
import { chatWallet, LOST, NO_COMMANDS, SEND_ONLY, type Entry } from "../../chatWallet.js";
import { askOnly, requiresAsk, type MessageSessionControls } from "../../messageSessions.js";
import { MessageChat, takeComposerRequest, type ComposerRequest } from "../../messageChat.js";

export class OutsideChatHost {
  readonly #messageChat = new MessageChat();
  #messages?: MessageSessionControls;
  setMessagesControls(controls: MessageSessionControls) { this.#messages = controls; }

  messageInfo(id: string) {
    const chat = this.#chats.get(id);
    if (!chat || chat.cli || chat.switching) return;
    const info = this.#sessionInfo(chat);
    // Hermes and Gemini have no Desktop permission picker. Their normal
    // chat mode is still bound to the same wall and the same turn.
    return { ...info, permissionMode: info.permissionMode ?? "default" };
  }

  messageTurn(id: string) {
    const chat = this.#chats.get(id);
    if (!chat || chat.cli || chat.switching) return false;
    if (!chat.turn) return;
    if (chat.turn.stopRequested || chat.turn.operationId.startsWith("oa-agent-")) return false;
    return chat.turn.operationId;
  }

  messageGoal(id: string): string | undefined {
    const turn = this.#chats.get(id)?.turn;
    if (turn && turn.phase !== "submitting" && !turn.ending && this.messageTurn(id)) return this.#messageChat.goal(turn.composer);
  }

  showMessageReply(id: string, text: string, idlePaused?: boolean): void {
    if (this.#messages?.holds(id) && this.messageTurn(id) === undefined) this.#messageChat.show(id, text, idlePaused);
  }

  #disposed = false;
  readonly #chats = new Map<string, LiveChat>();
  readonly #pending = new Map<string, {
    sessionId: string; askId: string; permission: PendingPermission; decision?: PermissionDecisionPayload;
    /** A card from the Market server answers the waiting call directly. */
    finish?: (yes: boolean) => void;
    unwatch?: () => void;
  }>();
  readonly #options: OutsideChatHostOptions;
  #saveTimer: NodeJS.Timeout | null = null;
  readonly #catalogs = new Map<string, { at: number; catalog: OutsideModelCatalog }>();

  constructor(options: OutsideChatHostOptions) {
    this.#options = options;
    for (const stored of this.#load()) {
      chatWallet.remember(stored.sessionId, stored.createdAt, stored.walletMark);
      this.#chats.set(stored.sessionId, { stored, engine: null, turn: null, asks: new Map(), cli: null, switching: false, late: new Map() });
    }
    if (options.storePath !== null) {
      chatWallet.saveRecords = (ids, mark) => {
        const previous = new Map<StoredChat, Entry | undefined>();
        for (const id of ids) {
          const chat = this.#chats.get(id);
          if (!chat) continue;
          previous.set(chat.stored, chat.stored.walletMark);
          chat.stored.walletMark = mark;
        }
        if (!previous.size || this.#flush(true)) return true;
        for (const [stored, prior] of previous) stored.walletMark = prior;
        return false;
      };
      let updated = false;
      for (const { stored } of this.#chats.values()) {
        const mark = chatWallet.state(stored.sessionId);
        if ((mark === "messages" || mark === "wallet" || mark === "lost") && stored.walletMark !== mark) {
          stored.walletMark = mark;
          updated = true;
        }
      }
      if (updated) this.#flush(true);
    }
  }

  #now(): Date { return this.#options.now?.() ?? new Date(); }

  #visibleChats(): LiveChat[] {
    return [...this.#chats.values()].filter(chat => this.#options.timeline || !chat.stored.harness.startsWith("acp:"));
  }

  /** The chats as sessions, for the sidebar and the session list. */
  sessions(): SessionInfo[] {
    return this.#visibleChats().map(chat => this.#sessionInfo(chat));
  }

  chats(): OutsideChatInfo[] {
    return this.#visibleChats().map(chat => ({ sessionId: chat.stored.sessionId, harness: chat.stored.harness }));
  }

  /** The folders Claude Code already ran in for one of these chats. */
  claudeFolders(): string[] {
    return [...this.#chats.values()].filter(({ stored }) => stored.harness === "claude-code" && stored.agentSessionId !== null)
      .map(({ stored }) => stored.cwd);
  }

  owns(sessionId: unknown): boolean {
    const chat = typeof sessionId === "string" ? this.#chats.get(sessionId) : undefined;
    return chat !== undefined && (this.#options.timeline === true || !chat.stored.harness.startsWith("acp:"));
  }

  ownsPending(pendingId: unknown): boolean {
    return typeof pendingId === "string" && this.#pending.has(pendingId);
  }

  harnessOf(sessionId: string): OutsideAgentId | null {
    return this.#chats.get(sessionId)?.stored.harness ?? null;
  }

  #sessionInfo(chat: LiveChat): SessionInfo {
    const { stored } = chat;
    chatWallet.remember(stored.sessionId, stored.createdAt);
    const limited = chatWallet.state(stored.sessionId) === "messages";
    return {
      sessionId: stored.sessionId,
      cwd: stored.cwd,
      status: "active",
      createdAt: stored.createdAt,
      lastActiveAt: stored.lastActiveAt,
      objective: agentLabel(stored.harness),
      // The agent's own title, as Core's is read: the renderer puts it over the one cut from the first message.
      ...(this.#options.timeline && typeof stored.title === "string" && stored.title.length > 0 ? { title: stored.title } : {}),
      outsideAgent: stored.harness,
      ...(this.#options.timeline && hasChatMode(stored.harness) ? { permissionMode: !limited && validMode(stored.permissionMode) ? stored.permissionMode : "default" } : {}),
      ...(stored.model !== null ? { model: stored.model } : {}),
      outsideChat: this.#state(chat),
    };
  }

  #state(chat: LiveChat): OutsideChatState {
    const { stored } = chat;
    return {
      ...(this.#options.timeline && stored.commands !== undefined ? { commandsSeq: this.#commandsSeq.get(stored.sessionId) ?? 1 } : {}),
      ...(this.#options.timeline && stored.contextUsage ? { contextUsage: stored.contextUsage } : {}),
      ...(this.#options.timeline && chat.stored.planWindows?.length ? { planWindows: chat.stored.planWindows } : {}),
      ...(this.#options.timeline ? { usage: chatUsage(this.#ledgerOf(chat), chat.turn?.calls ?? null) } : {}),
      reportedModel: stored.model,
      reportedEffort: stored.effort ?? null,
      ...(this.#options.timeline && typeof stored.speed === "string" ? { reportedSpeed: stored.speed } : {}),
      ...(this.#options.timeline && chat.stored.planWindows?.length && (stored.resetCredits ?? 0) > 0 ? { limitResets: stored.resetCredits } : {}),
      pick: stored.pick ?? null,
      pickPending: stored.pickPending === true,
      hasConversation: stored.agentSessionId !== null,
      openInCli: chat.cli !== null,
      ...(chat.cli?.signingIn ? { signingIn: true } : {}),
      ...(typeof stored.note === "string" && stored.note.length > 0 ? { note: stored.note } : {}),
    };
  }

  /** How often each chat's list changed since the app started, so the renderer asks for it again. */
  readonly #commandsSeq = new Map<string, number>();

  /** The agent's own commands for this chat, as it last listed them (timeline switch on); null until it has. */
  commands(sessionId: string): readonly OutsideCommand[] | null {
    const chat = this.#chats.get(sessionId);
    return this.#options.timeline && chat !== undefined && chatWallet.state(sessionId) !== "messages" ? chat.stored.commands ?? null : null;
  }

  /** The first message the person sent in this chat (its first 4,000 characters), or null when there is none. */
  firstMessage(sessionId: string): string | null {
    const entry = this.#chats.get(sessionId)?.stored.entries.find(item => item.role === "user");
    return entry === undefined ? null : entry.text.slice(0, 4000);
  }

  state(sessionId: string): OutsideChatState | null {
    const chat = this.#chats.get(sessionId);
    return chat === undefined ? null : this.#state(chat);
  }

  /**
   * The context window of the model this chat's next turn runs on, as a CLI
   * reported it: this chat's own report while its model stays, else the latest
   * report from another chat on the same agent and model. Null when none did.
   */
  contextWindow(sessionId: string): number | null {
    const chat = this.#chats.get(sessionId);
    if (chat === undefined) return null;
    const window = (candidate: LiveChat) => candidate.stored.contextUsage?.window ?? 0;
    if (window(chat) > 0 && chat.stored.model !== null && chat.stored.pickPending !== true) return window(chat);
    const model = this.#nextModel(chat);
    if (model === null) return null;
    const reported = [...this.#chats.values()]
      .filter(candidate => candidate.stored.harness === chat.stored.harness && candidate.stored.model === model && window(candidate) > 0)
      .sort((a, b) => b.stored.lastActiveAt.localeCompare(a.stored.lastActiveAt))[0];
    return reported === undefined ? null : window(reported);
  }

  /** The model the chat's next turn runs on, by the CLI's full name where its list gives one. */
  #nextModel(chat: LiveChat): string | null {
    const catalog = this.#catalogs.get(this.#catalogKey(chat))?.catalog;
    const pick = chat.stored.pick?.model ?? null;
    if (pick !== null) return findOutsideModel(catalog, pick)?.resolvedModel ?? pick;
    return chat.stored.model ?? catalog?.defaultModel?.resolvedModel ?? null;
  }

  /** The chat's usage sums; a chat saved before they were kept gets them from its old totals once. */
  #ledgerOf(chat: LiveChat): UsageLedger {
    const { stored } = chat;
    if (!validLedger(stored.ledger)) {
      try { stored.ledger = seedLedger(stored.usage, stored.turnResults, stored.turns); } catch (problem) {
        // A damaged record: count from here on rather than fail the chat.
        this.#options.log?.(`outside chat: could not read the chat's earlier usage: ${problem instanceof Error ? problem.message : String(problem)}`);
        stored.ledger = emptyLedger();
      }
    }
    return stored.ledger;
  }

  #catalogKey(chat: LiveChat): string {
    // The options an ACP agent offers can depend on this chat's project and mode.
    const { harness } = chat.stored;
    return this.#options.timeline && harness !== "claude-code" && harness !== "codex" && harness !== "pi"
      ? chat.stored.sessionId : harness;
  }

  /** The models and efforts this chat's CLI offers, asked of the CLI (kept a few minutes). */
  async models(sessionId: string): Promise<OutsideModelCatalog> {
    const chat = this.#require(sessionId);
    const harness = chat.stored.harness;
    if (this.#options.timeline && chat.switching) throw new Error("The chat is still switching.");
    if (this.#options.timeline && harness === "codex" && chat.cli === null) {
      void this.#engineFor(chat).refreshLimits?.();
    }
    const key = this.#catalogKey(chat);
    const cached = this.#catalogs.get(key);
    const ttl = this.#options.catalogTtlMs ?? 5 * 60_000;
    // Only reuse a list supplied by the CLI. A fallback can change on the next turn.
    if (cached?.catalog.source === "cli" && this.#now().getTime() - cached.at < ttl) {
      this.#refreshCommandWindows(chat);
      return cached.catalog;
    }
    if (chat.cli !== null) throw new Error(`This conversation is open in ${agentLabel(harness)}'s own screen.`);
    // Hermes can answer even when its ACP session is unavailable.
    if (harness === "hermes") this.#refreshCommandWindows(chat);
    const catalog = await this.#engineFor(chat).models();
    if (harness === "antigravity") this.#refreshCommandWindows(chat);
    if (!this.#options.timeline) {
      const { capabilities: _flags, ...legacy } = catalog;
      if (legacy.source === "cli") this.#catalogs.set(key, { at: this.#now().getTime(), catalog: legacy });
      return legacy;
    }
    const reported = { ...catalog, capabilities: catalog.capabilities ?? { setModel: catalog.models.length > 0,
      setEffort: (catalog.defaultModel?.efforts.length ?? 0) > 0 || catalog.models.some(model => model.efforts.length > 0) } };
    this.#catalogs.set(key, { at: this.#now().getTime(), catalog: reported });
    return reported;
  }

  #refreshCommandWindows(chat: LiveChat): void {
    const harness = chat.stored.harness;
    // An Antigravity ACP session has already passed that CLI's sign-in check.
    const canReadAccount = harness === "hermes" || (harness === "antigravity" && chat.stored.agentSessionId !== null);
    if (this.#options.timeline && canReadAccount && !chat.cli && !chat.readingWindows && this.#options.planWindows) {
      chat.readingWindows = this.#options.planWindows(harness).catch(() => []).then(windows => {
        if (chat.cli || chat.switching || this.#chats.get(chat.stored.sessionId) !== chat) return;
        chat.stored.planWindows = windows;
        this.#save();
        this.#pushSessions();
      }).finally(() => { delete chat.readingWindows; });
    }
  }

  /**
   * The person's model and effort for this chat. Kept with the chat and used
   * from the next message on; a turn under way finishes on what it started with.
   */
  pick(sessionId: string, choice: OutsideModelChoice | null): OutsideChatActionResult {
    const chat = this.#chats.get(sessionId);
    if (chat === undefined) return { ok: false, message: "This chat is gone." };
    const model = choice?.model ?? null;
    const effort = choice?.effort ?? null;
    const speed = choice?.speed ?? null;
    if ((model !== null && safeCliName(model) === null) || (effort !== null && safeCliName(effort) === null)
      || (speed !== null && safeCliName(speed) === null)) {
      return { ok: false, message: "That model or effort is not one this agent offers." };
    }
    const catalog = this.#catalogs.get(this.#catalogKey(chat))?.catalog;
    if ((model !== null && catalog?.capabilities?.setModel === false) || (effort !== null && catalog?.capabilities?.setEffort === false)) {
      return { ok: false, message: "This agent does not offer that setting." };
    }
    if (catalog !== undefined && catalog.source === "cli") {
      const option = model !== null ? catalog.models.find(entry => entry.id === model) : undefined;
      if (model !== null && option === undefined) return { ok: false, message: `That model is not in ${agentLabel(chat.stored.harness)}'s list.` };
      const efforts = option?.efforts ?? findOutsideModel(catalog, chat.stored.model)?.efforts
        ?? (model === null ? catalog.defaultModel?.efforts : undefined);
      // A model that lists no efforts (Claude Code's haiku 4.5) takes none.
      if (effort !== null && efforts !== undefined && !efforts.includes(effort) && (efforts.length > 0 || option !== undefined)) {
        return { ok: false, message: "That effort is not offered for this model." };
      }
      // A speed only where the CLI lists it for the model the next message uses.
      const speeds = option?.speeds ?? (model === null ? findOutsideModel(catalog, chat.stored.model)?.speeds ?? catalog.defaultModel?.speeds : undefined);
      if (speed !== null && speeds?.some(entry => entry.id === speed) !== true) {
        return { ok: false, message: "That speed is not offered for this model." };
      }
    } else if (speed !== null) {
      return { ok: false, message: "That speed is not offered for this model." };
    }
    const next: OutsideModelChoice | null = model === null && effort === null && speed === null ? null
      : { model, effort, ...(speed !== null ? { speed } : {}) };
    chat.stored.pick = next;
    chat.stored.pickPending = true;
    chat.engine?.setChoice(next);
    this.#save();
    this.#pushSessions();
    return { ok: true };
  }

  /**
   * Uses one of the account's usage limit resets, when the CLI counted one
   * for it (Codex). The person asked for it in the picker; the CLI then says
   * what happened, and the limits are read again.
   */
  async resetLimit(sessionId: string): Promise<OutsideLimitResetResult> {
    const chat = this.#chats.get(sessionId);
    if (chat === undefined) return { ok: false, message: "This chat is gone." };
    const label = agentLabel(chat.stored.harness);
    if (chat.cli !== null) return { ok: false, message: `This conversation is open in ${label}'s own screen.` };
    const engine = this.#engineFor(chat);
    if (!this.#options.timeline || engine.resetLimit === undefined || (chat.stored.resetCredits ?? 0) <= 0) {
      return { ok: false, message: `${label} has no reset to use.` };
    }
    try {
      return { ok: true, outcome: await engine.resetLimit() };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : `${label} could not reset the limit.` };
    }
  }

  /**
   * Ends the chat's process and opens the same conversation in the CLI's own
   * screen. Only one of the two runs at a time.
   */
  async openInCli(sessionId: string, windowId: number, signInTurn?: string): Promise<OutsideChatActionResult> {
    const chat = this.#chats.get(sessionId);
    if (chat === undefined) return { ok: false, message: "This chat is gone." };
    if (chatWallet.refused(sessionId, "wallet")) return { ok:false, message:NO_COMMANDS };
    const signingIn = signInTurn !== undefined;
    if (signingIn) {
      const last = chat.stored.turns?.at(-1);
      if (!this.#options.timeline || last?.id !== signInTurn || last.end?.state !== "failed"
        || last.end.code !== OUTSIDE_AUTH_REQUIRED || !last.end.canSignIn) return { ok: false, message: "Sign-in unavailable." };
    } else if (!opensOwnScreen(chat.stored.harness)) return { ok: false, message: "No resume command." };
    const label = agentLabel(chat.stored.harness);
    const open = this.#options.openInCli;
    if (open === undefined) return { ok: false, message: `This chat cannot be opened in ${label} here.` };
    if (chat.cli !== null) return { ok: true };
    if (chat.switching) return { ok: false, message: "One moment, the chat is still switching." };
    if (chat.turn !== null) return { ok: false, message: `${label} is still answering. Wait for it, or stop it first.` };
    const agentSessionId = chat.stored.agentSessionId;
    this.#messages?.close(chat.stored.sessionId);
    chat.switching = true;
    try {
      let target: { login: TerminalLogin } | { agentSessionId: string; choice: OutsideModelChoice | null };
      if (signingIn) {
        const known = builtinLogin(chat.stored.harness);
        const login = known ?? await this.#engineFor(chat).readTerminalLogin?.();
        if (!login) return { ok: false, message: "This agent has no terminal sign-in." };
        target = { login };
      } else {
        if (agentSessionId === null) return { ok: false, message: `Send a first message, then this conversation can open in ${label}.` };
        target = { agentSessionId, choice: chat.stored.pick ?? null };
      }
      // What the CLI holds now, so the chat can tell later what was added in its own screen.
      let knownTurns: ReadonlySet<string> | null = null;
      if (!signingIn && chat.stored.harness === "codex") {
        try {
          const engine = this.#engineFor(chat);
          knownTurns = new Set((await engine.history?.() ?? []).map(turn => turn.turnId));
        } catch (error) {
          this.#options.log?.(`outside chat: could not read the thread before opening it: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const engine = chat.engine;
      chat.engine = null;
      delete chat.stored.contextUsage;
      delete chat.stored.planWindows;
      delete chat.stored.resetCredits;
      await engine?.stop();
      let ended = false;
      let opened: { close: () => void } | null = null;
      const onEnd = (): void => {
        if (ended) return;
        ended = true;
        void this.#cliEnded(chat);
      };
      chat.cli = { close: () => opened?.close(), knownTurns, signingIn };
      try {
        opened = await open({ chat: sessionId, harness: chat.stored.harness, cwd: chat.stored.cwd, ...target, windowId, onEnd });
      } catch (error) {
        chat.cli = null;
        ended = true;
        this.#pushSessions();
        return { ok: false, message: error instanceof Error ? error.message : `${label} could not be opened.` };
      }
      if (ended) return { ok: true };
      chat.stored.note = null;
      this.#save();
      this.#pushSessions();
      return { ok: true };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : `${label} could not be opened.` };
    } finally {
      chat.switching = false;
    }
  }

  /** "Back to chat": ends the CLI's own screen; the chat catches up when the tab has ended. */
  backToChat(sessionId: string): OutsideChatActionResult {
    const chat = this.#chats.get(sessionId);
    if (chat === undefined) return { ok: false, message: "This chat is gone." };
    if (chat.cli === null) return { ok: true };
    try { chat.cli.close(); } catch (error) {
      this.#options.log?.(`outside chat: could not close the terminal: ${error instanceof Error ? error.message : String(error)}`);
      void this.#cliEnded(chat);
    }
    return { ok: true };
  }

  /**
   * The agent's own login ended outside any chat (the Agent list's Sign in): its idle chats end their CLI, and the
   * next message starts it again on the same conversation, reading what the login saved. A chat with a turn, a
   * background sub-agent or its CLI's own screen open keeps its process.
   */
  async afterSignIn(harness: OutsideAgentId): Promise<void> {
    for (const chat of this.#chats.values()) {
      if (chat.stored.harness !== harness || chat.engine === null || chat.turn !== null || chat.switching || chat.cli !== null
        || chat.late.size > 0) continue;
      this.#catalogs.delete(this.#catalogKey(chat));
      await this.#retireEngine(chat);
    }
  }

  /** The CLI's own screen ended: catch up with what happened there, then take messages again. */
  async #cliEnded(chat: LiveChat): Promise<void> {
    const cli = chat.cli;
    if (cli === null) return;
    const label = agentLabel(chat.stored.harness);
    this.#messages?.close(chat.stored.sessionId);
    chat.switching = true;
    try {
      // Login opens no conversation. Retry starts a fresh process and lets the CLI check its own credentials.
      if (cli.signingIn) {
        this.#catalogs.delete(this.#catalogKey(chat));
        this.#options.signInChanged?.(chat.stored.harness);
        return;
      }
      let note = `The conversation went on in ${label}'s own screen. Your next message continues it.`;
      // Turns there are not counted here: unless the CLI says none were made, the sums are a lower bound.
      let uncounted = true;
      const engine = chat.stored.harness === "codex" ? this.#engineFor(chat) : null;
      if (engine?.history !== undefined && cli.knownTurns !== null) {
        try {
          const added = (await engine.history()).filter(turn => !cli.knownTurns!.has(turn.turnId));
          const count = this.#appendHistory(chat, added);
          uncounted = count > 0;
          this.#ledgerOf(chat).turns += count;
          note = count === 0
            ? `Back from ${label}'s own screen. Nothing new was said there.`
            : `Caught up with ${count === 1 ? "1 turn" : `${count} turns`} from ${label}'s own screen.`;
        } catch (error) {
          this.#options.log?.(`outside chat: could not read the thread back: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (uncounted) this.#ledgerOf(chat).uncounted = true;
      chat.stored.note = note;
    } finally {
      chat.cli = null;
      chat.switching = false;
      chat.stored.lastActiveAt = this.#now().toISOString();
      this.#save();
      this.#pushSessions();
    }
  }

  /** Turns made in the CLI's own screen, added to the transcript as they were said. */
  #appendHistory(chat: LiveChat, turns: readonly { turnId: string; userTexts: readonly string[]; agentTexts: readonly string[] }[]): number {
    let count = 0;
    for (const turn of turns) {
      if (turn.userTexts.length === 0 && turn.agentTexts.length === 0) continue;
      count += 1;
      const turnId = `oa-cli-${turn.turnId}`.slice(0, 200);
      turn.userTexts.forEach((text, index) => {
        const id = `${turnId}:user:${index}`;
        this.#appendEntry(chat, { id, role: "user", text, ...this.#identity(chat, id), turnId });
      });
      turn.agentTexts.forEach((text, index) => {
        const id = `${turnId}:agent:${index}`;
        this.#appendEntry(chat, { id, role: "assistant", text, ...this.#identity(chat, id), turnId });
      });
    }
    if (count > 0) this.#options.push({ kind: "transcript-updated", snapshot: this.transcript(chat.stored.sessionId) });
    if (count > 0 && this.#options.timeline === true) {
      // The timeline's store learns the caught-up turns as whole turns too.
      for (const turn of this.turns(chat.stored.sessionId).filter(candidate => candidate.id.startsWith("oa-cli-"))) {
        const { parts, ...head } = turn;
        this.#options.push({ kind: "outside-turn", sessionId: chat.stored.sessionId, turn: head, order: parts.map(part => part.id), parts });
      }
    }
    return count;
  }

  setPermissionMode({ sessionId, mode }: SetSessionPermissionRequest) {
    if (chatWallet.state(sessionId) === "messages" && mode !== "default")
      return { applied: false, summary: "This chat stays in Ask mode for Messages." };
    if (requiresAsk(this.#messages, sessionId, mode)) return askOnly;
    const chat = this.#require(sessionId);
    if (!this.#options.timeline || !hasChatMode(chat.stored.harness)) return { applied: false, summary: "This chat uses your own agent's settings." };
    if (!validMode(mode)) return { applied: false, summary: "Unknown permission mode." };
    if (!takesMode(chat.stored.harness, mode)) return { applied: false, summary: `${agentLabel(chat.stored.harness)} has no such setting.` };
    if (chat.turn || chat.cli || chat.switching) return { applied: false, summary: "Change permissions when this chat is idle." };
    // Plan mode, from the chip or the "+": remember what the chat was on, to go back to when it ends.
    const previous = validMode(chat.stored.permissionMode) ? chat.stored.permissionMode : "default";
    if (mode === "plan" && previous !== "plan") this.#beforeModes.set(sessionId, previous);
    else if (mode !== "plan") this.#beforeModes.delete(sessionId);
    if (chat.stored.harness === "dsh" && mode !== previous) {
      void this.#retireEngine(chat);
      resetDshSession(chat.stored);
    }
    chat.stored.permissionMode = mode;
    chat.engine?.setPermissionMode?.(mode);
    this.#save();
    this.#pushSessions();
    return { applied: true, summary: "Permissions updated." };
  }

  /**
   * Claude Code's plan was approved, which ends its plan mode: the chat goes back to the mode it had before (its
   * usual one when that is not known), and the engine answers the plan with that mode, so the chip and the CLI agree.
   */
  #leavePlan(chat: LiveChat): void {
    if (!this.#options.timeline || chat.stored.harness !== "claude-code") return;
    const sessionId = chat.stored.sessionId;
    const now = validMode(chat.stored.permissionMode) ? chat.stored.permissionMode : "default";
    const next = now === "plan" ? this.#beforeModes.get(sessionId) ?? "default" : now;
    this.#beforeModes.delete(sessionId);
    chat.engine?.setPermissionMode?.(next);
    if (next === now) return;
    chat.stored.permissionMode = next;
    this.#save();
    this.#pushSessions();
  }

  /** What each chat was on before its agent's plan permission mode was picked as a mode, to go back to. */
  readonly #beforeModes = new Map<string, PermissionMode>();

  /** The agent's own modes for this chat (its plan mode, its session modes), asked of the agent. Switch on only. */
  async modes(sessionId: string): Promise<OutsideChatModes> {
    const chat = this.#require(sessionId);
    if (!this.#options.timeline || chat.cli !== null || chat.switching || chatWallet.state(sessionId) === "messages") return NO_OUTSIDE_MODES;
    const engine = this.#engineFor(chat);
    return engine.modes ? await engine.modes() : NO_OUTSIDE_MODES;
  }

  /**
   * One of the agent's own modes for the chat's next message (null: the
   * agent's usual way), through the agent's own mechanism. Only a mode the
   * agent offers. A permission mode (Claude Code's plan) is the chat's
   * permission mode, which the chip shows; any other is kept with the chat.
   */
  async setMode(sessionId: string, id: string | null): Promise<OutsideChatActionResult> {
    const chat = this.#chats.get(sessionId);
    if (chat === undefined) return { ok: false, message: "This chat is gone." };
    const label = agentLabel(chat.stored.harness);
    const offered = await this.modes(sessionId).catch(() => NO_OUTSIDE_MODES);
    if (id === null ? !offered.toggles : !offered.modes.some(mode => mode.id === id)) return { ok: false, message: `${label} does not offer that mode.` };
    if (offered.asPermission === true) {
      const mode = id ?? this.#beforeModes.get(sessionId) ?? "default";
      if (!validMode(mode)) return { ok: false, message: `${label} does not offer that mode.` };
      const result = this.setPermissionMode({ sessionId, mode });
      return result.applied ? { ok: true } : { ok: false, message: result.summary };
    }
    if (this.#messages?.holds(sessionId)) return { ok: false, message: askOnly.summary };
    chat.stored.mode = id;
    chat.engine?.setMode?.(id);
    this.#save();
    return { ok: true };
  }

  /**
   * A new chat with this agent, in this project. Nothing starts until its first message. A permission mode the
   * agent has no setting for (Edits or Plan for Grok Build) starts it on Ask, never on something wider. A chat with
   * no project passes a function instead of a folder: it makes the chat's own folder from the chat's id
   * (privateChats.ts), before the chat is kept.
   */
  create(request: { harness: OutsideAgentId; cwd: string | ((chat: string) => string); permissionMode?: unknown }): SessionInfo {
    const now = this.#now().toISOString();
    const sessionId = `${OUTSIDE_SESSION_PREFIX}${randomUUID()}`;
    const cwd = typeof request.cwd === "function" ? request.cwd(sessionId) : request.cwd;
    const stored: StoredChat = {
      sessionId, harness: request.harness, cwd,
      ...(this.#options.timeline && hasChatMode(request.harness) && validMode(request.permissionMode) && takesMode(request.harness, request.permissionMode)
        ? { permissionMode: request.permissionMode } : {}),
      createdAt: now, lastActiveAt: now, agentSessionId: null, model: null, entries: [], turnResults: [], sequence: 0,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, costTurns: 0, turns: 0, reported: false }, ledger: emptyLedger(),
    };
    const chat: LiveChat = { stored, engine: null, turn: null, asks: new Map(), cli: null, switching: false, late: new Map() };
    this.#chats.set(stored.sessionId, chat);
    this.#trim();
    this.#save();
    this.#pushSessions();
    return this.#sessionInfo(chat);
  }

  /** Sessions changed: the caller merges these with the daemon's. */
  #pushSessions(): void {
    this.#onSessionsChanged?.();
  }
  #onSessionsChanged: (() => void) | null = null;
  onSessionsChanged(listener: () => void): void { this.#onSessionsChanged = listener; }

  transcript(sessionId: string): TranscriptSnapshot {
    const chat = this.#require(sessionId);
    const { stored } = chat;
    return {
      schemaVersion: 2,
      sessionId,
      asOfSequence: stored.sequence,
      entries: stored.entries,
      turnResults: stored.turnResults,
      ...(chat.turn !== null ? { activeTurn: { turnId: chat.turn.turnId, clientMessageId: chat.turn.clientMessageId } } : {}),
    };
  }

  usage(sessionId: string): UsageInfo | null {
    const chat = this.#chats.get(sessionId);
    if (chat === undefined || !chat.stored.usage.reported) return null;
    return usageInfo(chat.stored.usage);
  }

  async acceptsImages(sessionId: string): Promise<boolean> {
    if (!this.#options.timeline || chatWallet.state(sessionId) === "messages") return false;
    const chat = this.#require(sessionId);
    if (chat.cli || chat.switching) return false;
    const engine = this.#engineFor(chat);
    return engine.acceptsImages ? engine.acceptsImages() : ["claude-code", "codex"].includes(engine.harness);
  }

  async prompt(request: PromptRequest, input?: OutsideInput, context?: string,
      continuation?: Continuation): Promise<PromptAdmission> {
    const chat = this.#chats.get(request.sessionId);
    const base = { operationId: request.operationId, clientMessageId: request.clientMessageId };
    if (chat === undefined) return { accepted: false, ...base, code: "INVALID_REQUEST", message: "This chat is gone." };
    chatWallet.remember(chat.stored.sessionId, chat.stored.createdAt);
    const mark = chatWallet.state(request.sessionId);
    const limited = mark === "messages";
    if (mark === "lost" || mark === "unavailable" || this.#disposed || (continuation && !limited))
      return { accepted: false, ...base, code: "INVALID_REQUEST", message: LOST };
    if (limited && chat.stored.harness !== "claude-code")
      return { accepted: false, ...base, code: "INVALID_REQUEST", message: sendOnce };
    if (limited && (input || request.imageAttachments?.length || request.textAttachments?.length))
      return { accepted: false, ...base, code: "INVALID_REQUEST", message: NO_COMMANDS };
    if (typeof request.content !== "string" || request.content.trim().length === 0) {
      return { accepted: false, ...base, code: "INVALID_REQUEST", message: "Write a message first." };
    }
    if ((request.imageAttachments?.length || request.textAttachments?.length) && (!this.#options.timeline || !input)) {
      return { accepted: false, ...base, code: "INVALID_REQUEST", message: `Pictures cannot be sent to ${agentLabel(chat.stored.harness)} from here yet.` };
    }
    if (input && !await this.acceptsImages(request.sessionId)) {
      return { accepted: false, ...base, code: "INVALID_REQUEST", message: "This agent or model cannot accept pictures." };
    }
    if (input && chatWallet.state(request.sessionId) !== mark)
      return { accepted: false, ...base, code: "INVALID_REQUEST", message: NO_COMMANDS };
    if (this.#chats.get(request.sessionId) !== chat) {
      return { accepted: false, ...base, code: "INVALID_REQUEST", message: "This chat is gone." };
    }
    if (chat.cli !== null || chat.switching) {
      return { accepted: false, ...base, code: "INVALID_REQUEST",
        message: `This conversation is open in ${agentLabel(chat.stored.harness)}'s own screen. Go back to the chat first.` };
    }
    if (chat.turn !== null) {
      return { accepted: false, ...base, code: "TURN_IN_PROGRESS", message: `${agentLabel(chat.stored.harness)} is still answering.`, activeOperationId: chat.turn.operationId };
    }
    const now = this.#now();
    const turn: LiveTurn = {
      composer: takeComposerRequest(request),
      ...base, turnId: `oa-turn-${randomUUID()}`, startedAt: now.toISOString(), startedMs: now.getTime(),
      phase: "submitting", permissionIds: new Set(), messages: new Map(), usage: null, calls: newTurnCalls(), stopRequested: false,
      builder: null, answers: new Map(),
    };
    chat.turn = turn;
    this.#messages?.starting?.(request.sessionId, !!turn.composer);
    if (typeof chat.stored.note === "string") { chat.stored.note = null; this.#pushSessions(); }
    this.#pushTurnState(chat);
    if (context && chat.stored.seed == null) chat.stored.seed = context;
    // Rollback: where this turn starts, so the chat can be taken back to before it.
    const point: RewindPoint = { clientMessageId: request.clientMessageId, agentSessionId: chat.stored.agentSessionId,
      anchor: chat.stored.anchor ?? null, seed: chat.stored.seed ?? null };
    chat.stored.points = [...(chat.stored.points ?? []).filter(candidate => candidate.clientMessageId !== point.clientMessageId), point].slice(-MAX_TURNS);
    // Pictures and files travel as the engine's own input; the seed still comes first.
    const text = input ? input.text : request.content;
    // One of the agent's own commands runs only as the whole message: the earlier conversation waits for the next one.
    const seed = !limited && this.#options.timeline && listedCommand(chat.stored.commands, text) !== null ? null : chat.stored.seed ?? null;
    // Outside agents take no verbosity setting, so nothing is added to the person's words.
    const sent = continuation ? text + "\n" + continuation.content : [seed, text].filter(Boolean).join("\n\n");
    // The person's message is part of the conversation from now on.
    const userEntry: TranscriptEntry = { id: `user-${request.clientMessageId}`, role: "user", text: request.content,
      ...this.#identity(chat, `user-${request.clientMessageId}`), turnId: turn.turnId, clientMessageId: request.clientMessageId };
    this.#appendEntry(chat, userEntry);
    if (this.#options.timeline === true) turn.builder = this.#builderFor(chat, turn, userEntry.id, request.content);
    this.#pushEvent(chat, { type: "user_message_committed", text: request.content, eventId: userEntry.eventId!, sequence: userEntry.sequence!,
      turnId: turn.turnId, clientMessageId: request.clientMessageId, messageId: userEntry.id });
    const fail = (error: unknown) => {
      if (chat.turn !== turn) return;
      if (limited || (error instanceof Error && error.message === SEND_ONLY)) this.#messages?.close(chat.stored.sessionId);
      if (continuation) error = new Error(restartFailed);
      this.#finishTurn(chat, "failed", error instanceof Error ? error.message : `${agentLabel(chat.stored.harness)} could not be started.`,
        error instanceof OutsideAuthRequired ? "auth" : undefined);
    };
    try {
      // The model picker can have prestarted an unrestricted engine before
      // a copy inherited its mark. Never write the copied seed to that pipe.
      if (limited && chat.engine && !chat.limited) this.#retireForMessages(chat, chat.engine);
      if (chat.retiring) {
        const exit = await chat.retiring;
        if (exit !== "unconfirmed") delete chat.retiring;
        if (exit !== "stopped") throw new Error(restartFailed);
      }
      if (chat.turn !== turn || turn.stopRequested || this.#disposed) throw new Error(restartFailed);
      const engine = this.#engineFor(chat);
      const allowed: ShareAllowed = delivering => !this.#disposed && chat.turn === turn && !turn.stopRequested &&
        chat.engine === engine && chatWallet.state(request.sessionId) === "messages" && (continuation?.allowed(delivering) ?? true);
      turn.sending = limited && (continuation || seed) ? engine.send(sent, undefined, allowed)
        : input ? engine.send(sent, input) : engine.send(sent);
      void turn.sending.then(() => {
        if (seed !== null && chat.stored.seed === seed) { chat.stored.seed = null; this.#save(); }
        if (chat.turn === turn && turn.phase === "submitting") { turn.phase = "streaming"; this.#pushTurnState(chat); }
      }, fail);
    } catch (error) { fail(error); }
    return { accepted: true, ...base, acceptedAt: turn.startedAt };
  }

  /**
   * Rollback: takes the chat back to before the person's message
   * `clientMessageId`. Claude Code and Codex continue their own session up to
   * that point as a new session (the old one stays, so this can be undone);
   * other agents start a new session that gets the transcript up to that point
   * with the next message.
   */
  async rewind(sessionId: string, clientMessageId: string): Promise<{ ok: boolean; conversation: "rewound" | "seeded"; message?: string }> {
    const chat = this.#chats.get(sessionId);
    if (chat === undefined) return { ok: false, conversation: "seeded", message: "This chat is gone." };
    const label = agentLabel(chat.stored.harness);
    if (chat.turn !== null) return { ok: false, conversation: "seeded", message: `${label} is still answering.` };
    if (chat.cli !== null || chat.switching) return { ok: false, conversation: "seeded", message: `This conversation is open in ${label}'s own screen.` };
    const { stored } = chat;
    const index = stored.entries.findIndex(entry => entry.role === "user" && entry.clientMessageId === clientMessageId);
    if (index < 0) return { ok: false, conversation: "seeded", message: "That message is no longer in this chat." };
    const point = (stored.points ?? []).find(candidate => candidate.clientMessageId === clientMessageId);
    stored.undo = this.#rewindState(stored);
    const kept = stored.entries.slice(0, index);
    const keptTurns = new Set(kept.map(entry => entry.turnId).filter((id): id is string => id !== undefined));
    stored.entries = kept;
    stored.turnResults = stored.turnResults.filter(result => keptTurns.has(result.turnId));
    if (stored.turns !== undefined) stored.turns = stored.turns.filter(turn => keptTurns.has(turn.id));
    const pointIndex = (stored.points ?? []).findIndex(candidate => candidate.clientMessageId === clientMessageId);
    stored.points = pointIndex >= 0 ? stored.points!.slice(0, pointIndex) : stored.points ?? [];
    const native = point !== undefined && (stored.harness === "claude-code" || stored.harness === "codex")
      && (point.agentSessionId === null || point.anchor !== null);
    let conversation: "rewound" | "seeded";
    if (native) {
      // The session as it was then: none yet, or the old one continued up to the anchor as a new one.
      stored.agentSessionId = point.agentSessionId;
      stored.rewind = point.agentSessionId !== null && point.anchor !== null ? { anchor: point.anchor } : null;
      stored.anchor = point.anchor;
      stored.seed = point.seed;
      conversation = "rewound";
    } else {
      stored.agentSessionId = null;
      stored.rewind = null;
      stored.anchor = null;
      stored.seed = seedText(kept, label);
      conversation = "seeded";
    }
    stored.note = null;
    await this.#retireEngine(chat);
    stored.lastActiveAt = this.#now().toISOString();
    this.#save();
    this.#pushSessions();
    return { ok: true, conversation };
  }

  /** Puts the chat back as it was before its last rollback (and keeps that undoable in turn). */
  async undoRewind(sessionId: string): Promise<{ ok: boolean; message?: string }> {
    const chat = this.#chats.get(sessionId);
    const undo = chat?.stored.undo;
    if (chat === undefined || undo == null) return { ok: false, message: "There is nothing to undo." };
    if (chat.turn !== null) return { ok: false, message: `${agentLabel(chat.stored.harness)} is still answering.` };
    const { stored } = chat;
    const current = this.#rewindState(stored);
    stored.entries = undo.entries;
    stored.turnResults = undo.turnResults;
    if (undo.turns !== undefined) stored.turns = undo.turns; else delete stored.turns;
    stored.agentSessionId = undo.agentSessionId;
    stored.points = undo.points ?? [];
    stored.anchor = undo.anchor ?? null;
    stored.rewind = undo.rewind ?? null;
    stored.seed = undo.seed ?? null;
    stored.undo = current;
    await this.#retireEngine(chat);
    this.#save();
    this.#pushSessions();
    return { ok: true };
  }

  /** A new message makes the last rollback final. */
  dropUndo(sessionId: string): void {
    const chat = this.#chats.get(sessionId);
    if (chat === undefined || chat.stored.undo == null) return;
    chat.stored.undo = null;
    this.#save();
  }

  /** A turn runs, or the conversation is open in the CLI's own screen. */
  busy(sessionId: string): boolean {
    const chat = this.#chats.get(sessionId);
    return chat !== undefined && (chat.turn !== null || chat.cli !== null || chat.switching);
  }

  cwdOf(sessionId: string): string | null {
    return this.#chats.get(sessionId)?.stored.cwd ?? null;
  }

  canUndo(sessionId: string): boolean {
    return this.#chats.get(sessionId)?.stored.undo != null;
  }

  #rewindState(stored: StoredChat): ChatRewindState {
    return structuredClone({
      entries: stored.entries, turnResults: stored.turnResults, ...(stored.turns !== undefined ? { turns: stored.turns } : {}),
      agentSessionId: stored.agentSessionId, points: stored.points ?? [], anchor: stored.anchor ?? null,
      rewind: stored.rewind ?? null, seed: stored.seed ?? null,
    });
  }

  /** Ends the chat's process between turns; the next message starts the engine on the chat's current session. */
  async #retireEngine(chat: LiveChat): Promise<void> {
    this.#messages?.close(chat.stored.sessionId);
    const engine = chat.engine;
    chat.engine = null;
    for (const askId of [...chat.asks.keys()]) chat.asks.delete(askId);
    if (engine !== null) await engine.stop().catch(() => undefined);
  }

  async cancel(request: CancelTurnRequest): Promise<CancelTurnResult> {
    const chat = this.#chats.get(request.sessionId);
    const base = { sessionId: request.sessionId, operationId: request.operationId };
    if (chat?.turn == null) return { accepted: false, ...base, code: "NO_ACTIVE_TURN", message: "Nothing is running." };
    if (chat.turn.operationId !== request.operationId) return { accepted: false, ...base, code: "STALE_OPERATION", message: "That turn already ended." };
    const turn = chat.turn;
    this.#messages?.close(request.sessionId);
    turn.stopRequested = true;
    turn.phase = "stopping";
    this.#pushTurnState(chat);
    try {
      await chat.engine?.interrupt();
    } catch (error) {
      this.#options.log?.(`outside chat: interrupt failed: ${error instanceof Error ? error.message : String(error)}`);
      await chat.engine?.stop();
    }
    return { accepted: true, ...base };
  }

  /** A direct tool call has no engine ask. Use the same turn and permission queue as an adapter card. */
  marketChat(sessionId: string): MarketChat | undefined {
    const chat = this.#chats.get(sessionId);
    if (!chat) return;
    const { turn, engine, stored } = chat;
    const mode = this.#options.timeline && validMode(stored.permissionMode) ? stored.permissionMode : "default";
    return {
      mode: engine?.planning || (this.#options.timeline && stored.mode === "plan") ? "plan" : mode,
      turn: turn && engine && !turn.stopRequested && !turn.ending ? turn : undefined,
      ask: (tool, input, card, signal) => new Promise(resolve => {
        if (!turn || !engine || chat.turn !== turn || signal.aborted) { resolve(false); return; }
        const askId = randomUUID();
        const abort = () => {
          const id = chat.asks.get(askId);
          if (id) this.#closePending(id);
        };
        signal.addEventListener("abort", abort, { once: true });
        this.#showPermission(chat, turn, { type: "permission", askId, toolName: `mcp.agenc_market.${tool}`, input, ...card },
          yes => { signal.removeEventListener("abort", abort); resolve(yes); });
      }),
    };
  }

  /** Send the scope supported by this request to the agent that opened it. */
  respondPermission(pendingId: string, decision: PermissionDecisionPayload): boolean {
    const pending = this.#pending.get(pendingId);
    if (pending === undefined) return false;
    const chat = this.#chats.get(pending.sessionId);
    // The plan sheet's "No, keep planning" is sent as an allow that revises: for the agent it is a no.
    // A card that offers no yes gets none, whatever the window sends, and the agent hears why.
    const cannotAllow = pending.permission.cannotAllow === true;
    const answer = decision.behavior === "allow" && !cannotAllow && decision.exitPlan?.action !== "revise" ? "allow" : "deny";
    chat?.turn?.answers.set(pending.askId, answer);
    const feedback = cannotAllow ? pending.permission.reason : pending.permission.toolName === "ExitPlanMode" && decision.behavior === "allow"
      && decision.exitPlan?.action === "revise" ? decision.exitPlan.feedback : undefined;
    const sessionApproval = answer === "allow" && decision.behavior === "allow" && decision.scope === "session" && pending.permission.allowsChatScope;
    let answers: Record<string, string> | undefined;
    if (this.#options.timeline) {
      const input = decision.behavior === "allow" ? decision.askUserQuestionInput : undefined;
      if (pending.permission.toolName === "AskUserQuestion" && isRecord(input) && isRecord(input.answers)) {
        answers = Object.fromEntries(Object.entries(input.answers).filter((pair): pair is [string, string] => typeof pair[1] === "string"));
      }
      pending.decision = answer === "allow" ? { behavior: "allow", scope: sessionApproval ? "session" : "once",
        ...(answers ? { askUserQuestionInput: { answers } } : {}),
        ...(decision.behavior === "allow" && decision.exitPlan ? { exitPlan: decision.exitPlan } : {}) }
        : decision.behavior === "deny" ? decision : { behavior: "deny" };
      if (pending.permission.toolName === "ExitPlanMode") pending.decision = decision;
    }
    if (answer === "allow" && chat !== undefined && pending.permission.toolName === "ExitPlanMode" && chat.engine !== null) this.#leavePlan(chat);
    if (pending.finish) {
      this.#closePending(pendingId, answer === "allow" ? { behavior: "allow", scope: "once" } : { behavior: "deny" });
      return true;
    }
    const answered = chat?.engine?.answer(pending.askId, sessionApproval ? "allow-session" : answer, feedback, answers) ?? false;
    const tool = pending.permission.onceOnly && pending.permission.toolName?.split(".").at(-1);
    if (answered && answer === "allow" && tool && chat?.turn && chat.stored.harness !== "pi") {
      approvedWords(chat.turn, tool, pending.permission.input);
    }
    if (!answered) {
      // The agent went or withdrew the ask first: nobody heard this answer, so the turn keeps none.
      chat?.turn?.answers.delete(pending.askId);
      this.#closePending(pendingId, { behavior: "deny", reason: "This request is no longer active." });
    }
    return answered;
  }

  async terminate(sessionId: string): Promise<void> {
    this.#messages?.close(sessionId);
    const chat = this.#chats.get(sessionId);
    if (chat === undefined) return;
    if (chat.cli !== null) { try { chat.cli.close(); } catch { /* the tab is gone already */ } }
    await chat.engine?.stop();
    chat.engine = null;
  }

  /** Forget a chat entirely (the person deleted it). */
  async remove(sessionId: string): Promise<void> {
    const harness = this.#chats.get(sessionId)?.stored.harness;
    await this.terminate(sessionId);
    this.#catalogs.delete(sessionId);
    this.#chats.delete(sessionId);
    this.#save();
    this.#pushSessions();
    if (harness !== undefined) {
      try { this.#options.removed?.({ sessionId, harness }); } catch (error) {
        this.#options.log?.(`outside chat: could not remove what was kept for a deleted chat: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /** The app is quitting: end every CLI, keep the chats. */
  async dispose(): Promise<void> {
    this.#disposed = true;
    for (const [id, chat] of this.#chats) if (chat.turn) this.#messages?.close(id);
    this.#messages?.disconnect();
    for (const chat of this.#chats.values()) {
      if (chat.cli !== null) { try { chat.cli.close(); } catch { /* the tab is gone already */ } }
    }
    await Promise.allSettled([...this.#chats.values()].map(chat => chat.engine?.stop()));
    this.#flush();
  }

  #require(sessionId: string): LiveChat {
    const chat = this.#chats.get(sessionId);
    if (chat === undefined) throw new Error("This chat is gone.");
    return chat;
  }

  #retireForMessages(chat: LiveChat, engine: OutsideAgentEngine) {
    chat.engine = null; // No more events, permission answers or background turns from this engine.
    chat.stored.permissionMode = "default";
    delete chat.stored.commands;
    delete chat.stored.mode;
    chat.retiring = engine.stopForMessages?.().catch(() => "unconfirmed" as const) ?? Promise.resolve("unconfirmed");
    return chat.retiring;
  }

  #limitClaude(chat: LiveChat, engine: OutsideAgentEngine) {
    const id = chat.stored.sessionId, turn = chat.turn;
    if (!turn || chat.engine !== engine || !this.messageTurn(id) || chatWallet.state(id) !== "messages") throw new Error(restartFailed);
    const session = engine.agentSessionId;
    const exited = this.#retireForMessages(chat, engine);
    const current = () => !this.#disposed && this.#chats.get(id) === chat && chat.turn === turn && !turn.stopRequested &&
      !!session && session === chat.stored.agentSessionId && chatWallet.state(id) === "messages";
    let next: Continuation | undefined;
    return {
      current,
      resume(content: string, allowed: ShareAllowed) { next = { content, allowed }; },
      finish: () => {
        void exited.then(exit => {
          if (chat.turn !== turn || this.#disposed) return;
          if (exit !== "unconfirmed") delete chat.retiring;
          if (exit !== "stopped" || !current() || !next?.allowed(false)) {
            this.#messages?.close(id);
            this.#finishTurn(chat, "failed", restartFailed);
            return;
          }
          this.#finishTurn(chat, "completed");
          const failed = () => {
            this.#messages?.close(id);
            chat.stored.note = restartFailed;
            this.#pushSessions();
          };
          void this.prompt({ sessionId: id, operationId: randomUUID(), clientMessageId: randomUUID(),
            content: "Continue the Messages conversation." }, undefined, undefined, next)
            .then(result => { if (!result.accepted) failed(); }, failed);
        });
      },
    };
  }

  #engineFor(chat: LiveChat): OutsideAgentEngine {
    const limited = chatWallet.state(chat.stored.sessionId) === "messages";
    if (limited && chat.stored.harness !== "claude-code") throw new Error(sendOnce);
    if (this.#disposed || chat.retiring || (limited && chat.engine && !chat.limited)) throw new Error(restartFailed);
    if (chat.engine !== null) return chat.engine;
    chat.limited = limited;
    const engine: OutsideAgentEngine = this.#options.engine({ sessionId: chat.stored.sessionId, harness: chat.stored.harness, cwd: chat.stored.cwd,
      agentSessionId: chat.stored.agentSessionId,
      review: {
        notice: text => {
          // A failed active turn has its own error. The model picker
          // can start the process before there is a turn to report it.
          if (chat.engine !== engine || (chat.limited && chat.turn)) return;
          chat.stored.note = text;
          this.#pushSessions();
        },
        limitClaude: () => this.#limitClaude(chat, engine),
      },
      ...(chat.stored.rewind != null ? { rewind: chat.stored.rewind } : {}) });
    engine.onEvent(event => this.#onEngineEvent(chat, engine, event));
    // The usual model can come from settings that a restricted launch
    // must ignore. Carry the prior selection across that boundary.
    const { pick, pickPending, model, effort } = chat.stored;
    engine.setChoice(limited && !pickPending
      ? {model: pick?.model ?? model, effort: pick?.effort ?? effort ?? null}
      : pick ?? null);
    if (this.#options.timeline && hasChatMode(chat.stored.harness)) {
      engine.setPermissionMode?.(!limited && validMode(chat.stored.permissionMode) ? chat.stored.permissionMode : "default");
    }
    if (!limited && this.#options.timeline && chat.stored.mode !== undefined) engine.setMode?.(chat.stored.mode);
    chat.engine = engine;
    return engine;
  }

  #identity(chat: LiveChat, key: string): { eventId: string; sequence: number } {
    chat.stored.sequence += 1;
    return { eventId: `${chat.stored.sessionId}:${chat.stored.sequence}:${key}`.slice(0, 200), sequence: chat.stored.sequence };
  }

  #appendEntry(chat: LiveChat, entry: TranscriptEntry): void {
    chat.stored.entries.push(entry);
    if (chat.stored.entries.length > MAX_ENTRIES) chat.stored.entries.splice(0, chat.stored.entries.length - MAX_ENTRIES);
    chat.stored.lastActiveAt = this.#now().toISOString();
    this.#save();
  }

  #pushTurnState(chat: LiveChat): void {
    const turn = chat.turn;
    if (turn === null) return;
    this.#options.push({ kind: "turn-state", turn: {
      sessionId: chat.stored.sessionId, operationId: turn.operationId, clientMessageId: turn.clientMessageId, turnId: turn.turnId,
      phase: turn.phase, startedAt: turn.startedAt, permissionRequestIds: [...turn.permissionIds], elicitationRequestIds: [],
    } });
  }

  #pushEvent(chat: LiveChat, event: UiTurnEvent): void {
    const turn = chat.turn;
    if (turn === null) return;
    // With the timeline on, the turn's content travels as ChatTurn snapshots; only the gauge stays an event.
    if (turn.builder !== null && event.type !== "context_usage") return;
    this.#options.push({ kind: "turn-event", sessionId: chat.stored.sessionId, operationId: turn.operationId,
      clientMessageId: turn.clientMessageId, turnId: turn.turnId, event });
  }

  #onEngineEvent(chat: LiveChat, engine: OutsideAgentEngine, event: OutsideAgentEvent): void {
    if (chat.engine !== engine) return;
    if (event.type === "child" || event.type === "child_event") { this.#onChildEvent(chat, event); return; }
    if (event.type === "agent_turn_started") { this.#agentTurn(chat, event.turnId); return; }
    if (event.type === "title") {
      // The agent's own title, kept with the chat so a reopened chat has it at once. Never part of a turn.
      const title = this.#options.timeline ? agentTitle(event.title) : null;
      if (title === null || title === chat.stored.title) return;
      // A session started again after a rollback names the conversation it was seeded with, not the chat.
      const from = chat.stored.titleSession ?? null;
      const now = chat.stored.agentSessionId;
      if (chat.stored.title !== undefined && from !== null && now !== null && from !== now) return;
      chat.stored.title = title;
      chat.stored.titleSession = now ?? from;
      this.#save();
      this.#pushSessions();
      return;
    }
    const turn = chat.turn;
    if (event.type === "picture_bytes") {
      if (!turn?.builder || !this.#options.storePath || (turn.pictureCount ?? 0) >= 16) return;
      try {
        const path = keepPicture(join(dirname(this.#options.storePath), "chat-pictures"), event);
        if (path) {
          turn.pictureCount = (turn.pictureCount ?? 0) + 1;
          turn.builder.apply({ type: "media", id: path, origin: event.origin, paths: [path] });
        }
      } catch { turn.builder.apply({ type: "notice", text: "Could not keep this picture." }); }
      return;
    }
    if (turn?.builder != null) {
      if (event.type === "session") turn.builder.setAgent(event.model, event.effort);
      else if (event.type !== "permission" && event.type !== "permission_closed" && event.type !== "turn_completed" && event.type !== "exited") {
        turn.builder.apply(event);
      }
    }
    switch (event.type) {
      case "context":
        if (this.#options.timeline) {
          if (event.usage) chat.stored.contextUsage = event.usage;
          else delete chat.stored.contextUsage;
          this.#save();
          this.#pushSessions();
        }
        return;
      case "commands":
        // The agent's own list for this chat, whole each time: kept with the chat so a reopened chat has it at once.
        if (!this.#options.timeline || sameOutsideCommands(chat.stored.commands, event.commands)) return;
        chat.stored.commands = [...event.commands];
        this.#commandsSeq.set(chat.stored.sessionId, (this.#commandsSeq.get(chat.stored.sessionId) ?? 1) + 1);
        this.#save();
        this.#pushSessions();
        return;
      case "plan_limits": {
        if (!this.#options.timeline) return;
        const windowsChanged = JSON.stringify(chat.stored.planWindows ?? []) !== JSON.stringify(event.windows);
        const resetsChanged = event.resets !== undefined && (chat.stored.resetCredits ?? 0) !== event.resets;
        if (windowsChanged) chat.stored.planWindows = event.windows;
        if (resetsChanged) chat.stored.resetCredits = event.resets;
        if (windowsChanged || resetsChanged) { this.#save(); this.#pushSessions(); }
        return;
      }
      case "session": {
        const changed = chat.stored.agentSessionId !== event.agentSessionId
          || (event.model !== undefined && chat.stored.model !== event.model)
          || (event.effort !== undefined && (chat.stored.effort ?? null) !== event.effort)
          || (event.speed !== undefined && (chat.stored.speed ?? null) !== event.speed);
        // A rollback's new session has started: the engine used the point.
        if (chat.stored.rewind != null && chat.stored.agentSessionId !== event.agentSessionId) chat.stored.rewind = null;
        if (chat.stored.agentSessionId !== event.agentSessionId ||
          (event.model !== undefined && chat.stored.model !== event.model)) delete chat.stored.contextUsage;
        chat.stored.agentSessionId = event.agentSessionId;
        if (event.model !== undefined) chat.stored.model = event.model;
        if (event.effort !== undefined) chat.stored.effort = event.effort;
        if (event.speed !== undefined) chat.stored.speed = event.speed;
        if (changed) { this.#save(); this.#pushSessions(); }
        return;
      }
      case "turn_started":
        // The engine started this turn with the pick it had: nothing waits any more.
        if (chat.stored.pickPending === true) { chat.stored.pickPending = false; this.#save(); this.#pushSessions(); }
        if (turn !== null && turn.phase === "submitting") { turn.phase = "streaming"; this.#pushTurnState(chat); }
        return;
      case "text_delta": {
        if (turn === null) return;
        turn.messages.set(event.messageId, (turn.messages.get(event.messageId) ?? "") + event.delta);
        const { eventId, sequence } = this.#identity(chat, "delta");
        this.#pushEvent(chat, { type: "text_delta", delta: event.delta, eventId, sequence, turnId: turn.turnId, messageId: this.#messageId(chat, event.messageId) });
        return;
      }
      case "message": {
        if (turn === null) return;
        const text = event.text.length > 0 ? event.text : turn.messages.get(event.messageId) ?? "";
        turn.messages.delete(event.messageId);
        if (text.trim().length === 0) return;
        const id = this.#messageId(chat, event.messageId);
        const identity = this.#identity(chat, "message");
        this.#appendEntry(chat, { id, role: "assistant", text, ...identity, turnId: turn.turnId });
        this.#pushEvent(chat, { type: "message_committed", text, ...identity, turnId: turn.turnId, messageId: id });
        return;
      }
      case "tool_started": {
        if (turn === null) return;
        const identity = this.#identity(chat, "tool");
        this.#pushEvent(chat, { type: "tool_call", requestId: event.callId, toolName: event.toolName,
          ...(event.input !== undefined ? { input: event.input } : {}), ...identity, turnId: turn.turnId });
        return;
      }
      case "tool_finished": {
        if (turn === null) return;
        const identity = this.#identity(chat, "tool-result");
        this.#pushEvent(chat, { type: "tool_result", requestId: event.callId,
          ...(event.toolName !== undefined ? { toolName: event.toolName } : {}),
          ...(event.output !== undefined ? { output: event.output } : {}),
          ...(event.isError === true ? { isError: true } : {}),
          ...(event.denied === true ? { approvalDenied: true, approvalDeniedStage: "before_execution" as const } : {}),
          ...identity, turnId: turn.turnId });
        return;
      }
      case "permission": {
        if (turn === null) { engine.answer(event.askId, "deny"); return; }
        if (event.onceOnly && this.marketChat(chat.stored.sessionId)?.mode === "plan") {
          engine.answer(event.askId, "deny", IN_PLAN);
          return;
        }
        this.#showPermission(chat, turn, event);
        return;
      }
      case "permission_closed": {
        const pendingId = chat.asks.get(event.askId);
        if (pendingId === undefined) return;
        // The engine closed it without the person's answer (Stop closes every open ask first).
        const answered = chat.turn?.answers.has(event.askId) === true;
        this.#closePending(pendingId, this.#pending.get(pendingId)?.decision ?? (answered ? undefined : ENDED_UNANSWERED));
        return;
      }
      case "usage":
        if (turn === null) return;
        turn.usage = mergeUsage(turn.usage, event.usage);
        // A CLI that does not name the model in its report reports for the one the chat runs on now.
        countUsage(turn.calls, event.usage, chat.stored.model);
        if (turn.builder && event.usage.contextTokens !== undefined) {
          chat.stored.contextUsage = {
            tokens: event.usage.contextTokens, mark: "reported",
            ...(event.usage.contextWindow ? { window: event.usage.contextWindow } : {}),
          };
          this.#pushSessions();
        }
        if (chat.stored.harness === "codex" && event.usage.contextTokens !== undefined && event.usage.contextTokens > 0) {
          const identity = this.#identity(chat, "context");
          this.#pushEvent(chat, { type: "context_usage", promptTokens: event.usage.inputTokens ?? 0, totalTokens: event.usage.contextTokens,
            ...(event.usage.outputTokens !== undefined ? { completionTokens: event.usage.outputTokens } : {}),
            ...(event.usage.cachedInputTokens !== undefined ? { cachedInputTokens: event.usage.cachedInputTokens } : {}),
            ...identity, turnId: turn.turnId });
        }
        return;
      case "notice":
        if (turn === null) return;
        this.#pushEvent(chat, { type: "status", text: event.text, ...this.#identity(chat, "status"), turnId: turn.turnId });
        return;
      case "turn_completed":
        if (turn === null) return;
        this.#finishTurn(chat, event.status, event.error, event.authRequired ? "auth" : undefined);
        return;
      case "exited": {
        if (chat.limited) this.#messages?.close(chat.stored.sessionId);
        chat.engine = null;
        const live = chat.turn;
        const stopped = `${agentLabel(chat.stored.harness)} stopped.`;
        // It stopped before it took the message: the send's own failure says why, and ends the turn (or, if the
        // send does not settle soon, this does).
        if (live !== null && live.phase === "submitting" && live.sending !== undefined) {
          const end = () => { clearTimeout(timer); if (chat.turn === live) this.#finishTurn(chat, "failed", stopped, "exit"); };
          const timer = setTimeout(end, this.#options.exitGraceMs ?? 3_000);
          timer.unref?.();
          void live.sending.then(end, end);
        } else if (live !== null) this.#finishTurn(chat, "failed", stopped, "exit");
        // The process is gone: no background agent will report again.
        for (const builder of new Set(chat.late.values())) builder.stopChildren();
        chat.late.clear();
        return;
      }
    }
  }

  /**
   * A sub-agent's report goes to the turn that started it, also after that
   * turn ended (a background agent). Only with the timeline on: a child is
   * never drawn any other way.
   */
  #onChildEvent(chat: LiveChat, event: Extract<OutsideAgentEvent, { type: "child" | "child_event" }>): void {
    const current = chat.turn?.builder ?? null;
    const target = current?.hasChild(event.childId) === true ? current
      : chat.late.get(event.childId) ?? (event.type === "child" ? current : null);
    if (target === null) return;
    // A child's last words may come after its end (Claude Code's notice follows its status), so an
    // ended turn keeps taking them until the chat's next turn ends.
    target.apply(event);
  }

  /**
   * The agent answers on its own (Claude Code, when a background agent it
   * started has finished): a turn with no message from the person.
   */
  #agentTurn(chat: LiveChat, engineTurnId: string): void {
    if (chat.turn !== null) return;
    const now = this.#now();
    const id = randomUUID();
    const turn: LiveTurn = {
      operationId: `oa-agent-${id}`, clientMessageId: `oa-agent-${id}`, turnId: `oa-turn-${id}`,
      startedAt: now.toISOString(), startedMs: now.getTime(),
      phase: "streaming", permissionIds: new Set(), messages: new Map(), usage: null, calls: newTurnCalls(), stopRequested: false,
      builder: null, answers: new Map(),
    };
    void engineTurnId;
    chat.turn = turn;
    if (this.#options.timeline === true) turn.builder = this.#builderFor(chat, turn, null, "");
    this.#pushTurnState(chat);
  }

  /** The renderer's message id for an engine message: unique within this chat. */
  #messageId(chat: LiveChat, engineMessageId: string): string {
    return `${chat.turn?.turnId ?? "turn"}:${engineMessageId}`.slice(0, 200);
  }

  #showPermission(chat: LiveChat, turn: LiveTurn, event: Extract<OutsideAgentEvent, { type: "permission" }>,
    finish?: (yes: boolean) => void): void {
    const pendingId = `${PENDING_PREFIX}${randomUUID()}`;
    const claudeFile = this.#options.timeline && chat.stored.harness === "claude-code" && (event.toolName === "Write" || event.toolName === "Edit");
    const target = claudeFile ? writeTarget(chat.stored.cwd, event.input) : {};
    const knownTarget = target.existingWriteTarget || target.fileWritePreview?.kind === "missing";
    const permission: PendingPermission = {
      pendingId, sessionId: chat.stored.sessionId, requestId: event.callId ?? event.askId,
      ...(event.callId !== undefined ? { callId: event.callId } : {}),
      operationId: turn.operationId, clientMessageId: turn.clientMessageId, turnId: turn.turnId,
      toolName: event.toolName, permissions: [],
      ...(this.#options.timeline && event.allowsChatScope && (!claudeFile || knownTarget) ? { allowsChatScope: true } : {}),
      ...(event.onceOnly ? { onceOnly: true } : {}),
      ...(event.cannotAllow ? { cannotAllow: true } : {}),
      ...(event.toolName === "Write" ? target : {}),
      ...(event.input !== undefined ? { input: event.input } : {}),
      // A plan to approve (Claude Code's ExitPlanMode): the sheet shows it and approves exactly it.
      ...(event.toolName === "ExitPlanMode" && isPlanInput(event.input) ? { planContent: event.input.plan } : {}),
      ...(event.reason !== undefined ? { reason: event.reason } : {}),
    };
    chat.asks.set(event.askId, pendingId);
    turn.builder?.ask(event.askId, event.toolName, event.callId);
    this.#pending.set(pendingId, { sessionId: chat.stored.sessionId, askId: event.askId, permission, finish });
    turn.permissionIds.add(pendingId);
    turn.phase = "awaiting_user";
    this.#pushTurnState(chat);
    if (event.onceOnly && !finish) {
      const signal = chatWallet.card(permission.sessionId);
      const cancel = () => {
        this.respondPermission(pendingId, { behavior: "deny" });
        this.#closePending(pendingId);
      };
      if (signal.aborted) return cancel();
      signal.addEventListener("abort", cancel, { once: true });
      this.#pending.get(pendingId)!.unwatch = () => signal.removeEventListener("abort", cancel);
    }
    this.#options.push({ kind: "permission-request", permission });
  }

  #closePending(pendingId: string, decision: PermissionDecisionPayload = { behavior: "deny" }): void {
    const pending = this.#pending.get(pendingId);
    if (pending === undefined) return;
    this.#pending.delete(pendingId);
    pending.unwatch?.();
    pending.finish?.(decision.behavior === "allow");
    const chat = this.#chats.get(pending.sessionId);
    if (chat !== undefined) {
      chat.asks.delete(pending.askId);
      chat.turn?.builder?.askClosed(pending.askId, chat.turn.answers.get(pending.askId));
      if (chat.turn !== null) {
        chat.turn.permissionIds.delete(pendingId);
        if (chat.turn.permissionIds.size === 0 && chat.turn.phase === "awaiting_user") chat.turn.phase = "streaming";
        this.#pushTurnState(chat);
      }
    }
    this.#options.push({ kind: "permission-resolved", pendingId, decision });
  }

  #finishTurn(chat: LiveChat, status: "completed" | "interrupted" | "failed", error?: string, cause?: "exit" | "auth"): void {
    const turn = chat.turn;
    // Sending the end to the window can let a promise settle that ends the same turn: it ends once.
    if (turn === null || turn.ending === true) return;
    turn.ending = true;
    for (const pendingId of [...turn.permissionIds]) this.#closePending(pendingId, this.#pending.get(pendingId)?.decision ?? ENDED_UNANSWERED);
    // Text that streamed but was never committed (an interrupted message) is kept as it stood.
    for (const [messageId, text] of turn.messages) {
      if (text.trim().length === 0) continue;
      const id = this.#messageId(chat, messageId);
      const identity = this.#identity(chat, "message");
      this.#appendEntry(chat, { id, role: "assistant", text, ...identity, turnId: turn.turnId });
      this.#pushEvent(chat, { type: "message_committed", text, ...identity, turnId: turn.turnId, messageId: id });
    }
    turn.messages.clear();
    const anchor = chat.engine?.rewindAnchor;
    if (typeof anchor === "string") chat.stored.anchor = anchor;
    const stopped = status === "interrupted" || turn.stopRequested;
    const authRequired = turn.builder !== null && cause === "auth";
    const signIn = chat.stored.harness === "dsh" ? DSH_SIGN_IN : "Not signed in";
    // The words can be the agent's own error output.
    const message = authRequired ? signIn : error === undefined ? `${agentLabel(chat.stored.harness)} could not finish.` : hideCredentials(error);
    if (chat.stored.harness === "dsh" && !stopped && (status === "completed" || authRequired)) {
      this.#options.dshLogin?.(status === "completed");
    }
    if (authRequired && !stopped) this.#options.signInChanged?.(chat.stored.harness);
    if (status === "failed" && !stopped) {
      this.#options.push({ kind: "turn-error", sessionId: chat.stored.sessionId, operationId: turn.operationId,
        clientMessageId: turn.clientMessageId, turnId: turn.turnId, code: authRequired ? OUTSIDE_AUTH_REQUIRED : "OUTSIDE_AGENT_FAILED",
        retryable: true, message });
    }
    const usage = turn.usage;
    if (turn.builder && usage?.contextTokens === undefined) delete chat.stored.contextUsage;
    // Before this turn joins the old totals, which an older chat's sums are made from.
    const ledger = this.#ledgerOf(chat);
    if (usage !== null) addUsage(chat.stored.usage, usage);
    try { recordTurn(ledger, turn.calls, usage?.costSource); } catch (problem) {
      this.#options.log?.(`outside chat: could not count the turn's usage: ${problem instanceof Error ? problem.message : String(problem)}`);
    }
    const durationMs = Math.max(0, this.#now().getTime() - turn.startedMs);
    const finalText = [...chat.stored.entries].reverse().find(entry => entry.role === "assistant" && entry.turnId === turn.turnId)?.text ?? "";
    const outcome: TranscriptTurnResult = {
      turnId: turn.turnId, committedSequence: this.#identity(chat, "result").sequence,
      outcome: stopped ? "aborted" : status === "failed" ? "errored" : "completed", durationMs,
      ...(usage?.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
      ...(usage?.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
      ...(usage?.inputTokens !== undefined && usage.outputTokens !== undefined ? { totalTokens: usage.inputTokens + usage.outputTokens } : {}),
      ...(chat.stored.model !== null ? { model: chat.stored.model } : {}),
    };
    chat.stored.turnResults.push(outcome);
    if (turn.builder !== null) {
      const end: TurnEnd = stopped ? { state: "stopped", by: "user" }
        : cause === "exit" ? { state: "interrupted", cause: "process_exit", resumable: chat.stored.agentSessionId !== null }
          : status === "failed" ? { state: "failed", message, ...(authRequired ? { code: OUTSIDE_AUTH_REQUIRED } : {}),
            // Hermes Agent signs in here with its provider's key in Settings > Providers (privateHermes.ts): its terminal
            // setup would set up the person's own Hermes, not the chat's home.
            ...(authRequired && chat.stored.harness !== "hermes" && (builtinLogin(chat.stored.harness) || chat.engine?.hasTerminalLogin)
              ? { canSignIn: true } : {}),
            retry: LATER.test(message) ? "later" : "now", chatUsable: true }
            : { state: "done" };
      this.#keepTurn(chat, turn.builder.finish(end).turn);
      // A background sub-agent still reports into this turn after it ended.
      for (const [id, builder] of chat.late) if (!builder.childrenRunning) chat.late.delete(id);
      if (turn.builder.childrenRunning) for (const id of turn.builder.childIds()) chat.late.set(id, turn.builder);
    }
    if (chat.stored.turnResults.length > MAX_ENTRIES) chat.stored.turnResults.splice(0, chat.stored.turnResults.length - MAX_ENTRIES);
    chat.turn = null;
    chat.stored.lastActiveAt = this.#now().toISOString();
    this.#save();
    // A running agent keeps the sign-in it started with (Grok Build 1.0.89 kept failing with 401 after the person
    // signed in again, measured 2026-11-19): the next message starts it anew, so it reads the sign-in made since.
    if (cause === "auth" && chat.engine !== null) {
      const engine = chat.engine;
      chat.engine = null;
      void engine.stop().catch(() => undefined);
    }
    this.#options.push({ kind: "turn-result", sessionId: chat.stored.sessionId, operationId: turn.operationId,
      clientMessageId: turn.clientMessageId, turnId: turn.turnId, result: {
        stopReason: stopped ? "stopped" : status === "failed" ? "errored" : "completed",
        exitCode: stopped ? 130 : status === "failed" ? 1 : 0,
        finalMessage: finalText,
        ...(chat.stored.usage.reported ? { usage: usageInfo(chat.stored.usage) } : {}),
      } });
    this.#pushSessions();
  }

  #builderFor(chat: LiveChat, turn: LiveTurn, userId: string | null, text: string): OutsideTurnBuilder {
    const sessionId = chat.stored.sessionId;
    return new OutsideTurnBuilder({
      id: turn.turnId,
      agent: { kind: chat.stored.harness, ...(chat.stored.model !== null ? { model: chat.stored.model } : {}),
        ...(typeof chat.stored.effort === "string" ? { effort: chat.stored.effort } : {}) },
      ...(userId !== null ? { user: { id: userId, text } } : {}),
      cwd: realFolder(chat.stored.cwd),
      home: homedir(),
      ...(this.#options.now !== undefined ? { now: () => this.#now().getTime() } : {}),
      ...(this.#options.flushMs !== undefined ? { flushMs: this.#options.flushMs } : {}),
      onSnapshot: ({ turn: snapshot, changed, final }) => {
        // A late report from a sub-agent: the kept record follows it.
        if (final) this.#replaceKeptTurn(chat, snapshot);
        const wanted = new Set(changed);
        const { parts, ...head } = snapshot;
        this.#options.push({ kind: "outside-turn", sessionId, turn: head, order: parts.map(part => part.id),
          parts: parts.filter(part => wanted.has(part.id)) });
      },
    });
  }

  #replaceKeptTurn(chat: LiveChat, turn: WireChatTurn): void {
    const turns = chat.stored.turns;
    const at = turns?.findIndex(candidate => candidate.id === turn.id) ?? -1;
    if (turns === undefined || at < 0) return;
    turns[at] = keptTurn(turn);
    this.#save();
  }

  /** A finished turn, kept with the chat (outputs cut to what a reopened chat needs). */
  #keepTurn(chat: LiveChat, turn: WireChatTurn): void {
    const kept = keptTurn(turn);
    const turns = chat.stored.turns ?? (chat.stored.turns = []);
    turns.push(kept);
    if (turns.length > MAX_TURNS) turns.splice(0, turns.length - MAX_TURNS);
    this.#save();
  }

  /**
   * The chat's turns in the shared turn model, oldest first, the running one
   * last. Turns from before the timeline (or from the CLI's own screen) are
   * rebuilt from the transcript's messages: text only, as they were kept.
   */
  turns(sessionId: string): WireChatTurn[] {
    const chat = this.#require(sessionId);
    const { stored } = chat;
    const kept = new Map((stored.turns ?? []).map(turn => [turn.id, turn]));
    const out: WireChatTurn[] = [];
    const seen = new Set<string>();
    const results = new Map(stored.turnResults.map(result => [result.turnId, result]));
    for (const entry of stored.entries) {
      const turnId = entry.turnId;
      if (turnId === undefined || seen.has(turnId)) continue;
      seen.add(turnId);
      if (chat.turn?.turnId === turnId && chat.turn.builder !== null) { out.push(chat.turn.builder.snapshot()); continue; }
      const own = kept.get(turnId);
      if (own !== undefined) { out.push(own); continue; }
      const entries = stored.entries.filter(candidate => candidate.turnId === turnId);
      const result = results.get(turnId);
      const end: TurnEnd | undefined = result === undefined ? (turnId.startsWith("oa-cli-") ? { state: "done" } : undefined)
        : result.outcome === "aborted" ? { state: "stopped", by: "user" }
          : result.outcome === "errored" ? { state: "failed", message: `${agentLabel(stored.harness)} could not finish.`, retry: "now", chatUsable: true }
            : { state: "done" };
      out.push({
        id: turnId, source: "outside", agent: { kind: stored.harness, ...(result?.model !== undefined ? { model: result.model } : {}) },
        startedAt: Date.parse(stored.createdAt) || 0,
        ...(end !== undefined ? { end } : {}),
        usage: result?.inputTokens !== undefined || result?.outputTokens !== undefined
          ? { ...(result.inputTokens !== undefined ? { input: result.inputTokens } : {}), ...(result.outputTokens !== undefined ? { output: result.outputTokens } : {}), mark: "reported" }
          : { mark: "missing" },
        parts: entries.map((entry): WirePart => ({ type: "message", id: entry.id, role: entry.role === "user" ? "user" : "agent", text: entry.text, final: true })),
        ...(result?.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
      });
    }
    return out;
  }

  #trim(): void {
    if (this.#chats.size <= MAX_CHATS) return;
    const oldest = [...this.#chats.values()].filter(chat => chat.turn === null && chat.engine === null)
      .sort((a, b) => a.stored.lastActiveAt.localeCompare(b.stored.lastActiveAt));
    for (const chat of oldest.slice(0, this.#chats.size - MAX_CHATS)) {
      this.#messages?.close(chat.stored.sessionId);
      this.#catalogs.delete(chat.stored.sessionId);
      this.#chats.delete(chat.stored.sessionId);
    }
  }

  #load(): StoredChat[] {
    const path = this.#options.storePath;
    if (path === null || !existsSync(path)) return [];
    try {
      const raw = JSON.parse(readFileSync(path, "utf8")) as { chats?: unknown };
      if (!Array.isArray(raw.chats)) return [];
      return raw.chats.filter((chat): chat is StoredChat => {
        const value = chat as Partial<StoredChat> | null;
        return value !== null && typeof value === "object" && isOutsideSessionId(value.sessionId) &&
          isOutsideAgentId(value.harness) && typeof value.cwd === "string" &&
          Array.isArray(value.entries) && Array.isArray(value.turnResults) && typeof value.sequence === "number" &&
          typeof value.usage === "object" && value.usage !== null;
      }).map(chat => {
        // The old layout has no permission control. Never silently resume Full access there.
        if (chat.harness === "dsh" && chat.permissionMode !== undefined && chat.permissionMode !== "default"
          && (!this.#options.timeline || !validMode(chat.permissionMode) || !takesMode("dsh", chat.permissionMode))) {
          chat.permissionMode = "default";
          resetDshSession(chat);
        }
        // A damaged list is dropped: the agent lists its commands again.
        if (chat.commands !== undefined) {
          if (Array.isArray(chat.commands)) chat.commands = outsideCommands(chat.commands.filter((row): row is OutsideCommand => isRecord(row)));
          else delete chat.commands;
        }
        return chat;
      });
    } catch (error) {
      this.#options.log?.(`outside chat: could not read the saved chats: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  #save(): void {
    if (this.#options.storePath === null || this.#saveTimer !== null) return;
    this.#saveTimer = setTimeout(() => { this.#saveTimer = null; this.#flush(); }, 250);
    this.#saveTimer.unref?.();
  }

  #flush(durable = false): boolean {
    const path = this.#options.storePath;
    if (path === null) return true;
    if (this.#saveTimer !== null) { clearTimeout(this.#saveTimer); this.#saveTimer = null; }
    try {
      const temp = `${path}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify({ version: 1, chats: [...this.#chats.values()].map(chat => chat.stored) }), { mode: 0o600, flush: durable });
      chmodSync(temp, 0o600);
      renameSync(temp, path);
      return true;
    } catch (error) {
      this.#options.log?.(`outside chat: could not save the chats: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }
}

/** A turn as the chat keeps it: outputs cut to what a reopened chat needs. */
function keptTurn(turn: WireChatTurn): WireChatTurn {
  return { ...turn, parts: turn.parts.map((part): WirePart => part.type === "step" && part.output !== undefined && part.output.length > KEPT_OUTPUT
    ? { ...part, output: part.output.slice(part.output.length - KEPT_OUTPUT), outputDropped: true } : part) };
}

function isPlanInput(input: unknown): input is { plan: string } {
  return typeof input === "object" && input !== null && typeof (input as { plan?: unknown }).plan === "string";
}

/** The folder as the CLI sees it (it reports real paths). */
function realFolder(path: string): string {
  try { return realpathSync(path); } catch { return path; }
}

function mergeUsage(previous: OutsideAgentUsage | null, next: OutsideAgentUsage): OutsideAgentUsage {
  if (previous === null) return next;
  const add = (a?: number, b?: number) => a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);
  const sum = {
    inputTokens: add(previous.inputTokens, next.inputTokens),
    outputTokens: add(previous.outputTokens, next.outputTokens),
    cachedInputTokens: add(previous.cachedInputTokens, next.cachedInputTokens),
    costUsd: add(previous.costUsd, next.costUsd),
  };
  return {
    ...previous, ...next,
    ...Object.fromEntries(Object.entries(sum).filter(([, value]) => value !== undefined)),
  };
}

function addUsage(total: StoredChat["usage"], usage: OutsideAgentUsage): void {
  if (usage.inputTokens === undefined && usage.outputTokens === undefined) return;
  total.reported = true;
  total.turns += 1;
  total.inputTokens += usage.inputTokens ?? 0;
  total.outputTokens += usage.outputTokens ?? 0;
  if (usage.costUsd !== undefined) {
    total.costUsd += usage.costUsd;
    total.costTurns += 1;
    if (usage.costSource !== undefined) total.costSource = usage.costSource;
  }
}

/** The chat's usage as the app's usage shape. A cost counts as known only when every turn reported one. */
function usageInfo(total: StoredChat["usage"]): UsageInfo {
  const costKnown = total.costTurns > 0 && total.costTurns === total.turns;
  return {
    inputTokens: total.inputTokens,
    outputTokens: total.outputTokens,
    totalTokens: total.inputTokens + total.outputTokens,
    costUsd: costKnown ? total.costUsd : 0,
    costKnown,
    ...(costKnown ? { costEstimated: true } : {}),
  };
}
