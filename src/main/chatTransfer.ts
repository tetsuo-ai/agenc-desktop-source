import { chatWallet, SEND_ONLY } from "./chatWallet.js";
import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChatSegment } from "../shared/chatTransfer.js";
import type { UsageInfo } from "../shared/types.js";

/** Each destination keeps an immutable copy of its immediate predecessor. */
export class ChatTransfers {
  constructor(private readonly directory: string) {}

  private file(id: string): string {
    return join(this.directory, createHash("sha256").update(id).digest("hex") + ".json");
  }

  async read(id: string): Promise<ChatSegment[]> {
    const segments: ChatSegment[] = [];
    const seen = new Set<string>();
    while (!seen.has(id)) {
      seen.add(id);
      let segment: ChatSegment;
      try { segment = JSON.parse(await readFile(this.file(id), "utf8")) as ChatSegment; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return segments.reverse();
        throw error;
      }
      segments.push(segment);
      id = segment.snapshot.sessionId;
    }
    throw new Error("Earlier messages could not be loaded.");
  }

  async copy(target: string, segment: ChatSegment, wall?: { source: boolean; target: boolean }): Promise<void> {
    const snapshot = segment.snapshot;
    if (snapshot.sessionId === target || snapshot.truncated || snapshot.activeTurn) {
      throw new Error("The full, idle conversation is needed to switch agents.");
    }
    if (snapshot.entries.some(entry => entry.textPreview)) throw new Error("A message could not be loaded. Reopen the chat and try again.");
    // A switch copies the earlier transcript. Do not feed peer text to
    // an unprotected engine, or grant access on a history it could read.
    const prior = chatWallet.state(snapshot.sessionId);
    if (wall && prior === "messages" && !wall.target) throw new Error(SEND_ONLY);
    chatWallet.inherit(snapshot.sessionId, target);
    if (wall && !wall.source && !prior) {
      const refusal = chatWallet.mark(target, "wallet");
      if (refusal) throw new Error(refusal);
    }
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temp = join(this.directory, randomUUID() + ".tmp");
    try {
      await writeFile(temp, JSON.stringify(segment), { flag: "wx", mode: 0o600 });
      await link(temp, this.file(target));
    } finally { await unlink(temp).catch(() => {}); }
  }
}

/**
 * The share of the new engine's context window the earlier messages may take.
 * The same first request also carries the CLI's own instructions and tools
 * (about 30k tokens in the recorded first requests of Claude Code and Codex)
 * and the person's message, and the turn then needs room for its own work,
 * its tool results and its answer before the CLI has to compact.
 */
export const HANDOVER_SHARE = 1 / 4;
/** The budget when the window is unknown: a quarter of 128k tokens, the smallest window these agents usually run on. */
export const HANDOVER_FALLBACK_TOKENS = 32_000;
/**
 * A budget never goes above this, whatever the window (lead, 2026-11-18): a quarter of a 1M or 2M window is
 * 250k or 500k tokens, dollars per switch for little more continuity. 64k tokens is about fifty pages.
 */
export const HANDOVER_MAX_TOKENS = 64_000;
/** A budget never goes below this, so the first message and the note always have room. */
const MIN_HANDOVER_TOKENS = 1_000;
/** A shortened message keeps at least this much of its text, or it is left out. */
const MIN_KEPT_BYTES = 200;

const HEADER = "Earlier messages in this conversation:\n";

interface HandedMessage { readonly role: string; readonly text: string }

/** A cheap token count: UTF-8 bytes / 4, as Core estimates. ASCII text is characters / 4; other scripts count more. */
export function estimateTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, "utf8") / 4);
}

/** The tokens the earlier messages may take, from the new engine's context window (absent or 0: unknown). */
export function handoverBudget(contextWindow?: number | null): number {
  if (typeof contextWindow !== "number" || !Number.isFinite(contextWindow) || contextWindow <= 0) return HANDOVER_FALLBACK_TOKENS;
  return Math.min(HANDOVER_MAX_TOKENS, Math.max(MIN_HANDOVER_TOKENS, Math.floor(contextWindow * HANDOVER_SHARE)));
}

/**
 * The earlier messages for the new engine's first message, within the budget
 * its context window allows. A history that fits is sent whole, exactly as
 * before. A longer one keeps the person's first message and then the newest
 * messages that fit, whole and in order, and says how many were left out.
 */
export function transferContext(history: readonly ChatSegment[], contextWindow?: number | null): string | undefined {
  const messages = history.flatMap(segmentMessages);
  if (!messages.length) return undefined;
  const whole = HEADER + JSON.stringify(messages);
  const limit = handoverBudget(contextWindow) * 4;
  return Buffer.byteLength(whole) <= limit ? whole : fitted(messages, limit);
}

/**
 * One segment's messages, in order. An outside agent's proposed plan goes in as its words right after the
 * person's message of that turn: a Codex Plan turn answers with its plan alone, and what the person chose on
 * its question card lives only in that plan (the next agent once read "unknown" for it, 2026-11-18).
 */
function segmentMessages({ snapshot, outsideTurns }: ChatSegment): HandedMessage[] {
  const plans = new Map<string, string>();
  for (const turn of outsideTurns ?? []) {
    const text = turn.parts.flatMap(part => part.type === "plan" && part.origin === "plan" && part.steps.length > 0
      ? [`${part.title ?? "Plan"}:\n${part.steps.map(step => `- ${step.text}`).join("\n")}`] : []).join("\n\n");
    if (text) plans.set(turn.id, text);
  }
  const messages: HandedMessage[] = [];
  for (const entry of snapshot.entries) {
    if ((entry.role !== "user" && entry.role !== "assistant") || !entry.text.trim()) continue;
    messages.push({ role: entry.role, text: entry.text });
    const plan = entry.role === "user" && entry.turnId !== undefined ? plans.get(entry.turnId) : undefined;
    if (plan === undefined) continue;
    messages.push({ role: "assistant", text: plan });
    plans.delete(entry.turnId!);
  }
  return messages;
}

/**
 * The earlier messages after an agent switch. `contextWindow` says the window
 * of the model the new engine will use, or null when the app does not know it.
 */
export async function handoverContext(transfers: ChatTransfers, sessionId: string,
  contextWindow: () => Promise<number | null>): Promise<string | undefined> {
  const history = await transfers.read(sessionId);
  if (history.length === 0) return undefined;
  return transferContext(history, await contextWindow().catch(() => null));
}

/**
 * The window Core works in for a session's model, from Core's own snapshot of
 * the session: the effective window when Core reports it, else the model's
 * window. Null when Core does not say, fails, or takes longer than `timeoutMs`.
 */
export async function coreContextWindow(usage: () => Promise<UsageInfo | null>, timeoutMs = 2_000): Promise<number | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const snapshot = await Promise.race([usage(), new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); })]);
    const breakdown = snapshot?.contextBreakdown;
    return [breakdown?.effectiveWindowTokens, breakdown?.windowTokens]
      .find((window): window is number => typeof window === "number" && Number.isFinite(window) && window > 0) ?? null;
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** The line that says how many messages were left out. */
function leftOut(count: number, afterFirst: boolean): string {
  return `${count} earlier message${count === 1 ? "" : "s"} left out${afterFirst ? " after the first message" : ""}.\n`;
}

/**
 * The person's first message, then the newest messages that fit whole, all
 * within `limit` bytes. The first message takes at most half the room. At most
 * one message is shortened: the first one when it alone is over half the room
 * (it gets what the newest messages leave), else the newest one when not even
 * it fits whole.
 */
function fitted(messages: readonly HandedMessage[], limit: number): string {
  const firstAt = messages.findIndex(message => message.role === "user");
  const first = firstAt < 0 ? null : messages[firstAt]!;
  // Each message is counted with a comma, so the list's commas are always covered.
  const cost = (message: HandedMessage) => Buffer.byteLength(JSON.stringify(message)) + 1;
  // The list's room: the header, the longest note and the brackets stay out of it.
  const room = limit - Buffer.byteLength(HEADER + leftOut(messages.length, true)) - 2;
  const half = Math.floor(room / 2);
  const firstCost = first === null ? 0 : cost(first);
  const firstWhole = firstCost <= half;
  const tailRoom = room - (firstWhole ? firstCost : half);
  let start = messages.length;
  let used = 0;
  while (start - 1 > firstAt) {
    const next = cost(messages[start - 1]!);
    if (used + next > tailRoom) break;
    used += next;
    start -= 1;
  }
  let tail = messages.slice(start);
  let head = first;
  if (first !== null && !firstWhole) {
    head = shortened(first, room - used - 1);
  } else if (tail.length === 0 && messages.length - 1 > firstAt) {
    const newest = shortened(messages[messages.length - 1]!, tailRoom - 1);
    if (newest !== null) tail = [newest];
  }
  const kept = head === null ? tail : [head, ...tail];
  const count = messages.length - kept.length;
  // Only messages between the first and the newest kept are missing when nothing came before the first.
  return HEADER + (count > 0 ? leftOut(count, head !== null && firstAt === 0) : "") + JSON.stringify(kept);
}

/** `message` shortened to at most `bytes` of JSON: its start and its end around a marker. Null when too little would be left. */
function shortened(message: HandedMessage, bytes: number): HandedMessage | null {
  const { role, text } = message;
  const marker = (count: number) => `\n\n[... ${count} characters left out ...]\n\n`;
  const room = bytes - Buffer.byteLength(JSON.stringify({ role, text: "" })) - jsonBytes(marker(text.length));
  if (room < MIN_KEPT_BYTES) return null;
  // The start takes up to half the room, whole characters only; the end takes what is left.
  let end = 0;
  let used = 0;
  while (end < text.length) {
    const code = text.codePointAt(end)!;
    if (used + jsonCharBytes(code) > room / 2) break;
    used += jsonCharBytes(code);
    end += code > 0xffff ? 2 : 1;
  }
  let start = text.length;
  while (start > end) {
    // The character that ends at `start`: one code unit, or a surrogate pair.
    const pair = start - 2 >= end && isLowSurrogate(text.charCodeAt(start - 1)) && isHighSurrogate(text.charCodeAt(start - 2));
    const at = pair ? start - 2 : start - 1;
    const cost = jsonCharBytes(text.codePointAt(at)!);
    if (used + cost > room) break;
    used += cost;
    start = at;
  }
  return { role, text: text.slice(0, end) + marker(start - end) + text.slice(start) };
}

const isHighSurrogate = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const isLowSurrogate = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;

/** Bytes `text` takes inside a JSON string, in UTF-8. */
function jsonBytes(text: string): number {
  return Buffer.byteLength(JSON.stringify(text)) - 2;
}

/** Bytes one code point takes inside a JSON string as JSON.stringify writes it, in UTF-8. */
function jsonCharBytes(code: number): number {
  if (code === 0x22 || code === 0x5c) return 2;
  if (code < 0x20) return code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d ? 2 : 6;
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  // A lone surrogate is written as an escape.
  if (code >= 0xd800 && code <= 0xdfff) return 6;
  return code < 0x10000 ? 3 : 4;
}
