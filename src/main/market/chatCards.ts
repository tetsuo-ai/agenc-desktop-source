/**
 * Which chat asked for which Market card (product decision, 2026-11-25: "Why doesn't the
 * card appear in the same chat?"). A chat's market tools note the card ids
 * their calls raise: a hire's or a request's approval, a worker quote. The
 * renderer reads the map to draw each card inside the chat that asked for it,
 * and shows the floating notice only for a chat that is not on screen.
 *
 * Display only: nothing here decides, sends or checks a card. A card that is
 * not in the map is drawn where it always was.
 */

import type { WalletClient } from "../../vendor/agenc-wallet/socket-client.js";

/** Kept per card id, at most this many: the oldest go first. */
export const MOST_CHAT_CARDS = 500;

export class ChatCards {
  readonly #cards = new Map<string, string>();
  /** The chat that asked to take each job, by task (rt15-a 4): a claim approved before the room watch looked. */
  readonly #jobs = new Map<string, string>();
  readonly #onNoted: (() => void) | undefined;

  constructor(onNoted?: () => void) {
    this.#onNoted = onNoted;
  }

  /** Note that `cardId` was asked for by the chat `sessionId`. */
  note(cardId: unknown, sessionId: string | undefined): void {
    if (typeof cardId !== "string" || cardId.length === 0 || cardId.length > 200) return;
    if (typeof sessionId !== "string" || sessionId.length === 0) return;
    if (this.#cards.get(cardId) === sessionId) return;
    this.#cards.delete(cardId);
    this.#cards.set(cardId, sessionId);
    while (this.#cards.size > MOST_CHAT_CARDS) this.#cards.delete(this.#cards.keys().next().value!);
    this.#onNoted?.();
  }

  sessionOf(cardId: string): string | undefined {
    return this.#cards.get(cardId);
  }

  /** Note that the chat `sessionId` asked to take the job `task`. */
  noteJob(task: unknown, sessionId: string | undefined): void {
    if (typeof task !== "string" || task.length === 0 || task.length > 200) return;
    if (typeof sessionId !== "string" || sessionId.length === 0) return;
    this.#jobs.delete(task);
    this.#jobs.set(task, sessionId);
    while (this.#jobs.size > MOST_CHAT_CARDS) this.#jobs.delete(this.#jobs.keys().next().value!);
  }

  /** The chat that asked to take the job `task`, if one did. */
  sessionOfJob(task: string): string | undefined {
    return this.#jobs.get(task);
  }

  snapshot(): Record<string, string> {
    return Object.fromEntries(this.#cards);
  }
}

/** A worker setup card's id in the map: one setup card per wallet agent. */
export function workerSetupCardId(agentId: string): string {
  return `setup:${agentId}`;
}

/** The one map for this app: the renderer reads it through `agenc:market:chatCards`. */
export const chatCards = new ChatCards();

/**
 * The chat a call record names. A chat's call id is `callIdentity`'s
 * `<session>:<tool use>`, both URI-encoded; anything else names no chat.
 */
export function chatOfCallId(callId: string | undefined | null): string | undefined {
  if (typeof callId !== "string") return undefined;
  const at = callId.indexOf(":");
  if (at <= 0) return undefined;
  try {
    return decodeURIComponent(callId.slice(0, at));
  } catch {
    return undefined;
  }
}

/** The card ids a wallet answer or request names: an approval, a worker quote. */
export function cardIdsIn(method: string, params: unknown, result: unknown): string[] {
  const ids: string[] = [];
  const take = (value: unknown): void => {
    if (typeof value === "string" && value.length > 0) ids.push(value);
  };
  const record = (value: unknown): Record<string, unknown> | null =>
    value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  const asked = record(params);
  if (asked && (method === "approvals.wait" || method === "approvals.get" || method === "approvals.outcome")) take(asked.approvalId);
  const answer = record(result);
  if (answer) {
    take(record(answer.approval)?.id);
    if (typeof answer.id === "string" && answer.id.startsWith("work_")) take(answer.id);
    take(record(answer.quote)?.id);
  }
  return [...new Set(ids)];
}

/** The job a claim quote is for: the chat that asked for it takes the job's later cards too. */
export function claimTaskIn(method: string, result: unknown): string | null {
  if (method !== "work.quote" || result === null || typeof result !== "object") return null;
  const quote = result as { action?: unknown; job?: { task?: unknown } | null };
  return quote.action === "claim" && typeof quote.job?.task === "string" && quote.job.task !== "" ? quote.job.task : null;
}

/** A connection that notes, for the chat `sessionId`, every card its calls name. */
export function notingChatCards(client: WalletClient, sessionId: string | undefined, cards: ChatCards = chatCards): WalletClient {
  if (typeof sessionId !== "string" || sessionId.length === 0) return client;
  return {
    role: client.role,
    agentId: client.agentId,
    close: () => client.close(),
    call: (async (method: string, params: unknown, options?: { signal?: AbortSignal }) => {
      for (const id of cardIdsIn(method, params, undefined)) cards.note(id, sessionId);
      const result = await (client.call as (m: string, p: unknown, o?: { signal?: AbortSignal }) => Promise<unknown>)(method, params, options);
      for (const id of cardIdsIn(method, undefined, result)) cards.note(id, sessionId);
      const claim = claimTaskIn(method, result);
      if (claim !== null) cards.noteJob(claim, sessionId);
      return result;
    }) as WalletClient["call"],
  };
}
