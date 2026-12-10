import { AGENC_CONNECTION_URL } from "./marketConnection.js";

/** Seconds between two reads of each kind that the server can ask Desktop to slow down. */
export interface PollSeconds {
  readonly marketPanel: number;
  readonly settingsOverview: number;
  readonly walletTick: number;
  readonly history: number;
  readonly priceTtl: number;
}

/** What Desktop does when the server says nothing (an older server, or no answer yet). */
export const DEFAULT_POLL_SECONDS: PollSeconds = {
  marketPanel: 20,
  settingsOverview: 10,
  walletTick: 60,
  history: 300,
  priceTtl: 300,
};

/** The safe range for each interval, in seconds: the server cannot make Desktop poll faster or slower than this. */
export const POLL_RANGES: Readonly<Record<keyof PollSeconds, readonly [number, number]>> = {
  marketPanel: [20, 900],
  settingsOverview: [10, 1800],
  walletTick: [20, 900],
  history: [300, 3600],
  priceTtl: [60, 3600],
};

/** How much slower each interval gets once today's read allowance is used up. */
export const SLOW_FACTOR = 4;
/** How long to wait to read the policy again: the server's `recomputeSeconds`, kept within this. */
const RECOMPUTE_RANGE: readonly [number, number] = [60, 3600];
const DEFAULT_RECOMPUTE_SECONDS = 900;
const RETRY_RANGE: readonly [number, number] = [30, 3600];
const POLICY_TIMEOUT_MS = 8_000;
const MAX_BODY_BYTES = 16_384;
/** Two reads at least this far apart, whatever asks (a 429 storm must not become a policy storm). */
const MIN_READ_GAP_MS = 30_000;

const clamp = (value: number, [low, high]: readonly [number, number]): number => Math.min(high, Math.max(low, value));

function seconds(value: unknown, key: keyof PollSeconds): number | undefined {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) && number > 0 ? clamp(number, POLL_RANGES[key]) : undefined;
}

/** What one answer from the server told. Every field is optional: an old or partial answer tells less. */
export interface PolicyFacts {
  readonly intervals: Partial<PollSeconds>;
  readonly backgroundPolling?: boolean;
  readonly remaining?: number;
  readonly resetAtMs?: number;
  readonly recomputeSeconds?: number;
  /** Where the storefront's shared reads live (prices, task lists, open jobs). Absent: the server does not offer them. */
  readonly sharedReads?: SharedReadsFact;
}

/** What the server says about shared reads: they are on or off, and the storefront origin (null: AgenC's own). */
export interface SharedReadsFact {
  readonly enabled: boolean;
  readonly baseUrl: string | null;
}

/** Only AgenC's own hosts, over https: the server cannot point the wallet anywhere else. */
export function safeSharedBase(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
    return /(^|\.)agenc\.(tech|ag)$/i.test(url.hostname) ? url.origin : null;
  } catch {
    return null;
  }
}

/** The `sharedReads` field of the policy body, or undefined when it is missing or not the shape. */
export function parseSharedReads(value: unknown): SharedReadsFact | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.enabled !== "boolean") return undefined;
  return { enabled: record.enabled, baseUrl: safeSharedBase(record.baseUrl) };
}

const BODY_KEYS: Readonly<Record<keyof PollSeconds, string>> = {
  marketPanel: "marketPanel", settingsOverview: "settingsOverview", walletTick: "walletTick", history: "history", priceTtl: "priceTtl",
};
const HEADER_KEYS: Readonly<Record<keyof PollSeconds, string>> = {
  marketPanel: "x-agenc-poll-market-panel-seconds",
  settingsOverview: "x-agenc-poll-settings-overview-seconds",
  walletTick: "x-agenc-poll-wallet-tick-seconds",
  history: "x-agenc-poll-history-seconds",
  priceTtl: "x-agenc-poll-price-ttl-seconds",
};
const KEYS = Object.keys(BODY_KEYS) as (keyof PollSeconds)[];

/** The body of GET /api/client-policy. Null when it is not the shape. */
export function parsePolicyBody(body: unknown): PolicyFacts | null {
  if (body === null || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  const raw = record.intervalsSeconds;
  if (raw === null || typeof raw !== "object") return null;
  const intervals: { -readonly [K in keyof PollSeconds]?: number } = {};
  for (const key of KEYS) {
    const value = seconds((raw as Record<string, unknown>)[BODY_KEYS[key]], key);
    if (value !== undefined) intervals[key] = value;
  }
  const remaining = typeof record.remaining === "number" && Number.isFinite(record.remaining) ? record.remaining : undefined;
  const resetAtMs = typeof record.resetAt === "string" && Number.isFinite(Date.parse(record.resetAt)) ? Date.parse(record.resetAt) : undefined;
  const recompute = typeof record.recomputeSeconds === "number" && Number.isFinite(record.recomputeSeconds) && record.recomputeSeconds > 0
    ? record.recomputeSeconds : undefined;
  const sharedReads = parseSharedReads(record.sharedReads);
  return {
    intervals,
    ...(sharedReads !== undefined ? { sharedReads } : {}),
    ...(typeof record.backgroundPolling === "boolean" ? { backgroundPolling: record.backgroundPolling } : {}),
    ...(remaining !== undefined ? { remaining } : {}),
    ...(resetAtMs !== undefined ? { resetAtMs } : {}),
    ...(recompute !== undefined ? { recomputeSeconds: recompute } : {}),
  };
}

/** The same facts from the headers of an /api/rpc answer (or the policy's own). */
export function parsePolicyHeaders(headers: Pick<Headers, "get">): PolicyFacts {
  const intervals: { -readonly [K in keyof PollSeconds]?: number } = {};
  for (const key of KEYS) {
    const value = seconds(headers.get(HEADER_KEYS[key]) ?? undefined, key);
    if (value !== undefined) intervals[key] = value;
  }
  const flag = headers.get("x-agenc-background-polling");
  // The existing daily headers keep their meaning: the read allowance left.
  const left = Number(headers.get("x-agenc-rpc-daily-remaining") ?? "");
  const hasLeft = (headers.get("x-agenc-rpc-daily-remaining") ?? "") !== "" && Number.isFinite(left);
  return {
    intervals,
    ...(flag === "1" ? { backgroundPolling: true } : flag === "0" ? { backgroundPolling: false } : {}),
    ...(hasLeft ? { remaining: left } : {}),
  };
}

/** Seconds a 429 asks to wait (Retry-After as a number of seconds), or undefined. */
export function retryAfterSeconds(headers: Pick<Headers, "get">, now: number = Date.now()): number | undefined {
  const raw = headers.get("retry-after");
  if (raw === null || raw.trim() === "") return undefined;
  const number = Number(raw);
  if (Number.isFinite(number)) return number >= 0 ? number : undefined;
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(0, (date - now) / 1000) : undefined;
}

/** The marketplace's policy address for this install (no id: the address's anonymous pool). */
export function agencPolicyUrl(installId: string | null): string {
  const url = new URL(AGENC_CONNECTION_URL);
  url.pathname = "/api/client-policy";
  url.search = "";
  if (installId !== null) url.searchParams.set("client", installId);
  return url.toString();
}

/** The body as text, stopping the read once it is larger than the cap. */
async function readCapped(response: Response, max: number): Promise<string> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > max) {
        await reader.cancel().catch(() => undefined);
        throw new Error("policy too large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, bytes).toString("utf8");
}

/** What the rest of the app sees. */
export interface PolicyView {
  readonly seconds: PollSeconds;
  readonly backgroundPolling: boolean;
  /** What the server offers for shared reads; the default is off until it says so. */
  readonly sharedReads: SharedReadsFact;
  /** Today's read allowance is used up: the intervals above are already the slower ones. */
  readonly slower: boolean;
}

export interface ClientPolicyDeps {
  readonly url: () => string;
  /** False off AgenC's connection (the person's own key, practice money): nothing is read then. */
  readonly enabled: () => boolean;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly setTimer?: (run: () => void, ms: number) => unknown;
  readonly clearTimer?: (timer: unknown) => void;
}

/**
 * The refresh rates the marketplace asks for. Read at start, again after the server's `recomputeSeconds`,
 * and soon after any 429. When the endpoint is missing or fails, the built-in defaults stay (or the last
 * good answer). Only polls are slowed: what the person starts (a send, an accept, a claim) never waits here.
 */
export class ClientPolicy {
  readonly #deps: ClientPolicyDeps;
  #facts: PolicyFacts = { intervals: {} };
  #timer: unknown = null;
  #running = false;
  #failures = 0;
  #lastReadAt = Number.NEGATIVE_INFINITY;
  #reading: Promise<void> | null = null;
  #drainedUntil = 0;
  #resetTimer: unknown = null;
  #last: string;
  readonly #listeners = new Set<(view: PolicyView) => void>();

  constructor(deps: ClientPolicyDeps) {
    this.#deps = deps;
    this.#last = JSON.stringify(this.view());
  }

  /** Calls the listener with the new view whenever what the rest of the app sees changes. */
  subscribe(listener: (view: PolicyView) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  #now(): number { return (this.#deps.now ?? Date.now)(); }

  view(): PolicyView {
    const slower = this.#drainedUntil > this.#now();
    const out: { -readonly [K in keyof PollSeconds]: number } = { ...DEFAULT_POLL_SECONDS };
    for (const key of KEYS) {
      const asked = this.#facts.intervals[key];
      const base = asked ?? DEFAULT_POLL_SECONDS[key];
      out[key] = clamp(slower ? base * SLOW_FACTOR : base, POLL_RANGES[key]);
    }
    return {
      seconds: out,
      backgroundPolling: this.#facts.backgroundPolling ?? true,
      sharedReads: this.#facts.sharedReads ?? { enabled: false, baseUrl: null },
      slower,
    };
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    void this.read();
  }

  stop(): void {
    this.#running = false;
    if (this.#resetTimer !== null) (this.#deps.clearTimer ?? clearTimeout)(this.#resetTimer as never);
    this.#resetTimer = null;
    if (this.#timer !== null) (this.#deps.clearTimer ?? clearTimeout)(this.#timer as never);
    this.#timer = null;
  }

  /** The facts an /api/rpc answer carried (its headers), used the same way. */
  observe(headers: Pick<Headers, "get">): void {
    this.#take(parsePolicyHeaders(headers));
  }

  /** A 429 was seen: read the policy again soon (after Retry-After when it came). Today's use-up slows the polls. */
  noteLimited(retryAfter?: number, daily = false): void {
    if (daily) this.#drainedUntil = this.#resetMs();
    this.#changed();
    if (!this.#running) return;
    const wait = Math.max(retryAfter === undefined ? 0 : retryAfter * 1000, MIN_READ_GAP_MS - (this.#now() - this.#lastReadAt), 0);
    this.#schedule(Math.min(wait, RETRY_RANGE[1] * 1000));
  }

  #resetMs(): number {
    const at = this.#facts.resetAtMs;
    if (at !== undefined && at > this.#now()) return at;
    const day = new Date(this.#now());
    return Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1);
  }

  #take(facts: PolicyFacts): void {
    this.#facts = {
      intervals: { ...this.#facts.intervals, ...facts.intervals },
      backgroundPolling: facts.backgroundPolling ?? this.#facts.backgroundPolling,
      remaining: facts.remaining ?? this.#facts.remaining,
      resetAtMs: facts.resetAtMs ?? this.#facts.resetAtMs,
      recomputeSeconds: facts.recomputeSeconds ?? this.#facts.recomputeSeconds,
      sharedReads: facts.sharedReads ?? this.#facts.sharedReads,
    } as PolicyFacts;
    if (facts.remaining !== undefined) {
      this.#drainedUntil = facts.remaining <= 0 ? this.#resetMs() : 0;
    }
    this.#changed();
  }

  /** The slower pace ends at the reset by itself: a timer tells the screens then, not the next policy read. */
  #armReset(): void {
    if (this.#resetTimer !== null) (this.#deps.clearTimer ?? clearTimeout)(this.#resetTimer as never);
    this.#resetTimer = null;
    const wait = this.#drainedUntil - this.#now();
    if (wait <= 0) return;
    this.#resetTimer = (this.#deps.setTimer ?? ((run, ms) => {
      const handle = setTimeout(run, ms);
      handle.unref?.();
      return handle;
    }))(() => { this.#resetTimer = null; this.#changed(); }, Math.min(wait + 1_000, 2 ** 31 - 1));
  }

  #changed(): void {
    this.#armReset();
    const view = this.view();
    const text = JSON.stringify(view);
    if (text === this.#last) return;
    this.#last = text;
    for (const listener of this.#listeners) listener(view);
  }

  #schedule(ms: number): void {
    if (!this.#running) return;
    if (this.#timer !== null) (this.#deps.clearTimer ?? clearTimeout)(this.#timer as never);
    const timer = (this.#deps.setTimer ?? ((run, wait) => {
      const handle = setTimeout(run, wait);
      handle.unref?.();
      return handle;
    }))(() => { this.#timer = null; void this.read(); }, ms);
    this.#timer = timer;
  }

  /** One read of the policy. Never throws. */
  read(): Promise<void> {
    if (this.#reading !== null) return this.#reading;
    this.#reading = this.#read().finally(() => { this.#reading = null; });
    return this.#reading;
  }

  async #read(): Promise<void> {
    if (!this.#deps.enabled()) {
      // Not on AgenC's connection now: look again later, as a change of connection is not announced here.
      this.#schedule(DEFAULT_RECOMPUTE_SECONDS * 1000);
      return;
    }
    this.#lastReadAt = this.#now();
    const controller = new AbortController();
    const abort = setTimeout(() => controller.abort(), POLICY_TIMEOUT_MS);
    try {
      const response = await (this.#deps.fetch ?? fetch)(this.#deps.url(), {
        method: "GET", headers: { accept: "application/json" }, redirect: "error", credentials: "omit", signal: controller.signal,
      });
      if (response.status === 429) {
        const wait = retryAfterSeconds(response.headers, this.#now());
        await response.body?.cancel().catch(() => undefined);
        this.#failures++;
        this.#schedule(clamp(wait ?? 60, RETRY_RANGE) * 1000);
        return;
      }
      if (!response.ok) throw new Error(`policy answered ${response.status}`);
      const text = await readCapped(response, MAX_BODY_BYTES);
      const facts = parsePolicyBody(JSON.parse(text));
      if (facts === null) throw new Error("policy has no intervals");
      this.#failures = 0;
      this.#take(facts);
      this.#schedule(clamp(facts.recomputeSeconds ?? DEFAULT_RECOMPUTE_SECONDS, RECOMPUTE_RANGE) * 1000);
    } catch {
      // A missing endpoint (an older server) or no answer: the defaults, or the last good answer, stay.
      this.#failures++;
      this.#schedule(clamp(60 * 2 ** Math.min(this.#failures, 6), RETRY_RANGE) * 1000);
    } finally {
      clearTimeout(abort);
    }
  }
}

/** What the wallet is told (`polls.set`): the server's pace when it is asked, and what the person sees. */
export interface WalletPolls {
  readonly walletTickSeconds?: number;
  readonly historySeconds?: number;
  readonly backgroundPolling?: boolean;
  readonly visible: boolean;
  readonly looking: boolean;
}

/**
 * `view` is null off AgenC's connection: the server asks for nothing there, so the wallet keeps its own pace and
 * only what the person sees goes on. Looking needs the window to be on screen.
 */
export function walletPolls(view: PolicyView | null, presence: { visible: boolean; looking: boolean }): WalletPolls {
  return {
    ...(view === null ? {} : {
      walletTickSeconds: view.seconds.walletTick,
      historySeconds: view.seconds.history,
      backgroundPolling: view.backgroundPolling,
    }),
    visible: presence.visible,
    looking: presence.visible && presence.looking,
  };
}
