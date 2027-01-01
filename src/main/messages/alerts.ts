import { personName, type MessageAlerts, type NoticeTarget } from "../../shared/messages.js";
import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";

// Device-wide, independent of the encrypted account. No account identifiers,
// transcripts, session state or contact preferences belong in this file.
export type Alerts = { readonly notifications: boolean; readonly badge: boolean };
export function parseAlerts(raw: unknown): Alerts | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const { notifications, badge } = raw as Partial<Alerts>;
  if (Object.keys(raw).length !== 2 || typeof notifications !== "boolean" || typeof badge !== "boolean") return;
  return { notifications, badge };
}

// Read two booleans before the first background count. A damaged preference
// must never turn a disabled OS notification back on.
export function readAlerts(path: string): Alerts | undefined {
  return readPair(path, parseAlerts, { notifications: true, badge: true });
}

type Details = Pick<MessageAlerts, "names" | "sound">;
export function parseDetails(raw: unknown): Details | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const { names, sound } = raw as Partial<Details>;
  if (Object.keys(raw).length === 2 && typeof names === "boolean" && typeof sound === "boolean") return { names, sound };
}
export function readDetails(path: string): Details {
  return readPair(path, parseDetails, { names:true, sound:false }) ?? { names:false, sound:false };
}
function readPair<T>(path: string, parse: (raw: unknown) => T | undefined, defaults: T): T | undefined {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = fstatSync(fd);
      if (info.isFile() && info.size <= 256) return parse(JSON.parse(readFileSync(fd,"utf8")));
    } finally { closeSync(fd); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return defaults;
  }
}

export function saveAlerts(path: string, value: Alerts): boolean {
  return savePair(path, { notifications:value.notifications, badge:value.badge });
}
export function saveDetails(path: string, value: Details): boolean {
  return savePair(path, { names:value.names, sound:value.sound });
}
function savePair(path: string, value: Alerts | Details): boolean {
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temp, JSON.stringify(value), { flag: "wx", mode: 0o600, flush: true });
    renameSync(temp, path);
    return true;
  } catch {
    try { unlinkSync(temp); } catch { /* No temporary file. */ }
    return false;
  }
}

export type NoticeCounts = Record<string, { chat: number; unread: number }>;
export type NoticeRow = {
  account: string; chat: number; unread: number; name?: string;
  request?: boolean; muted?: boolean; quiet?: boolean;
};
export type Notice = { id: string; title: string; body: string; silent: boolean; click(): void };
type Port = { show(n: Notice): void; remove(id: string): void; badge(n: number): void; now(): number };
type Entry = { id: string; last: number; row: NoticeRow };
const title = "AgenC Messages";
function cleanName(row: NoticeRow) {
  const line = personName(row).replace(/[\p{C}\p{Default_Ignorable_Code_Point}\u2800]/gu,"").replace(/\s+/gu," ").trim();
  return [...line].slice(0,40).join("").trim() || title;
}

// Only the last complete count can schedule a banner. A timer never calls the
// helper. Pausing discards the presentation but keeps the unread boundaries.
export class MessageNotices {
  private owner?: string;
  private total = 0;
  private entries = new Map<string, Entry>();
  private pending = new Map<Entry, number>();
  private visible = new Set<string>();
  private summary?: { id: string; members: Set<Entry> };
  private agent = randomUUID();
  private requestAt = -Infinity;
  private timer?: NodeJS.Timeout;
  private paused = true;
  private returning = true;

  constructor(private port: Port, private prefs: MessageAlerts, private front: () => boolean,
      private activate: (target?: NoticeTarget) => void) {}

  private dismiss(id: string) {
    if (this.visible.delete(id)) this.port.remove(id);
  }
  private withdraw(entry: Entry) {
    this.pending.delete(entry);
    this.dismiss(entry.id);
    if (this.summary?.members.has(entry)) {
      this.dismiss(this.summary.id);
      this.summary = undefined;
    }
  }
  // The number beside Messages leaves out the conversation that stands on the screen. The system's number counts it.
  number(viewing: number | null = null): number {
    let n = this.total;
    if (viewing !== null) for (const { row } of this.entries.values()) if (row.chat === viewing && !row.request) n -= row.unread;
    return this.prefs.badge && !this.paused ? Math.max(0, Math.min(999, n)) : 0;
  }
  private publish() {
    this.port.badge(this.number());
  }
  configure(prefs: MessageAlerts) {
    if (!prefs.notifications) {
      clearTimeout(this.timer);
      this.pending.clear();
      for (const id of this.visible) this.dismiss(id);
    } else if (this.prefs.names && !prefs.names) {
      for (const e of this.entries.values()) if (!e.row.request) this.dismiss(e.id);
    }
    this.prefs = prefs;
    this.publish();
  }
  reconnecting() { this.returning = true; }
  pause() {
    this.returning = this.paused = true;
    clearTimeout(this.timer);
    for (const id of this.visible) this.dismiss(id);
    for (const e of this.entries.values()) delete e.row.name;
    this.summary = undefined;
    this.publish();
  }
  clear() {
    this.pause();
    this.entries.clear();
    this.pending.clear();
    this.owner = undefined;
    this.requestAt = -Infinity;
    this.total = 0;
  }
  // A read can be followed by another line before the coalesced count.
  read(row: NoticeRow) {
    const e = this.entries.get(row.account);
    if (!e || e.row.chat !== row.chat) return;
    this.withdraw(e);
    this.total = Math.max(0, this.total - e.row.unread + row.unread);
    e.row.unread = row.unread;
  }
  mute(account: string) {
    const e = this.entries.get(account);
    if (e) this.withdraw(e);
  }
  block(account: string) {
    const e = this.entries.get(account);
    if (e) {
      this.withdraw(e);
      this.entries.delete(account);
    }
    this.total = Math.max(0, this.total - (e?.row.unread ?? this.total));
    this.publish();
  }
  // On a clean exit, remember which counts have already had their turn.
  // Leave deferred banners out so the next start can still announce them.
  snapshot() {
    if (!this.owner) return;
    const counts: NoticeCounts = {};
    for (const e of this.entries.values()) {
      const { account, chat, unread } = e.row;
      if (unread && !this.pending.has(e)) counts[account] = {chat, unread};
    }
    return { owner:this.owner, counts };
  }
  set(owner: string, rows: NoticeRow[], total: number, previous?: NoticeCounts) {
    if (this.owner !== undefined && owner !== this.owner) this.clear();
    const initial = this.owner === undefined ? previous : undefined;
    this.owner = owner;
    this.paused = false;
    this.total = total;
    this.publish();
    const seen = new Set<string>();
    for (const row of rows) {
      seen.add(row.account);
      let e = this.entries.get(row.account);
      if (!e && !row.unread) continue;
      if (!e || e.row.chat !== row.chat) {
        if (e) this.withdraw(e);
        const saved = initial?.[row.account];
        const unread = saved?.chat === row.chat ? saved.unread : 0;
        e = { id:randomUUID(), last:-Infinity, row:{...row,unread} };
        this.entries.set(row.account,e);
      }
      const before = e.row;
      e.row = { ...row };
      if (!row.unread || row.muted || row.quiet || row.unread < before.unread ||
          (!!before.request !== !!row.request && before.unread)) {
        this.withdraw(e);
      } else if (row.unread > before.unread && !this.pending.has(e)) {
        this.pending.set(e, before.unread);
      }
    }
    for (const [peer,e] of this.entries) if (!seen.has(peer)) {
      this.withdraw(e);
      this.entries.delete(peer);
    }
    this.flush();
    this.returning = false;
  }

  private show(id: string, body: string, name = title, entry?: Entry) {
    const owner = this.owner;
    const target = entry && owner ? { owner, account:entry.row.account, chat:entry.row.chat } : undefined;
    this.visible.add(id);
    this.port.show({ id, title:name, body, silent:!this.prefs.sound, click: () => {
      // A click can already be in flight when Lock withdraws the banner.
      const current = target && this.entries.get(target.account) === entry && owner === this.owner;
      this.activate(current ? target : undefined);
    } });
  }
  finished() {
    if (!this.paused && this.prefs.notifications && !this.front()) this.show(this.agent,"An agent conversation has ended or paused.");
  }
  private flush = () => {
    clearTimeout(this.timer);
    if (this.paused) return;
    if (!this.prefs.notifications || this.front()) {
      this.pending.clear();
      return;
    }
    const now = this.port.now();
    const contacts = this.returning ? [...this.pending.keys()].filter(e => !e.row.request && now >= e.last + 10_000) : [];
    if (contacts.length > 3) {
      if (this.summary) this.dismiss(this.summary.id);
      this.summary = { id:randomUUID(), members:new Set(contacts) };
      let n = 0;
      for (const e of contacts) {
        this.dismiss(e.id);
        n += e.row.unread - this.pending.get(e)!;
        this.pending.delete(e);
        e.last = now;
      }
      this.show(this.summary.id, n + " new messages in " + contacts.length + " chats");
    }
    let next = Infinity;
    for (const e of this.pending.keys()) {
      const row = e.row;
      const due = row.request ? this.requestAt + 60_000 : e.last + 10_000;
      if (due > now) {
        next = Math.min(next,due);
        continue;
      }
      this.withdraw(e);
      e.last = now;
      if (row.request) {
        this.requestAt = now;
        this.show(e.id,"New message request",title,e);
      } else {
        const body = !this.prefs.names || row.unread === 1 ? "New message" : row.unread + " new messages";
        this.show(e.id,body,this.prefs.names ? cleanName(row) : title,e);
      }
    }
    if (next < Infinity) this.timer = setTimeout(this.flush,next - now);
  };
}
