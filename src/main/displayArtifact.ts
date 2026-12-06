import { createHash } from "node:crypto";
import type { SessionArtifactReadParams, SessionArtifactReadResult, SessionTranscriptV2Result } from "../vendor/agenc-sdk/protocol.js";
import type { TranscriptSnapshot } from "../shared/types.js";
import { textPreviewText } from "../shared/textPreview.js";

const CHUNK_SIZE = 512 * 1024;
const TOTAL_CAP = 32 * 1024 * 1024;
const ID = /^[a-f0-9]{64}$/u;
const MIME: Readonly<Record<string, readonly string[]>> = {
  chart: ["application/vnd.agenc.chart+json"],
  table: ["application/vnd.agenc.table+json"],
  image: ["image/png", "image/jpeg", "image/webp", "image/gif"],
  file: ["application/octet-stream", "text/plain", "text/csv", "text/calendar", "application/pdf", "application/zip"],
};
const LIMIT: Readonly<Record<string, number>> = { chart: CHUNK_SIZE, table: CHUNK_SIZE, image: 5 * 1024 * 1024, file: TOTAL_CAP };
const READ_DEADLINE_MS = 15_000;
const BACKPRESSURE_RETRIES = 2;

export interface DisplayArtifactRequest {
  readonly id: string;
  readonly kind: "chart" | "table" | "image" | "file";
  readonly mimeType: string;
  readonly size: number;
  readonly title: string;
}

export interface DisplayArtifactBytes {
  readonly data: string;
  readonly mimeType: string;
  readonly size: number;
  readonly kind: "chart" | "table" | "image" | "file";
  readonly title: string;
}

type ArtifactReader = (params: SessionArtifactReadParams) => Promise<SessionArtifactReadResult>;

function unavailable(): Error { return new Error("Display artifact is unavailable for this session"); }

async function beforeDeadline<T>(work: Promise<T>, deadline: number, signal?: AbortSignal): Promise<T> {
  const remaining = deadline - Date.now();
  if (remaining <= 0 || signal?.aborted) throw unavailable();
  return new Promise<T>((resolve, reject) => {
    let finished = false;
    const finish = (done: () => void) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      done();
    };
    const timer = setTimeout(() => finish(() => reject(unavailable())), remaining);
    const abort = () => finish(() => reject(unavailable()));
    signal?.addEventListener("abort", abort, { once: true });
    void work.then(value => finish(() => resolve(value)), error => finish(() => reject(error)));
  });
}

/**
 * Read bounded chunks, reject gaps or stale metadata, then verify the whole
 * digest. Core returns at most the requested length, and may return less; the
 * next request starts at its nextOffset. A chunk before the end must advance,
 * so the reads end after at most size + 1 requests, and always by the deadline.
 */
export async function readVerifiedArtifact(
  sessionId: string,
  id: string,
  size: number,
  digest: string,
  artifact: ArtifactReader,
  cap = TOTAL_CAP,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (!ID.test(id) || digest !== id || !Number.isSafeInteger(size) || size < 0 || size > cap || size > TOTAL_CAP) {
    throw new Error("Display artifact is unavailable for this session");
  }
  const assembled = Buffer.alloc(size);
  const deadline = Date.now() + READ_DEADLINE_MS;
  let offset = 0;
  for (;;) {
    if (signal?.aborted || Date.now() >= deadline) throw unavailable();
    const length = Math.min(CHUNK_SIZE, size - offset);
    const result = await beforeDeadline(artifact({ sessionId, id, offset, ...(length > 0 ? { length } : {}) }), deadline, signal);
    if (result.sessionId !== sessionId || result.id !== id || result.encoding !== "base64" ||
        result.size !== size || result.offset !== offset || typeof result.data !== "string" ||
        result.data.length > Math.ceil(length / 3) * 4 + 4) {
      throw new Error("Display artifact response is invalid");
    }
    const bytes = Buffer.from(result.data, "base64");
    const end = offset + bytes.length;
    if (bytes.length > length || bytes.toString("base64") !== result.data ||
        (bytes.length === 0 && end < size) ||
        result.nextOffset !== (end === size ? null : end)) {
      throw new Error("Display artifact bytes are invalid");
    }
    bytes.copy(assembled, offset);
    offset = end;
    if (result.nextOffset === null) {
      if (offset !== size || createHash("sha256").update(assembled).digest("hex") !== digest) {
        throw new Error("Display artifact bytes are invalid");
      }
      return assembled;
    }
  }
}

function validRequest(request: DisplayArtifactRequest): boolean {
  return typeof request === "object" && request !== null && typeof request.id === "string" && ID.test(request.id) &&
    typeof request.kind === "string" && Object.hasOwn(MIME, request.kind) &&
    typeof request.mimeType === "string" && MIME[request.kind]!.includes(request.mimeType) &&
    Number.isSafeInteger(request.size) && request.size >= 0 && request.size <= LIMIT[request.kind]! &&
    typeof request.title === "string" && request.title.trim().length > 0 && request.title.length <= 120;
}

const occurrenceKey = (item: DisplayArtifactRequest): string =>
  JSON.stringify([item.id, item.kind, item.mimeType, item.size, item.title]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The exact attachment occurrences a transcript lists, so no snapshot has to
 * be kept. A malformed event or entry is skipped on its own.
 */
function authorizedOccurrences(snapshot: SessionTranscriptV2Result, sessionId: string): ReadonlySet<string> {
  if (!isRecord(snapshot) || snapshot.sessionId !== sessionId) throw unavailable();
  const keys = new Set<string>();
  const events: unknown = snapshot.events;
  if (!Array.isArray(events)) return keys;
  for (const event of events as unknown[]) {
    if (!isRecord(event) || event.type !== "tool_call_completed" || !isRecord(event.payload)) continue;
    const items = event.payload.displayAttachments;
    if (!Array.isArray(items)) continue;
    for (const item of items as unknown[]) {
      if (!isRecord(item) || typeof item.id !== "string" || item.digest !== item.id ||
          typeof item.kind !== "string" || typeof item.mimeType !== "string" ||
          typeof item.title !== "string" || typeof item.size !== "number") continue;
      keys.add(occurrenceKey({ id: item.id, kind: item.kind as DisplayArtifactRequest["kind"], mimeType: item.mimeType, size: item.size, title: item.title }));
    }
  }
  return keys;
}

type SessionReads = { keys?: ReadonlySet<string>; loading?: Promise<ReadonlySet<string>>; lastRefreshAt?: number; active: number; waiting: (() => void)[]; reads: Map<string, Promise<DisplayArtifactBytes>>; abort: AbortController };

/** One bounded queue and set of authorized occurrences per attached session. */
export class DisplayArtifactReadCoordinator {
  readonly #sessions = new Map<string, SessionReads>();
  readonly #refreshIntervalMs: number;

  constructor(options: { readonly refreshIntervalMs?: number } = {}) {
    this.#refreshIntervalMs = options.refreshIntervalMs ?? 1_000;
  }

  clear(): void {
    for (const state of this.#sessions.values()) { state.abort.abort(); state.waiting.length = 0; }
    this.#sessions.clear();
  }

  async read(sessionId: string, request: DisplayArtifactRequest, ownsSession: boolean,
    transcript: () => Promise<SessionTranscriptV2Result>, artifact: ArtifactReader): Promise<DisplayArtifactBytes> {
    if (typeof sessionId !== "string" || !ownsSession || !validRequest(request)) throw unavailable();
    let state = this.#sessions.get(sessionId);
    if (!state) {
      state = { active: 0, waiting: [], reads: new Map(), abort: new AbortController() };
      this.#sessions.set(sessionId, state);
    }
    const key = occurrenceKey(request);
    const existing = state.reads.get(key);
    if (existing) return existing;
    const current = state;
    const work = this.#queued(current, async () => {
      let keys = await this.#occurrences(current, sessionId, transcript);
      if (!keys.has(key)) keys = await this.#refreshed(current, keys, sessionId, transcript);
      if (!keys.has(key)) throw unavailable();
      const bytes = await this.#retry(() => readVerifiedArtifact(sessionId, request.id, request.size, request.id, artifact, LIMIT[request.kind], current.abort.signal), current.abort.signal);
      return { data: bytes.toString("base64"), mimeType: request.mimeType, size: request.size, kind: request.kind, title: request.title };
    });
    state.reads.set(key, work);
    void work.finally(() => { if (current.reads.get(key) === work) current.reads.delete(key); }).catch(() => {});
    return work;
  }

  async #occurrences(state: SessionReads, sessionId: string, transcript: () => Promise<SessionTranscriptV2Result>): Promise<ReadonlySet<string>> {
    if (state.keys) return state.keys;
    state.loading ??= this.#retry(transcript, state.abort.signal)
      .then(snapshot => { const keys = authorizedOccurrences(snapshot, sessionId); state.keys = keys; return keys; })
      .finally(() => { state.loading = undefined; });
    return state.loading;
  }

  /**
   * A new tool call brings new attachments, so an occurrence missing from the
   * loaded set triggers one refresh. Refreshes run at most once per interval per
   * session; a read inside the interval waits for it instead of failing.
   */
  async #refreshed(state: SessionReads, seen: ReadonlySet<string>, sessionId: string, transcript: () => Promise<SessionTranscriptV2Result>): Promise<ReadonlySet<string>> {
    if (state.keys !== seen) return this.#occurrences(state, sessionId, transcript);
    const wait = state.lastRefreshAt === undefined ? 0 : state.lastRefreshAt + this.#refreshIntervalMs - Date.now();
    if (wait > 0) {
      await beforeDeadline(new Promise<void>(resolve => setTimeout(resolve, wait)), Date.now() + wait + 1_000, state.abort.signal);
      if (state.keys !== seen) return this.#occurrences(state, sessionId, transcript);
    }
    state.lastRefreshAt = Date.now();
    state.keys = undefined;
    return this.#occurrences(state, sessionId, transcript);
  }

  async #queued<T>(state: SessionReads, task: () => Promise<T>): Promise<T> {
    if (state.active >= 4) await new Promise<void>((resolve, reject) => {
      const abort = () => reject(unavailable());
      state.abort.signal.addEventListener("abort", abort, { once: true });
      state.waiting.push(() => { state.abort.signal.removeEventListener("abort", abort); resolve(); });
    });
    if (state.abort.signal.aborted) throw unavailable();
    state.active++;
    try { return await task(); }
    finally { state.active--; state.waiting.shift()?.(); }
  }

  async #retry<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      if (signal.aborted) throw unavailable();
      try { return await operation(); }
      catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (attempt >= BACKPRESSURE_RETRIES || !/too many (queued|in-flight) requests|rate limit/iu.test(message)) throw error;
        await beforeDeadline(new Promise<void>(resolve => setTimeout(resolve, 75 * 2 ** attempt)), Date.now() + 500, signal);
      }
    }
  }
}

/**
 * Replace bounded snapshot previews only after their full text passes
 * integrity checks. transcript-snapshot.ts already turned a reference it
 * cannot use into a preview, so each one left here is readable in principle.
 */
export async function resolveTranscriptTextArtifacts(snapshot: TranscriptSnapshot, artifact: ArtifactReader): Promise<TranscriptSnapshot> {
  if (!snapshot.entries.some(entry => entry.textArtifact !== undefined)) return snapshot;
  let remaining = TOTAL_CAP;
  const entries: typeof snapshot.entries[number][] = [];
  for (const entry of snapshot.entries) {
    const ref = entry.textArtifact;
    if (!ref) { entries.push(entry); continue; }
    try {
      if (ref.size > remaining) throw new Error("Text artifact exceeds snapshot read budget");
      remaining -= ref.size;
      const bytes = await readVerifiedArtifact(snapshot.sessionId, ref.id, ref.size, ref.digest, artifact);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const { textPreview: _textPreview, ...complete } = entry;
      entries.push({ ...complete, text });
    } catch {
      entries.push({
        ...entry,
        text: entry.textPreview === true ? entry.text : textPreviewText(entry.text, entry.role),
        textPreview: true,
      });
    }
  }
  return { ...snapshot, entries };
}
