import { createHash } from "node:crypto";

type Cursor = { chat: number; id: number };
type Count = { day: number; used: number };
type Bucket = Count & {
  previous?: Count;
  recent: number[];
  pausedUntil: number;
  last?: string;
  twice?: boolean;
};
type Buckets = Record<string, Bucket>;
type Legacy = Count & {
  version?: never;
  pausedUntil: number;
  recent: { at: number; lines: number; digest: string }[];
  seen: Record<string, Cursor>;
};
// Sealed with the profile. No transcript, approval or model session is saved.
type Current = {
  version: 2;
  seen: Record<string, Cursor>;
  sent: Buckets;
  received: Buckets;
  inherited?: Bucket;
  used?: never;
  pausedUntil?: never;
};
export type AgentUsage = Legacy | Current;
export interface UsageStore {
  publicName(): string | undefined;
  read(): AgentUsage | undefined;
  write(usage: AgentUsage): void;
}

const dayMs = 86_400_000;
const minute = 60_000;
// Older readers validate these fields. They never decide whether to share a message.
const legacyMax = 200;
export const burst = 10;
const account = /^a_[A-Za-z0-9_-]{22}$/;
const natural = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;
const digest = (s: unknown) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const count = (v: Record<string, unknown>): v is Record<string, unknown> & Count =>
  natural(v.day) && natural(v.used) && v.used <= legacyMax;
function cursor(v: unknown): v is Cursor {
  return record(v) && natural(v.chat) && natural(v.id) && Object.keys(v).length === 2;
}
function bucket(v: unknown): v is Bucket {
  return record(v) && count(v) && natural(v.pausedUntil) &&
    (v.previous === undefined || (record(v.previous) && count(v.previous) && Object.keys(v.previous).length === 2 &&
      v.previous.day < v.day)) &&
    Array.isArray(v.recent) && v.recent.length <= burst && v.recent.every(natural) &&
    (v.last === undefined || digest(v.last)) && (v.twice === undefined || (v.last !== undefined && typeof v.twice === "boolean")) &&
    Object.keys(v).every(k => ["day", "used", "previous", "pausedUntil", "recent", "last", "twice"].includes(k));
}
function legacy(v: Record<string, unknown>): v is Record<string, unknown> & Omit<Legacy, "seen"> {
  return v.version === undefined && count(v) && natural(v.pausedUntil) &&
    Array.isArray(v.recent) && v.recent.length <= burst && v.recent.every(r => record(r) && natural(r.at) &&
      natural(r.lines) && r.lines > 0 && r.lines <= burst && digest(r.digest) && Object.keys(r).length === 3);
}
function validMap(v: unknown, check: (entry: unknown) => boolean) {
  return record(v) && Object.entries(v).every(([peer, entry]) => account.test(peer) && check(entry));
}
export function validUsage(v: unknown): v is AgentUsage {
  if (!record(v) || !validMap(v.seen, cursor)) return false;
  if (v.version === undefined) return legacy(v) && Object.keys(v).length === 5;
  return v.version === 2 && validMap(v.sent, bucket) && validMap(v.received, bucket) &&
    (v.inherited === undefined || bucket(v.inherited)) &&
    Object.keys(v).every(k => ["version", "seen", "sent", "received", "inherited"].includes(k));
}

function empty(): Current {
  return { version: 2, seen: {}, sent: {}, received: {} };
}

// A damaged optional allowance must not lock the person out of Messages.
// Only the cursor format is shared with unknown versions. Copy safe fields
// individually so an unusable entry cannot discard its neighbours.
export function restoreUsage(raw: unknown): Current | undefined {
  if (!record(raw)) return;
  const usage = empty();
  if (record(raw.seen)) for (const [peer, line] of Object.entries(raw.seen)) {
    if (account.test(peer) && record(line) && natural(line.chat) && natural(line.id))
      usage.seen[peer] = { chat: line.chat, id: line.id };
  }
  if (raw.version === 2) {
    for (const direction of ["sent", "received"] as const) {
      const entries = raw[direction];
      if (record(entries)) for (const [peer, value] of Object.entries(entries)) {
        if (account.test(peer) && bucket(value)) usage[direction][peer] = value;
      }
    }
    if (bucket(raw.inherited)) usage.inherited = raw.inherited;
  } else if (legacy(raw)) {
    // The old record cannot identify a sender or direction. Start each
    // independent budget with the old debt, never with a fresh allowance.
    usage.inherited = {
      day: raw.day, used: raw.used, pausedUntil: raw.pausedUntil,
      recent: raw.recent.flatMap(r => Array<number>(r.lines).fill(r.at)).sort((a, b) => a - b).slice(-burst),
    };
  } else if (!Object.keys(usage.seen).length) return;
  return usage;
}

function read(store: UsageStore): Current {
  const value = store.read();
  return value?.version === 2 ? value : restoreUsage(value) ?? empty();
}

function cursorId(usage: Current, peer: string, chat: number) {
  const prior = usage.seen[peer];
  return prior?.chat === chat ? prior.id : -1;
}

export function through(store: UsageStore, peer: string, chat: number): number {
  return cursorId(read(store), peer, chat);
}

export function advance(store: UsageStore, peer: string, chat: number, id: number): void {
  if (!account.test(peer) || !natural(chat) || !natural(id)) throw new Error("Invalid message cursor.");
  const usage = read(store);
  if (id <= cursorId(usage, peer, chat)) return;
  store.write({ ...usage, seen: { ...usage.seen, [peer]: { chat, id } } });
}

function windowAt(value: Bucket | undefined, now: number) {
  // Future timestamps cannot give a meaningful elapsed time. Do not keep
  // restarting a one-minute wait on every poll after a clock correction.
  const recent = (value?.recent ?? []).filter(at => at <= now && at > now - minute);
  const pause = (value?.pausedUntil ?? 0) - now;
  const wait = Math.max(pause > minute ? 0 : pause,
    recent.length === burst ? Math.min(...recent) + minute - now : 0);
  return { recent, wait };
}

// Pure read. The caller waits outside the inbox locks and checks again.
export function delayMs(store: UsageStore, peer: string, receiving: boolean, now = Date.now()): number {
  const usage = read(store);
  return windowAt((receiving ? usage.received : usage.sent)[peer] ?? usage.inherited, now).wait;
}

// Reserve synchronously before dispatch. A send with a lost reply must count.
export function reserve(store: UsageStore, peer: string, chat: number, body: string,
    received?: number, now = Date.now()): string | undefined {
  if (!account.test(peer) || !natural(chat) || (received !== undefined && !natural(received)) || !natural(now))
    throw new Error("Invalid message reservation.");
  const usage = read(store);
  if (received !== undefined && received <= cursorId(usage, peer, chat)) return "Already shared.";
  const day = Math.floor(now / dayMs);
  const direction = received === undefined ? "sent" : "received";
  const entries = usage[direction];
  const before = entries[peer] ?? usage.inherited;
  const current: Bucket = before ?? { day, used: 0, recent: [], pausedUntil: 0 };
  const { recent, wait } = windowAt(current, now);
  const save = (next: Bucket, seen = usage.seen) => store.write({
    ...usage, seen, [direction]: { ...entries, [peer]: next },
  });
  const paused = "Paused for a minute after repeated messages.";
  if (wait > 0) return current.pausedUntil > now && current.pausedUntil <= now + minute
    ? paused : "Paused until the rolling minute clears.";
  const normalized = body.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
  const last = createHash("sha256").update(normalized).digest("hex");
  if (current.last === last && current.twice) {
    save({ ...current, recent, last: undefined, twice: undefined, pausedUntil: now + minute });
    return paused;
  }
  save({ day, used: current.day === day ? Math.min(legacyMax, current.used + 1) : 1,
    recent: [...recent, now], pausedUntil: 0, last, twice: current.last === last },
    received === undefined ? usage.seen : { ...usage.seen, [peer]: { chat, id: received } });
}

// Stage the cursor and the rolling minute together. A reply waits for
// enough slots for its batch. A tool can use the remaining slots now.
export function reserveReads(store: UsageStore, peer: string, chat: number,
    lines: { cursor: number; text: string }[], whole: boolean, now = Date.now()) {
  // If part of a burst would miss the rolling minute, wait for the
  // whole batch outside the inbox lock. Do not start a reply to a prefix.
  const current = read(store);
  const { recent } = windowAt(current.received[peer] ?? current.inherited, now);
  const excess = recent.length + lines.length - burst;
  if (whole && excess > 0) return { count: 0, wait: recent.sort((a, b) => a - b)[excess - 1] + minute - now };

  let next: AgentUsage | undefined;
  const staged: UsageStore = { publicName: () => store.publicName(), read: () => next ?? current, write: v => { next = v; } };
  let count = 0;
  for (const line of lines) {
    const reason = reserve(staged, peer, chat, line.text, line.cursor, now);
    if (reason) {
      // The third identical line starts a minute's pause. Keep any prefix
      // already accepted and let the next attempt wait for that minute.
      if (next) store.write(next);
      if (whole && !count && next) return { count, wait: delayMs(store, peer, true, now) };
      return { count, reason };
    }
    count++;
  }
  if (next) store.write(next);
  return { count };
}
