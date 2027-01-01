import { createHash } from "node:crypto";
import { heldBack, longMessage, readNotice, receivePage, tooLongForPreview } from "./agentReceive.js";
import { advance, delayMs, reserve, through, type UsageStore } from "./agentUsage.js";
import { agentText, sameIdentity, shared, untilStopped, type MessageAccess, type MessageIdentity, type MessageProposal, type MessageResult, type MessageReview } from "./agentTools.js";
import { checkRoute, type InboxSetup } from "./route.js";
import { mostLines, signedOutError, type Answer, type Contact, type Inbox, type Keep, type Line, type NoticeTarget, type Request as PaneRequest, type Thread } from "../../shared/messages.js";
import { SafeError, SendRefused, start, type Session, type Route } from "./process.js";
import type { Peer } from "./vault.js";
import { RequestList } from "./requestList.js";
import { isReservedName, nickname, sameName } from "./reserved.js";
import { ContactCodes, ContactMismatch, contactMismatch, pausedChat, cannotCheck, staleSeller, type Comparison, validCode, containsContact, differs, readContactText } from "./contactCode.js";
import { sellerForName, stillListed, type Seller } from "../market/marketContacts.js";
import { checkSellerCode, sellerMatches, sellerChanged, sellerBlocked, startSeller, SellerUnavailable, unavailableSeller } from "./seller.js";
import { wordsForMessage } from "../../shared/strangersWords.js";

// The helper permits forgetting ended threads. Desktop does not offer that command.
type Request = PaneRequest | { action:"forget"; chat:number; account:string };
type ActiveSession = Pick<Session, "call"> & {
  codes: ContactCodes;
  seller?: Seller;
  question?: { account: string; name: string; code: unknown };
};

export interface PeerStore {
  get(account: string): Peer | undefined;
  entries?(): Iterable<[string, Peer]>;
  set(account: string, value: Peer): void;
  confirmReplacement?(account: string, name: string, signal: AbortSignal): Promise<boolean>;
  blocked?(): string[];
  listed?(): boolean;
  /** The person chose "Only my contacts", as last confirmed by the server. */
  contactsOnly?(): boolean;
  owner?(): string | undefined;
  accountChanged?(): void;
  signedOut?(): boolean;
  sent?(peer: string, chat: number): void;
  compared?(peer: string): boolean;
}

const ACCOUNT = /^a_[A-Za-z0-9_-]{22}$/;
const MAX_CHATS = 2000;
const MAX_REQUESTS = 200;
const MAX_LINES = 20;
const MAX_BYTES = 64 * 1024;
const MAX_BADGE = 999;

function historyThrough(saved: Peer | undefined, chat: number) {
  return saved?.historyChat === undefined || saved.historyChat === chat ? saved?.keepThrough ?? -1 : -1;
}

// ARC can include a system row on an unread page without counting it as
// an unread message. It still occupies a place in a request's allowance.
function senderless(r: Record<string, unknown>) {
  return r.account == null && (r.account === null || r.body === "gap" || r.status === "notice" ||
    (r.body !== null && typeof r.body === "object" && "action" in r.body));
}

// Keep a prefix, never a partial line. Old local history can precede the
// request after an unblock and does not use up its allowance.
function requestPrefix(page: Record<string, unknown>[], history: number) {
  let bytes = 0, lines = 0;
  for (const [i, r] of page.entries()) {
    if (item(r.id) <= history) continue;
    const body = r.body as {text?: unknown; action?: unknown} | null;
    const value = body?.text ?? body?.action;
    bytes += Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(body) ?? "");
    if (++lines > MAX_LINES || bytes > MAX_BYTES) return i;
  }
  return page.length;
}

// The other device of a conversation is still being checked. This ends by itself.
class DeviceCheck extends SafeError {}
class NewName extends SafeError {
  constructor(readonly account: string, name: string) {
    super("AgenC can't check yet that this is " + name + ". Ask for their contact and paste it here, or continue without the check.");
  }
}
class BlockedContact extends SafeError {
  constructor(readonly account: string) { super("This person is blocked."); }
}

function ensure(test: unknown, detail = "Messages could not verify this request."): asserts test {
  if (!test) throw new SafeError(detail);
}
function row(x: unknown): Record<string, unknown> {
  ensure(x && typeof x === "object" && !Array.isArray(x));
  return x as Record<string, unknown>;
}
function list(x: unknown, max: number): unknown[] {
  ensure(Array.isArray(x) && x.length <= max);
  return x;
}
function item(x: unknown): number {
  ensure(typeof x === "number" && Number.isSafeInteger(x) && x >= 0);
  return x;
}
function account(x: unknown): string {
  ensure(typeof x === "string" && ACCOUNT.test(x), "Use the full account ID, including a_.");
  return x;
}
function validText(x: unknown, max: number, min = 1): x is string {
  if (typeof x !== "string" || x.length > max || /[\ud800-\udfff]/u.test(x) || x.includes("\0")) return false;
  const bytes = Buffer.byteLength(x);
  return bytes >= min && bytes <= max;
}
function text(x: unknown, max: number, min = 1): string {
  ensure(validText(x, max, min));
  return x;
}
const beingChecked = (c: Record<string, unknown>) => c.hold === "catching-up" || c.hold === "nobody-there";
function label(x: unknown): string | undefined {
  if (!validText(x, 256, 0) || /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/u.test(x)) return;
  const name = wordsForMessage(x).words.trim();
  if (name && isReservedName(name.replace(/\s/g, ""))) return;
  return [...name].length <= 64 ? name : undefined;
}
function password(x: unknown): string {
  const s = text(x, 512, 12);
  ensure(!/[\r\n]/.test(s) && s.trim().length >= 12, "Use at least 12 characters on a single line.");
  return s;
}
function retention(x: unknown): Keep {
  ensure(x === "until-read" || x === "7" || x === "30" || x === "forever");
  return x;
}
export function toPolicy(x: unknown) {
  const h = retention(x);
  return h === "7" || h === "30" ? { days: Number(h) } : h;
}
function fromPolicy(x: unknown): Keep {
  return retention(typeof x === "string" ? x : String(row(x).days));
}
function safety(x: unknown): string {
  ensure(
    typeof x === "string" && /^[0-9 ]{12,256}$/.test(x) && x.replaceAll(" ", "").length >= 12,
    "This contact has no safety number yet.",
  );
  return x;
}
function contact(raw: unknown): Contact {
  const r = row(raw);
  ensure(!("channel" in row(r.with)));
  return {
    ...(r.hold === "identity-differs" && { closedForIdentity: true }),
    chat: item(r.id),
    account: account(row(r.with).person),
    unread: item(r.unread),
    waiting: item(r.waiting),
  };
}
function directChats(raw: unknown, empty?: Set<number>, stamps?: Map<number, string>): Contact[] {
  ensure(Array.isArray(raw));
  const seen = new Map<number, string>();
  return raw.filter((x) => "person" in row(row(x).with)).flatMap(rawChat => {
    const c = contact(rawChat);
    ensure(!seen.has(c.chat) || seen.get(c.chat) === c.account);
    if (seen.has(c.chat)) return [];
    seen.set(c.chat, c.account);
    const stamp = row(rawChat).newest;
    if (typeof stamp === "string" && stamp.length <= 48) stamps?.set(c.chat, stamp);
    // Opening a direct channel creates a record on both devices, even
    // before the opener writes. ARC supplies the last accepted timestamp.
    if (empty && !c.unread && !c.waiting && row(rawChat).newest === null && !row(rawChat).failed)
      empty.add(c.chat);
    return c;
  });
}

const deleteMessage = (s: Pick<Session, "call">, message: number) => s.call("delete_message", { message });
const inFlight = (status: unknown) => status === "sending" || status === "unsure";

// Only ARC's outbox can identify a queued line. A history page may be
// incomplete or contain a copy that has since been delivered.
async function unsent(s: Pick<Session, "call">, c: Contact, me: string) {
  const rows = await s.call("unsent", { chat: c.chat });
  ensure(Array.isArray(rows));
  // Read the count last. A line that leaves in between lowers it and must not look like a missing one.
  const fresh = contact(await s.call("chat", { chat: c.chat }));
  ensure(fresh.chat === c.chat && fresh.account === c.account);
  // unsent is scoped to our own lines in this chat. Refuse an inconsistent
  // or incomplete answer before deleting by ID or allowing a connection.
  const pending = rows.map(row).filter(r => r.status === "queued" || inFlight(r.status));
  const ids = new Set<number>();
  for (const r of pending) {
    ensure((r.chat === undefined || r.chat === c.chat) && (r.account === undefined || r.account === me));
    ids.add(item(r.id));
  }
  ensure(ids.size === pending.length && ids.size >= fresh.waiting);
  return pending;
}

async function withdraw(s: Pick<Session, "call">, c: Contact, me: string, valid = () => true) {
  for (const r of await unsent(s, c, me)) {
    if (!valid()) return;
    if (r.status === "queued") await deleteMessage(s, item(r.id));
  }
}

// The helper opens offline. Do this before either kind of startup can
// connect, including recovery after an interrupted account deletion.
export async function withdrawBlocked(s: Pick<Session, "call">, me: string, blocked: string[]) {
  if (!blocked.length) return;
  const ids = new Set(blocked);
  for (const c of directChats(await s.call("chats"))) {
    if (c.waiting && c.account !== me && ids.has(c.account)) await withdraw(s, c, me);
  }
}

// Recognize the helper's exact row again for the lifetime of the displayed line. A digest is enough at any size.
const originals = new WeakMap<Line, string>();
function original(r: Record<string, unknown>): string {
  return createHash("sha256").update(JSON.stringify([r.account, r.status, r.differs, r.body])).digest("base64");
}
function asLine(raw: unknown, chat: number, me: string, peer: string, forDisplay = false): Line {
  const r = row(raw);
  ensure(r.chat === chat);
  const base = { id: item(r.id), time: text(r.time, 48) };
  ensure(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(base.time));
  const notice = (s: string): Line => ({ ...base, mine: false, state: "notice", text: s });
  if (r.differs !== false) return notice("The participants may see different messages.");
  if (r.body === "gap") return notice("Part of this conversation is missing.");
  if (!r.body || typeof r.body !== "object" || Array.isArray(r.body) || (r.account !== me && r.account !== peer))
    return notice("A message is unavailable.");
  const body = row(r.body);
  if (typeof body.text !== "string" || "action" in body) return notice("The conversation changed.");
  if (!validText(body.text, 16384)) return notice("A message is unavailable.");
  const state = r.status;
  ensure(
    state === "received" ||
      state === "queued" ||
      state === "sent" ||
      state === "unsure" ||
      state === "sending" ||
      (state && typeof state === "object" && "failed" in state),
  );
  if (peer !== me && (state === "received") !== (r.account === peer)) return notice("A message is unavailable.");
  // Agent review has its own check and needs the unchanged input.
  const { words, hidden } = forDisplay ? wordsForMessage(body.text) : { words: body.text, hidden: 0 };
  const line: Line = words.trim() ? {
    ...base,
    mine: r.account === me,
    state: typeof state === "string" ? (state as Line["state"]) : "failed",
    text: words,
  } : notice("A message is unavailable.");
  if (hidden) line.hidden = hidden;
  return line;
}

// IDs are local, not sequence numbers. Keep the relay's order and put
// pending copies last. A receipt supersedes only the same outgoing body.
function displayLines(page: unknown[], chat: number, me: string, peer: string) {
  const delivered = new Map<number, Line>(), waiting = new Map<number, Line>();
  const bodies = new Map<number, unknown>();
  for (const raw of page) {
    const line = asLine(raw, chat, me, peer, true);
    originals.set(line, original(row(raw)));
    const pending = line.mine && (line.state === "queued" || line.state === "sending" || line.state === "unsure");
    const prior = delivered.get(line.id) ?? waiting.get(line.id);
    if (prior) {
      if (originals.get(line) === originals.get(prior) && prior.time === line.time) continue;
      ensure(line.mine && prior.mine && (pending || waiting.has(line.id)) &&
        bodies.get(line.id) === row(row(raw).body).text);
      if (delivered.has(line.id)) continue;
      waiting.delete(line.id);
    }
    if (line.mine) bodies.set(line.id, row(row(raw).body).text);
    (pending ? waiting : delivered).set(line.id, line);
  }
  return [...delivered.values(), ...waiting.values()];
}

function longIncoming(raw: unknown, peer: string) {
  const { account, body, status, differs } = row(raw);
  const text = (body as { text?: unknown })?.text;
  return account === peer && status === "received" && differs === false && typeof text === "string" &&
    Object.keys(row(body)).length === 1 && tooLongForPreview(text);
}

// mark_read can erase a whole prefix. Match the first unread page in display
// order. ARC includes our sent replies between unread messages. Match those
// exactly as well, but only acknowledge through an incoming line.
function readable(lines: Line[], unread: unknown[], chat: number, peer: string, me: string): number | null {
  if (!unread.length || new Set(lines.map((l) => l.id)).size !== lines.length) return null;
  const start = lines.findIndex((l) => l.id === row(unread[0]).id);
  if (start < 0) return null;
  let through: number | null = null;
  for (const [i, raw] of unread.entries()) {
    const r = row(raw);
    const line = lines[start + i];
    if (!line || r.chat !== chat || r.id !== line.id || r.time !== line.time || r.differs !== false) return null;
    if (originals.get(line) !== original(r)) return null;
    if (line.mine) {
      if (i === 0 || r.account !== me || line.state !== "sent" || r.status !== "sent") return null;
    } else {
      if (r.account !== peer || r.status !== "received") return null;
      if (line.state !== "received" && line.state !== "notice") return null;
      if (r.body === "gap" || (r.body && typeof r.body === "object" && "action" in r.body)) return null;
      through = line.id;
    }
  }
  return through;
}

/** So long may the first message to a contact wait for the two sides to connect. */
const SYNC_MS = 8000;

export class InboxHost {
  private session?: ActiveSession;
  private route?: Route;
  get privateConnection() { return this.route !== "direct"; }
  uses(route: Route) { return this.route === route; }
  private guard?: AbortController;
  private busy = false;
  private counting = false;
  private sampling = Promise.resolve();
  private agent?: { controller: AbortController; peer?: string };
  private blocking?: string;
  private readonly directory = new RequestList();
  private composing?: { peer: string; chat: number; seller?: Seller };
  private retry?: NodeJS.Timeout;
  private restored = false;
  private owner?: string;
  // Only for list display of legacy contacts. Sends always check the current person.
  private readonly compared = new Set<string>();
  private displayed: Thread | null = null;
  // The first of the older lines on screen. Nothing remembers their words.
  private loaded?: { chat: number; from: number };
  // Keep the observed key and public name in main, even under a local label.
  private readonly identities = new WeakMap<Thread, { code: unknown; name?: string }>();
  private active: number | null = null;
  private openingChat?: number;
  private shown = new Map<number, string>();
  constructor(
    private readonly setup: InboxSetup,
    private readonly event: (kind: "changed" | "message" | "lock") => void,
    private readonly focused: () => boolean,
    private readonly launch = start,
    private readonly peers: PeerStore = new Map<string, Peer>(),
    private readonly usage?: UsageStore,
  ) {}

  lock(): void {
    this.end(true);
  }

  // No saved contact, no decision and no conversation.
  private async stranger(s: ActiveSession, peer: string) {
    const saved = this.peers.get(peer);
    if (saved?.contactCode || saved?.blocked || s.codes.held(peer) || this.accepted(peer)) return false;
    const empty = new Set<number>();
    return !directChats(await s.call("chats"), empty).some(c => c.account === peer && !empty.has(c.chat));
  }

  // After sleep the helper cache is empty. A resting grant can identify a
  // legacy contact for the list. Reads and sends supply fresh verification.
  private accepted(peer: string, verified = this.compared.has(peer) || !!this.peers.compared?.(peer)) {
    const saved = this.peers.get(peer);
    // Keep legacy comparisons in private inboxes only. A public request
    // or an explicit unblock always needs an answer or a first send.
    // ARC also reports is_verified for a matched code. That alone neither
    // answers a request nor lets an agent start reading it.
    const legacy = verified && !saved?.contactCode && !saved?.codeMismatch && !this.peers.listed?.() &&
      saved?.blocked === undefined && saved?.accepted === undefined;
    return !saved?.blocked && (saved?.accepted === true || legacy);
  }

  private checkName(name: string, account: string) {
    for (const [id, saved] of this.peers.entries?.() ?? []) {
      if (id !== account && sameName(saved.contactName, name)) throw new SafeError(sellerChanged);
    }
  }

  // Only server names compete for a free name. A request cannot displace
  // a contact, and two chats for one account are still just one person.
  private nicknameFilter(own: unknown, contacts: Contact[], reported: (c: Contact) => string | undefined) {
    const taken = new Set([nickname(own)?.toLowerCase(), this.usage?.publicName()?.toLowerCase()]);
    for (const [, p] of this.peers.entries?.() ?? []) {
      if (p.contactName) taken.add(p.contactName.toLowerCase());
      if (p.label) taken.add(p.label.toLowerCase());
    }
    const known = new Map<string, string>();
    for (const c of contacts) {
      const key = reported(c)?.toLowerCase();
      if (!key || c.request) continue;
      if (known.has(key) && known.get(key) !== c.account) taken.add(key);
      else known.set(key, c.account);
    }
    return (id: string, name: string) => {
      const key = name.toLowerCase();
      return !ACCOUNT.test(key) && !taken.has(key) && (!known.has(key) || known.get(key) === id);
    };
  }

  private end(notify: boolean): void {
    const guard = this.guard;
    this.guard = undefined;
    this.session = undefined;
    this.route = undefined;
    this.active = null;
    this.openingChat = undefined;
    this.shown.clear();
    this.agent = undefined;
    this.sampling = Promise.resolve();
    this.composing = undefined;
    clearTimeout(this.retry);
    this.retry = undefined;
    this.displayed = null;
    this.loaded = undefined;
    this.owner = undefined;
    this.compared.clear();
    this.restored = false;
    guard?.abort();
    if (guard) this.setup.ended?.();
    if (guard && notify) this.event("lock");
  }

  // Keep the selected registration in main, including its code and readback
  // function. A name from the pane cannot substitute another cached seller.
  async selectSeller(seller: Seller): Promise<string> {
    const s = this.session;
    if (!s || this.busy) return "Unlock Messages first.";
    s.seller = undefined;
    this.busy = true;
    try {
      const { account } = seller;
      const mine = row(await s.call("account"));
      ensure(mine.id === this.owner && mine.is_removed === false);
      this.checkName(seller.name, account);
      await s.codes.guardChat(s.call, account, true);
      if (!await sellerMatches(s.call, seller, s.codes)) return sellerChanged;
      if (this.peers.get(account)?.blocked) return sellerBlocked;
      await checkSellerCode(s.codes.bound(s.call, account, true), s.codes, seller);
      s.seller = seller;
      return "ready";
    } catch (e) { return e instanceof SafeError ? e.message : unavailableSeller; }
    finally { this.busy = false; }
  }

  // Main-process only. Never dispatch these requests from either renderer.
  // Read only a previously accepted peer. The only new channel is an outgoing
  // request approved in the native question for a pinned Market account.
  async collaborate(proposal: MessageProposal, review: MessageReview, valid: () => boolean,
      active: () => Promise<boolean>, access?: MessageAccess): Promise<MessageResult> {
    const s = this.session;
    const me = this.owner;
    const guard = this.guard;
    const declined = { status: "declined" } as const;
    if (!s || !me || !guard || !valid()) return declined;
    if (this.busy || this.agent) { access?.wait("busy"); return declined; }
    // ARC multiplexes calls. A model review or a slow agent read must never hold the editor.
    const work: { controller: AbortController; peer?: string } = { controller: new AbortController() };
    this.agent = work;
    const signal = AbortSignal.any([guard.signal, work.controller.signal, ...(access ? [access.signal] : [])]);
    const current = () => !signal.aborted && valid() && this.session === s && this.owner === me &&
      (!work.peer || (this.blocking !== work.peer && !this.peers.get(work.peer)?.blocked));
    let attempted = false;
    try {
      if (proposal.kind === "send" && containsContact(proposal.text)) return declined;
      const target = proposal.contact.replace(/^@/, "");
      const byId = ACCOUNT.test(target) && !proposal.contact.startsWith("@");
      ensure(byId || nickname(target));
      const call: Session["call"] = async (method, params) => {
        ensure(current());
        const result = await untilStopped(signal, s.call(method, params));
        ensure(current());
        return result;
      };
      // A refused read or offline state alone is not evidence that the peer
      // changed. Revoke on positive evidence, before showing or sending data.
      const identityCheck = (matches: boolean) => {
        if (!matches && current()) access?.invalid();
        ensure(matches);
      };
      let pin: MessageIdentity | undefined;
      // The helper reports this while a new conversation opens, and for a moment
      // after every new line. An allowed conversation tries again by itself.
      const first = !!access && !access.conversation();
      if (first && this.privateConnection) {
        const status = row(await call("status"));
        if (status.status === "waiting" || status.status === "connecting") {
          access.wait("syncing");
          return declined;
        }
      }
      const senderName = () => nickname(this.usage?.publicName()) ?? me;
      const seller = access?.seller;
      if (seller) s.codes.seller(seller.account, seller.code);
      let started: Awaited<ReturnType<typeof startSeller>>;
      if (seller && first) {
        work.peer = seller.account;
        const validSeller = () => current() && seller.account !== me && !this.peers.get(seller.account)?.blocked;
        ensure(!byId && sameName(seller.name, target) && proposal.kind === "send" && validSeller());
        const mine = row(await call("account"));
        ensure(mine.id === me && mine.is_removed === false && validSeller());
        if (!await sellerMatches(call, seller, s.codes)) throw new SellerUnavailable();
        this.checkName(target, seller.account);
        const chats = directChats(await call("chats"));
        const known = chats.find(c => c.account === seller.account);
        ensure(!known?.closedForIdentity);
        const names = chats.length ? row(await call("nicknames")) : {};
        ensure(!chats.some(c => c.account !== seller.account && sameName(names[c.account], target)));
        // A thread alone can be an unanswered request. Treat it as a new contact
        // and leave all of its earlier messages behind the send grant's cursor.
        const info = known && row(await call("person", { account: seller.account }));
        ensure(!info || info.has_new_identity === false);
        const checked = !!info && await s.codes.check(call, seller.account, info, { market: true, comparing: seller.code });
        if (!known || !this.accepted(seller.account, info?.is_verified === true)) {
          const outgoing = access.agent + " for " + senderName() + ": " + proposal.text;
          started = await startSeller(seller, outgoing, {
            codes: s.codes, checked, call, review, access, signal, active, current: validSeller, owner: me, existing: known?.chat,
          });
          ensure(started && validSeller());
        }
      }
      let syncEnds = 0;
      const inspectOnce = async () => {
        const mine = row(await call("account"));
        identityCheck(mine.id === me && mine.is_removed === false);
        const contacts = directChats(await call("chats"));
        const expected = seller?.account ?? (byId ? target : undefined);
        const pinned = access?.pin;
        const names = expected && !pinned?.name && contacts.length === 1 ? {} : row(await call("nicknames"));
        const matches = contacts.filter(c => !c.closedForIdentity && (expected ? c.account === expected : sameName(names[c.account], target)));
        // An established thread that now belongs to a different account
        // is distinct from a list still replaying after a reconnect.
        if (pinned && contacts.some(c => c.chat === pinned.chat)) {
          identityCheck(matches.length === 1 && matches[0].chat === pinned.chat && matches[0].account === pinned.peer);
          if (pinned.name) identityCheck(sameName(names[pinned.peer], pinned.name));
        }
        if (!matches.length && contacts.some(c => c.account === me)) identityCheck(false);
        ensure(matches.length === 1);
        const { account: peer, chat } = matches[0]!;
        ensure(!started || started.chat === chat);
        identityCheck(peer !== me && !this.peers.get(peer)?.blocked);
        work.peer = peer;
        const info = row(await call("person", { account: peer }));
        const name = nickname(info.nickname);
        identityCheck(info.account === peer);
        if (!byId) this.checkName(target, peer);
        if (seller) s.codes.seller(peer, seller.code);
        const checked = await s.codes.check(call, peer, info, { market: !!seller, comparing: seller?.code });
        identityCheck(info.has_new_identity === false && (byId || sameName(info.nickname, target)));
        const verified = info.is_verified === true;
        ensure(typeof info.is_verified === "boolean");
        identityCheck(!!started || this.accepted(peer, verified));
        if (verified) this.compared.add(peer);
        const number = safety(info.safety_number);
        const fresh = row(await call("chat", { chat }));
        // Just added, the contact's device is reported missing for a moment too.
        const syncing = first && !attempted &&
          (fresh.hold === "catching-up" && fresh.state === "joining" ||
            (fresh.hold === "catching-up" || fresh.hold === "nobody-there") && fresh.state === "active");
        ensure(fresh.id === chat && contact(fresh).account === peer && (syncing || !this.hold(fresh)));
        const state = row(await call("status"));
        ensure(state.status === "online" && state.has_chats === true);
        const sender = senderName();
        const saved = this.peers.get(peer);
        const visible = this.nicknameFilter(state.nickname, contacts.filter(c => this.accepted(c.account)),
          c => c.account === peer ? name : nickname(names[c.account]));
        // Pin the unmodified public name even when it cannot identify this
        // person on a native sheet or in a pause notice.
        const display = label(saved?.label) || (name && visible(peer, name) ? "@" + name : peer);
        const identity = { owner: me, peer, chat, verified, checked, safety: number, name, sender, display,
          contactName: checked ? saved?.contactName : undefined,
          marketName: seller?.name ?? saved?.marketName,
          code: typeof info.code === "string" ? info.code : undefined };
        identityCheck(!pin || sameIdentity(pin, identity));
        ensure(current() && (!access || access.identify(identity)));
        if (pinned && "display" in pinned) pinned.display = display;
        pin = identity;
        return { identity, syncing };
      };
      // A new channel can start syncing while the first approval is visible.
      // Keep the original pin and decision. Recheck everything before dispatch.
      const inspect = async () => {
        for (;;) {
          const { identity, syncing } = await inspectOnce();
          if (!syncing) return identity;
          syncEnds ||= Date.now() + SYNC_MS;
          if (Date.now() >= syncEnds) access?.wait("syncing");
          ensure(Date.now() < syncEnds);
          await untilStopped(signal, new Promise<void>(resolve => setTimeout(resolve, 120)));
          ensure(current() && await active() && current());
        }
      };
      const before = await inspect();
      ensure(current());
      const { chat, peer } = before;
      // Only a freshly checked, still-authorized conversation may resume a
      // previously charged line or share its short background transcript.
      if (proposal.kind === "receive" && access?.conversation()) {
        const saved = access.recall?.();
        ensure(current());
        if (saved) return saved;
      }
      const page = async (before?: number) => {
        const recent = list(await call("messages", { chat, limit: 40, ...(before !== undefined && { before }) }), 40);
        // No other helper call may substitute another account or thread.
        await inspect();
        ensure(current());
        return recent;
      };
      const readThrough = this.peers.get(peer)?.readByPerson?.[chat] ?? -1;
      if (proposal.kind === "receive" && access?.read && access.conversation()) {
        ensure(this.usage);
        const rows = async (boundary?: number) => (await page(boundary)).map(raw => {
          const line = asLine(raw, chat, me, peer);
          const body = row(raw).body;
          const plain = !line.mine && line.state === "received" && Object.keys(row(body)).length === 1 && row(body).text === line.text;
          return { id: line.id, mine: line.mine, time: line.time, text: plain ? line.text : undefined };
        });
        const allowed = async (text: string, time: string) => current() && await untilStopped(signal,
          review({ account: peer, verified: before.verified, ...(before.checked && { checked: true }), text, time }, guard.signal)) && current() && await active();
        return await receivePage(this.usage, before, access, rows, allowed, current, readThrough);
      }
      let held: MessageResult | undefined;
      let skipped = 0;
      const incoming = async (shown?: number) => {
        const recent = await page();
        const cursor = Math.max(access?.cursor ?? -1, this.usage ? through(this.usage, peer, chat) : -1);
        const candidates = recent.filter(raw => {
          const r = row(raw);
          ensure(r.chat === chat);
          return r.account !== me && item(r.id) > cursor;
        });
        // A new one-shot review shows the newest incoming line only. A granted
        // conversation consumes subsequent arrivals in their display order.
        const raw = shown !== undefined ? candidates.find(raw => item(row(raw).id) === shown) :
          access?.cursor === undefined ? candidates.at(-1) : candidates[0];
        if (!raw) return;
        const line = asLine(raw, chat, me, peer);
        const plain = !line.mine && line.state === "received" && Object.keys(row(row(raw).body)).length === 1 &&
          row(row(raw).body).text === line.text;
        if (plain && shown === undefined && !access?.conversation()) {
          if (readThrough > cursor) skipped = candidates.filter(r => item(row(r).id) <= readThrough && longIncoming(r, peer)).length;
          if (tooLongForPreview(line.text)) {
            if (this.usage && line.id <= readThrough && current()) {
              advance(this.usage, peer, chat, line.id);
              held = { status: "empty", skipped, readNotice };
            } else held = { status: "declined", reason: longMessage };
            return;
          }
        }
        if (!plain || !agentText(line.text, access?.conversation())) {
          // A missing part or a changed conversation is no message. A single preview goes on waiting then.
          const message = typeof (row(raw).body as { text?: unknown } | null)?.text === "string";
          if (shown === undefined && (message || access?.conversation()) && this.usage && current()) {
            advance(this.usage, peer, chat, line.id);
            if (access?.conversation()) access.cursor = line.id;
            held = { status: "declined", reason: heldBack };
          }
          return;
        }
        return line;
      };
      const line = proposal.kind === "receive" ? await incoming() : undefined;
      if (held) return held;
      if (proposal.kind === "receive" && !line) { access?.wait("empty"); return declined; }
      const body = proposal.kind === "send" ? proposal.text : line!.text;
      ensure(agentText(body, access?.conversation()) && current());
      const outgoing = proposal.kind === "send" && access ? access.agent + " for " + before.sender + ": " + body : body;
      if (access?.conversation() && this.usage && access.delay) {
        const wait = delayMs(this.usage, peer, !!line);
        if (wait > 0) { access.delay(wait); return declined; }
      }
      if (started) ensure(started.text === outgoing);
      else if (!await untilStopped(signal, review({ account: peer, verified: before.verified, ...(before.checked && { checked: true }), text: outgoing,
        ...(line && { time: line.time }) }, signal))) return declined;
      ensure(current() && await active() && current());
      await inspect();
      if (access?.prepare) {
        ensure(current() && await untilStopped(signal, access.prepare()) && current());
        await inspect();
      }
      if (line) {
        // More lines may have arrived while the question was open. The yes was for the one it showed.
        const again = await incoming(line.id);
        ensure(again && line.id === again.id && line.time === again.time && again.text === body);
      } else if (access?.conversation() && access.cursor === undefined) {
        // A send grant starts here. It never silently releases old history.
        const recent = await page();
        access.cursor = Math.max(-1, ...recent.map(raw => {
          ensure(row(raw).chat === chat);
          return item(row(raw).id);
        }));
      }
      // A foreground decision also needs the same selected chat after refresh.
      if (seller) {
        if (!await untilStopped(signal, stillListed(seller)) || sellerForName(seller.name) !== seller)
          throw new SellerUnavailable();
        identityCheck(peer === seller.account);
        if (!await sellerMatches(call, seller, s.codes)) throw new SellerUnavailable();
        if (!started) {
          await s.codes.expect(call, peer, seller.code, { market: true });
          await inspect();
        }
      }
      ensure(current() && await active() && current());
      if (seller) s.codes.finish({ ...seller, market: true });
      s.codes.allowed(peer, !!seller);
      if (seller) identityCheck(!this.peers.get(peer)?.blocked);
      if (access) {
        ensure(this.usage);
        const reason = reserve(this.usage, peer, chat, body, line?.id);
        if (reason) {
          // A repeated away reply can start a pause here, before dispatch.
          const wait = access.read?.idle ? delayMs(this.usage, peer, false) : 0;
          if (wait && access.delay) access.delay(wait);
          else access.pause(reason);
          return declined;
        }
        ensure(current());
      }
      if (line) {
        if (access) { access.cursor = line.id; access.staged?.(line.id, [body]); }
        ensure(current());
        return shared([body], skipped, skipped ? readNotice : undefined);
      }
      access?.dispatch?.();
      ensure(current());
      attempted = true;
      await untilStopped(signal, s.call("send", { chat, text: outgoing }));
      // A receipt already exists. A subsequent refresh can revoke future
      // access but must never turn this send into an unknown result.
      try {
        if (started && current()) this.accept(peer);
        await inspect();
      } catch { /* try a fresh identity check next time */ }
      return { status: "submitted" };
    } catch (error) {
      if (work.peer && current() && (differs(error) || (error instanceof SafeError && error.message === cannotCheck))) {
        const reason = differs(error) ? s.codes.mismatch(work.peer, !!access?.seller).message : cannotCheck;
        access?.invalid();
        this.event("changed");
        return { status: "declined", reason };
      }
      if (error instanceof SafeError && (error.message === staleSeller || error.message === sellerChanged) && current())
        return { status: "declined", reason: error.message };
      if (error instanceof SellerUnavailable && current()) {
        access?.invalid();
        return { status: "declined", reason: unavailableSeller };
      }
      return attempted ? { status: "unconfirmed" } : declined;
    } finally {
      if (this.agent === work) this.agent = undefined;
      if (attempted && this.session === s) this.event("changed");
    }
  }

  // Called only for a pair already shown in the private pane or pinned by a grant.
  // Read the history boundary before the question. Once confirmed, no helper
  // round trip stands between the decision, revocation and the sealed write.
  async block(peer: string, chat: number, confirm: (uncertain: boolean) => Promise<boolean>, notice?: (text: string) => void) {
    const s = this.session;
    ensure(s && this.owner && account(peer) !== this.owner && !this.peers.get(peer)?.blocked);
    if (!this.agent?.peer || this.agent.peer === peer) this.agent?.controller.abort();
    const mine = row(await s.call("account"));
    ensure(mine.id === this.owner && mine.is_removed === false);
    // A whole page of waiting lines can have earlier IDs than the latest incoming one.
    const page = await s.call("messages", { chat: item(chat), limit: 40 }).catch(() => undefined);
    const last = Array.isArray(page) ? page.slice().reverse().find(r => r?.account === peer && r.chat === chat) : undefined;
    const fresh = contact(await s.call("chat", { chat }));
    ensure(s === this.session && fresh.chat === chat && fresh.account === peer);
    const displayed = this.displayed;
    // The menu can block an unopened conversation. If the last line is
    // unavailable, pin the number of earlier unread lines before asking.
    let keepThrough = last?.chat === chat ? item(last.id) :
      displayed?.account === peer && displayed.chat === chat && displayed.unread === fresh.unread &&
        displayed.lines.filter(line => !line.mine).length >= fresh.unread
        ? displayed.lines.slice().reverse().find(line => !line.mine)?.id : undefined;
    // Block can overtake cleanup. Do not turn a request's excess into
    // permanent history. Keep the old boundary if the prefix is uncertain.
    if (!this.accepted(peer) && fresh.unread > MAX_BYTES / 16384) {
      try {
        const info = row(await s.call("person", { account: peer }));
        if (info.account === peer && typeof info.is_verified === "boolean" && !this.accepted(peer, info.is_verified)) {
          const first = list(await s.call("unread", { chat, limit: 40 }), 40).map(row);
          const prefix = requestPrefix(first, historyThrough(this.peers.get(peer), chat));
          if (prefix && prefix < first.length && first.every((r,i) => r.chat === chat &&
              (senderless(r) || (r.account === peer && r.status === "received")) &&
              item(r.id) > (i ? item(first[i-1].id) : -1))) {
            const end = item(first[prefix-1].id);
            if (keepThrough === undefined || end < keepThrough) keepThrough = end;
          }
        }
      } catch { /* An incomplete request must not prevent Block. */ }
    }
    const historyUnread = keepThrough === undefined && fresh.unread ? fresh.unread : undefined;
    const me = this.owner;
    const waiting = new Map<number, Set<number>>();
    let uncertain = Array.isArray(page) && page.some(r => r?.chat === chat && r.account === me && inFlight(r.status));
    try {
      for (const c of directChats(await s.call("chats"))) {
        if (c.account !== peer || !c.waiting) continue;
        const pending = await unsent(s, c, me);
        if (pending.some(r => inFlight(r.status))) uncertain = true;
        waiting.set(c.chat, new Set(pending.map(r => item(r.id))));
      }
    } catch { /* A failed preview must not prevent saving the block. */ }
    this.blocking = peer;
    try { if (!await confirm(uncertain)) return false; }
    finally { this.blocking = undefined; }
    ensure(s === this.session);
    this.peers.set(peer, { ...this.peers.get(peer), blocked: true, accepted: false, historyChat: chat, keepThrough, historyUnread });
    this.compared.delete(peer);
    if (this.composing?.peer === peer) this.composing = undefined;
    if (this.displayed?.account === peer) {
      this.active = null;
      this.displayed = null;
    }
    try {
      // Re-read after the decision. A line may have left while the sheet was open.
      await withdrawBlocked(s, me, [peer]);
    } catch {
      // ARC reconnects by itself. Stop it until the saved block can be
      // enforced offline, without reporting a successful withdrawal.
      if (s === this.session) this.lock();
      throw new SafeError("Contact blocked. Could not stop waiting messages. Unlock Messages to try again.");
    }
    // A withdrawn or failed line can also disappear from the outbox.
    // Count only receipts for our own lines that were waiting at the question.
    let left = 0;
    for (const [chat, ids] of waiting) {
      try {
        let before: number | undefined;
        // Whatever has just left stands near the end. Two hundred lines are enough for a note.
        for (let pages = 0; ids.size && pages < 5; pages++) {
          const recent = list(await s.call("messages", { chat, limit: 40, before }), 40).map(row);
          for (const r of recent)
            if (r.chat === chat && r.account === me && r.status === "sent" && ids.delete(item(r.id))) left++;
          if (recent.length < 40) break;
          before = item(recent[0].id);
        }
      } catch { /* The block is already saved. */ }
    }
    if (left && notice) {
      try { notice("Contact blocked. " + (left === 1 ? "One message" : left + " messages") + " had already left."); }
      catch { /* The window may have closed. */ }
    }
    return true;
  }

  private retryCleanup() {
    if (!this.guard || this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      this.event("changed");
    }, 5000);
    this.retry.unref();
  }

  // ARC returns the first unread page, in order. Never acknowledge through
  // discarded text: under "forever" that would permanently retain it. Only
  // the pre-block prefix follows the person's usual read/retention policy.
  private async clean(s: ActiveSession, c: Contact, me: string, mode: "block" | "unblock" | "trim" | "drop",
      background: boolean, room = (_lines: number) => true) {
    const { chat, account: peer } = c;
    const blocked = mode === "block" || mode === "unblock";
    let saved = this.peers.get(peer);
    let boundary = historyThrough(saved, chat);
    const pendingHistory = () => blocked && saved?.historyChat === chat ? saved.historyUnread ?? 0 : 0;
    const valid = () => {
      const now = this.peers.get(peer);
      return this.session === s && (!background || !this.busy) && (blocked
        ? !!now?.blocked && now.historyChat === saved?.historyChat && now.keepThrough === saved?.keepThrough
        : !now?.blocked && !this.accepted(peer));
    };
    const remove = async (message: number) => {
      ensure(valid());
      await deleteMessage(s, message);
      if (mode === "trim" && valid() && !this.peers.get(peer)?.trimmed)
        this.peers.set(peer, { ...this.peers.get(peer), trimmed: true });
    };
    let previous = -1;
    let keep = blocked && boundary >= 0 ? boundary : undefined;
    let left = c.unread;
    try {
      while (left > 0 && valid()) {
        if (!room(40)) return false;
        const page = list(await s.call("unread", { chat, limit: 40 }), 40).map(row);
        const discard: number[] = [];
        const prefix = mode === "trim" ? requestPrefix(page, boundary) : 0;
        let earlier = pendingHistory();
        let old: number | undefined, retained = 0, notices = 0;
        let last = -1;
        for (const [index, r] of page.entries()) {
          const id = item(r.id);
          ensure(r.chat === chat);
          if (blocked && r.account === me && (r.status === "sent" || r.status === "received")) continue;
          // A line of ours that had to wait stands behind later ones with a lower number.
          const notice = senderless(r);
          if (blocked && notice && (id <= boundary || earlier > 0)) continue;
          ensure((notice || (r.account === peer && r.status === "received")) && id > last);
          // A gap occupies a row but need not add one to ARC's unread count.
          if (notice) notices++;
          last = id;
          if (blocked) keep ??= id - 1;
          if (id <= boundary || earlier > 0) {
            if (id > boundary) earlier--;
            old = id;
            retained++;
            continue;
          }
          if (index < prefix) { retained++; continue; }
          discard.push(id);
        }
        if (!discard.length && (!blocked || old === undefined)) {
          ensure(page.length && (retained >= left || !blocked));
          return true;
        }
        const through = discard.at(-1) ?? old!;
        ensure(through > previous);
        previous = through;
        const fresh = contact(await s.call("chat", { chat }));
        ensure(fresh.chat === chat && fresh.account === peer && fresh.unread >= retained + discard.length - notices && valid());
        // A full page can hide more rows. Never subtract an uncounted
        // notice from the work left behind it. Rebound on the next page.
        left = Math.min(left, fresh.unread) + (page.length === 40 ? notices : 0);
        if (blocked && old !== undefined) {
          if (old > boundary) {
            // Seal progress before mark_read so a restart never counts the
            // same old lines twice or extends the cutoff to a new arrival.
            const next = { ...this.peers.get(peer), keepThrough: old, historyUnread: earlier || undefined };
            this.peers.set(peer, next);
            saved = next;
            keep = boundary = old;
          }
          await s.call("mark_read", { chat, message: old });
          left -= retained;
        }
        if (mode === "trim") c.unread = Math.min(c.unread, prefix);
        // A request's first page must pass every check before its overflow
        // can also be removed from the other end.
        if (discard.length) keep ??= discard[0]! - 1;
        for (const message of discard) {
          await remove(message);
          left--;
        }
        if (!blocked && retained >= left) return true;
      }
      if (mode === "unblock" && keep !== undefined && valid()) {
        // The last deletion may itself have raced another delivery. Do not
        // let Unblock hand the new tail back to the reader.
        const fresh = contact(await s.call("chat", { chat }));
        ensure(fresh.chat === chat && fresh.account === peer && !fresh.unread);
      }
      return left <= 0;
    } catch {
      if (!valid()) return false;
      if (!pendingHistory() && keep !== undefined && await this.cleanFromEnd(s, c, me, keep, valid, remove, room)) return true;
      if (valid()) this.retryCleanup();
      return false;
    }
  }

  // A notice, failed mark_read or refused delete can pin the oldest page
  // forever. Work backwards past the obstruction. Leave any refused line
  // unread so a later count can retry it, even with unlimited retention.
  private async cleanFromEnd(s: ActiveSession, c: Contact, me: string, keep: number,
      valid: () => boolean, remove: (message: number) => Promise<void>, room: (lines: number) => boolean) {
    const {chat, account: peer} = c;
    let before: number | undefined;
    let refused = false;
    try {
      while (valid() && room(40)) {
        const rows = list(await s.call("messages", { chat, limit: 40, before }), 40).map(row);
        const fresh = contact(await s.call("chat", { chat }));
        ensure(fresh.chat === chat && fresh.account === peer && valid());
        // Waiting lines of ours need not be in ID order within a page.
        const seen = new Set<number>();
        const previous = before;
        for (const r of rows.reverse()) {
          const id = item(r.id);
          ensure(r.chat === chat && !seen.has(id));
          seen.add(id);
          before = id;
          if (r.account === me) continue;
          if (id <= keep) return !refused;
          ensure(valid() && (senderless(r) || (r.account === peer && r.status === "received")));
          try { await remove(id); }
          catch { refused = true; }
        }
        if (rows.length < 40) return !refused;
        ensure(previous === undefined || before! < previous);
      }
    } catch { /* Leave the block in force. */ }
    return false;
  }

  // ARC orders newest first. Apply both cuts after separating established
  // contacts. A block always participates in cleanup, even outside both cuts.
  private async collect(s: ActiveSession, me: string, chats: Contact[], empty: Set<number>, background: boolean, opened?: string, active?: number | null) {
    // Never hold the window behind an entire backlog. The next count
    // continues cleanup offscreen and yields to any foreground action.
    let budget = 256;
    const until = performance.now() + 50;
    const room = (lines: number) => {
      if (background) return true;
      if (budget > 0 && performance.now() < until) {
        budget -= lines;
        return true;
      }
      this.retryCleanup();
      return false;
    };
    const known: Contact[] = [], requests: Contact[] = [];
    for (const c of chats) {
      ensure(s === this.session && (!background || !this.busy));
      const peer = c.account;
      const saved = this.peers.get(peer);
      if (saved?.blocked) {
        if (c.waiting && peer !== me) await withdraw(s, c, me, () =>
          (!background || !this.busy) && !!this.peers.get(peer)?.blocked);
        if (c.unread && peer !== me) await this.clean(s, c, me, "block", background, room);
        continue;
      }
      const composing = this.composing?.peer === peer && this.composing.chat === c.chat;
      if (peer === me) continue;
      if ((!c.unread && (opened === peer || composing)) || this.accepted(peer)) {
        known.push(c);
        continue;
      }
      if (empty.has(c.chat)) continue;
      const drop = requests.length >= MAX_REQUESTS;
      // Four maximum-size texts still fit. Check legacy verification before
      // *any* destructive action on an otherwise unknown account.
      if (c.unread && (drop || c.unread > MAX_BYTES / 16384) && room(1)) {
        const info = await s.call("person", {account:peer}).catch(() => null) as
          { account?: unknown; is_verified?: unknown } | null;
        ensure(this.session === s);
        if (info?.account === peer && typeof info.is_verified === "boolean") {
          if (this.accepted(peer, info.is_verified)) {
            if (info.is_verified) this.compared.add(peer);
            known.push(c);
            continue;
          }
          await this.clean(s, c, me, drop ? "drop" : "trim", background, room);
        } else this.retryCleanup();
      }
      if (!drop) {
        c.request = true;
        requests.push(c);
      }
    }
    // The server stops new strangers. Whoever wrote before that and has no answer could go on, so leave them out here,
    // unseen and uncounted, until the choice changes.
    if (this.peers.contactsOnly?.()) requests.length = 0;
    if (requests.length && this.peers.listed?.()) {
      const accounts = await this.directory.accounts(this.guard!.signal);
      ensure(s === this.session);
      if (accounts && this.peers.listed()) for (const c of requests) if (!accounts.has(c.account)) c.other = true;
    }
    const visible = known.concat(requests);
    const page = visible.slice(0, MAX_CHATS);
    if (active != null && visible.length > MAX_CHATS) {
      const current = visible.find(c => c.chat === active);
      if (current && !page.includes(current)) page[MAX_CHATS - 1] = current;
    }
    return page;
  }

  async count(observe?: (c: Contact, newest?: string, lastPeer?: () => Promise<number>) => void,
      pending?: (c: Contact) => void): Promise<number | null> {
    const s = this.session, me = this.owner;
    if (!s || !me || this.busy || this.counting) return null;
    this.counting = true;
    try {
      const mine = await s.call("account");
      if (this.session !== s) return null;
      if (!mine || row(mine).id !== me || row(mine).is_removed !== false) return null;
      const stamps = new Map<number, string>();
      const empty = new Set<number>();
      const all = directChats(await s.call("chats"), empty, stamps);
      const chats = await this.collect(s, me, all, empty, true);
      if (this.session !== s || this.busy) return null;
      let total = 0;
      for (const c of chats) {
        const saved = this.peers.get(c.account);
        if (c.other || saved?.blocked) continue;
        const local = label(saved?.label) || saved?.contactName;
        if (!c.request && local && !ACCOUNT.test(local)) c.name = local;
        if (c.request) pending?.(c);
        else observe?.(c, stamps.get(c.chat), () => {
          // ARC has eight slots. A burst of idle checks takes just one,
          // leaving room for the editor even when every grant wakes at once.
          const sample = this.sampling.then(async () => {
            ensure(s === this.session && !this.peers.get(c.account)?.blocked);
            const rows = list(await s.call("messages", { chat: c.chat, limit: 40 }), 40);
            ensure(s === this.session && !this.peers.get(c.account)?.blocked);
            const latest = rows.map(row).reverse().find(m => m.chat === c.chat && m.account === c.account);
            return latest ? item(latest.id) : -1;
          });
          this.sampling = sample.then(() => {}, () => {});
          return sample;
        });
        total = Math.min(MAX_BADGE, total + c.unread);
      }
      return total;
    } catch {
      return null;
    } finally {
      this.counting = false;
    }
  }

  handle(raw: unknown, sameSender?: () => boolean): Promise<Answer> {
    return this.dispatch(raw, false, sameSender);
  }

  backgroundUnlock(passphrase: string): Promise<Answer> {
    return this.dispatch({ action: "unlock", create: false, passphrase }, true);
  }

  private async dispatch(raw: unknown, background: boolean, sameSender?: () => boolean): Promise<Answer> {
    let attempted = false;
    try {
      const r = row(raw) as Request;
      if (r.action === "lock") {
        this.lock();
        return { ok: true, inbox: { state: "locked" } };
      }
      ensure(!this.busy, "Finish the current action first.");
      if (r.action === "enroll") ensure(!this.owner);
      this.busy = true;
      let opening = false;
      let localCreated = false;
      try {
        if (r.action === "unlock") {
          ensure(!this.guard && typeof r.create === "boolean" && (background || this.focused()));
          const secret = password(r.passphrase);
          const guard = (this.guard = new AbortController());
          opening = true;
          const route = await this.setup.route();
          guard.signal.throwIfAborted();
          const session = await this.launch(this.setup, secret, r.create, guard.signal, (kind, chat) => {
            if (this.guard !== guard) return;
            if (kind === "closed") return this.end(!opening);
            if (kind === "message" && (this.active !== null || this.openingChat !== undefined) &&
                (chat === undefined || this.active === chat || this.openingChat === chat))
              return this.event("message");
            if (kind === "restored") this.restored = true;
            if (["status", "chat", "message", "person", "broken", "restored", "missed"].includes(kind))
              this.event("changed");
          }, route);
          guard.signal.throwIfAborted();
          // A lock can land between any two calls, including the final check
          // before dispatch. Never continue a request on a replacement session.
          this.session = {
            codes: new ContactCodes(this.peers, guard.signal),
            call: async (method, params) => {
              guard.signal.throwIfAborted();
              if (method === "open_chat" || method === "accept_identity" || method === "find_person" || method === "look_up")
                ensure(!this.peers.signedOut?.(), signedOutError);
              const value = await untilStopped(guard.signal, session.call(method, params));
              guard.signal.throwIfAborted();
              if (method === "account") {
                const expected = this.peers.owner?.();
                if (expected && (!value || row(value).id !== expected || row(value).is_removed !== false))
                  this.peers.accountChanged?.();
              }
              return value;
            },
          };
          await checkRoute(this.session, this.setup, route, r.create);
          guard.signal.throwIfAborted();
          this.route = route;
          localCreated = r.create;
        }
        const s = this.session;
        ensure(s, "Unlock Messages first.");
        const inbox = await this.run(s, r, () => { attempted = true; }, background, sameSender);
        ensure(this.session === s);
        opening = false;
        return { ok: true, inbox };
      } catch (e) {
        // A missing reply does not tell us whether the relay created the
        // account. Close this session and read local state on explicit unlock.
        if (r.action === "enroll" && attempted) {
          this.end(false);
          return {
            ok: false, reopen: true,
            error: "Account setup wasn’t confirmed. Unlock this profile to check. If the signup form returns, wait before trying again.",
          };
        }
        if (opening) {
          this.end(false);
          if (localCreated) return {
            ok: false, reopen: true,
            error: "Your local profile was created. Unlock it with the passphrase you just chose.",
          };
        } else if (r.action === "enroll" && this.owner) this.lock();
        if (attempted || r.action === "show") this.displayed = null;
        throw e;
      } finally {
        this.busy = false;
      }
    } catch (e) {
      return {
        ok: false,
        ...(e instanceof NewName && { confirmAccount: e.account }),
        ...(e instanceof BlockedContact && { blockedAccount: e.account }),
        ...(e instanceof ContactMismatch && { checkAccount: e.account }),
        ...((!attempted || differs(e) || e instanceof SendRefused) && raw && typeof raw === "object" && (raw as Request).action === "send" ? { unsent: true as const } : {}),
        ...(!attempted && e instanceof DeviceCheck ? { checkingDevice: true as const } : {}),
        error: e instanceof SafeError ? e.message : "Could not finish. Check Messages before trying again.",
      };
    }
  }

  private async run(s: ActiveSession, r: Request, attempting: () => void, background: boolean, sameSender?: () => boolean): Promise<Inbox> {
    ensure(background || r.action === "show" || this.focused(), "Return to Messages first.");
    if (r.action === "unblock") ensure(this.owner, "Unlock Messages first.");
    let mine = await s.call("account");
    if (this.owner && (mine === null || row(mine).id !== this.owner)) {
      this.lock();
      throw new SafeError("The Messages account changed. Unlock again.");
    }
    if (mine === null) {
      ensure(!background, "Finish setting up Messages first.");
      if (r.action === "unlock") return { state: "enroll" };
      ensure(r.action === "enroll");
      const name = text(r.name, 64, 3);
      ensure(/^[a-zA-Z0-9_-]+$/.test(name));
      const credentials = { name, password: password(r.password) };
      ensure(!("invitation" in r), "Please use the current signup form.");
      ensure(this.focused(), "Return to Messages and try again.");
      await s.call("set_retention", { retention: toPolicy(r.history === undefined ? "forever" : r.history) });
      ensure(this.focused(), "Return to Messages and try again.");
      attempting();
      await s.call("create_account", { credentials, device_name: "Desktop" });
      mine = await s.call("account");
    } else if (r.action === "enroll") {
      this.lock();
      throw new SafeError("An account already exists. Unlock Messages again.");
    }
    ensure(this.session === s);
    const me = account(row(mine).id);
    if (row(mine).is_removed !== false) {
      if (r.action !== "unlock") this.lock();
      throw new SafeError("This device has been removed.");
    }
    const owner = this.peers.owner?.();
    ensure(!owner || me === owner, "The Messages account changed. Unlock again.");
    this.owner = me;
    let active = this.active;
    let opened: string | undefined;
    let openingName: string | undefined;
    let openingCode: unknown;
    let seller: Seller | undefined;
    let comparison: Comparison | undefined;
    switch (r.action) {
      case "unlock":
      case "enroll":
        ensure(background || this.focused(), "Unlock Messages to reconnect to this account.");
        await withdrawBlocked(s, me, this.peers.blocked?.() ??
          Array.from(this.peers.entries?.() ?? []).filter(([, p]) => p.blocked).map(([id]) => id));
        await s.call("stay_connected");
        break;
      case "show":
        active = r.chat === null ? null : item(r.chat);
        break;
      case "checkFirstContact":
      case "open": {
        const repair = r.action === "checkFirstContact";
        const pasted = repair ? readContactText(r.text) :
          typeof r.account === "string" && r.account.includes(":") ? readContactText(r.account) : undefined;
        const target = pasted?.name ?? text(r.account, 64).trim();
        let peer: string;
        const question = s.question;
        s.question = undefined;
        if (!repair && r.expected !== undefined) {
          peer = account(r.expected);
          seller = s.seller;
          s.seller = undefined;
          ensure(!pasted && seller?.name === target && seller.account === peer &&
            await sellerMatches(s.call, seller, s.codes), sellerChanged);
          ensure(await stillListed(seller), unavailableSeller);
          s.codes.seller(peer, seller.code);
          ensure(seller.code === this.peers.get(peer)?.contactCode, staleSeller);
          comparison = { ...seller, market: true };
          ensure(!this.peers.get(peer)?.blocked, sellerBlocked);
          ensure(this.focused(), "Return to Messages and try again.");
        } else if (!pasted && ACCOUNT.test(target)) peer = target;
        else {
          ensure(nickname(target), "Use a Messages name, a full account ID or complete contact text.");
          ensure(this.usage?.publicName()?.toLowerCase() !== target.toLowerCase(), "This is your own contact. Paste the other person's.");
          const found = row(await s.call("find_person", { nickname: target }));
          peer = account(found.account);
          ensure(found.is_removed !== true);
          this.checkName(target, peer);
          if (!pasted) openingCode = found.code;
          ensure(!("nickname" in found) || sameName(found.nickname, target));
          ensure(this.focused(), "Return to Messages and try again.");
          if (peer !== me && !repair) {
            if (!pasted && !this.peers.get(peer)?.blocked && s.codes.held(peer))
              throw new ContactMismatch(peer, "You pasted a contact for this account that does not match. Ask for their contact text and paste it here.");
            if (pasted && !this.peers.get(peer)?.blocked) await s.codes.guardChat(s.call, peer, false);
            // Compare before anything is saved. A wrong paste for a stranger leaves nothing behind.
            if (pasted && await this.stranger(s, peer)) {
              const known = [found.code, row(await s.codes.bound(s.call, peer)("look_up", { account: peer })).code];
              ensure(known.every(code => code == null || code === pasted.code), contactMismatch);
            }
            s.codes.observe(peer, found, false, pasted?.code);
          }
        }
        ensure(peer !== me, "This is your own contact. Paste the other person's.");
        if (this.peers.get(peer)?.blocked) throw new BlockedContact(peer);
        if (repair) {
          ensure(peer === account(r.account), "Check the account in Contact details.");
          const empty = new Set<number>();
          const chats = directChats(await s.call("chats"), empty);
          ensure(!chats.some(c => c.account === peer && (!empty.has(c.chat) || this.accepted(peer))),
            "Open Contact details in the existing conversation.");
          ensure(this.focused());
          // A pending change needs the explicit decision in Contact details.
          // An empty chat is otherwise hidden from the conversation list.
          const existing = chats.find(c => c.account === peer);
          if (existing && (existing.closedForIdentity || row(await s.call("person", { account: peer })).has_new_identity === true)) {
            active = existing.chat;
            opened = peer;
            break;
          }
          ensure(s.codes.held(peer) || s.codes.incomplete(peer), "Check the account in Contact details.");
        }
        const call = s.codes.bound(s.call, peer, !!seller);
        if (pasted) {
          if (this.agent?.peer === peer) this.agent.controller.abort();
          if (repair || s.codes.held(peer) || (s.codes.incomplete(peer) && this.peers.get(peer)?.contactCode !== pasted.code)) {
            const existing = async () => {
              const empty = new Set<number>();
              return directChats(await call("chats"), empty)
                .find(c => c.account === peer && (!empty.has(c.chat) || this.accepted(peer)));
            };
            const valid = () => this.session === s && this.focused() && !this.peers.get(peer)?.blocked &&
              (s.codes.held(peer) || s.codes.incomplete(peer));
            const known = !repair && await existing();
            if (known) {
              const fresh = contact(await call("chat", { chat: known.chat }));
              if (fresh.chat !== known.chat || fresh.account !== peer || fresh.closedForIdentity || known.closedForIdentity ||
                  (this.composing?.peer === peer && this.composing.seller) || !valid())
                throw new ContactMismatch(peer, pausedChat);
              await s.codes.decide(s.call, peer, undefined, r.account, valid, "existing");
              comparison = { account: peer, ...pasted };
              active = known.chat;
              break;
            }
            // A chat that arrives during a first correction still needs a separate decision.
            const stillNew = async () => {
              if (await existing()) throw s.codes.mismatch(peer, false, pausedChat);
            };
            await s.codes.decide(s.call, peer, undefined, repair ? r.text : r.account, valid, repair ? undefined : stillNew);
          } else await s.codes.expect(call, peer, pasted.code);
          comparison = { account: peer, ...pasted };
        }
        if (s.codes.held(peer)) throw s.codes.mismatch(peer, !!seller);
        // Resolve the account in main before deciding whether this is a
        // new person. A reassigned name cannot inherit the last Continue.
        const approved = r.action === "open" && r.continueWith === peer && question?.account === peer &&
          question.name === target.toLowerCase() && (question.code == null || question.code === openingCode);
        if (!pasted && !seller && !ACCOUNT.test(target) && !approved &&
            !this.accepted(peer) && !this.peers.get(peer)?.contactCode) {
          const empty = new Set<number>();
          const known = directChats(await call("chats"), empty).some(c => c.account === peer && !empty.has(c.chat));
          if (!known) {
            s.question = { account: peer, name: target.toLowerCase(), code: openingCode };
            throw new NewName(peer, target);
          }
        }
        if (r.action === "open" && r.continueWith !== undefined)
          ensure(approved, "The contact changed. Check again.");
        const lookup = row(await call("look_up", { account: peer }));
        ensure(lookup.account === peer && lookup.is_removed !== true, seller ? sellerChanged : "The account did not match. Check the full account ID.");
        if (seller) s.codes.seller(peer, seller.code);
        s.codes.observe(peer, lookup, !!seller);
        const byName = pasted || seller || !ACCOUNT.test(target);
        if (byName) openingName = target;
        if (byName || this.peers.get(peer)?.contactCode) {
          const info = row(await call("person", { account: peer }));
          if (seller) s.codes.seller(peer, seller.code);
          await s.codes.check(call, peer, info, { market: !!seller, opening: true, comparing: comparison?.code });
          if (!pasted && !seller) {
            openingCode ??= lookup.code ?? info.code;
            ensure((lookup.code == null || lookup.code === openingCode) && (info.code == null || info.code === openingCode),
              "The contact changed. Check again.");
          }
          if (byName) ensure(sameName(info.nickname, target) &&
            (!("nickname" in lookup) || sameName(lookup.nickname, target)),
            seller ? sellerChanged : "The name did not match. Check the full account ID.");
        }
        const known = !seller ? undefined : directChats(await s.call("chats")).find(c => c.account === peer && !c.closedForIdentity);
        ensure(this.focused(), "Return to Messages and try again.");
        s.codes.allowed(peer, !!seller, comparison?.code);
        active = known?.chat ?? item(row(await call("open_chat", { person: peer })).chat);
        opened = peer;
        break;
      }
      case "unblock": {
        const peer = account(r.account);
        const saved = this.peers.get(peer);
        ensure(peer !== me && saved?.blocked === true);
        ensure(this.focused(), "Return to Messages and try again.");
        // Include arrivals since the last background count. A failed deletion
        // must never turn a blocked line into a visible request.
        const chats = directChats(await s.call("chats"));
        for (const c of chats) if (c.account === peer && c.waiting) await withdraw(s, c, me);
        const pending = chats.filter(c => c.account === peer && c.unread);
        const retry = "Could not finish removing blocked messages. Try again.";
        for (const c of pending) ensure(await this.clean(s, c, me, "unblock", false), retry);
        // Cleaning one chat may take long enough for an invitation or a
        // new delivery in another chat to arrive. Leave the block in force.
        if (pending.length) {
          const latest = directChats(await s.call("chats"));
          for (const c of latest) if (c.account === peer && c.waiting) await withdraw(s, c, me);
          for (const c of latest) if (c.account === peer && c.unread) {
            ensure(pending.some(old => old.chat === c.chat), retry);
            const keep = historyThrough(this.peers.get(peer), c.chat);
            const tail = list(await s.call("messages", { chat: c.chat, limit: 40 }), 40).map(row);
            const last = tail.reverse().find(r => r.account === peer);
            ensure(last?.chat === c.chat && item(last.id) <= keep, retry);
          }
        }
        ensure(this.session === s && this.focused());
        const updated = { ...this.peers.get(peer), historyUnread: undefined, blocked: false, accepted: false };
        this.peers.set(peer, updated);
        this.compared.delete(peer);
        break;
      }
      case "history":
        ensure(this.focused(), "Return to Messages and try again.");
        await s.call("set_retention", { retention: toPolicy(r.history) });
        break;
      case "checkContact":
      case "acceptIdentity":
      case "answer":
      case "block":
      case "older":
      case "forget":
      case "label":
      case "verify":
      case "read":
      case "send": {
        const current = this.displayed;
        ensure(current && current.chat === item(r.chat) && this.active === r.chat);
        const chat = r.chat;
        const peer = current.account;
        if (r.action !== "read") ensure(account(r.account) === peer);
        ensure(!this.peers.get(peer)?.blocked);
        if (r.action === "read") {
          ensure(!current.request && !current.changed && current.readThrough === item(r.through) && this.focused());
          this.displayed = null;
          const person = row(await s.codes.bound(s.call, peer)("person", { account: peer }));
          await s.codes.check(s.call, peer, person);
          ensure(person.has_new_identity === false && person.safety_number === current.safety &&
            this.identities.get(current)?.code === person.code);
          const fresh = contact(await s.call("chat", { chat }));
          ensure(fresh.chat === chat && fresh.account === peer && !fresh.closedForIdentity && fresh.unread > 0);
          const unread = list(await s.call("unread", { chat, limit: 40 }), 40);
          ensure(readable(current.lines, unread, chat, peer, me) === r.through && this.focused());
          s.codes.allowed(peer);
          // Only the focused pane can set this boundary. Cleanup also clears
          // unread rows. Seal it first in case the helper's reply is lost.
          const saved = this.peers.get(peer);
          const prior = saved?.readByPerson;
          const remember = r.through > (prior?.[chat] ?? -1) && unread.some(raw => longIncoming(raw, peer));
          if (remember) this.peers.set(peer, { ...saved, readByPerson: { ...prior, [chat]: r.through } });
          try { await s.call("mark_read", { chat, message: r.through }); }
          catch (error) {
            // If that same page is still unread the pane can try again.
            if (remember) {
              const left = await s.call("unread", { chat, limit: 40 }).catch(() => undefined);
              if (s === this.session && Array.isArray(left) && readable(current.lines, left, chat, peer, me) === r.through)
                this.peers.set(peer, { ...this.peers.get(peer), readByPerson: prior });
            }
            throw error;
          }
          break;
        }
        if (r.action === "older") {
          ensure(current.earlier);
          break;
        }
        if (r.action === "block") {
          ensure(await this.block(peer, chat, async () => this.focused()));
          active = null;
          break;
        }
        if (r.action === "forget" || r.action === "label") {
          this.checkChat(s, current, await s.call("chat", { chat }));
          const saved = this.peers.get(peer);
          if (r.action === "label") {
            const name = label(r.label);
            ensure(name !== undefined, "Use up to 64 characters on one line.");
            const updated = { ...saved };
            if (name) updated.label = name;
            else delete updated.label;
            this.peers.set(peer, updated);
            break;
          }
          this.displayed = null;
          this.active = active = null;
          // Never close the conversation for the other person. ARC may
          // refuse to forget a conversation that is still active.
          try {
            await s.call("forget_chat", { chat });
          } catch {
            throw new SafeError("Deletion wasn’t confirmed. Only conversations that have ended can be deleted.");
          }
          ensure(this.session === s);
          this.peers.set(peer, { ...saved, accepted: false });
          this.compared.delete(peer);
          break;
        }
        if (r.action === "checkContact" || r.action === "acceptIdentity") {
          const fresh = await s.call("chat", { chat });
          const checking = r.action === "checkContact";
          const closedForIdentity = contact(fresh).closedForIdentity;
          this.checkChat(s, current, fresh, this.focused, checking);
          if (r.action === "checkContact") {
            ensure(typeof r.text === "string");
            comparison = { account: peer, ...readContactText(r.text) };
            this.checkName(comparison.name, peer);
          }
          if (this.agent?.peer === peer) this.agent.controller.abort();
          const call = s.codes.bound(s.call, peer);
          const valid = () => this.session === s && this.displayed === current && this.focused() && !this.peers.get(peer)?.blocked;
          const reopen = async () => {
            this.composing = undefined;
            this.loaded = undefined;
            this.compared.delete(peer);
            ensure(valid());
            active = item(row(await call("open_chat", { person: peer })).chat);
            const reopened = contact(await call("chat", { chat: active }));
            ensure(reopened.chat === active && reopened.account === peer && !reopened.closedForIdentity, contactMismatch);
            ensure(valid());
            opened = peer;
          };
          await s.codes.decide(s.call, peer, { ...current, closedForIdentity: closedForIdentity || current.closedForIdentity, reopen },
            r.action === "checkContact" ? r.text : undefined, valid);
          break;
        }
        ensure(!current.closedForIdentity, contactMismatch);
        ensure(!current.changed && current.safety);
        const info = row(await s.codes.bound(s.call, peer, !!this.composing?.seller)("person", { account: peer }));
        await s.codes.check(s.call, peer, info, { market: !!this.composing?.seller });
        ensure(
          info.account === peer && info.has_new_identity === false && info.safety_number === current.safety &&
          this.identities.get(current)?.code === info.code && this.identities.get(current)?.name === nickname(info.nickname)?.toLowerCase(),
          "The contact changed. Check the safety number again.",
        );
        if (r.action === "verify") {
          ensure(!this.peers.signedOut?.(), signedOutError);
          ensure(safety(r.number) === current.safety && this.focused());
          // Comparing a number is not an answer to a request. Keep the
          // decision explicit so legacy verification cannot give an agent access.
          const saved = this.peers.get(peer);
          if (!this.accepted(peer, current.verified)) this.peers.set(peer, { ...saved, accepted:false });
          await s.call("set_verified", { account: peer, is_verified: true });
        } else if (r.action === "answer") {
          ensure(current.request);
          this.checkChat(s, current, await s.call("chat", { chat }));
          ensure(!this.peers.signedOut?.(), signedOutError);
          this.accept(peer);
        } else if (r.action === "send") {
          ensure(typeof r.text === "string" && Buffer.byteLength(r.text) <= 16384,
            "The server allows up to 16,384 bytes per message.");
          const message = text(r.text, 16384);
          ensure(!containsContact(message), "Share contact text outside Messages.");
          const selected = this.composing?.seller;
          if (selected) {
            ensure(selected.account === peer && selected.code === this.peers.get(peer)?.contactCode &&
              sameName(info.nickname, selected.name) && await stillListed(selected) &&
              await sellerMatches(s.call, selected, s.codes), unavailableSeller);
          }
          ensure(message.trim() && !current.request && info.is_verified === current.verified);
          ensure(!current.stopped, current.stopped);
          const fresh = row(await s.call("chat", { chat }));
          // Entry required focus. All remaining checks still bind the
          // session, displayed conversation, peer and original document.
          this.checkChat(s, current, fresh, sameSender);
          const saved = this.peers.get(peer);
          ensure(this.accepted(peer, current.verified) ||
            (!saved?.blocked && this.composing?.peer === peer && this.composing.chat === chat));
          const stopped = this.hold(fresh);
          if (fresh.state !== "frozen" && beingChecked(fresh)) throw new DeviceCheck(stopped);
          ensure(!stopped, stopped);
          s.codes.allowed(peer, !!selected);
          ensure(!this.peers.signedOut?.(), signedOutError);
          attempting();
          await s.codes.bound(s.call, peer, !!selected)("send", { chat, text: message });
          ensure(this.session === s);
          // The helper accepted the line even if the following snapshot fails.
          this.peers.sent?.(peer, chat);
          this.accept(peer);
          this.composing = undefined;
        }
        break;
      }
      default:
        throw new SafeError("Unsupported Messages action.");
    }
    try {
      return await this.snapshot(s, me, active, r.action, { opened, seller, openingName, openingCode, comparison,
        notice:r.action === "show" ? r.notice : undefined });
    } catch (e) {
      // Only a refusal of send itself can mean this line was not submitted.
      if (r.action === "send" && differs(e)) throw new SafeError("Message submitted. Check the conversation.");
      throw e;
    }
  }

  private checkChat(s: ActiveSession, current: Thread, raw: unknown, valid = this.focused, allowClosure = false): void {
    const fresh = contact(raw);
    ensure(fresh.chat === current.chat && fresh.account === current.account);
    ensure(allowClosure || !!fresh.closedForIdentity === !!current.closedForIdentity, contactMismatch);
    ensure(this.session === s && this.displayed === current && valid());
  }

  private async snapshot(
    s: ActiveSession, me: string, active: number | null, action: Request["action"],
    { opened, seller, openingName, openingCode, comparison, notice }: {
      notice?: NoticeTarget;
      opened?: string; seller?: Seller; openingName?: string; openingCode?: unknown; comparison?: Comparison;
    },
  ): Promise<Inbox> {
    const empty = new Set<number>();
    const all = directChats(await s.call("chats"), empty);
    // A block outlives its chat. Stores without enumeration can still list
    // blocked people in the current page of direct chats.
    const blockedIds = new Set<string>();
    for (const id of this.peers.blocked?.() ?? []) {
      if (typeof id === "string" && ACCOUNT.test(id) && id !== me && this.peers.get(id)?.blocked)
        blockedIds.add(id);
    }
    for (const c of all) if (c.account !== me && this.peers.get(c.account)?.blocked) blockedIds.add(c.account);
    const chats = await this.collect(s, me, all, empty, false, opened, active);
    // One local map for names.
    const names = chats.length || blockedIds.size ? await s.call("nicknames").catch(() => null) : null;
    ensure(this.session === s);
    const nicknames = names && typeof names === "object" && !Array.isArray(names) ? row(names) : {};
    const nameFor = (id: string, saved?: Peer) => label(saved?.label) || saved?.contactName || nickname(nicknames[id]);
    const contacts: Contact[] = [];
    for (const c of chats) {
      const saved = this.peers.get(c.account);
      if (saved?.blocked) continue;
      const name = nameFor(c.account, saved);
      if (name) c.name = name;
      contacts.push(c);
    }
    const blocked = Array.from(blockedIds, (account) => {
      const name = nameFor(account, this.peers.get(account));
      return { account, ...(name && { name }) };
    });
    const status = row(await s.call("status"));
    if (status.status === "closed") {
      if (action !== "unlock") this.lock();
      throw new SafeError("The Messages session ended.");
    }
    const online = status.status === "online" && status.has_chats === true;
    const ownName = nickname(status.nickname);
    const history = fromPolicy(row(await s.call("retention")).retention);
    // An unblock may refresh the displayed conversation, never select a new one.
    const selected = contacts.find((c) =>
      (!notice || (!this.peers.signedOut?.() && notice.owner === me && notice.account === c.account &&
        notice.chat === c.chat && !c.other)) &&
      c.chat === active && (opened || !this.shown.has(c.chat) || this.shown.get(c.chat) === c.account) &&
      (action !== "unblock" || c.account === this.displayed?.account));
    if (opened) ensure(selected?.account === opened);
    if (comparison) ensure(selected?.account === comparison.account);
    let current: Thread | null = null;
    if (selected) {
      this.openingChat = selected.chat;
      try { current = await this.thread(s, me, selected, nickname(nicknames[selected.account]), comparison, action === "older"); }
      finally { if (this.session === s) this.openingChat = undefined; }
    }
    ensure(this.session === s);
    if (selected && current) {
      // A lookup lets this person compose. It grants no agent access and
      // adds no contact until the first send succeeds.
      if (opened || comparison) {
        const observed = this.identities.get(current);
        const expected = comparison?.name ?? openingName;
        ensure((!expected || observed?.name === expected.toLowerCase()) &&
          (openingCode == null || observed?.code === openingCode), "The contact changed. Check again.");
        ensure(this.focused(), "Return to Messages and try again.");
        if (comparison && !current.codeMismatch && !current.cannotCheck) s.codes.finish(comparison);
        if (opened && action === "checkContact") current.reopened = true;
        if (opened && (!current.unread || seller)) this.composing = { peer: opened, chat: current.chat, seller };
      }
      if (this.composing?.chat === current.chat && this.composing.seller)
        current.marketName = this.composing.seller.name;
      this.compared.delete(current.account);
      if (current.verified) {
        this.compared.add(current.account);
        if (this.compared.size > MAX_CHATS) {
          const oldest = this.compared.values().next();
          if (!oldest.done) this.compared.delete(oldest.value);
        }
      }
      if (current.name) selected.name = current.name;
      else delete selected.name;
      if ((!current.unread && this.composing?.peer === current.account && this.composing.chat === current.chat) ||
          this.accepted(current.account, current.verified)) {
        delete selected.other;
        delete current.other;
        delete selected.request;
        delete current.request;
      } else {
        selected.request = current.request = true;
        if (this.peers.get(current.account)?.trimmed) current.trimmed = true;
        current.readThrough = null;
        delete current.older;
        delete current.earlier;
      }
    }
    // Include the open thread's newer name and any comparison just saved.
    const visible = this.nicknameFilter(ownName, all, c => c.name ??
      (c !== selected && this.accepted(c.account) ? nickname(nicknames[c.account]) : undefined));
    for (const c of [...contacts, ...blocked]) {
      const saved = this.peers.get(c.account);
      if (c.name && (ACCOUNT.test(c.name) || (c.name !== saved?.contactName && c.name !== label(saved?.label) &&
          !visible(c.account, c.name)))) delete c.name;
    }
    if (current && !selected?.name) delete current.name;
    if ((current?.request && !this.composing?.seller) || this.composing?.chat !== current?.chat) this.composing = undefined;
    this.shown = new Map(contacts.map(c => [c.chat, c.account]));
    this.active = current?.chat ?? null;
    this.displayed = current;
    if (!current?.older) this.loaded = undefined;
    return {
      state: "open", account: me, ...(ownName && { ownName }), contacts, blocked, current, history, online, restored: this.restored,
    };
  }

  private accept(peer: string): void {
    const saved = this.peers.get(peer);
    ensure(!saved?.blocked);
    if (saved?.accepted !== true) this.peers.set(peer, { ...saved, trimmed: undefined, accepted: true });
  }

  private hold(c: Record<string, unknown>): string {
    if (c.hold === "identity-differs") return contactMismatch;
    if (c.state === "frozen") return "This conversation was frozen after a restore.";
    if (c.hold === "catching-up") return "Waiting for this conversation to sync.";
    if (c.hold === "nobody-there") return "Waiting for your contact’s device to be ready.";
    if (c.state !== "idle" && c.state !== "active") return "Sending is paused for this conversation.";
    if (c.hold !== null && c.hold !== "offline") return "Waiting for a safe connection to this contact.";
    return "";
  }

  private async thread(s: ActiveSession, me: string, c: Contact, directoryName: string | undefined, comparison?: Comparison, more = false): Promise<Thread> {
    const chat = c.chat;
    const info = row(await s.codes.bound(s.call, c.account)("person", { account: c.account }));
    ensure(info.account === c.account);
    const reported = "nickname" in info ? nickname(info.nickname) : directoryName;
    const fresh = row(await s.call("chat", { chat }));
    ensure(fresh.id === chat && contact(fresh).account === c.account);
    const changed = info.has_new_identity !== false;
    const closedForIdentity = fresh.hold === "identity-differs";
    // A refresh must not rebind the same open editor to a new key even
    // when ARC supplied neither a new safety number nor a change flag.
    const prior = this.displayed;
    if (!closedForIdentity && !changed && !comparison && prior?.chat === chat && prior.account === c.account &&
        !prior.changed && !prior.closedForIdentity && !this.peers.get(c.account)?.contactCode) {
      const previous = this.identities.get(prior)?.code;
      if (validCode(previous) && info.code !== previous) s.codes.mismatch(c.account);
    }
    const { matched, ...code } = closedForIdentity || info.is_removed === true ? { matched: false, codeMismatch: true } :
      await s.codes.status(s.call, c.account, info, comparison?.code);
    const saved = this.peers.get(c.account);
    const codeRequired = !!(saved?.contactCode || code.codeMismatch);
    const paused = code.codeMismatch || (codeRequired && !matched);
    const contactName = comparison && !comparison.market ? comparison.name : saved?.contactName;
    const marketName = !contactName && (saved?.marketName ?? (comparison?.market ? comparison.name : undefined));
    const local = label(saved?.label);
    const name = local || contactName || reported;
    // ARC can discard cached rows when we reassert a pin. Read afterwards.
    // Closed history is separate from an unverified live conversation.
    const hidden = paused && !closedForIdentity;
    const count = item(fresh.unread);
    const unread = !hidden && count > 0 ? list(await s.call("unread", { chat, limit: 40 }), 40) : [];
    const prefix = c.request && !this.accepted(c.account, info.is_verified === true)
      ? requestPrefix(unread.map(row), historyThrough(saved, chat)) : unread.length;
    const overflow = prefix < unread.length;
    let page = hidden ? [] : overflow ? unread.slice(0, prefix) : count > 40 || unread.length === 40
      ? unread
      : list(await s.call("messages", { chat, limit: 40 }), 40);
    const full = page.length === 40;
    // Waiting lines can fill the entire tail, even with just one unread.
    if (full && unread.length && !page.some(x => row(x).id === row(unread[0]).id)) page = unread;
    const past = full ? await this.earlier(s, me, c, page[0], more) : undefined;
    // An overlapping agent read can discover a refusal while the page is in flight.
    if (!paused) s.codes.allowed(c.account, false, comparison?.code);
    const lines = displayLines(page, chat, me, c.account);
    const older = past?.lines.filter(line => !lines.some(l => l.id === line.id)) ?? [];
    if (past?.from !== undefined) this.loaded = { chat, from: past.from };
    const readThrough = changed || paused ? null : readable(lines, unread, chat, c.account, me);
    const thread: Thread = {
      ...c, name,
      lines, ...(older.length && { older }), ...(past?.earlier !== undefined && { earlier: past.earlier }),
      unread: overflow ? prefix : count,
      changed,
      ...(local && { label: local }), ...code, codeRequired, checked: matched && !!contactName,
      ...(matched && contactName && { contactName, ...(reported && !sameName(reported, contactName) && { renamed: reported }) }),
      ...(marketName && { marketName }), ...(closedForIdentity && { closedForIdentity }),
      verified: info.is_verified === true && !changed && !paused,
      safety: info.safety_number ? safety(info.safety_number) : "",
      stopped: closedForIdentity ? contactMismatch : paused ? "Sending is paused." : this.hold(fresh),
      checkingDevice: !paused && !changed && beingChecked(fresh),
      readThrough,
    };
    if (!name) delete thread.name;
    this.identities.set(thread, { code: info.code, name: nickname(info.nickname)?.toLowerCase() });
    return thread;
  }

  // Read the older lines again with every view, down to the first one on screen. They then follow the
  // same rules as the last page, and one that was deleted does not stay. IDs are not in order.
  private async earlier(s: ActiveSession, me: string, { chat, account: peer }: Contact, first: unknown, more: boolean) {
    const rows: unknown[] = [];
    const room = mostLines - 40;
    const before = async (limit: number) =>
      list(await s.call("messages", { chat, limit, before: item(row(rows[0] ?? first).id) }), limit);
    const from = this.loaded?.chat === chat ? this.loaded.from : undefined;
    try {
      while (from !== undefined && rows.length < room) {
        const page = await before(40);
        const start = page.findIndex(r => row(r).id === from);
        rows.unshift(...page.slice(Math.max(start, 0)));
        if (start >= 0 || page.length < 40) break;
      }
      if (more) rows.unshift(...await before(40));
      rows.splice(0, rows.length - room);
      return { lines: displayLines(rows, chat, me, peer), from: rows.length ? item(row(rows[0]).id) : undefined,
        earlier: (await before(1)).length ? rows.length < room : undefined };
    } catch {
      // The chat itself stays in view.
      ensure(!more, "Could not load older messages. Try again.");
      return undefined;
    }
  }
}
