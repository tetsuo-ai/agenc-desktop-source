import type { PermissionMode } from "../../shared/types.js";
import { marketWordsOut, wordsKey, type MarketWords } from "./marketWordsOut.js";

export const IN_PLAN = "This chat is in Plan. Switch the mode first.";
/** A yes on an agent's own card is good for the call it was given for, and only this long. A card itself waits for the person. */
const YES_LASTS_MS = 120_000;

/** A read never posts anything. In particular retryMessages can send, and join changes the job. */
export const MARKET_READS: Readonly<Record<string, readonly unknown[] | true>> = {
  market_find: true, market_balance: true, market_status: true, market_open_tasks: true,
  market_work: ["list"], market_offer: ["list"], market_inquiry: ["list", "select"],
  market_review: ["record"],
  market_job: ["status", "history", "refresh", "collect", "readDeliveryChunk", "acknowledgeDeliveryChunk"],
};

export function marketRead(tool: string, action: unknown): boolean {
  const reads = MARKET_READS[tool];
  return reads === true || Array.isArray(reads) && reads.includes(action);
}

/** Only main holds a turn object. A new turn, even in the same chat, inherits no approvals. */
export interface MarketChat {
  readonly mode: PermissionMode;
  readonly turn?: object;
  ask(tool: string, input: Record<string, unknown>, card: MarketWords, signal: AbortSignal): Promise<boolean>;
}
export type MarketChats = (session: string) => MarketChat | undefined;

interface Approval { key: string; until: number; forget: () => void }
const approvals = new WeakMap<object, Set<Approval>>();

/** Called on a person's answer to an adapter card, never on a tool call or a server card. */
export function approvedWords(turn: object, tool: string, input: unknown): (() => void) | undefined {
  const key = wordsKey(tool, input);
  if (!key) return;
  const pending = approvals.get(turn) ?? new Set<Approval>();
  const approval = { key, until: Date.now() + YES_LASTS_MS, forget: () => {
    clearTimeout(timer);
    pending.delete(approval);
  } };
  const timer = setTimeout(approval.forget, YES_LASTS_MS).unref();
  pending.add(approval);
  approvals.set(turn, pending);
  return approval.forget;
}

export async function checkWords(chat: MarketChat | undefined, tool: string, input: Record<string, unknown>,
  signal: AbortSignal): Promise<string | undefined> {
  const card = marketWordsOut(tool, input);
  if (!card) return;
  if (!chat?.turn || signal.aborted) return "This chat is no longer waiting for an answer.";
  if (chat.mode === "bypassPermissions") return;
  if (card.cannotAllow) return card.reason;
  const key = wordsKey(tool, input);
  const pending = approvals.get(chat.turn);
  if (pending) {
    for (const approval of pending) {
      if (approval.key !== key || approval.until <= Date.now()) continue;
      approval.forget();
      return;
    }
  }
  // An agent may call the server directly, without its own permission request. This card waits like every other one:
  // for the person, the end of the turn or an agent that gives up.
  if (!await chat.ask(tool, input, card, signal) || signal.aborted) return "The person did not approve these words.";
}
