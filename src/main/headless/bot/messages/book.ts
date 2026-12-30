/** Only identities, consent and message fingerprints live here. The transcript stays in Messages. */
import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { takeLock, tryLock } from "../background/lock.js";
import type { BotPaths } from "../contract.js";
import { privateFolder } from "../paths.js";
import { readPrivate, writeWhole } from "../store/lines.js";
import { account, check, safetyNumber, user } from "./relay.js";

export const sid = z.string().regex(/^[0-9a-f]{16}$/);
const token = z.string().regex(/^[0-9a-f]{24}$/);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const number = z.number().int().nonnegative().safe();
export const DAY = 86_400_000;
const MINUTE = 60_000;
const PER_MINUTE = 10;
type Side = "incoming" | "outgoing";
const identity = z.object({ owner: account, peer: account, name: user });
const pending = identity.extend({
  session: sid, ask: token, at: number, ready: number,
  seller: z.literal(true).optional(), resume: token.optional(),
  pendingIdentity: safetyNumber.optional(),
  queued: z.object({ count: number.positive(), digest }).strict().optional(),
  verified: z.object({ chat: number, pin: digest }).strict().optional(),
  replace: z.literal(true).optional(), unblock: identity.strict().optional(),
}).strict();
const seen = z.union([z.object({ id: number, key: digest }).strict(), digest]);
const grant = z.object({
  session: sid, ask: token, since: number, seen: z.array(seen).max(200), sent: z.array(digest).max(80),
  // ARC returns the same unread prefix until a read receipt. Keep our progress local.
  sentSinceCheck: number.max(50).optional(),
  receivedBytes: number.max(100_000).optional(),
  through: number.optional(), retired: number.optional(), pendingRead: token.optional(),
  paused: z.enum(["repeat", "burst"]).optional(), // Old, grant-wide pause. Migrated on refresh.
}).strict();
const entry = z.object({
  // Older books have one mark per physical line, but always one entry per message.
  at: number, marks: z.array(digest).min(1).max(10),
  // Only an incoming message has a relay id before the reservation is made.
  received: digest.optional(),
}).strict();
const streak = z.object({ mark: digest, twice: z.boolean() }).strict();
const pace = z.object({ streak: streak.optional(), repeatedAt: number.optional() }).strict();
const contact = identity.extend({
  chat: number, pin: digest, safety: safetyNumber.optional(), last: number, grants: z.array(grant),
  // Accept a full old book before refresh trims it to the last minute.
  entries: z.array(entry).max(400), held: z.array(digest).max(200),
  streak: streak.optional(), // Legacy combined streak.
  pace: z.object({ incoming: pace, outgoing: pace }).strict().optional(),
  changed: z.literal(true).optional(),
  // Incoming rows shown locally for this account, peer and channel. No receipt is sent.
  shown: number.optional(),
  // An unread prefix may still be on the server when this contact is allowed again.
  shownIds: z.array(number).max(200).optional(), shownBefore: number.optional(),
  // A new identity starts after the existing transcript, even for later grants.
  start: z.object({ at: number, through: number.nullable() }).strict().optional(),
}).strict();
const book = z.object({
  questions: z.array(pending), contacts: z.array(contact), blocked: z.array(identity.strict()),
  notices: z.array(z.object({
    name: user, unread: number,
    // Older rows recorded only the last count. A pending revision belongs
    // to one increase, so a late acknowledgement cannot erase the next one.
    channel: z.object({ owner: account, peer: account, chat: number }).strict().optional(),
    pending: token.optional(),
  }).strict()),
}).strict();

export type Book = z.infer<typeof book>;
export type Contact = z.infer<typeof contact>;
export type Grant = z.infer<typeof grant>;
export type Question = z.infer<typeof pending>;
export const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const fingerprint = (text: string) =>
  hash(text.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase().replace(/^grok for @?[\w-]+:\s*/, ""));

export function directory(paths: BotPaths): string {
  const root = privateFolder(join(privateFolder(paths.home), "messages"));
  check(realpathSync(root) === root);
  return root;
}

/** Legacy connectors also ask this without the helper. A named Market chat is always usable. */
export function messagesOnly(paths: BotPaths, id: string): boolean {
  if (sid.safeParse(id).success) return false;
  try {
    const root = join(paths.home, "messages");
    const info = lstatSync(root, { throwIfNoEntry: false });
    if (!info) return false;
    return !info.isDirectory() || !!(info.mode & 0o077) || info.uid !== process.getuid?.() ||
      ["requires-id", "restricted"].some(file => !!lstatSync(join(root, file), { throwIfNoEntry: false }));
  } catch { return true; }
}

export const bookFile = (root: string) => join(root, "conversations.json");

// writeWhole replaces the file atomically. Check the revision at each write,
// but don't parse an unchanged book on every Market call. Cache only notice IDs.
let snapshot: { revision: string; ids: readonly string[] } | undefined;
export function pendingNotices(root: string): readonly string[] {
  const file = bookFile(root);
  const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isFile()) return [];
  const revision = [file, stat.dev, stat.ino, stat.ctimeNs].join(":");
  if (snapshot?.revision === revision) return snapshot.ids;
  const saved = readPrivate(file);
  if (!saved) return [];
  const ids = book.shape.notices.parse(JSON.parse(saved).notices).flatMap(n => n.pending ? [n.pending] : []);
  snapshot = { revision, ids };
  return ids;
}

/** Short, synchronous transactions only. Stop and block must not wait for a helper or a poll. */
export function transaction<T>(root: string, change: (data: Book) => T, mode?: "notice"): T {
  const release = (mode === "notice" ? tryLock : takeLock)(join(root, "permissions.db"));
  check(release, "Messages is busy. Check back shortly.");
  try {
    const file = bookFile(root);
    const saved = readPrivate(file);
    const data: Book = saved === undefined ? { questions: [], contacts: [], blocked: [], notices: [] }
      : book.parse(JSON.parse(saved));
    const result = change(data);
    const next = JSON.stringify(data);
    if (next !== saved) writeWhole(file, JSON.stringify(book.parse(data)));
    return result;
  } finally { release(); }
}

export function blocked(data: Book, name: string, peer?: string): boolean {
  return data.blocked.some(b => b.name === name || b.peer === peer);
}

export function permitted(data: Book, session: string, name?: string, ask?: string) {
  const choices = data.contacts.filter(c => (!name || c.name === name) && c.grants.some(g => g.session === session));
  check(choices.length === 1, choices.length ? "Name one contact." : "No permission here. Ask the person first.");
  const contact = choices[0]!;
  const grant = contact.grants.find(g => g.session === session)!;
  check(!contact.changed && !blocked(data, contact.name, contact.peer) && (!ask || grant.ask === ask), "Permission changed. Stopped.");
  return { contact, grant };
}

const sideOf = (e: z.infer<typeof entry>): Side => e.received === undefined ? "outgoing" : "incoming";

// A legacy combined streak cannot identify the sender. Recover each side from
// whole-message reservations before they age out. Never combine line hashes.
function pacing(c: Contact) {
  if (c.pace) return c.pace;
  const recover = (side: Side) => {
    const rows = c.entries.filter(e => sideOf(e) === side);
    const last = rows.at(-1)?.marks, previous = rows.at(-2)?.marks;
    return last?.length === 1
      ? { streak: { mark: last[0]!, twice: previous?.length === 1 && previous[0] === last[0] } }
      : {};
  };
  c.pace = { incoming: recover("incoming"), outgoing: recover("outgoing") };
  delete c.streak;
  const last = c.entries.at(-1);
  if (last && c.grants.some(g => g.paused === "repeat"))
    c.pace[sideOf(last)] = { repeatedAt: c.last };
  for (const grant of c.grants) delete grant.paused;
  return c.pace;
}

export function refresh(c: Contact, now: number): void {
  for (const state of Object.values(pacing(c))) {
    if (state.repeatedAt === undefined) continue;
    state.repeatedAt = Math.min(now, state.repeatedAt);
    if (now - state.repeatedAt >= MINUTE) delete state.repeatedAt;
  }
  c.last = now;
  // A clock correction counts each future reservation from now, once. Persist
  // the correction so the charge can age out even if the old date is far away.
  for (const e of c.entries) e.at = Math.min(e.at, now);
  for (const g of c.grants) g.since = Math.min(g.since, now);
  if (c.start) c.start.at = Math.min(c.start.at, now);
  c.entries = c.entries.filter(e => now - e.at < MINUTE);
}

/** The last ten reservations determine the minute boundary. A refused attempt
 * never starts a new minute or pushes a deadline forward. */
export function minuteDelay(c: Contact, side: Side): number {
  const minute = c.entries.filter(e => sideOf(e) === side).at(-PER_MINUTE);
  return minute ? Math.max(0, minute.at + MINUTE - c.last) : 0;
}

export function pauseReason(c: Contact, side: Side): string | undefined {
  const repeat = pacing(c)[side].repeatedAt;
  const repeated = repeat === undefined ? 0 : repeat + MINUTE - c.last;
  const wait = Math.max(minuteDelay(c, side), repeated);
  if (!wait) return;
  const reason = wait === repeated ? "The same message was repeated three times in a row. The third was held back."
    : "The limit is 10 messages per minute.";
  const seconds = Math.ceil(wait / 1000);
  return (side === "incoming" ? "Reading" : "Sending") + " paused. " + reason +
    " Wait " + seconds + (seconds === 1 ? " second." : " seconds.") + " Permission stays active.";
}

/** Shared by every grant to this peer. A stop, new local session or restart never refunds a message. */
export function reserve(c: Contact, body: string, received?: string): string | undefined {
  const side = received === undefined ? "outgoing" : "incoming";
  const reason = pauseReason(c, side);
  if (reason) return reason;
  const mark = fingerprint(body);
  const state = pacing(c)[side];
  const same = state.streak?.mark === mark;
  if (same && state.streak?.twice) {
    delete state.streak;
    state.repeatedAt = c.last;
    if (received) c.held = [...c.held, received].slice(-200);
    return pauseReason(c, side);
  }
  state.streak = { mark, twice: same };
  c.entries.push({ at: c.last, marks: [mark], received });
}
