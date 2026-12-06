/**
 * Where Core compacted a chat by itself (the chat look), kept so a chat opened
 * again still shows the line.
 *
 * Core's transcript keeps every turn across an automatic compaction and says
 * nothing about it: only the live `context_compacted` event does. The app
 * remembers each one by the event's durable sequence, as it remembers turn
 * timing (turnMarks.ts), and by the history epoch it was seen in: a snapshot of
 * another epoch (a clear, a rewind, a later Compact) does not draw it.
 */

export interface CompactionMark {
  /** Core's durable sequence of the `context_compacted` event. */
  readonly sequence: number;
  readonly eventId?: string;
  /** The history the line belongs to. */
  readonly historyEpoch: string;
  /** The line sorts after this durable sequence: just before the reply Core wrote after compacting. Else at `sequence`. */
  readonly after?: number;
}

const PREFIX = "agenc-desktop:compaction-marks:";
/** Far more automatic compactions than a chat has; the oldest go first. */
const MAX_MARKS_PER_SESSION = 100;
const MAX_ID = 512;

function key(sessionId: string): string {
  return `${PREFIX}${sessionId}`;
}

function isCompactionMark(value: unknown): value is CompactionMark {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const mark = value as Record<string, unknown>;
  return typeof mark.sequence === "number" && Number.isSafeInteger(mark.sequence) && mark.sequence > 0 &&
    typeof mark.historyEpoch === "string" && mark.historyEpoch.length > 0 && mark.historyEpoch.length <= MAX_ID &&
    (mark.eventId === undefined || (typeof mark.eventId === "string" && mark.eventId.length > 0 && mark.eventId.length <= MAX_ID)) &&
    (mark.after === undefined || (typeof mark.after === "number" && Number.isSafeInteger(mark.after) && mark.after >= 0 && mark.after < mark.sequence));
}

export function readCompactionMarks(sessionId: string): readonly CompactionMark[] {
  try {
    const raw = window.localStorage.getItem(key(sessionId));
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    // A damaged entry costs its own line, nothing else.
    return Array.isArray(parsed) ? parsed.filter(isCompactionMark) : [];
  } catch {
    return [];
  }
}

export function recordCompactionMark(sessionId: string, mark: CompactionMark): void {
  if (!isCompactionMark(mark)) return;
  try {
    const kept = readCompactionMarks(sessionId).filter((entry) =>
      !(entry.sequence === mark.sequence && entry.historyEpoch === mark.historyEpoch));
    kept.push(mark);
    window.localStorage.setItem(key(sessionId), JSON.stringify(kept.slice(-MAX_MARKS_PER_SESSION)));
  } catch {
    // Storage full or unavailable: the live line still shows.
  }
}
