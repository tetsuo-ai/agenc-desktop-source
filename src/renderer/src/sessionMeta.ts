import type { ModelVerbosity, SetSessionModelResult } from "../../shared/types.js";
import { agentTitlePatch, renamedTitle, retitledOldChat, titleFromMessage, type TitleSource } from "../../shared/chatTitle.js";
import type { ChatSegment } from "../../shared/chatTransfer.js";
import { isOutsideChatId } from "../../shared/outsideAgents.js";
import type { TranscriptItem } from "./sessionProjection.js";

/**
 * App-side session metadata: titles (a short one cut from the first prompt,
 * then the agent's own when it gives one, and always the person's rename),
 * pinning, manual order, groups and archiving. Presentation state, so it
 * lives in localStorage keyed by session id.
 */

export interface SessionMeta {
  readonly reasoningEffort?: string;
  /**
   * Response detail last shown for this conversation (`null` = Balanced,
   * inherited). Shown at once on reopen; Core's report replaces it unless
   * the stored choice is still pending.
   */
  readonly modelVerbosity?: ModelVerbosity | null;
  /** A local response-detail pick that Core has not confirmed yet. */
  readonly modelVerbosityPending?: boolean;
  readonly title?: string;
  /**
   * Where `title` came from: "prompt" (cut from the first message), "agent" (the chat's agent's own) or "person"
   * (a rename). An agent's title replaces the first two, never the person's. A title saved before this was kept
   * has none and stays as it is.
   */
  readonly titleSource?: TitleSource;
  /** What every automatic title of the chat starts with: a delegated job's chat says it is one ("Codex job: "). */
  readonly titlePrefix?: string;
  /** Last time the user opened this session in the Desktop UI. */
  readonly lastOpenedAt?: string;
  /** Latest submitted interaction; restored Goal items are appended out of order. */
  readonly lastInteraction?: "goal" | "chat";
  /** Latest explicitly started Goal associated with this narration chat. */
  readonly goalRunId?: string;
  /** Model currently answering, updated by a mid-session switch. */
  readonly model?: string;
  /** Provider the session was created with; decides the model family. */
  readonly provider?: string;
  /** Permission mode currently in force, updated by a live switch. */
  readonly permissionMode?: string;
  /** Accepted profile, retained across reloads and independent of defaults. */
  readonly lightMode?: boolean;
  /** Reopen a scheduled execution as history, never as a new conversational agent. */
  readonly routineId?: string;
  readonly routineRunId?: string;
  readonly pinned?: boolean;
  readonly archived?: boolean;
  /**
   * The user chose Delete on this row.
   *
   * `session.terminate` only sets the daemon session's status to "closed";
   * there is no protocol method that removes one, and the bridge keeps closed
   * rows on purpose so a cold-resumable session is not lost from the sidebar
   * (main/daemon.ts). Without a mark of its own, Delete therefore closed the
   * session and left the row exactly where it was.
   */
  readonly deleted?: boolean;
  /** Uses the managed scratch directory but intentionally stays in Recents. */
  readonly projectless?: boolean;
  /** Sidebar association only. The session's actual cwd remains its execution workspace. */
  readonly sourceProjectCwd?: string;
  readonly group?: string;
  readonly order?: number;
  /** Where this chat came from (pw-lineage, timeline switch on): forked from, or moved from another agent's chat. */
  readonly continuedChat?: boolean;
  readonly continuedChatStarted?: boolean;
  readonly lineage?: { readonly parent: string; readonly relation: "fork" | "transfer" };
}

export type SessionMetaMap = Readonly<Record<string, SessionMeta>>;

export function sessionLastInteractionIsGoal(
  meta: SessionMeta | undefined,
  items: readonly TranscriptItem[],
): boolean {
  if (meta?.lastInteraction !== undefined) return meta.lastInteraction === "goal";
  // Legacy profiles have no interaction marker. Restored Goal narration is
  // appended, so mixed histories have no reliable chronology. Keep chat costs
  // visible unless every prompt belongs to a Goal.
  const prompts = items.filter(item => item.kind === "user");
  return prompts.length > 0 && prompts.every(item => item.id.startsWith("goal-ask:"));
}

/** Model discovery alone is not evidence that the user owns a conversation. */
export function hasSessionPresentation(meta: SessionMeta | undefined): boolean {
  if (meta === undefined) return false;
  const { model: _model, provider: _provider, reasoningEffort: _effort, modelVerbosity: _verbosity,
    modelVerbosityPending: _verbosityPending, lightMode: _lightMode, ...presentation } = meta;
  return Object.values(presentation).some(value => value !== undefined);
}

/**
 * Whether a session the daemon listed belongs on the sidebar.
 *
 * Deleted is checked first and applies everywhere, remote included. The
 * daemon has no method that removes a session: `session.terminate` sets its
 * status to "closed", and the bridge keeps closed rows so a cold-resumable
 * session is not lost from the sidebar. This mark is the only thing that
 * separates "the user deleted it" from "it ended by itself".
 */
export function sessionRowIsVisible(
  meta: SessionMeta | undefined,
  options: {
    readonly showAllSessions: boolean;
    readonly isMine: boolean;
    readonly isChild?: boolean;
    /** A session Core keeps for a Goal run (`SessionInfo.goalRunSession`). */
    readonly isGoalRunSession?: boolean;
  },
): boolean {
  if (meta?.deleted === true) return false;
  // Never a chat: the run is narrated in the chat it was sent from.
  if (options.isGoalRunSession === true) return false;
  if (options.isChild) return false;
  if (meta?.archived === true) return false;
  return options.showAllSessions || options.isMine || hasSessionPresentation(meta);
}

/**
 * Whether a session belongs in the sidebar's Archived list (and the
 * archived tail of search results).
 *
 * Archiving is meant to tidy the main list, not lose the session: this is
 * the counterpart to `sessionRowIsVisible`, which hides an archived row
 * from the main list. It shares that function's deleted and child rules so
 * neither ever resurfaces here, but the archived check itself is inverted
 * because this list holds only what the user archived.
 */
export function archivedSessionRowIsVisible(
  meta: SessionMeta | undefined,
  options: { readonly isChild?: boolean; readonly isGoalRunSession?: boolean } = {},
): boolean {
  if (meta?.deleted === true) return false;
  if (options.isChild === true || options.isGoalRunSession === true) return false;
  return meta?.archived === true;
}

export interface SessionModelIdentity {
  readonly provider: string;
  readonly model: string;
}

/** A no-op is accepted only when Core proves the exact requested identity. */
export function confirmedSessionModelIdentity(
  result: SetSessionModelResult,
  requested: SessionModelIdentity,
): SessionModelIdentity | null {
  if (result.unsupported) return null;
  const hasAuthority = [result.provider, result.model, result.runtimeSettingsEventId]
    .every(value => typeof value === "string" && value.length > 0 && value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value));
  if (hasAuthority) {
    const actual = { provider: result.provider!, model: result.model! };
    return result.applied || (actual.provider === requested.provider && actual.model === requested.model)
      ? actual : null;
  }
  // Older daemons only return applied/summary. Never infer a no-op from prose.
  return result.applied ? requested : null;
}

/**
 * Restore the provider and model as one identity. A model id is not globally
 * meaningful: replaying a remembered Cerebras model through whatever
 * provider is currently the app default can create a valid-looking but
 * completely different session.
 */
export function restoredSessionModelIdentity(
  meta: Pick<SessionMeta, "provider" | "model"> | undefined,
  fallbackProvider: string,
): SessionModelIdentity | null {
  const model = meta?.model?.trim() ?? "";
  if (model.length === 0) return null;
  const provider = meta?.provider?.trim() || fallbackProvider.trim();
  if (provider.length === 0) return null;
  return { provider, model };
}

const KEY = "agenc-desktop:session-meta";

export function loadSessionMeta(): SessionMetaMap {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as SessionMetaMap)
      : {};
  } catch {
    return {};
  }
}

/** Keep UI mutations nonthrowing, but expose whether durable storage succeeded. */
export function saveSessionMeta(map: SessionMetaMap): boolean {
  try {
    const value = JSON.stringify(map);
    window.localStorage.setItem(KEY, value);
    return window.localStorage.getItem(KEY) === value;
  } catch {
    // storage unavailable
    return false;
  }
}

export function updateSessionMeta(
  map: SessionMetaMap,
  sessionId: string,
  patch: SessionMeta,
): SessionMetaMap {
  const next = { ...map, [sessionId]: { ...map[sessionId], ...patch } };
  saveSessionMeta(next);
  return next;
}

/** How long the sidebar's "Chat archived" line stays up before it leaves. */
export const ARCHIVE_UNDO_MS = 6_000;

/** The Archive menu item. Other `archived: true` writes do not ask for Undo. */
export type SessionMetaChangeCause = "archive";

export interface ArchiveUndoOffer {
  readonly sessionId: string;
  /** Meta copied before the archive, so Undo can put that chat back. */
  readonly previous: SessionMeta;
  readonly shownAt: number;
}

function copySessionMeta(meta: SessionMeta | undefined): SessionMeta {
  if (meta === undefined) return {};
  const { lineage, ...rest } = meta;
  return lineage === undefined ? { ...rest } : { ...rest, lineage: { ...lineage } };
}

/** Copy the chat's meta before `{ archived: true }` is written over it. */
export function beginArchiveUndo(
  map: SessionMetaMap,
  sessionId: string,
  now: number,
): ArchiveUndoOffer {
  return { sessionId, previous: copySessionMeta(map[sessionId]), shownAt: now };
}

/**
 * Put the pre-archive meta back. Merging the snapshot would keep
 * `archived: true`, because that key is not in the copy taken before it.
 */
export function restoreArchivedSession(
  map: SessionMetaMap,
  sessionId: string,
  previous: SessionMeta,
): SessionMetaMap {
  const restored = copySessionMeta(previous);
  const next: { [id: string]: SessionMeta } = { ...map };
  if (Object.keys(restored).length === 0) delete next[sessionId];
  else next[sessionId] = restored;
  saveSessionMeta(next);
  return next;
}

/** Pointer or keyboard focus on the undo line. Either one keeps it up. */
export function archiveUndoHeld(pointer: boolean, focus: boolean): boolean {
  return pointer || focus;
}

/**
 * Milliseconds until the line should go. `null` while it is held; `0` once
 * the six seconds are already up and nothing is holding it.
 */
export function archiveUndoDelay(
  offer: ArchiveUndoOffer,
  now: number,
  held: boolean,
): number | null {
  if (held) return null;
  const remaining = offer.shownAt + ARCHIVE_UNDO_MS - now;
  return remaining > 0 ? remaining : 0;
}

/**
 * A short title from the first prompt, made here with no model (shared/chatTitle.ts): its main request in about
 * six words, never the whole first line. Empty when the prompt has no words.
 *
 * The stored title carries no ellipsis of its own: every surface that
 * shows it truncates to ITS width with CSS, so baking "…" at an arbitrary
 * cut meant dots that showed even when the title fit, and dots that slid
 * out of view when it did not.
 */
export function titleFromPrompt(prompt: string): string {
  return titleFromMessage(prompt);
}

export { agentTitlePatch, renamedTitle };

/** Every listed chat whose agent named it, as `agentTitlePatch` says. The same map, unsaved, when none did. */
export function withAgentTitles(
  map: SessionMetaMap,
  sessions: readonly { readonly sessionId: string; readonly title?: string }[],
): SessionMetaMap {
  let next = map;
  for (const session of sessions) {
    if (session.title === undefined) continue;
    const patch = agentTitlePatch(next[session.sessionId], session.title);
    if (patch !== null) next = { ...next, [session.sessionId]: { ...next[session.sessionId], ...patch } };
  }
  if (next !== map) saveSessionMeta(next);
  return next;
}

/** A title saved by a build before titles kept where they came from: it may be the start of the first message. */
export function hasOldTitle(meta: SessionMeta | undefined): boolean {
  return typeof meta?.title === "string" && meta.titleSource === undefined;
}

/** The part of the app's API the old-title check reads messages through: `window.agenc`, a fake in tests. */
export interface OldTitleReads {
  /** Outside chats' own first messages, by session id: Desktop keeps their messages. */
  readonly outsideChatFirstMessages?: (sessionIds: readonly string[]) => Promise<Readonly<Record<string, string>>>;
  /** The earlier chats a chat moved to another agent shows above its own messages, oldest first. */
  readonly chatHistory?: (sessionId: string) => Promise<readonly ChatSegment[]>;
}

/** Each earlier chat's first message, oldest chat first: what a moved chat shows first, and where its title came from. */
export function earlierFirstMessages(segments: readonly ChatSegment[]): string[] {
  return segments.flatMap(({ snapshot }) => {
    const first = snapshot.entries.find(entry => entry.role === "user");
    return first !== undefined && first.text.length > 0 ? [first.text] : [];
  });
}

/**
 * The messages an older build may have cut each of these listed chats' titles from, by session id, first to last. A
 * chat moved to another agent shows the earlier chats' messages above its own and was given the title of the chat it
 * came from (2026-11-20: a Hermes Agent chat moved from Grok through OpenCode kept the cut of Grok's first message,
 * its own first message being "hi"), so each earlier chat's first message comes first; then an outside chat's own.
 * Only a chat the saved `meta` marks as moved has earlier chats to read. A Core chat's own first message comes from
 * its transcript, when Core reads it.
 */
export async function oldTitleMessages(read: OldTitleReads, sessionIds: readonly string[], meta: SessionMetaMap = {}):
  Promise<Readonly<Record<string, readonly string[]>>> {
  const outside = sessionIds.filter(id => isOutsideChatId(id));
  const none: Readonly<Record<string, string>> = {};
  const [own, earlier] = await Promise.all([
    outside.length > 0 && typeof read.outsideChatFirstMessages === "function"
      ? read.outsideChatFirstMessages(outside).catch(() => none) : none,
    Promise.all(sessionIds.map(id => meta[id]?.continuedChat === true && typeof read.chatHistory === "function"
      ? read.chatHistory(id).then(earlierFirstMessages, (): string[] => []) : [])),
  ]);
  const found: Record<string, readonly string[]> = {};
  sessionIds.forEach((id, at) => {
    const ownFirst = own[id];
    const messages = [...earlier[at]!, ...(typeof ownFirst === "string" ? [ownFirst] : [])];
    if (messages.length > 0) found[id] = messages;
  });
  return found;
}

/**
 * Chats an older build titled with the start of their first message, given here by session id (a chat's messages
 * that build may have cut it from, in order, as `oldTitleMessages` reads them), get their short title once
 * (`retitledOldChat`); every other title stays. A re-titled chat whose agent already named it in the
 * listed sessions takes that title at once (`withAgentTitles`). The same map, unsaved, when none changed.
 */
export function withRetitledOldChats(
  map: SessionMetaMap,
  firstMessages: Readonly<Record<string, string | readonly string[]>>,
  sessions: readonly { readonly sessionId: string; readonly title?: string }[],
  withoutModes?: (text: string) => string,
): SessionMetaMap {
  let next = map;
  for (const [sessionId, messages] of Object.entries(firstMessages)) {
    // The first message whose old cut the saved title is gives the new one.
    for (const message of typeof messages === "string" ? [messages] : messages) {
      const patch = retitledOldChat(next[sessionId], message, withoutModes);
      if (patch === null) continue;
      next = { ...next, [sessionId]: { ...next[sessionId], ...patch } };
      break;
    }
  }
  if (next === map) return map;
  saveSessionMeta(next);
  return withAgentTitles(next, sessions.filter(session => firstMessages[session.sessionId] !== undefined));
}

/** Titles saved by older builds end in a baked "…"; show them without it. */
export function displayTitle(title: string): string {
  return title.replace(/…\s*$/, "");
}

/**
 * Old builds could store a title that is nothing but the leading slice of
 * a mode prefix ("Plan mode is on. If this needs real work, use…"): no
 * user words at all. Callers treat those as having no title.
 */
const LEAKED_TITLE_STARTS = [
  "Plan mode is on.",
  "Swarm mode:",
  "Split this across a swarm of agents:",
];

export function isLeakedPrefixTitle(title: string): boolean {
  const bare = displayTitle(title).trim();
  return LEAKED_TITLE_STARTS.some((start) => bare.startsWith(start));
}
