import { replaceFile } from "./replaceFile.js";
import { openNoFollow } from "./openNoFollow.js";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { EarlierTurnsRecord, TranscriptSnapshot } from "../shared/types.js";

const limits = { sessionBytes: 4 * 1024 * 1024, totalBytes: 32 * 1024 * 1024, ageMs: 30 * 86400_000 };
const MAX_EPOCH = 512;
const hash = (id: string) => createHash("sha256").update(id).digest("hex");
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A record as the renderer sends it, or null when it is not one. Its rows are checked again where they are drawn. */
function recordFrom(value: unknown): EarlierTurnsRecord | null {
  if (!isRecord(value) || typeof value.epoch !== "string" || value.epoch.length === 0 || value.epoch.length > MAX_EPOCH ||
    !Array.isArray(value.items) || !value.items.every(isRecord) ||
    (value.hideRestated !== undefined && typeof value.hideRestated !== "boolean")) return null;
  return { epoch: value.epoch, items: value.items, ...(value.hideRestated === false ? { hideRestated: false } : {}) };
}

/**
 * The newest whole turns within the limit: the oldest rows go first, up to the
 * next message of the person's, so no turn is kept without its beginning.
 */
function fitted(items: readonly unknown[], bytes: number): readonly unknown[] {
  const sizes = items.map((item) => size(item) + 1);
  let total = sizes.reduce((sum, bytesOfItem) => sum + bytesOfItem, 2);
  let first = 0;
  const startsTurn = (item: unknown) => isRecord(item) && item.kind === "user";
  while (first < items.length && total > bytes) {
    do {
      total -= sizes[first]!;
      first += 1;
    } while (first < items.length && !startsTurn(items[first]));
  }
  return items.slice(first);
}

/**
 * What a compaction took out of a Core chat's transcript (the chat look): the
 * rows the chat showed before it, so a chat opened again still shows them above
 * the compaction line. One file per chat, written whole and atomically, for the
 * epoch the rows lead into. Core's own history is never touched.
 */
export class EarlierTurns {
  private readonly removed = new Set<string>();
  private writes = Promise.resolve();

  constructor(private readonly directory: string, private readonly bounds = limits, private readonly now = Date.now) {
    this.enqueue(() => this.prune());
  }

  private file(sessionId: string): string {
    return join(this.directory, `${hash(sessionId)}.json`);
  }

  private enqueue(action: () => Promise<void>): Promise<void> {
    this.writes = this.writes.then(action).catch(() => {
      console.warn("[earlier-turns] Could not update the kept rows of a compacted chat.");
    });
    return this.writes;
  }

  drain(): Promise<void> { return this.writes; }

  /** Keeps the rows for this chat, or forgets them (null): Core's history moved on without them. */
  keep(sessionId: string, value: unknown): Promise<void> {
    if (this.removed.has(sessionId)) return this.drain();
    if (value === null) return this.enqueue(() => rm(this.file(sessionId), { force: true }));
    const record = recordFrom(value);
    if (record === null) return this.drain();
    return this.enqueue(async () => {
      const items = fitted(record.items, this.bounds.sessionBytes - size({ version: 1, ...record, items: [] }));
      if (items.length === 0) {
        await rm(this.file(sessionId), { force: true });
        return;
      }
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const file = this.file(sessionId);
      const temp = `${file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, JSON.stringify({ version: 1, ...record, items }), { flag: "wx", mode: 0o600 });
        await replaceFile(temp, file);
      } finally { await rm(temp, { force: true }); }
      await this.prune();
    });
  }

  private async load(file: string): Promise<EarlierTurnsRecord | undefined> {
    let handle;
    try {
      handle = await openNoFollow(file, constants.O_NONBLOCK ?? 0);
      const info = await handle.stat();
      if (!info.isFile() || info.size > this.bounds.sessionBytes || info.mtimeMs < this.now() - this.bounds.ageMs) return undefined;
      const data: unknown = JSON.parse(await handle.readFile("utf8"));
      return isRecord(data) && data.version === 1 ? recordFrom(data) ?? undefined : undefined;
    } catch { return undefined; /* A missing or unreadable record leaves Core's history as it is. */ }
    finally { await handle?.close(); }
  }

  /** The snapshot with this chat's kept rows, when they lead into the snapshot's own epoch. */
  async attach(snapshot: TranscriptSnapshot): Promise<TranscriptSnapshot> {
    if (snapshot.historyEpoch === undefined || this.removed.has(snapshot.sessionId)) return snapshot;
    await this.writes;
    const file = this.file(snapshot.sessionId);
    const record = await this.load(file);
    if (record === undefined) return snapshot;
    if (record.epoch === snapshot.historyEpoch) return { ...snapshot, earlierTurns: record };
    // Core's history moved on without these rows (a rewind, a clear, a compaction this app did not see).
    const stale = record.epoch;
    void this.enqueue(async () => {
      if ((await this.load(file))?.epoch === stale) await rm(file, { force: true });
    });
    return snapshot;
  }

  remove(sessionId: string): Promise<void> {
    this.removed.add(sessionId);
    return this.enqueue(() => rm(this.file(sessionId), { force: true }));
  }

  private async prune(): Promise<void> {
    let entries;
    try {
      entries = await readdir(this.directory, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    const files = await Promise.all(entries
      .filter((entry) => entry.isFile() && /^[a-f0-9]{64}\.json(?:\.[a-f0-9-]{36}\.tmp)?$/.test(entry.name))
      .map(async (entry) => {
        const path = join(this.directory, entry.name);
        const { size: bytes, mtimeMs } = await stat(path);
        return { path, bytes, mtimeMs };
      }));
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    let total = 0;
    for (const file of files) {
      if (file.path.endsWith(".tmp") || file.mtimeMs < this.now() - this.bounds.ageMs || total + file.bytes > this.bounds.totalBytes) {
        await rm(file.path, { force: true });
        continue;
      }
      total += file.bytes;
    }
  }
}
