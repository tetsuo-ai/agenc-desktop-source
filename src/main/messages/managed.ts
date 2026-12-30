import type { ConversationState, ConversationView, StopConversation } from "./conversationView.js";
import { untilStopped, type MessageAccess, type MessageProposal, type MessageResult, type MessageReview } from "./agentTools.js";
import { BrowserWindow, clipboard, dialog, systemPreferences } from "electron";
import { checkRoute, type InboxSetup } from "./route.js";
import type { Answer, DirectMessages, Inbox, Request } from "../../shared/messages.js";
import type { IpcEvent } from "../../shared/types.js";
import { InboxHost, toPolicy, withdrawBlocked, type PeerStore } from "./inbox.js";
import { inspect, LoginRefused, NameTaken, SafeError, SignupBusy, start, type Route, type Session } from "./process.js";
import { isReservedName } from "./reserved.js";
import { cannotCheck, ownCode, readContactText, stillConnecting } from "./contactCode.js";
import type { Seller } from "../market/marketContacts.js";
import { marketStart, sellerBlocked } from "./seller.js";
import { newIdentity, Vault, type Identity } from "./vault.js";
import { MessageListing, type ListingMarket } from "./listing.js";
import type { ListingView } from "../../shared/messageListing.js";

export interface ConversationControls {
  lock(): void | Promise<void>;
  compared?(peer: string): boolean;
  suspend?(): void;
  incoming?(peer: string, chat: number, unread: number, newest?: string, lastPeer?: () => Promise<number>): boolean;
  target?(sessionId: string): { account: string; chat: number; title?: string } | undefined;
  beforeBlock?(account: string): Promise<void>;
  stop(account: string, chat: number, stopId?: number): void;
  view(inbox: Extract<Inbox, { state: "open" }>): ConversationState[];
}

const copied = "Contact copied.";
const nameWaits = "Your name is not confirmed yet. Try again once Messages is connected.";
const retryDeletion = "The account was not deleted. Try again.";
const unfinishedDeletion = "AgenC could not confirm the deletion yet. Check your connection and try again.";
const cleanupPending = "Could not finish removing the local profile. Reopen Messages to try again.";
async function waitForExit(session: Session) {
  if (!session.exited) return;
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      session.exited,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new SafeError(cleanupPending)), 3000);
      }),
    ]);
  } finally { clearTimeout(timer); }
}

/**
 * Where a deletion stands whose answer never came. ARC writes down that it has begun before the
 * request leaves, and then refuses every login until it is repeated. Repeating is safe, also for
 * an account that is gone. A lookup proves nothing: the relay still answers for a deleted account.
 */
async function standing(session: Session, owner: string | undefined): Promise<"done" | "begun" | "not begun" | "unknown"> {
  try {
    await session.call("connect").catch(() => {});
    const mine = await session.call("account") as {id?:unknown; is_removed?:unknown}|null;
    if (!owner || mine?.id !== owner) return "unknown";
    if (mine.is_removed === true) return "done";
    const now = await session.call("status") as {status?:unknown;error?:{code?:unknown;retry?:unknown}|null}|null;
    if (now?.status === "online") return "not begun";
    return now?.error?.code === "LOGIN_REFUSED" && now.error.retry === "never" ? "begun" : "unknown";
  } catch { return "unknown"; }
}

async function resumeDeletion(session: Session, profile: Identity) {
  const now = await standing(session, profile.owner);
  if (now !== "begun") return now;
  // The person confirmed this deletion, and ARC waits for it.
  try {
    await session.call("delete_account",{credentials:{name:profile.name,password:profile.password}});
    return "done";
  } catch { return "unknown"; }
}

type Locked = Extract<Inbox, {state:"locked"}>;
const closed = (): Answer => ({ ok: false, error: "Unlock Messages to continue." });
const lockView = (mode: Locked["mode"], notice?: string, pendingName?: string): Answer =>
  ({ ok:true, inbox:{ state:"locked", mode, notice, pendingName } });
function problem(e: unknown): Answer {
  return { ok:false, error: e instanceof SafeError ? e.message : "Could not open Messages. Check your keychain and try again." };
}
function nameOf(input: unknown, recover: boolean) {
  if (typeof input !== "string") throw new SafeError("Enter your name.");
  const name = input.trim();
  if (recover) {
    if (!/^[a-zA-Z0-9_-]{3,64}$/.test(name)) throw new SafeError("Check your login name.");
    return name.toLowerCase();
  }
  if (!/^[a-zA-Z_][a-zA-Z0-9_-]{2,31}$/.test(name))
    throw new SafeError("Start with a letter or underscore. Use 3 to 32 letters, numbers, underscores or hyphens.");
  if (isReservedName(name))
    throw new SafeError("That name is reserved. Choose another name.");
  return name.toLowerCase();
}

// A credential never crosses the IPC boundary on the way out. No implicit
// identity replacement, signup retry, or automatic credential export.
export class ManagedInbox {
  private host: InboxHost;
  private session?: Session;
  private vault: Vault;
  private identity?: Identity;
  private open = false;
  private suspended = false;
  private manual = false;
  private disposed = false;
  private generation = 0;
  private working?: Promise<void>;
  private beginWork() {
    let finish!: () => void;
    this.working = new Promise(resolve => { finish = resolve; });
    return () => { this.working = undefined; finish(); };
  }
  private directMessages?: DirectMessages | null;
  private syncing?: Promise<void>;
  private syncAgain = false;
  private retrySync?: NodeJS.Timeout;
  private naming?: { session: Session; next: number; pause: number; busy: boolean; again: boolean; timer?: NodeJS.Timeout };
  private shown = new Map<number, { account: string; name?: string }>();
  private controls?: ConversationControls;
  private opening?: Promise<void>;
  private checkingDeletion?: AbortController;
  private blockQuestion?: AbortController;
  private listing?: MessageListing;
  private deleting = false;
  get deletingAccount() { return this.deleting; }
  get privateConnection() { return this.open && this.host.privateConnection; }
  // ARC waits up to a minute between two attempts. A new start of Tor is worth
  // one at once. Whatever ARC has given up for good stays given up.
  async dial() {
    const session = this.session;
    if (!session || !this.privateConnection || this.deleting) return;
    const now = await session.call("status").catch(()=>null) as { status?: string } | null;
    if (now?.status === "waiting" && session === this.session && this.privateConnection && !this.deleting)
      await session.call("connect").catch(()=>{});
  }
  ask() {
    if (this.privateConnection && !this.deleting) this.session?.ask?.();
  }
  async retryPrivate(route: Route) {
    if (this.privateConnection && !this.deleting && this.host.uses(route))
      await this.session?.call("stay_connected");
  }
  private exiting?: Session;
  private lastProblem = "";
  private owner?: string;
  private selected: number | null = null;

  constructor(private readonly setup: InboxSetup,
    private readonly event: (kind: "changed" | "message" | "lock" | "blocked", account?: string) => void,
    private readonly focused: () => boolean,
    private readonly launch = start, vault = new Vault(setup), private readonly prepare = inspect) {
    this.vault = vault;
    const peers: PeerStore = {
      get: key => this.identity?.peers[key],
      entries: () => Object.entries(this.identity?.peers ?? {}),
      listed: () => this.identity?.listed === true,
      contactsOnly: () => this.identity?.contactsOnly === true,
      owner: () => this.identity?.owner,
      accountChanged: () => { void this.controls?.lock(); },
      confirmReplacement: async (account, name, signal) => {
        const parent = BrowserWindow.getFocusedWindow();
        const state = this.identity, session = this.session, turn = this.generation;
        if (!parent || !session || !state || !this.focused()) return false;
        const answer = await untilStopped(signal, dialog.showMessageBox(parent, {
          type: "question", buttons: ["Cancel", "Use new contact"], defaultId: 0, cancelId: 0, noLink: true, signal,
          message: "Use a new contact for " + name + "?",
          detail: "Only continue if " + name + " gave you this contact. The old chat stays closed.",
        }));
        if (answer.response !== 1 || !await this.backInMessages(parent, state, session, turn)) return false;
        this.controls?.stop(account, this.selected ?? 0);
        return true;
      },
      compared: peer => this.controls?.compared?.(peer) ?? false,
      blocked: () => Object.entries(this.identity?.peers ?? {}).filter(([, p]) => p.blocked).map(([id]) => id),
      set: (key, value) => {
        if (!this.identity) throw new SafeError("Unlock Messages first.");
        const before = this.identity.peers[key];
        const changed = (value.accepted && !before?.accepted) || (value.blocked && !before?.blocked);
        if (changed) value = { ...value, syncContact: true };
        this.save({ ...this.identity, peers: { ...this.identity.peers, [key]: value } });
        if (changed) {
          if (this.syncing) this.syncAgain = true;
          else this.syncContacts();
        }
      },
    };
    this.host = new InboxHost(setup, kind => {
      if (kind === "lock") {
        const visible = this.open;
        this.generation++;
        this.blockQuestion?.abort();
        this.clear();
        // Keep the signup error visible if the helper exited before a session opened.
        if (!visible) return;
      }
      if (kind === "changed") void this.confirmName();
      this.event(kind);
    }, focused, async (...args) => {
      const session = await launch(...args);
      if (args[3].aborted) { session.stop(); throw new SafeError("Messages is locked."); }
      this.session = session;
      return session;
    }, peers, {
      publicName: () => this.identity?.discoverable ? this.identity.name : undefined,
      read: () => this.identity?.agentUsage,
      write: agentUsage => {
        if (!this.identity || !this.open || this.identity.owner !== this.owner) throw new SafeError("Messages is locked.");
        this.save({ ...this.identity, agentUsage });
      },
    });
  }

  bindConversations(controls: ConversationControls) {
    this.controls = controls;
    return () => { if (this.open) this.event("changed"); };
  }
  bindListing(market: ListingMarket, notify: (view: ListingView) => void) {
    return this.listing = new MessageListing(market, () => {
      const state = this.identity;
      if (!this.open || this.manual || this.suspended || this.disposed || !this.session ||
          !state?.owner || state.pending !== "ready" || state.locked || state.owner !== this.owner) return;
      try { if (this.vault.deletion()) return; } catch { return; }
      return { session: this.session, account: state.owner, name: state.name,
        listed: state.listed, listingCheck: state.listingCheck };
    }, (changes, signatureFor) => {
      // The window can lock after dispatch. A late signature can only
      // complete that same check, without reopening the session.
      const state = this.identity ?? (signatureFor ? this.vault.read() : undefined);
      if (!state) return;
      if (signatureFor) {
        const check = state.listingCheck, update = changes.listingCheck;
        if (state.owner !== signatureFor || !check || !update || check.agent !== update.agent ||
            check.publishing !== update.publishing || check.until !== update.until || check.signature) return;
      }
      if (this.identity) this.save({ ...state, ...changes });
      else this.vault.write({ ...state, ...changes });
    }, notify, () => this.deleting);
  }
  private clear() {
    this.listing?.lock();
    this.shown.clear();
    this.directMessages = undefined;
    this.syncing = undefined;
    this.syncAgain = false;
    clearTimeout(this.retrySync);
    clearTimeout(this.naming?.timer);
    this.naming = undefined;
    this.controls?.suspend?.();
    this.session = undefined;
    this.open = false;
    this.owner = undefined;
    this.selected = null;
    this.identity = undefined;
  }
  private close(keep = false) {
    if (!keep) void this.controls?.lock();
    this.generation++;
    this.checkingDeletion?.abort();
    this.blockQuestion?.abort();
    this.host.lock();
    this.clear();
  }
  private save(state: Identity, first = false) {
    this.vault.write(state, first);
    this.identity = state;
  }
  private present(answer: Answer): Answer {
    if (!answer.ok || answer.inbox.state !== "open") return answer;
    const profile = this.identity;
    if (!profile || (profile.owner && profile.owner !== answer.inbox.account)) {
      this.close();
      return closed();
    }
    const managed = profile.pending !== "legacy";
    // The reply to a sign-up can be lost although the account was made.
    if (!profile.owner) this.save({ ...profile, owner: answer.inbox.account, pending: managed ? "ready" : "legacy",
      ...(profile.pending === "signup" && { created: true as const }) });
    this.owner = answer.inbox.account;
    this.selected = answer.inbox.current?.chat ?? null;
    const opening = !this.open;
    this.open = true;
    if (opening) {
      void this.confirmName();
      this.syncContacts();
      void this.listing?.read();
    }
    this.lastProblem = "";
    // ARC status.nickname can be a transient session alias.
    const view: typeof answer.inbox & ConversationView = { ...answer.inbox, managed, canReveal: managed && process.platform === "darwin", discoverable:profile.discoverable };
    if (managed) {
      if (profile.discoverable && !isReservedName(profile.name)) view.ownName = profile.name;
      else {
        view.discoverable = false;
        delete view.ownName;
      }
    }
    view.listed = this.identity?.listed === true;
    view.directMessages = this.directMessages;
    const conversations = this.controls?.view(view);
    this.shown = new Map(view.contacts.map(c => [c.chat, { account: c.account, name: c.name }]));
    for (const c of conversations ?? []) {
      if (this.shown.get(c.chat)?.account !== c.account) this.shown.set(c.chat, { account: c.account });
    }
    if (conversations?.length) view.conversations = conversations;
    return {ok:true, inbox:view};
  }
  private lockedState(): Answer {
    if (!this.vault.exists()) return lockView(this.vault.profile() ? "manual" : "new", this.lastProblem);
    if (!this.manual && this.identity?.pending === "legacy" && !this.identity.owner) return lockView("new",this.lastProblem);
    if (!this.manual && this.identity && ["signup","recover"].includes(this.identity.pending))
      return lockView(this.identity.pending === "recover" ? "recover" : "retry", this.lastProblem, this.identity.name);
    return lockView("saved", this.lastProblem);
  }
  pause(drain = false) {
    const active = this.session;
    this.suspended = !this.manual;
    this.close(this.suspended);
    if (drain) return Promise.all([this.opening, active && waitForExit(active)]);
  }
  dispose() { this.disposed = true; this.close(); }

  // The shell receives only a notice. Never copy a transient session alias.
  async copyContact(focused: () => boolean): Promise<string> {
    const turn = this.generation;
    const session = this.session, owner = this.owner, name = this.identity?.name;
    const locked = "Unlock Messages first.";
    const current = () => this.open && session === this.session && owner === this.owner &&
      turn === this.generation && this.identity?.pending === "ready" && this.identity.name === name && !this.deleting && focused();
    if (!session || !owner || !name || !current()) return locked;
    if (!this.identity?.discoverable) return nameWaits;
    try {
      const text = `agenc:${name}:${await ownCode(session)}`;
      readContactText(text);
      if (!current()) return locked;
      const settings = await session.call("account_settings") as { nicknames?: unknown };
      if (!current()) return locked;
      if (!Array.isArray(settings?.nicknames) || !settings.nicknames.includes(name)) return nameWaits;
      const me = await session.call("account") as { id?: string; is_removed?: boolean; login_name?: string };
      if (!current() || me?.id !== owner || me.is_removed !== false || me.login_name !== name) return locked;
      clipboard.writeText(text);
      return copied;
    } catch (e) { return e instanceof Error && e.message === cannotCheck ? cannotCheck : stillConnecting; }
  }

  // Before the shell switches panes. Never unlock, start the helper or give the shell an inbox.
  async checkSeller(contact: Seller): Promise<string> {
    const turn = this.generation;
    if (this.opening) await this.opening;
    if (this.disposed || this.suspended || this.manual || turn !== this.generation) return "Unlock Messages first.";
    if (this.working) return "Finish the current action first.";
    if (!this.open || !this.session || !this.owner) {
      const state = this.lockedState();
      return state.ok && state.inbox.state === "locked" && ["new", "retry", "recover"].includes(state.inbox.mode ?? "")
        ? "setup" : "Unlock Messages first.";
    }
    const session = this.session;
    if (this.identity?.peers[contact.account]?.blocked) return sellerBlocked;
    if (contact.account === this.owner) return "Choose someone else to message.";
    const finish = this.beginWork();
    try {
      const result = await this.host.selectSeller(contact);
      if (turn !== this.generation || session !== this.session || !this.open) return "Unlock Messages first.";
      if (this.identity?.peers[contact.account]?.blocked) return sellerBlocked;
      return result;
    } finally { finish(); }
  }

  async collaborate(proposal: MessageProposal, review: MessageReview, valid: () => boolean,
      active: () => Promise<boolean>, access: MessageAccess): Promise<MessageResult> {
    if (!this.open || this.manual || this.opening || this.disposed || this.suspended || !this.owner)
      return { status: "declined" };
    if (this.working) { access.wait("busy"); return { status: "declined" }; }
    const turn = this.generation;
    const { refusalKey } = access;
    if (access.seller && refusalKey) access.marketStart = action => {
      const profile = this.identity;
      if (!profile || !this.open || turn !== this.generation || profile.owner !== this.owner) return false;
      return (action === "refuse" || valid()) && marketStart(profile, next => this.save(next), refusalKey, action);
    };
    return this.host.collaborate(proposal, review, () =>
      turn === this.generation && this.open && !this.manual && !this.suspended && !this.disposed && valid(), active, access);
  }
  async count(quiet?: (count: number) => void, totals?: (requests: number, total: number) => void) {
    if (!this.open || this.working || this.opening || this.suspended) return null;
    let known = 0, requests = 0;
    const badge = await this.host.count((c, newest, lastPeer) => {
      known += c.unread;
      if (this.controls?.incoming?.(c.account, c.chat, c.unread, newest, lastPeer) && c.unread) quiet?.(c.unread);
    }, n => { requests += n; });
    // The badge stops at 999. A full badge must not silence a contact.
    if (badge !== null) totals?.(requests, known + requests);
    return badge;
  }
  // The window is awake again but locked by hand. Nothing opens until the next Unlock, and that gets through.
  stayLocked() { this.suspended = false; }
  async resume() {
    if (this.disposed || this.manual) return;
    // An abort unwinds asynchronously. Wake must not mistake the old
    // session's last read or login for a successful restart.
    if (this.suspended && (this.opening || this.working)) {
      const wake = this.generation;
      await Promise.all([this.opening, this.working]);
      if (wake !== this.generation || this.disposed || this.manual) return;
    }
    this.suspended = false;
    if (this.working || this.open) return;
    if (this.opening) return this.opening;
    const turn = this.generation;
    this.opening = (async () => {
      const deletion = this.vault.deletion();
      if (deletion) {
        await this.recoverDeletion(deletion);
        return;
      }
      if (!this.vault.exists()) return;
      await this.prepare(this.setup);
      if (turn !== this.generation) return;
      const profile = this.vault.read();
      if (!profile || profile.locked) { this.manual = !!profile; return; }
      this.identity = profile;
      if (!this.vault.profile() || !profile.owner) return;
      const answer = await this.host.backgroundUnlock(profile.local);
      if (turn !== this.generation) return;
      if (!answer.ok) throw new SafeError(answer.error);
      if (answer.inbox.state === "open") {
        this.present(answer);
        this.event("changed");
      }
    })().catch(e => {
      if (turn !== this.generation) return;
      this.close(true);
      this.lastProblem = e instanceof SafeError ? e.message : "Unlock your computer’s keychain to open Messages.";
    }).finally(() => { this.opening = undefined; });
    return this.opening;
  }

  // Only the pinned session in the main process identifies the peer. The shell
  // cannot submit an account to block or learn who was in the conversation.
  async blockFromChat(id: string, parent: BrowserWindow) {
    const target = this.controls?.target?.(id);
    if (!target || !this.open || this.working || this.disposed || this.suspended) return false;
    const finish = this.beginWork();
    try {
      return await this.confirmBlock(target.account, target.chat, text => {
        if (!parent.isDestroyed()) parent.webContents.send("agenc:event", {
          kind: "message-reply", sessionId: id, text, blockNotice: true,
        } satisfies IpcEvent);
      }, parent, target.title);
    } catch { return false; }
    finally { finish(); }
  }

  private async confirmBlock(account: string, chat: number, notice: (text: string) => void, shell?: BrowserWindow, title?: string) {
    const parent = shell ?? BrowserWindow.getFocusedWindow();
    const turn = this.generation;
    const valid = () => this.generation === turn && this.open && parent && !parent.isDestroyed() &&
      BrowserWindow.getFocusedWindow() === parent && (shell ? parent.isFocused() : this.focused());
    if (!parent || !valid()) return false;
    // Both entry points hold beginWork until the answer, so no new
    // collaborate call can start while the old one is ending.
    await this.controls?.beforeBlock?.(account);
    if (!valid()) return false;
    const blocked = await this.host.block(account, chat, async uncertain => {
      if (!valid()) return false;
      // The list has already filtered ambiguous names. Before it opens, use the
      // native review's title for this pin. Neither path needs a lookup.
      const row = this.shown.get(chat);
      const name = row?.account === account ? row.name : title;
      // The question names a contact. Locking Messages closes it, too.
      const question = this.blockQuestion = new AbortController();
      const decision = await dialog.showMessageBox(parent, {
        type: "question", buttons: ["Cancel", "Block"], defaultId: 0, cancelId: 0, noLink: true, signal: question.signal,
        message: "Block this contact?", detail: (name && name !== account ? name + "\n" : "") + account + (uncertain ?
          "\nSome messages may already be on their way and cannot be recalled." : ""),
      });
      if (decision.response !== 1) return false;
      // A native sheet may resolve just before focus returns to its parent.
      for (let i = 0; i < 40 && turn === this.generation && !valid(); i++)
        await new Promise(resolve => setTimeout(resolve, 40));
      if (!valid()) return false;
      this.controls?.stop(account, chat);
      return true;
    }, notice);
    if (blocked) {
      if (this.selected === chat) this.selected = null;
      this.event("blocked", account);
    }
    return blocked;
  }

  private async settings(session: Session) {
    if (session !== this.session) throw new SafeError("Messages is locked.");
    const data = await session.call("account_settings").catch(() => null) as
      {direct_messages?: unknown; contacts?: unknown} | null;
    if (session !== this.session) throw new SafeError("Messages is locked.");
    const choice = data?.direct_messages;
    this.directMessages = choice === "contacts" || choice === "everybody" || choice === "nobody" ? choice : null;
    // Kept in the profile, so that a new start does not show hidden requests until the server answers.
    const only = this.directMessages === "everybody" ? undefined : true;
    if (this.directMessages && this.identity && this.identity.contactsOnly !== only)
      this.save({ ...this.identity, contactsOnly: only });
    return Array.isArray(data?.contacts) && data.contacts.every(id => typeof id === "string" && /^a_[A-Za-z0-9_-]{22}$/.test(id))
      ? new Set<string>(data.contacts) : undefined;
  }

  // Every decision is sealed before contacting the relay. Retry only the
  // current decision after a lost reply. Never hold the editor for a readback.
  private syncContacts() {
    const session = this.session;
    if (!session || !this.open || !this.identity || this.syncing) return this.syncing;
    const pending = Object.entries(this.identity.peers).filter(([,p]) => p.syncContact);
    if (!pending.length) return;
    clearTimeout(this.retrySync);
    this.syncing = (async () => {
      for (const [id, peer] of pending) {
        if (session !== this.session || this.identity?.peers[id] !== peer) continue;
        const setting = peer.accepted && !peer.blocked ? {add_contact:id} : {remove_contact:id};
        await session.call("change_account_setting", {setting}).catch(() => {});
      }
      const contacts = await this.settings(session);
      if (!contacts || !this.identity) return;
      const peers = { ...this.identity.peers };
      let changed = false;
      for (const [id, peer] of pending) {
        if (peers[id] === peer && contacts.has(id) === !!(peer.accepted && !peer.blocked)) {
          peers[id] = { ...peer, syncContact: undefined };
          changed = true;
        }
      }
      if (changed) this.save({ ...this.identity, peers });
    })().catch(() => { /* Keep pending changes in the profile. */ }).finally(() => {
      if (session !== this.session) return;
      this.syncing = undefined;
      if (this.syncAgain) {
        this.syncAgain = false;
        this.syncContacts();
      } else if (Object.values(this.identity?.peers ?? {}).some(p => p.syncContact)) {
        this.retrySync = setTimeout(() => this.syncContacts(), 60_000);
        this.retrySync.unref();
      }
    });
    return this.syncing;
  }

  // The first connection can fail or come late, and only the server can confirm a public name. So a
  // new account asks for its own name again until that has happened. A restored account only looks.
  private async confirmName() {
    const session = this.session, state = this.identity;
    if (!session || !this.open || this.deleting || !state?.owner || state.owner !== this.owner ||
        state.pending !== "ready" || state.locked || state.discoverable) return;
    const task = this.naming?.session === session ? this.naming :
      this.naming = { session, next: 0, pause: 2000, busy: false, again: false };
    // The connection can come up while the look at it is still on its way.
    if (task.busy) { task.again = true; return; }
    if (performance.now() < task.next) return;
    task.busy = true;
    task.again = false;
    const current = () => {
      const now = this.identity;
      return session === this.session && this.open && !this.deleting && !!now && now.owner === state.owner &&
        now.name === state.name && !now.discoverable;
    };
    const mine = async () => {
      const held = await session.call("account_settings") as {nicknames?:unknown}|null;
      return Array.isArray(held?.nicknames) && held.nicknames.includes(state.name);
    };
    try {
      const now = await session.call("status") as {status?:unknown}|null;
      if (now?.status !== "online" || !current()) return;
      task.next = performance.now() + task.pause;
      task.timer = setTimeout(() => { task.next = 0; void this.confirmName(); }, task.pause);
      task.timer.unref();
      task.pause = Math.min(600_000, task.pause * 2);
      let confirmed = await mine();
      if (!confirmed && state.created && current()) {
        // Only the readback counts, also after a refusal or a lost reply.
        await session.call("change_account_setting",{setting:{reserve_nickname:state.name}}).catch(() => {});
        confirmed = current() && await mine();
      }
      if (!confirmed || !current() || !this.identity) return;
      clearTimeout(task.timer);
      this.save({...this.identity,discoverable:true,created:undefined});
      this.event("changed");
    } catch { /* The timer tries again. Without a connection, its next event does. */ }
    finally {
      task.busy = false;
      if (task.again) void this.confirmName();
    }
  }

  private async privacy(value?: "everybody" | "contacts") {
    const session = this.session;
    if (!session || !this.owner || !this.identity ||
        (value !== undefined && value !== "everybody" && value !== "contacts")) return closed();
    const current = () => session === this.session && this.open && this.focused();
    while (this.syncing && current()) await this.syncing;
    if (!current()) return closed();
    const mine = await session.call("account") as {id?: string; is_removed?: boolean} | null;
    if (!current() || mine?.id !== this.owner || mine.is_removed !== false) return closed();
    let contacts = await this.settings(session);
    let notice = "";
    // Another device may have added an account. Do not remove it silently
    // or claim that this device's contact list was confirmed.
    const extra = () => !contacts || [...contacts].some(id => !this.identity?.peers[id]?.accepted);
    const unconfirmed = "The server could not confirm your contacts. Try again.";
    if (value === "contacts") {
      const decisions = Object.entries(this.identity.peers).filter(([,p]) => p.blocked || p.accepted || p.syncContact);
      const missing = () => decisions.filter(([id,p]) => !contacts || contacts.has(id) !== !!(p.accepted && !p.blocked));
      if (contacts && missing().length) {
        for (const [id,p] of missing()) {
          if (!current()) return closed();
          const setting = p.accepted && !p.blocked ? {add_contact:id} : {remove_contact:id};
          await session.call("change_account_setting", {setting}).catch(() => {});
        }
        contacts = await this.settings(session);
      }
      if (extra() || missing().length) notice = unconfirmed;
    }
    if (!notice && value && this.directMessages !== value) {
      if (!current()) return closed();
      await session.call("change_account_setting", {setting:{direct_messages:value}}).catch(() => {});
      contacts = await this.settings(session);
      if (this.directMessages !== value) notice = "The server did not confirm the change. Try again.";
    }
    if (!current()) return closed();
    if (this.directMessages === "contacts" && (extra() || Object.entries(this.identity.peers)
      .some(([id, p]) => !!(p.accepted && !p.blocked) !== contacts?.has(id)))) {
      this.directMessages = null;
      notice = unconfirmed;
    }
    if (!value && Object.values(this.identity.peers).some(p => p.syncContact))
      notice = "Some contact changes are waiting for the server. Messages will try again.";
    const answer = this.present(await this.host.handle({action:"show",chat:this.selected}));
    if (notice && answer.ok && answer.inbox.state === "open") answer.inbox.notice = notice;
    return answer;
  }

  async handle(raw: unknown, sameSender?: () => boolean): Promise<Answer> {
    if (!raw || typeof raw !== "object" || this.disposed || this.suspended) return closed();
    const r = raw as Request | StopConversation;
    if (r.action === "lock") {
      this.manual = true;
      try {
        if (this.identity) this.save({...this.identity, locked:true});
      } catch {
        this.lastProblem = "Locked for this session. Could not save the lock for next start.";
      } finally { this.close(); }
      return this.lockedState();
    }
    // Revocation cannot wait behind a helper call or a pending review.
    if (r.action === "stopConversation" && this.open && this.focused() &&
        typeof r.account === "string" && Number.isSafeInteger(r.chat)) {
      if (!Number.isSafeInteger(r.stopId)) return closed();
      this.controls?.stop(r.account, r.chat, r.stopId);
    }
    if (this.opening) await this.opening;
    if (this.disposed || this.suspended) return closed();
    if (this.working) return {ok:false, error:"Finish the current action first.",unsent:true};
    const finish = this.beginWork();
    try {
      const deletion = !this.open && this.vault.deletion();
      if (deletion) {
        if (r.action !== "start" && (r.action !== "resume" || !this.focused())) return closed();
        return await this.recoverDeletion(deletion, r.action === "resume");
      }
      if (r.action === "start") {
        if (this.open) return this.present(await this.host.handle({action:"show",chat:null}));
        const answer = this.lockedState();
        if (answer.ok && answer.inbox.state === "locked" && ["new","retry","recover"].includes(answer.inbox.mode ?? ""))
          void Promise.resolve(this.setup.route(true)).catch(() => { /* Connection state is shown beside the form. */ });
        return answer;
      }
      if (r.action !== "show" && !this.focused()) return {ok:false,error:"Return to Messages and try again.",unsent:true};
      if (r.action === "stopConversation") {
        if (!this.open) return closed();
        return this.present(await this.host.handle({ action: "show", chat: this.selected }));
      }
      if (!this.open) return await this.begin(r);
      switch (r.action) {
        case "copy": {
          const notice = await this.copyContact(() => this.focused() && (sameSender?.() ?? true));
          if (notice !== copied) return { ok:false, error:notice };
          const answer = this.present(await this.host.handle({action:"show",chat:this.selected}));
          if (answer.ok && answer.inbox.state === "open") answer.inbox.notice = notice;
          return answer;
        }
        case "reveal": return await this.reveal();
        case "delete":
          if (this.listing?.busy) return { ok:false, error:"Wait for the marketplace change to finish. Then try again." };
          if (r.account !== this.owner || !this.identity?.password) return closed();
          this.deleting = true;
          try {
            // End questions, waits and drafts before even looking up entries for removal.
            await this.controls?.lock();
            // A read already in flight can update the sealed profile. Let
            // it finish before pinning the identity for the native sheet.
            if (this.listing?.refreshing) await this.listing.refreshing;
            return await this.remove(r.account);
          } finally { this.deleting = false; }
        case "privacy": return await this.privacy(r.value);
        case "block": {
          if (typeof r.account !== "string" || this.shown.get(r.chat)?.account !== r.account) return closed();
          let notice: string | undefined;
          if (!await this.confirmBlock(r.account, r.chat, text => { notice = text; })) return {ok:false, error:"Block cancelled."};
          const answer = this.present(await this.host.handle({action:"show",chat:this.selected}));
          if (notice && answer.ok && answer.inbox.state === "open") answer.inbox.notice = notice;
          return answer;
        }
        case "send": return this.present(await this.host.handle(r, sameSender));
        case "older": case "checkContact": case "checkFirstContact": case "acceptIdentity":
        case "show": case "open": case "history": case "verify":
        case "read": case "label": case "answer": case "unblock":
          return this.present(await this.host.handle(r));
        default: return closed();
      }
    } catch (e) {
      return problem(e);
    } finally { finish(); }
  }

  private async begin(r: Request): Promise<Answer> {
    const turn = this.generation;
    const current = () => turn === this.generation && this.focused();
    const away = (): Answer => turn === this.generation
      ? {ok:false,error:"Return to Messages and try again.",unsent:true} : closed();
    if (!["resume","signup","recover","unlock","enroll"].includes(r.action)) return closed();
    // Check the renderer's choice before creating a profile or requesting an account.
    const retention = r.action === "signup" && r.history !== undefined ? toPolicy(r.history) : "forever";
    await this.prepare(this.setup);
    if (!current()) return away();
    let state = this.vault.read();
    const existing = this.vault.profile();
    if (r.action === "unlock") {
      if (state || !existing || r.create || typeof r.passphrase !== "string") return closed();
      const answer = await this.host.handle({action:"unlock",create:false,passphrase:r.passphrase});
      if (!answer.ok || turn !== this.generation) return answer;
      try {
        this.save({local:r.passphrase, password:"", name:"", locked:false, pending:"legacy", discoverable:false, peers:{}},true);
      } catch (e) { this.close(); throw e; }
      if (answer.inbox.state === "enroll") return lockView("new");
      return this.present(answer);
    }
    if (r.action === "enroll") return closed();
    if (r.action === "resume") {
      if (!state) return this.lockedState();
      this.manual = false;
      if (state.locked) { state = {...state,locked:false}; this.save(state); }
    } else if (r.action === "signup" || r.action === "recover") {
      const name = nameOf(r.name, r.action === "recover");
      if (r.action === "recover" && (typeof r.password !== "string" ||
          !/^[A-Za-z0-9_-]{43}$/.test(r.password))) return {ok:false,error:"Enter the full sign-in code from your other computer."};
      // Do not create a pending identity if there is no private route.
      const route = await this.setup.route();
      if (!current()) return away();
      // ARC can remain open after a taken name or a refused recovery.
      // Never reuse it if the saved preference or the listener changed.
      if (this.session && !this.host.uses(route)) { this.close(); return closed(); }
      if (!state || (state.pending === "legacy" && !state.owner)) {
        if (!state && existing) return closed();
        const next = newIdentity(name, r.action === "recover" ? r.password : undefined);
        if (state) next.local = state.local;
        this.save(next,!state);
        state = next;
      } else if (state.locked || state.pending !== r.action || state.name !== name ||
          (r.action === "recover" && state.password !== r.password)) return closed();
    } else return closed();
    // Managed profiles use a generated local secret. If setup is interrupted
    // before contacting the relay, return to that same form for an explicit retry.
    const interrupted = (): Answer => {
      if (turn !== this.generation || !state || state.owner || state.pending !== r.action) return closed();
      if (r.action === "signup")
        return lockView("retry", "Your local profile is ready. Choose Finish setup to create your account.", state.name);
      if (r.action === "recover")
        return lockView("recover", "Enter your sign-in code again to finish restoring your account.", state.name);
      return closed();
    };
    if (!this.session) {
      this.identity = state;
      const unlocked = await this.host.handle({action:"unlock",passphrase:state.local,create:!existing});
      if (!unlocked.ok) {
        this.clear();
        if (unlocked.reopen && !existing) return interrupted();
        return unlocked;
      }
      if (turn !== this.generation) return closed();
      if (unlocked.inbox.state === "open") {
        if (!state.owner) {
          const linked = await (this.session as Session | undefined)?.call("account") as {login_name?:string}|null;
          if (turn !== this.generation || !linked || linked.login_name !== state.name) {
            this.close();
            return closed();
          }
        }
        return this.present(unlocked);
      }
    }
    if (r.action === "resume") return this.lockedState();
    const s = this.session;
    if (!s || state.owner) return closed();
    if (!current()) return interrupted();
    if (await s.call("account") !== null) return closed();
    if (!current()) return interrupted();
    const credentials = {name:state.name,password:state.password};
    await s.call("set_retention", {retention});
    if (!current()) return interrupted();
    const creating = r.action === "signup";
    try {
      await s.call(creating ? "create_account" : "recover_with_password", {credentials,device_name:"Desktop"});
    } catch (e) {
      if (turn !== this.generation) return closed();
      if (e instanceof NameTaken && creating) {
        this.save({...state,password:"",name:"",pending:"legacy"});
        return lockView("new",e.message);
      }
      if (!creating && e instanceof LoginRefused) {
        this.save({...state,password:"",name:"",pending:"legacy"});
        return lockView("recover",e.message);
      }
      this.lastProblem = e instanceof SignupBusy ? e.message :
        "Account setup wasn’t confirmed. Check this profile before trying again.";
      this.close();
      return lockView("saved",this.lastProblem);
    }
    if (turn !== this.generation) return closed();
    const me = await s.call("account") as {id?:string;is_removed?:boolean;login_name?:string}|null;
    if (turn !== this.generation) return closed();
    if (!me?.id || me.is_removed !== false || me.login_name !== state.name) {
      this.close();
      return closed();
    }
    this.save({...state,owner:me.id,pending:"ready",...(creating && {created:true as const})});
    // Wait for the first authenticated connection before reserving a nickname.
    // stay_connected starts it in the background and can return while offline.
    let connected = false;
    try {
      await s.call("connect");
      connected = true;
    } catch {
      if (turn !== this.generation) return closed();
      await s.call("stay_connected");
    }
    // Login and a public nickname are separate in ARC. Only claim the
    // requested name for a new account. Never silently change a recovered one.
    if (connected && turn === this.generation) {
      if (creating) {
        try {
          await s.call("change_account_setting",{setting:{reserve_nickname:state.name}});
        } catch { /* Only a readback may resolve an ambiguous response. */ }
      }
      if (turn !== this.generation) return closed();
      try {
        const settings = await s.call("account_settings") as {nicknames?:unknown};
        if (turn === this.generation && this.identity && Array.isArray(settings?.nicknames) &&
            settings.nicknames.includes(state.name)) this.save({...this.identity,discoverable:true,created:undefined});
      } catch { /* The full account ID remains usable. */ }
    }
    if (turn !== this.generation) return closed();
    return this.present(await this.host.handle({action:"show",chat:this.selected}));
  }

  // A native sheet may resolve before the Messages pane receives focus again.
  // Never bring it forward ourselves. A pause, lock or replaced parent cancels the action.
  private async backInMessages(parent: BrowserWindow, state: Identity, session: Session, turn: number) {
    const deadline = performance.now() + 2000;
    for (;;) {
      if (this.generation !== turn || this.identity !== state || this.session !== session ||
          this.suspended || this.disposed || !this.open || parent.isDestroyed()) return false;
      const left = deadline - performance.now();
      if (left <= 0) return false;
      if (this.focused() && BrowserWindow.getFocusedWindow() === parent) return true;
      await new Promise<void>(resolve => setTimeout(resolve, Math.min(40, left)));
    }
  }

  private async reveal(): Promise<Answer> {
    const state = this.identity, session = this.session, turn = this.generation;
    const parent = BrowserWindow.getFocusedWindow();
    if (!parent || !session || !state?.owner || !state.password || state.owner !== this.owner || !this.focused()) return closed();
    if (process.platform !== "darwin" || !systemPreferences.canPromptTouchID())
      throw new SafeError("Showing the sign-in code requires Touch ID on this computer.");
    try { await systemPreferences.promptTouchID("show your Messages sign-in code"); }
    catch { throw new SafeError("Sign-in code stayed hidden."); }
    if (!await this.backInMessages(parent, state, session, turn) || this.generation !== turn || !this.focused()) return closed();
    await dialog.showMessageBox(parent,{ type:"info",buttons:["Done"],title:"Messages",
      message:"Keep this sign-in private. Nobody at AgenC will ever ask for it.",
      detail:state.name + "\n" + state.password + "\n\nRestoring replaces this identity and signs out your previous devices." });
    return this.present(await this.host.handle({action:"show",chat:this.selected}));
  }

  private async remove(target:string): Promise<Answer> {
    const state = this.identity, session = this.session, turn = this.generation;
    if (!session || !state?.owner || !state.password || state.owner !== this.owner || target !== this.owner) return closed();
    const parent = BrowserWindow.getFocusedWindow();
    if (!parent || !this.focused()) return closed();
    const current = () => this.generation === turn && this.session === session && this.owner === target &&
      this.focused() && BrowserWindow.getFocusedWindow() === parent && !parent.isDestroyed();
    const sameAccount = async () => {
      const me = await session.call("account") as {id?:string; is_removed?:boolean; login_name?:string}|null;
      return me?.id === target && me.is_removed === false && me.login_name === state.name && current();
    };
    const confirm = async (entries: string) => {
      const before = this.identity;
      if (!current() || !before) return false;
      const confirmation = await dialog.showMessageBox(parent,{ type:"warning", buttons:["Cancel","Delete account"],
        defaultId:0, cancelId:0, message:"Delete your Messages account permanently?",
        detail:entries + "This removes your account and its local profile. Other people may still have copies of messages." });
      if (confirmation.response !== 1 || !await this.backInMessages(parent, before, session, turn) || !current()) return false;
      return await sameAccount() && this.identity === before;
    };
    const removal = this.listing && !this.vault.deletion()
      ? await this.listing.removeAll(current, confirm) : await confirm("") ? "done" : "cancelled";
    if (removal === "cancelled") return {ok:false,error:"Account deletion cancelled."};
    if (removal === "unconfirmed") {
      if (!current() || !this.identity) return closed();
      const before = this.identity;
      const decision = await dialog.showMessageBox(parent, { type:"warning", buttons:["Cancel","Delete anyway"],
        defaultId:0, cancelId:0, message:"AgenC could not confirm removal of your public Messages name.",
        detail:"Your name may stay on a marketplace page. Cancel to try again, or delete your account anyway." });
      if (decision.response !== 1 || !await this.backInMessages(parent, before, session, turn))
        return {ok:false,error:"Account deletion cancelled."};
    }
    if (!current()) return closed();
    if (this.listing && !await sameAccount()) return closed();
    this.vault.beginDeletion();
    try {
      await session.call("delete_account",{credentials:{name:state.name,password:state.password}});
    } catch {
      // Without ARC the question stays for the next start.
      const now = this.session === session ? await resumeDeletion(session, state) : "unknown";
      if (now === "not begun") {
        this.vault.cancelDeletion();
        return {ok:false,error:retryDeletion};
      }
      if (now !== "done") return {ok:false,error:unfinishedDeletion};
    }
    try { this.vault.confirmDeletion(); }
    finally {
      this.exiting = session;
      this.close();
    }
    return this.finishDeletion();
  }

  private async recoverDeletion(stage: "confirmed" | "pending", unlock = false): Promise<Answer> {
    if (stage === "confirmed") return this.finishDeletion();
    const turn = this.generation;
    await this.prepare(this.setup);
    if (turn !== this.generation || (unlock && !this.focused())) return closed();
    const profile = this.vault.read();
    if (!profile?.owner || ((this.manual || profile.locked) && !unlock)) return this.lockedState();
    const guard = this.checkingDeletion = new AbortController();
    let session: Session | undefined;
    let now: Awaited<ReturnType<typeof standing>> = "unknown";
    try {
      const route = await this.setup.route();
      guard.signal.throwIfAborted();
      const arc = await this.launch(this.setup, profile.local, false, guard.signal, () => {}, route);
      // Recovery runs outside InboxHost. Apply its lock checks here too.
      session = { ...arc, async call(...args) {
        guard.signal.throwIfAborted();
        const result = await arc.call(...args);
        guard.signal.throwIfAborted();
        return result;
      } };
      await checkRoute(session, this.setup, route, false);
      guard.signal.throwIfAborted();
      const mine = await session.call("account") as {id?:string}|null;
      if (mine && mine.id !== profile.owner) throw new SafeError("The Messages account changed. Unlock again.");
      if (mine) await withdrawBlocked(session, profile.owner,
        Object.entries(profile.peers).filter(([, p]) => p.blocked).map(([id]) => id));
      now = await resumeDeletion(session, profile);
      guard.signal.throwIfAborted();
      if (now === "done") this.vault.confirmDeletion();
      else if (now === "not begun") this.vault.cancelDeletion();
    } finally {
      this.checkingDeletion = undefined;
      guard.abort();
      this.setup.ended?.();
      if (session) this.exiting = session;
    }
    if (now === "done") return this.finishDeletion();
    if (this.exiting) await waitForExit(this.exiting);
    this.exiting = undefined;
    this.manual = true;
    this.lastProblem = now === "not begun" ? retryDeletion : unfinishedDeletion;
    return this.lockedState();
  }

  private async finishDeletion(): Promise<Answer> {
    this.lastProblem = cleanupPending;
    if (this.exiting) {
      await waitForExit(this.exiting);
      this.exiting = undefined;
    }
    try { this.vault.finishDeletion(); }
    catch { throw new SafeError(cleanupPending); }
    this.manual = false;
    this.lastProblem = "Account deleted.";
    return lockView("new", this.lastProblem);
  }
}
