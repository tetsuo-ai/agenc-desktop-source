/**
 * What became of each Market call that can spend or change something public:
 * a service change (market_offer), a hire (market_hire) and a posted request
 * (market_post), one record per call.
 *
 * A record is kept by a stable key: the money (real or practice), the agent
 * (its id is the wallet's own, random and kept with the wallet), and the call
 * (`callIdentity` in `marketTools.ts`: the chat and Core's id for the call).
 * Never by a connection or a start of the wallet: a call delivered again after
 * Desktop restarted or reconnected is the same call. Each record also keeps a
 * fingerprint of what the call asks, its arguments normalized (`ask`): the
 * same call delivered again asks the same, and a call that reuses another's id
 * for something else is refused, never merged with it and never sent twice.
 *
 * Real money's records are written to `<userData>/market-calls.json` before
 * anything is sent, so a restart never forgets a call that may have gone out.
 * A call is kept only once it is written: when the write fails, nothing is
 * sent for it (`reserve`). A file that is there but cannot be read is not an
 * empty book: no call is admitted until it can be read again, or until it is
 * gone (the person reset it). Practice money's are kept in memory: its wallet
 * is new every run.
 *
 * Compacting drops only answers, never who a call was: a settled call keeps
 * its key and fingerprint for at least 30 days, so a call delivered again in
 * that time is never admitted again; only the answers of the newest 100
 * settled calls of an agent are kept. A record still under way, or of unknown
 * outcome, is never dropped. At most `MAX_RECORDS` records are kept, all
 * agents together; at that many no new call is admitted until older ones age
 * out.
 */

import { storedUsdc } from "./sellerToolTerms.js";
import { createHash } from "node:crypto";
import { replaceFileSync } from "../replaceFile.js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { validListingPeriod, type MarketNetwork } from "../../shared/market.js";

export type CallTool = "market_offer" | "market_hire" | "market_post";

/**
 * Where a call stands. "asked": it waits for the person's yes, or was just
 * admitted, and nothing was sent. "sending": the request is going out, or went
 * out and its answer is not in yet. "unknown": it went out and Market did not
 * say what became of it. "sent": a hire or a request Market answered; the job
 * lives on in Market. "final": its outcome is settled and kept as `result`.
 */
export type CallState = "asked" | "sending" | "unknown" | "sent" | "final";

export interface CallRecord {
  readonly key: string;
  readonly tool: CallTool;
  readonly network: MarketNetwork;
  readonly agentId: string;
  readonly callId: string;
  /** Explicit purchase ID scoped to the chat, even across a model retry with a new call ID. */
  readonly operation?: string;
  /** What the call asks, its arguments normalized (`askFingerprint`). Empty for a record kept before it was. */
  readonly ask: string;
  state: CallState;
  /** What the call asks Market to do, to recognise it once done (a service change). */
  intent?: unknown;
  /** The settled answer, for a "final" call. */
  result?: unknown;
  /** Its answer is no longer kept: the call is settled, and is never admitted again. */
  compacted?: boolean;
  /** When the request last went out (ms). */
  sentAt?: number;
  /**
   * The wallet service that took the request (`WalletInstance.id`). While that
   * same service runs, a change of unknown outcome may still be made there, so
   * nothing else changes the agent's services; once another one answers, it
   * can no longer happen.
   */
  instance?: string;
  readonly createdAt: number;
  updatedAt: number;
}

/** What `reserve` came to: kept, or why nothing may be sent. */
export type Reserved = "kept" | "unreadable" | "full" | "not_saved";

/** Settled records whose answer is kept, per agent; older ones keep only who they were. */
const ANSWERS_KEPT = 100;
/** How long a settled call is known at least: delivered again in that time, it is never admitted again. */
export const IDENTITY_KEPT_MS = 30 * 24 * 60 * 60_000;
/** Records kept at most, all agents together. */
export const MAX_RECORDS = 10_000;

/**
 * The sentences for a call `reserve` did not keep. Nothing was sent for it now.
 * With the record unreadable, whether the same call went out before is not
 * known: a call that has an id is answered "unknown" with this sentence.
 */
export const BOOK_UNREADABLE =
  "Market cannot read its record of earlier requests from chats (market-calls.json in AgenC's data folder), so it cannot tell whether this one was already sent. Nothing was sent now. To go on, put back a readable copy of that file, or move it out of the folder to start a new record.";
export const BOOK_FULL =
  "Market keeps a record of every request chats sent in the last 30 days, and it is full, so nothing was sent. Try again later, or do it in Market.";
export const NOT_SAVED = "Market could not save its record of this request on this computer, so nothing was sent. Try again in a moment.";

export function reserveRefusal(reserved: Exclude<Reserved, "kept">): string {
  return reserved === "unreadable" ? BOOK_UNREADABLE : reserved === "full" ? BOOK_FULL : NOT_SAVED;
}

/** The stable key of one call. */
export function callKey(network: MarketNetwork, agentId: string, callId: string): string {
  return [network, agentId, callId].join("\u0000");
}

/** A short fingerprint of a value, the same for the same value whatever the order of its keys. */
export function askFingerprint(value: unknown): string {
  const canonical = (entry: unknown): unknown => {
    if (Array.isArray(entry)) return entry.map(canonical);
    if (entry !== null && typeof entry === "object") {
      const object = entry as Record<string, unknown>;
      return Object.fromEntries(Object.keys(object).sort().map((name) => [name, canonical(object[name])]));
    }
    return entry === undefined ? null : entry;
  };
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex").slice(0, 32);
}

const TOOLS: ReadonlySet<string> = new Set<CallTool>(["market_offer", "market_hire", "market_post"]);
const STATES: ReadonlySet<string> = new Set<CallState>(["asked", "sending", "unknown", "sent", "final"]);
/** What a service change came to (`OfferOutcome` in marketOffers.ts). */
const OFFER_OUTCOMES: ReadonlySet<string> = new Set(["listed", "done", "pending", "waiting", "draft", "refused", "declined", "unknown"]);
/** Where a hire or a request may stand on disk: it is written first as going out. */
const SPEND_STATES: ReadonlySet<string> = new Set<CallState>(["sending", "unknown", "sent", "final"]);
const operationId = z.string().uuid();

// With only an operation ID, marketTools keeps a definite refusal as "asked".
// The same terms can be retried under that key, but no answer is outstanding.
function retryableRefusal(record: Partial<CallRecord>): boolean {
  if (record.state !== "asked" || record.tool === "market_offer" || record.operation !== undefined ||
      !record.callId?.startsWith("op:") || record.sentAt === undefined || !/^[a-f0-9]{32}$/.test(record.ask ?? "")) return false;
  const id = record.callId.slice(3);
  return id === id.toLowerCase() && operationId.safeParse(id).success;
}

function settledCall(record: CallRecord): boolean {
  return record.state === "sent" || record.state === "final" || retryableRefusal(record);
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** A service price in dollars, SOL lamports or USDC base units. */
function isPrice(value: unknown): boolean {
  if (!isObject(value)) return false;
  if ("mint" in value || "units" in value || "decimals" in value) return storedUsdc(value);
  return (typeof value.usdCents === "number" && Number.isFinite(value.usdCents) && value.lamports === undefined) ||
    (typeof value.lamports === "string" && /^[0-9]+$/.test(value.lamports) && value.usdCents === undefined);
}

/** A service change as it is kept to be recognised once made (`Intent` in marketOffers.ts). */
function isIntent(value: unknown): boolean {
  if (!isObject(value)) return false;
  const words = typeof value.name === "string" && typeof value.summary === "string" && isPrice(value.price);
  switch (value.kind) {
    case "create":
      return words && (value.draftId === null || typeof value.draftId === "string");
    case "change":
    case "resume":
      return words && typeof value.offerId === "string" && (value.deliverySecs === undefined || validListingPeriod(value.deliverySecs));
    case "pause":
    case "retire":
      return typeof value.offerId === "string";
    default:
      return false;
  }
}

/** A settled answer as its tool gives one. */
function isAnswer(tool: string, value: unknown): boolean {
  if (!isObject(value) || typeof value.ok !== "boolean" || typeof value.message !== "string") return false;
  if (tool === "market_offer") return typeof value.outcome === "string" && OFFER_OUTCOMES.has(value.outcome);
  return value.outcome === undefined || value.outcome === "unknown";
}

/** Whether a record is one this app writes: its tool, its state and what it keeps belong together. */
function wellFormed(record: Partial<CallRecord>): boolean {
  const { tool, state } = record;
  if (tool === "market_offer") {
    if (record.intent !== undefined && !isIntent(record.intent)) return false;
    // Once it went out it is recognised by what it asked for.
    if ((state === "sending" || state === "unknown" || state === "sent") && record.intent === undefined) return false;
  } else {
    if ((!SPEND_STATES.has(state as string) && !retryableRefusal(record)) || record.intent !== undefined) return false;
  }
  if (state === "final") return record.compacted === true ? record.result === undefined : isAnswer(tool as string, record.result);
  return record.result === undefined && record.compacted === undefined;
}

/** The records in a book's file, or null when it is not one this app wrote. */
function parseBook(text: string): CallRecord[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const book = parsed as { version?: unknown; calls?: unknown } | null;
  if (book === null || typeof book !== "object" || book.version !== 1 || !Array.isArray(book.calls)) return null;
  const records: CallRecord[] = [];
  const keys = new Set<string>();
  const operations = new Set<string>();
  for (const entry of book.calls) {
    const record = entry as Partial<CallRecord> | null;
    if (record === null || typeof record !== "object") return null;
    const { key, tool, network, agentId, callId, state, updatedAt } = record;
    if (
      typeof key !== "string" || typeof agentId !== "string" || agentId.length === 0 || typeof callId !== "string" ||
      callId.length === 0 || typeof tool !== "string" || !TOOLS.has(tool) || network !== "mainnet" ||
      typeof state !== "string" || !STATES.has(state) || typeof updatedAt !== "number" ||
      key !== callKey(network, agentId, callId) || keys.has(key) ||
      (record.ask !== undefined && typeof record.ask !== "string") ||
      (record.sentAt !== undefined && typeof record.sentAt !== "number") ||
      (record.createdAt !== undefined && typeof record.createdAt !== "number") ||
      (record.compacted !== undefined && typeof record.compacted !== "boolean") ||
      (record.instance !== undefined && (typeof record.instance !== "string" || record.instance.length === 0)) ||
      !wellFormed(record)
    ) return null;
    if (record.operation !== undefined) {
      // Both identities use callIdentity's escaped chat prefix. A damaged or
      // ambiguous mapping must never send a retry under a second wallet key.
      const { operation } = record;
      const split = callId.indexOf(":");
      if (tool === "market_offer" || !record.ask || typeof operation !== "string" || split <= 0 ||
          !operation.startsWith(callId.slice(0, split + 1))) return null;
      const id = operation.slice(split + 1);
      const binding = callKey(network, agentId, operation);
      if (id !== id.toLowerCase() || !operationId.safeParse(id).success || operations.has(binding)) return null;
      operations.add(binding);
    }
    keys.add(key);
    records.push({ ...(record as CallRecord), ask: record.ask ?? "", createdAt: record.createdAt ?? updatedAt });
  }
  return records;
}

export class MarketCallBook {
  readonly #file: string | null;
  readonly #records = new Map<string, CallRecord>();
  readonly #log: ((line: string) => void) | undefined;
  readonly #now: () => number;
  readonly #maxRecords: number;
  /** The file is there but could not be read: no call is admitted until it can, or until it is gone. */
  #unreadable = false;

  constructor(file: string | null, log?: (line: string) => void, options: { readonly now?: () => number; readonly maxRecords?: number } = {}) {
    this.#file = file;
    this.#log = log;
    this.#now = options.now ?? Date.now;
    this.#maxRecords = options.maxRecords ?? MAX_RECORDS;
    this.#load();
  }

  #load(): void {
    const file = this.#file;
    if (file === null) return;
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      // Not there: the first use, or the person reset it. Anything else is a record that cannot be read.
      const code = (error as NodeJS.ErrnoException).code;
      const missing = code === "ENOENT" || code === "ENOTDIR";
      if (!missing && !this.#unreadable) this.#log?.(`market: the record of calls cannot be read (${error instanceof Error ? error.message : String(error)})`);
      if (missing) this.#forgetMainnet();
      this.#unreadable = !missing;
      return;
    }
    const records = parseBook(text);
    if (records === null) {
      if (!this.#unreadable) this.#log?.("market: the record of calls is damaged; no call from a chat is sent until it can be read");
      this.#unreadable = true;
      return;
    }
    this.#forgetMainnet();
    for (const record of records) this.#records.set(record.key, record);
    this.#unreadable = false;
  }

  #forgetMainnet(): void {
    for (const [key, record] of this.#records) if (record.network === "mainnet") this.#records.delete(key);
  }

  /**
   * Whether calls of this money may be kept and sent. False while real
   * money's file is there but cannot be read; it is read again each time.
   */
  usable(network: MarketNetwork): boolean {
    if (network !== "mainnet") return true;
    if (this.#unreadable) this.#load();
    return !this.#unreadable;
  }

  get(key: string): CallRecord | undefined {
    return this.#records.get(key);
  }

  purchase(network: MarketNetwork, agentId: string, operation: string): CallRecord | undefined {
    for (const record of this.#records.values()) {
      if (record.network === network && record.agentId === agentId && record.operation === operation) return record;
    }
    return undefined;
  }

  /** How many records are kept, all agents and both kinds of money together. */
  get size(): number {
    return this.#records.size;
  }

  /**
   * Keep a call before anything is sent for it, with `patch` applied: for
   * real money, written to disk before this returns. Anything but "kept"
   * changed nothing, here or on disk, and nothing may be sent for the call.
   */
  reserve(record: CallRecord, patch: Partial<Pick<CallRecord, "state" | "intent" | "sentAt" | "instance">> = {}): Reserved {
    if (!this.usable(record.network)) return "unreadable";
    const before = this.#records.get(record.key);
    if (before === undefined) {
      this.#compact();
      if (this.#records.size >= this.#maxRecords) return "full";
    }
    const was = { state: record.state, intent: record.intent, sentAt: record.sentAt, instance: record.instance, updatedAt: record.updatedAt };
    Object.assign(record, patch, { updatedAt: this.#now() });
    this.#records.set(record.key, record);
    if (record.network !== "mainnet" || this.#write()) return "kept";
    // Not written: as it was, so nothing is sent on a record a restart would not know.
    Object.assign(record, was);
    for (const name of ["intent", "sentAt", "instance"] as const) if (was[name] === undefined) delete record[name];
    if (before === undefined) this.#records.delete(record.key);
    else this.#records.set(record.key, before);
    return "not_saved";
  }

  /**
   * Keep what became of a call. Written for real money; when the write fails
   * the record still stands here, and the file keeps the older, safer state.
   */
  put(record: CallRecord, patch: Partial<Pick<CallRecord, "state" | "intent" | "result" | "sentAt">> = {}): void {
    Object.assign(record, patch, { updatedAt: this.#now() });
    // Only a settled call keeps an answer.
    if (record.state !== "final") {
      delete record.result;
      delete record.compacted;
    }
    this.#records.set(record.key, record);
    this.#compact();
    // A file that cannot be read is never written over: it may hold calls this run does not know.
    if (record.network === "mainnet" && !this.#unreadable) this.#write();
  }

  /** Records of one agent that are not settled: under way, waiting, or of unknown outcome. */
  open(agentId: string, since = 0): CallRecord[] {
    return [...this.#records.values()].filter((record) =>
      record.agentId === agentId && !settledCall(record) && record.updatedAt >= since);
  }

  /**
   * Answers go, who a call was stays: a settled call is forgotten only after
   * `IDENTITY_KEPT_MS`, and only the newest `ANSWERS_KEPT` of an agent keep
   * their answer. Unsettled records are never touched.
   */
  #compact(): void {
    const now = this.#now();
    const settled = new Map<string, CallRecord[]>();
    for (const [key, record] of this.#records) {
      if (!settledCall(record)) continue;
      if (now - record.updatedAt > IDENTITY_KEPT_MS) {
        this.#records.delete(key);
        continue;
      }
      const list = settled.get(record.agentId) ?? [];
      list.push(record);
      settled.set(record.agentId, list);
    }
    for (const list of settled.values()) {
      list.sort((a, b) => b.updatedAt - a.updatedAt);
      // A "sent" call keeps what it asked for: a pause not yet confirmed is still checked against it.
      for (const record of list.slice(ANSWERS_KEPT)) {
        if (record.state !== "final" || record.compacted === true) continue;
        delete record.result;
        delete record.intent;
        record.compacted = true;
      }
    }
  }

  /** Write real money's records. False when they could not be written. */
  #write(): boolean {
    const file = this.#file;
    if (file === null) return true;
    const calls = [...this.#records.values()].filter((record) => record.network === "mainnet");
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const temporary = `${file}.${process.pid}.tmp`;
      writeFileSync(temporary, `${JSON.stringify({ version: 1, calls })}\n`, { mode: 0o600 });
      replaceFileSync(temporary, file);
      return true;
    } catch (error) {
      this.#log?.(`market: calls could not be saved (${error instanceof Error ? error.message : String(error)})`);
      return false;
    }
  }
}
