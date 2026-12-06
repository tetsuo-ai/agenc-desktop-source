/**
 * Rollback with Core: after `session.rewindConversationToMessage`, Core's
 * transcript gives the messages it kept back as new `replacement:` entries
 * without their `clientMessageId` (Core 0.19.37). Desktop knows which of its
 * messages they are (the same order, before the rewound one), so it keeps that
 * here and fills the id back into every transcript it reads. Bounded, kept in
 * app data so a restart keeps the turns' restore.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { TranscriptSnapshot } from "../shared/types.js";

const MAX_SESSIONS = 200;
const MAX_PER_SESSION = 500;

/** Only for a transcript Core replaced (a rewind): turn records no entry names are dropped. */
export function withoutOrphanTurns<T extends TranscriptSnapshot>(snapshot: T): T {
  if (!snapshot.entries.some(entry => entry.id.startsWith("replacement:"))) return snapshot;
  const named = new Set(snapshot.entries.map(entry => entry.turnId).filter((id): id is string => id !== undefined));
  if (snapshot.activeTurn !== undefined) named.add(snapshot.activeTurn.turnId);
  const keep = <R extends { readonly turnId: string }>(records: readonly R[] | undefined) => records?.filter(record => named.has(record.turnId));
  return {
    ...snapshot,
    ...(snapshot.turnResults !== undefined ? { turnResults: keep(snapshot.turnResults) } : {}),
    ...(snapshot.turnFailures !== undefined ? { turnFailures: keep(snapshot.turnFailures) } : {}),
    ...(snapshot.timelineTurns !== undefined ? { timelineTurns: keep(snapshot.timelineTurns) } : {}),
    ...(snapshot.generatedMedia !== undefined ? { generatedMedia: keep(snapshot.generatedMedia) } : {}),
  };
}

export class MessageAliases {
  readonly #file: string | null;
  #sessions: Record<string, Record<string, string>> = {};

  constructor(file: string | null) {
    this.#file = file;
    if (file === null) return;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { sessions?: unknown };
      if (parsed.sessions !== null && typeof parsed.sessions === "object") this.#sessions = parsed.sessions as Record<string, Record<string, string>>;
    } catch { /* none yet */ }
  }

  get(sessionId: string, entryId: string): string | undefined {
    return this.#sessions[sessionId]?.[entryId];
  }

  set(sessionId: string, pairs: readonly (readonly [entryId: string, clientMessageId: string])[]): void {
    if (pairs.length === 0) return;
    const current = { ...(this.#sessions[sessionId] ?? {}) };
    for (const [entryId, clientMessageId] of pairs) current[entryId] = clientMessageId;
    const keys = Object.keys(current);
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_PER_SESSION))) delete current[key];
    delete this.#sessions[sessionId];
    this.#sessions[sessionId] = current;
    const sessions = Object.keys(this.#sessions);
    for (const old of sessions.slice(0, Math.max(0, sessions.length - MAX_SESSIONS))) delete this.#sessions[old];
    this.#save();
  }

  /**
   * The snapshot with the known ids filled into user entries that lack one.
   * Core's rewound transcript also keeps every turn's record (the rewound
   * turns' too) while its replacement entries name no turn, so those records
   * would float above the conversation: a record whose turn no entry names
   * is left out.
   */
  apply<T extends TranscriptSnapshot>(sessionId: string, input: T): T {
    const snapshot = withoutOrphanTurns(input);
    const known = this.#sessions[sessionId];
    if (known === undefined) return snapshot;
    let changed = false;
    const entries = snapshot.entries.map(entry => {
      if (entry.role !== "user" || entry.clientMessageId !== undefined) return entry;
      const alias = known[entry.id];
      if (alias === undefined) return entry;
      changed = true;
      return { ...entry, clientMessageId: alias };
    });
    return changed ? { ...snapshot, entries } : snapshot;
  }

  #save(): void {
    if (this.#file === null) return;
    try {
      mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
      const temporary = `${this.#file}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify({ version: 1, sessions: this.#sessions }), { mode: 0o600 });
      renameSync(temporary, this.#file);
    } catch { /* the restore of older turns is lost on restart; nothing else depends on it */ }
  }
}
