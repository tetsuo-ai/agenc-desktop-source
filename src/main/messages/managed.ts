import { contactLink } from "../../shared/contactLink.js";
import type { NoticeCounts, NoticeRow } from "./alerts.js";
import type { ConversationState, ConversationView, DraftEdit, StopConversation } from "./conversationView.js";
import { signedOutResult, untilStopped, type MessageAccess, type MessageProposal, type MessageResult, type MessageReview } from "./agentTools.js";
import { BrowserWindow, clipboard, dialog, systemPreferences } from "electron";
import { checkRoute, type InboxSetup } from "./route.js";
import { contactReport } from "../reports.js";
import { removedHere, signedOutError, signInHidden, type Answer, type DirectMessages, type Inbox, type MuteEdit, type Request } from "../../shared/messages.js";
import type { IpcEvent } from "../../shared/types.js";
import { InboxHost, toPolicy, withdrawBlocked, type PeerStore } from "./inbox.js";
import { inspect, LoginRefused, NameTaken, SafeError, SignupBusy, start, type ConnectionReport, type Route, type Session } from "./process.js";
import { isReservedName } from "./reserved.js";
import { cannotCheck, ownCode, readContactText, stillConnecting } from "./contactCode.js";
import type { Seller } from "../market/marketContacts.js";
import { marketStart, sellerBlocked } from "./seller.js";
import { newIdentity, Vault, type Identity } from "./vault.js";
import { MessageListing, type ListingMarket } from "./listing.js";
import type { ListingView } from "../../shared/messageListing.js";

type OpenChat = { owner: string; peer: string; chat: number };
export interface ConversationControls {
  readonly busy?: boolean;
  openChats?(): OpenChat[];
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
const needConnection = "Messages has to be connected to delete your account. Try again in a moment.";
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
// The person said Cancel. That changes nothing, and the page stays as it is, without words.
const declined: Answer = { ok: false, error: "" };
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
  private refused = false;
  private online = false;
  // A choice can wait for this connection, never for a different unlock.
  private pendingPrivacy?: "contacts" | "everybody";
  get signedOut() { return this.refused; }
  get openAccount() { return this.open && !this.refused && !this.deleting ? this.owner : undefined; }
  private report(state: ConnectionReport) {
    if (state === "signedOut") {
      // ARC also refuses logins while it waits for us to repeat a confirmed deletion.
      if (this.refused) return;
      try { if (this.vault.deletion()) return; }
      catch { /* An unreadable marker cannot authorize sending or deletion. */ }
      this.refused = true;
      this.draftTarget = undefined;
      this.dropDrafts();
      this.writeDrafts();
      this.pendingPrivacy = undefined;
      this.codeSheet?.abort();
      void this.controls?.lock();
      clearTimeout(this.retrySync);
      clearTimeout(this.naming?.timer);
      this.naming = undefined;
      if (this.open) this.event("changed");
    } else if (this.refused && (state === "online" || this.session?.authenticated)) {
      // Login can be back before ARC has the chat list. Resume transport checks even then.
      if (state !== "online") this.setup.report?.("online");
      this.refused = false;
      if (this.open) this.event("changed");
    }
    const wasOnline = this.online;
    this.online = state === "online";
    if (this.online && !wasOnline && this.open) {
      // A repeated status read is not a reconnect. If the previous readback
      // is still in flight, finish it before checking what remains.
      const session = this.session;
      const retry = () => {
        if (session !== this.session || !this.online) return;
        if (this.syncing) this.syncAgain = true;
        else this.syncContacts();
      };
      if (this.working) void this.working.then(retry);
      else retry();
    }
    this.setup.report?.(state);
  }
  private suspended = false;
  // Both need an explicit retry. Only a person's Lock requires a proof.
  private manual?: "lock" | "deletion";
  private touchID = false;
  private disposed = false;
  private generation = 0;
  private working?: Promise<void>;
  private samePage?: () => boolean;
  private afterSheet?: () => boolean;
  // Only the request that opened a native sheet can finish with the keyboard in the shell.
  private inMessages = () => this.afterSheet ? this.afterSheet() : this.focused();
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
  // These operations can own a native sheet until the original view regains focus.
  get asking() { return !!(this.working || this.deleting || this.listing?.busy); }
  get deletingAccount() { return this.deleting; }
  get privateConnection() { return this.open && !this.refused && this.host.privateConnection; }
  get idle() {
    return this.privateConnection && !this.opening && !this.working && !this.deleting && !this.controls?.busy &&
      !this.syncing && !this.naming?.busy && !this.listing?.busy && !this.listing?.refreshing && this.session?.idle === true;
  }
  // ARC waits up to a minute between attempts. Only nudge a waiting session
  // on its existing route. Direct consent can disappear during the status call.
  async dial() {
    const session = this.session;
    const allowed = () => session === this.session && this.open && !this.refused && !this.deleting &&
      (this.host.uses("direct") ? this.setup.directAllowed?.() === true : this.privateConnection);
    if (!session || !allowed()) return;
    const now = await session.call("status").catch(()=>null) as { status?: string } | null;
    if (now?.status === "waiting" && allowed())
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
    private readonly event: (kind: "changed" | "message" | "lock" | "blocked" | "accountChanged", account?: string) => void,
    private readonly focused: () => boolean,
    private readonly launch = start, vault = new Vault(setup), private readonly prepare = inspect,
    private readonly platform = process.platform) {
    this.vault = vault;
    const peers: PeerStore = {
      get: key => this.identity?.peers[key],
      entries: () => Object.entries(this.identity?.peers ?? {}),
      listed: () => this.identity?.listed === true,
      contactsOnly: () => this.identity?.contactsOnly === true,
      owner: () => this.identity?.owner,
      signedOut: () => this.refused,
      sent: (account, chat) => this.dropDrafts(account, chat),
      accountChanged: () => { void this.controls?.lock(); this.event("accountChanged"); },
      confirmReplacement: async (account, name, signal) => {
        const parent = BrowserWindow.getFocusedWindow();
        const state = this.identity, session = this.session, turn = this.generation;
        if (!parent || !session || !state || !this.focused()) throw new SafeError("Return to Messages and try again.");
        const answer = await untilStopped(signal, dialog.showMessageBox(parent, {
          type: "question", buttons: ["Cancel", "Use new contact"], defaultId: 0, cancelId: 0, noLink: true, signal,
          message: "Use a new contact for " + name + "?",
          detail: "Only continue if " + name + " gave you this contact. Their earlier messages will no longer be shown.",
        }));
        if (answer.response !== 1) return false;
        if (!await this.backInMessages(parent, state, session, turn)) throw new SafeError("Return to Messages and try again.");
        this.controls?.stop(account, this.selected ?? 0);
        return true;
      },
      compared: peer => this.controls?.compared?.(peer) ?? false,
      blocked: () => Object.entries(this.identity?.peers ?? {}).filter(([, p]) => p.blocked).map(([id]) => id),
      set: (key, value) => {
        if (!this.identity) throw new SafeError("Unlock Messages first.");
        const before = this.identity.peers[key];
        const changed = (value.accepted && !before?.accepted) || !!value.blocked !== !!before?.blocked;
        if (changed) value = { ...value, syncContact: true };
        const state = { ...this.identity, peers: { ...this.identity.peers, [key]: value } };
        if (value.blocked || value.replacing) {
          if (this.draftTarget?.account === key) this.draftTarget = undefined;
          state.drafts = state.drafts?.filter(d => d.account !== key);
        }
        this.save(state);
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
    }, this.inMessages, async (setup, secret, create, signal, onEvent, route) => {
      const session = await launch({ ...setup, report: state => {
        if (!signal.aborted) this.report(state);
      } }, secret, create, signal, onEvent, route);
      if (signal.aborted) { session.stop(); throw new SafeError("Messages is locked."); }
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
      if (!this.open || this.refused || this.manual || this.suspended || this.disposed || !this.session ||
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
  // The native sheet with the sign-in code goes away with the session it belongs to.
  private codeSheet?: AbortController;
  private clear() {
    this.writeDrafts();
    this.codeSheet?.abort();
    this.listing?.lock();
    this.shown.clear();
    this.draftCleanupPending = false;
    this.draftTarget = undefined;
    this.online = false;
    this.pendingPrivacy = undefined;
    this.directMessages = undefined;
    this.syncing = undefined;
    this.syncAgain = false;
    clearTimeout(this.retrySync);
    clearTimeout(this.naming?.timer);
    this.naming = undefined;
    this.controls?.suspend?.();
    this.session = undefined;
    this.open = this.refused = false;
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
    this.draftCleanupPending = false;
  }
  private draftTarget?: Omit<DraftEdit, "text" | "action">;
  // This local edit never enters the helper queue or asks for a snapshot.
  // True once it is on the disk. No answer for a chat that is not open here any more.
  async saveDraft(raw: unknown): Promise<boolean | undefined> {
    const d = raw as DraftEdit, target = this.draftTarget, state = this.identity;
    if (!target || !state || state.locked || !this.openAccount || this.openAccount !== target.owner ||
        d?.action !== "draft" || d.owner !== target.owner || d.account !== target.account ||
        d.chat !== target.chat || d.safety !== target.safety || state.peers[d.account]?.blocked) return;
    if (typeof d.text !== "string" || Buffer.byteLength(d.text) > 16384) return false;
    const drafts = (state.drafts ?? []).filter(old => old.account !== d.account || old.chat !== d.chat);
    if (d.text) drafts.push({ ...target, text: d.text });
    // Leave room for contacts and read boundaries. Never evict another draft.
    if (d.text && Buffer.byteLength(JSON.stringify(drafts)) > 256 * 1024) return false;
    this.identity = { ...state, drafts: drafts.length ? drafts : undefined };
    return new Promise(tell => this.writeDraftsSoon().waiting.push(tell));
  }
  // Sealing the profile and waiting for the disk is too slow for every letter.
  // Write shortly after the last one, and at once when the session ends.
  private draftLate?: { since: number; timer?: NodeJS.Timeout; clearing?: boolean; waiting: ((saved: boolean) => void)[] };
  private writeDraftsSoon() {
    const late = this.draftLate ??= { since: performance.now(), waiting: [] };
    clearTimeout(late.timer);
    late.timer = setTimeout(() => this.writeDrafts(), Math.max(0, Math.min(400, late.since + 3000 - performance.now())));
    return late;
  }
  private writeDrafts() {
    const late = this.draftLate, state = this.identity;
    if (!late) return;
    clearTimeout(late.timer);
    this.draftLate = undefined;
    let saved = false;
    try {
      // Change nothing else. A lock on the disk can be newer than this session,
      // and a profile that is being deleted must not come back.
      const disk = this.vault.deletion() ? undefined : this.vault.read();
      if (disk && state?.owner && disk.owner === state.owner) {
        if (JSON.stringify(disk.drafts) !== JSON.stringify(state.drafts)) this.vault.write({ ...disk, drafts: state.drafts });
        saved = true;
      }
    } catch { /* The page says so. */ }
    if (!saved && late.clearing) this.draftCleanupPending = true;
    for (const tell of late.waiting) tell(saved);
  }
  private draftCleanupPending = false;
  private dropDrafts(account?: string, chat?: number) {
    const state = this.identity;
    if (!state?.drafts) return;
    const keep = account ? state.drafts.filter(d => d.account !== account || d.chat !== chat) : [];
    if (keep.length === state.drafts.length) return;
    this.identity = { ...state, drafts: keep.length ? keep : undefined };
    this.writeDraftsSoon().clearing = true;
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
      this.online = answer.inbox.online && !this.refused;
      this.touchID = this.canPromptTouchID() || this.touchID || (this.platform === "darwin" && profile.requireTouchID === true);
      void this.confirmName();
      this.syncContacts();
      if (!this.refused) void this.listing?.read();
    }
    this.lastProblem = "";
    // ARC status.nickname can be a transient session alias.
    const view: typeof answer.inbox & ConversationView = { ...answer.inbox, managed, touchID:this.touchID,
      canReveal: managed && this.platform === "darwin", discoverable:profile.discoverable };
    if (managed) {
      if (profile.discoverable && !isReservedName(profile.name)) view.ownName = profile.name;
      else {
        view.discoverable = false;
        delete view.ownName;
      }
    }
    if (this.refused) {
      view.signedOut = true;
      view.draft = ""; // Clear the open editor too.
    }
    // A failed cleanup must never turn a send receipt into a retry.
    if (this.draftCleanupPending) {
      try { this.save(this.identity!); }
      catch { view.draftWarning = true; }
    }
    view.listed = this.identity?.listed === true;
    view.directMessages = this.directMessages;
    if (this.pendingPrivacy) view.privacyPending = true;
    const conversations = this.controls?.view(view);
    this.shown = new Map(view.contacts.map(c => [c.chat, { account: c.account, name: c.name }]));
    for (const c of conversations ?? []) {
      if (this.shown.get(c.chat)?.account !== c.account) this.shown.set(c.chat, { account: c.account });
    }
    if (conversations?.length) view.conversations = conversations;
    const c = view.current;
    if (c && profile.peers[c.account]?.muted) c.muted = true;
    this.draftTarget = undefined;
    if (c && !view.signedOut && !c.request && !c.changed && !c.closedForIdentity && !c.codeMismatch && c.safety) {
      this.draftTarget = { owner: view.account, account: c.account, chat: c.chat, safety: c.safety };
      view.draft = profile.drafts?.find(d => d.owner === view.account && d.account === c.account &&
        d.chat === c.chat && d.safety === c.safety)?.text ?? "";
    }
    if (c && !view.signedOut && profile.endedChats?.[c.account]?.includes(c.chat)) {
      const endedChats = { ...profile.endedChats };
      const left = endedChats[c.account].filter(chat => chat !== c.chat);
      if (left.length) endedChats[c.account] = left;
      else delete endedChats[c.account];
      if (!conversations?.some(row => row.account === c.account && row.chat === c.chat))
        view.accessEnded = "Agent access ended when AgenC quit.";
      try { this.save({ ...this.identity!, endedChats: Object.keys(endedChats).length ? endedChats : undefined }); }
      catch { /* A notice must never prevent access to the inbox. */ }
    }
    return {ok:true, inbox:view};
  }
  private canPromptTouchID() {
    return this.platform === "darwin" && systemPreferences.canPromptTouchID();
  }
  private rememberLock(profile?: Identity) {
    this.manual = "lock";
    // Probe again at Lock. Keep a positive answer even if the sensor is
    // temporarily unavailable or writing this lock to disk fails.
    this.touchID = this.canPromptTouchID() || this.touchID;
    try {
      profile ??= this.vault.read();
      if (!profile) return;
      if (this.platform === "darwin" && profile.requireTouchID) this.touchID = true;
      // Older versions saved only locked. Keep that lock in place when
      // adding the requirement, even if the first prompt is cancelled.
      if (!profile.locked || (this.touchID && !profile.requireTouchID))
        this.vault.write({ ...profile, locked:true, requireTouchID:this.touchID || profile.requireTouchID });
    } catch {
      this.lastProblem = "Locked for this session. Could not save the lock for next start.";
    }
  }
  private lockedState(): Answer {
    if (!this.vault.exists()) return lockView(this.vault.profile() ? "manual" : "new", this.lastProblem);
    if (!this.manual && this.identity?.pending === "legacy" && !this.identity.owner) return lockView("new",this.lastProblem);
    if (!this.manual && this.identity && ["signup","recover"].includes(this.identity.pending))
      return lockView(this.identity.pending === "recover" ? "recover" : "retry", this.lastProblem, this.identity.name);
    return { ok:true, inbox:{ state:"locked", mode:"saved", notice:this.lastProblem,
      touchID: this.manual === "lock" && this.touchID } };
  }
  pause(drain = false) {
    const active = this.session;
    this.suspended = !this.manual;
    this.close(this.suspended);
    if (drain) return Promise.all([this.opening, active && waitForExit(active)]);
  }
  // Session shutdown revokes grants before Electron emits quit. A quit
  // waiting for a paid job can still be cancelled, so save only on exit.
  private atQuit?: OpenChat[];
  quitting(on: boolean) {
    this.atQuit = on ? this.atQuit ?? this.controls?.openChats?.() : undefined;
  }
  dispose(notices?: {owner:string; counts:NoticeCounts}) {
    this.disposed = true;
    try {
      // A quit can pause Messages before the window closes. In that case
      // the profile is already sealed but the resting grants still exist.
      const chats = this.atQuit ?? this.controls?.openChats?.();
      this.atQuit = undefined;
      if (!chats?.length && !notices) return;
      const profile = this.vault.read();
      if (!profile || profile.locked) return;
      const counts = notices && notices.owner === profile.owner
        ? (Object.keys(notices.counts).length ? notices.counts : undefined) : profile.noticeCounts;
      if (!chats?.length) {
        if (JSON.stringify(counts) !== JSON.stringify(profile.noticeCounts))
          this.vault.write({ ...profile, noticeCounts:counts });
        return;
      }
      const endedChats = { ...profile.endedChats };
      for (const { owner, peer, chat } of chats) {
        if (owner !== profile.owner || profile.peers[peer]?.blocked) continue;
        const list = endedChats[peer] ??= [];
        if (!list.includes(chat)) list.push(chat);
      }
      this.vault.write({ ...profile, endedChats, noticeCounts:counts });
    } catch { /* Quit and revoke even when the keychain is unavailable. */ }
    finally { this.close(); }
  }

  // Only the person currently shown in the private pane. No message lookup or server call.
  reportDraft(chat: unknown): string | undefined {
    if (typeof chat !== "number" || chat !== this.selected || !this.open || !this.focused()) return;
    const contact = this.shown.get(chat);
    if (contact && contact.account !== this.owner) return contactReport(contact);
  }

  // The shell receives only a notice. Never copy a transient session alias.
  async copyContact(focused: () => boolean): Promise<string> {
    if (this.refused) return signedOutError;
    const turn = this.generation;
    const session = this.session, owner = this.owner, name = this.identity?.name;
    const locked = "Unlock Messages first.";
    const current = () => this.open && !this.refused && session === this.session && owner === this.owner &&
      turn === this.generation && this.identity?.pending === "ready" && this.identity.name === name && !this.deleting && focused();
    if (!session || !owner || !name || !current()) return locked;
    if (!this.identity?.discoverable) return nameWaits;
    try {
      const text = contactLink({ name, code: await ownCode(session) });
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
    if (this.refused) return signedOutError;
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
    if (this.refused) return signedOutResult(proposal);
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
      turn === this.generation && this.open && !this.refused && !this.manual && !this.suspended && !this.disposed && valid(), active, access);
  }
  // Like drafts, this is strictly local. Never bind a late press to a new selection.
  mute(raw: unknown): boolean {
    const r = raw as MuteEdit, state = this.identity;
    if (!state || !this.openAccount || !this.focused() || this.suspended || this.working ||
        r?.action !== "mute" || typeof r.muted !== "boolean" || r.owner !== this.openAccount ||
        typeof r.account !== "string" || this.selected !== r.chat || this.shown.get(r.chat)?.account !== r.account ||
        state.peers[r.account]?.blocked) return false;
    const peer = { ...state.peers[r.account] };
    if (r.muted) peer.muted = true;
    else delete peer.muted;
    try {
      this.save({ ...state, peers:{ ...state.peers, [r.account]:peer } });
      return true;
    } catch { return false; }
  }

  async count(quiet?: (count: number) => void, totals?: (requests: number, total: number) => void,
      report?: (owner: string, rows: NoticeRow[], previous?: NoticeCounts) => void) {
    if (!this.open || this.working || this.opening || this.suspended) return null;
    const rows: NoticeRow[] = [];
    let known = 0, requests = 0;
    const badge = await this.host.count((c, newest, lastPeer) => {
      known += c.unread;
      const silent = this.controls?.incoming?.(c.account, c.chat, c.unread, newest, lastPeer);
      if (silent && c.unread) quiet?.(c.unread);
      // The last filtered list (including background unlock) already resolved
      // nicknames and collisions. A count never asks ARC for a name.
      const shown = this.shown.get(c.chat);
      rows.push({ account:c.account, chat:c.chat, unread:c.unread, quiet:silent,
        name:c.name ?? (shown?.account === c.account ? shown.name : undefined), muted:this.identity?.peers[c.account]?.muted });
    }, c => {
      requests += c.unread;
      rows.push({ account:c.account, chat:c.chat, unread:c.unread, request:true, muted:this.identity?.peers[c.account]?.muted });
    });
    // The badge stops at 999. A full badge must not silence a contact.
    if (badge !== null) totals?.(requests, known + requests);
    if (badge !== null && this.openAccount) report?.(this.openAccount, rows, this.identity?.noticeCounts);
    return badge;
  }
  // The window is awake again but locked by hand. Nothing opens until the next Unlock, and that gets through.
  stayLocked() { this.suspended = false; }
  // A failed address change must not complete in the background. End the
  // session without writing a manual lock to a possibly different profile.
  cancelResume() {
    this.close();
    this.stayLocked();
  }
  async resume(expected?: string) {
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
        if (expected) return;
        await this.recoverDeletion(deletion);
        return;
      }
      if (!this.vault.exists()) return;
      await this.prepare(this.setup);
      if (turn !== this.generation) return;
      const profile = this.vault.read();
      if (!profile || (expected && profile.owner !== expected)) return;
      if (profile.locked) { this.rememberLock(profile); return; }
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
      }, parent, target.title) === true;
    } catch { return false; }
    finally { finish(); }
  }

  private async confirmBlock(account: string, chat: number, notice: (text: string) => void, shell?: BrowserWindow, title?: string): Promise<boolean | "declined"> {
    let saidNo = false;
    const parent = shell ?? BrowserWindow.getFocusedWindow();
    const turn = this.generation;
    const valid = () => this.generation === turn && this.open && parent && !parent.isDestroyed() &&
      BrowserWindow.getFocusedWindow() === parent && (shell ? parent.isFocused() : this.inMessages());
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
      const state = this.identity, session = this.session;
      const decision = await dialog.showMessageBox(parent, {
        type: "question", buttons: ["Cancel", "Block"], defaultId: 0, cancelId: 0, noLink: true, signal: question.signal,
        message: "Block this contact?", detail: (name && name !== account ? name + "\n" : "") + account + (uncertain ?
          "\nSome messages may already be on their way and cannot be recalled." : ""),
      });
      // Locking Messages closes the question, too. That is nobody's Cancel.
      if (decision.response !== 1) { saidNo = !question.signal.aborted; return false; }
      // A native sheet may resolve just before focus returns to its parent.
      if (shell) {
        for (let i = 0; i < 40 && turn === this.generation && !valid(); i++)
          await new Promise(resolve => setTimeout(resolve, 40));
      } else if (!state || !session || !await this.backInMessages(parent, state, session, turn)) return false;
      if (!valid()) return false;
      this.controls?.stop(account, chat);
      return true;
    }, notice);
    if (blocked) {
      if (this.selected === chat) this.selected = null;
      this.event("blocked", account);
    }
    return blocked || (saidNo && "declined");
  }

  private async settings(session: Session) {
    if (this.refused) throw new SafeError(signedOutError);
    if (session !== this.session) throw new SafeError("Messages is locked.");
    const data = await session.call("account_settings").catch(() => null) as
      {direct_messages?: unknown; contacts?: unknown} | null;
    if (this.refused) throw new SafeError(signedOutError);
    if (session !== this.session) throw new SafeError("Messages is locked.");
    // A failed offline read tells us nothing new about the last confirmed choice.
    if (!data && !this.online) return { contacts: undefined, choice: undefined };
    const choice = data?.direct_messages;
    this.directMessages = choice === "contacts" || choice === "everybody" || choice === "nobody" ? choice : null;
    // Kept in the profile, so that a new start does not show hidden requests until the server answers.
    const only = this.directMessages === "everybody" ? undefined : true;
    if (this.directMessages && this.identity && this.identity.contactsOnly !== only)
      this.save({ ...this.identity, contactsOnly: only });
    const contacts = Array.isArray(data?.contacts) && data.contacts.every(id => typeof id === "string" && /^a_[A-Za-z0-9_-]{22}$/.test(id))
      ? new Set<string>(data.contacts) : undefined;
    const peers = this.identity?.peers;
    if (choice === "contacts" && (!contacts || !peers || [...contacts].some(id => !peers[id]?.accepted) ||
        Object.entries(peers).some(([id,p]) => !!(p.accepted && !p.blocked) !== contacts.has(id))))
      this.directMessages = null;
    return { contacts, choice };
  }

  // Contact decisions are sealed before contacting the relay. Retry only the
  // current decision after a lost reply. Never hold the editor for a readback.
  private syncContacts() {
    const session = this.session;
    if (!session || !this.open || this.refused || this.deleting || !this.identity || this.syncing) return this.syncing;
    const pending = Object.entries(this.identity.peers).filter(([,p]) => p.syncContact);
    const value = this.online ? this.pendingPrivacy : undefined;
    if (!pending.length && !value) return;
    clearTimeout(this.retrySync);
    this.syncing = (async () => {
      for (const [id, peer] of pending) {
        if (this.refused || session !== this.session || this.identity?.peers[id] !== peer) continue;
        const setting = peer.accepted && !peer.blocked ? {add_contact:id} : {remove_contact:id};
        await session.call("change_account_setting", {setting}).catch(() => {});
      }
      const current = () => session === this.session && this.open && !this.refused && !this.deleting;
      if (value && current() && this.pendingPrivacy === value) {
        await this.applyPrivacy(session, current, value);
        if (current()) this.event("changed");
      }
      if (!pending.length || !current()) return;
      const { contacts } = await this.settings(session);
      if (!contacts || !this.identity) return;
      const peers = { ...this.identity.peers };
      let changed = false;
      for (const [id, peer] of pending) {
        if (peers[id] === peer && contacts.has(id) === !!(peer.accepted && !peer.blocked)) {
          peers[id] = { ...peer, syncContact: undefined };
          changed = true;
        }
      }
      if (changed) {
        this.save({ ...this.identity, peers });
        this.event("changed");
      }
    })().catch(() => { /* Keep pending changes in the profile. */ }).finally(() => {
      if (session !== this.session) return;
      this.syncing = undefined;
      if (this.syncAgain) {
        this.syncAgain = false;
        this.syncContacts();
      } else if (!this.refused && ((this.online && this.pendingPrivacy) ||
          Object.values(this.identity?.peers ?? {}).some(p => p.syncContact))) {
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
    if (!session || !this.open || this.refused || this.deleting || !state?.owner || state.owner !== this.owner ||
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
      return session === this.session && this.open && !this.refused && !this.deleting && !!now && now.owner === state.owner &&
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
    const current = () => session === this.session && this.open && !this.refused && this.focused();
    while (this.syncing && current()) await this.syncing;
    if (!current()) return closed();
    if (value) this.pendingPrivacy = undefined;
    const notice = await this.applyPrivacy(session, current, value);
    if (notice === undefined || !current()) return closed();
    const answer = this.present(await this.host.handle({action:"show",chat:this.selected}));
    if (notice && !this.pendingPrivacy && answer.ok && answer.inbox.state === "open") answer.inbox.notice = notice;
    return answer;
  }

  private async applyPrivacy(session: Session, current: () => boolean, value?: "everybody" | "contacts") {
    const mine = await session.call("account") as {id?: string; is_removed?: boolean} | null;
    if (!current() || !this.identity || !mine || mine.id !== this.owner || mine.is_removed !== false) return;
    let { contacts, choice } = await this.settings(session);
    if (!current()) return;
    if (value && !this.online) {
      this.pendingPrivacy = choice === value ? undefined : value;
      return "";
    }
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
          if (!current() || this.identity.peers[id] !== p) return;
          const setting = p.accepted && !p.blocked ? {add_contact:id} : {remove_contact:id};
          await session.call("change_account_setting", {setting}).catch(() => {});
        }
        ({ contacts, choice } = await this.settings(session));
      }
      if (extra() || missing().length) notice = unconfirmed;
    }
    if (!notice && value && choice !== value) {
      if (!current()) return;
      await session.call("change_account_setting", {setting:{direct_messages:value}}).catch(() => {});
      ({ choice } = await this.settings(session));
      if (this.directMessages !== value) notice = "The server did not confirm the change. Try again.";
    }
    if (!current()) return;
    if (choice === "contacts" && this.directMessages === null) notice = unconfirmed;
    if (value) this.pendingPrivacy = choice !== value && !this.online ? value : undefined;
    if (!value && Object.values(this.identity.peers).some(p => p.syncContact))
      notice = "Some contact changes are waiting for the server. Messages will try again.";
    return notice;
  }

  async handle(raw: unknown, sameSender?: () => boolean): Promise<Answer> {
    if (!raw || typeof raw !== "object" || this.disposed) return closed();
    const r = raw as Request | StopConversation;
    // A connection change may already have paused and cleared this session.
    // The person's Lock must still reach the saved profile.
    if (r.action === "lock") {
      try { this.rememberLock(this.identity); }
      finally { this.close(); }
      return this.lockedState();
    }
    if (this.suspended) return closed();
    // Revocation cannot wait behind a helper call or a pending review.
    if (r.action === "stopConversation" && this.open && this.focused() &&
        typeof r.account === "string" && Number.isSafeInteger(r.chat)) {
      if (!Number.isSafeInteger(r.stopId)) return closed();
      this.controls?.stop(r.account, r.chat, r.stopId);
    }
    if (this.opening) await this.opening;
    if (this.disposed || this.suspended) return closed();
    if (this.open && this.refused && ["send","open","copy","reveal","verify","checkContact","checkFirstContact",
        "acceptIdentity","privacy","answer","delete"].includes(r.action))
      return {ok:false, error:signedOutError, ...("text" in r && {unsent:true as const})};
    if (this.working) return {ok:false, error:"Finish the current action first.",unsent:true};
    const finish = this.beginWork();
    this.samePage = sameSender;
    try {
      const deletion = !this.open && this.vault.deletion();
      if (deletion) {
        if (r.action !== "start" && (r.action !== "resume" || !this.focused())) return closed();
        return await this.recoverDeletion(deletion, r.action === "resume");
      }
      if (r.action === "start") {
        if (this.open) return this.present(await this.host.handle({action:"show",chat:null}));
        // The first view can arrive before the background resume.
        if (!this.manual && !this.identity && !this.lastProblem && this.vault.exists()) {
          const profile = this.vault.read();
          if (profile?.locked) this.rememberLock(profile);
        }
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
        case "removeLocal": return await this.removeLocal(r.account);
        case "delete":
          if (this.listing?.busy) return { ok:false, error:"Wait for the marketplace change to finish. Then try again." };
          if (r.account !== this.owner || !this.identity?.password) return closed();
          this.deleting = true;
          try { return await this.remove(r.account); }
          finally { this.deleting = false; }
        case "privacy": return await this.privacy(r.value);
        case "block": {
          if (typeof r.account !== "string" || this.shown.get(r.chat)?.account !== r.account) return closed();
          let notice: string | undefined;
          const blocked = await this.confirmBlock(r.account, r.chat, text => { notice = text; });
          if (blocked !== true) return blocked === "declined" ? declined : {ok:false, error:"Block cancelled."};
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
    } finally {
      this.samePage = this.afterSheet = undefined;
      finish();
    }
  }

  private async begin(r: Request): Promise<Answer> {
    const turn = this.generation;
    const current = () => turn === this.generation && this.inMessages();
    const away = (): Answer => turn === this.generation
      ? {ok:false,error:"Return to Messages and try again.",unsent:true} : closed();
    if (!["resume","signup","recover","unlock","enroll"].includes(r.action)) return closed();
    // Check the renderer's choice before creating a profile or requesting an account.
    const retention = r.action === "signup" && r.history !== undefined ? toPolicy(r.history) : "forever";
    await this.prepare(this.setup);
    if (!current()) return away();
    let state = r.action === "resume" ? await this.profileForResume(turn) : this.vault.read();
    if (!current()) return away();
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
    let action: Request["action"] = r.action;
    if (r.action === "resume") {
      if (!state) return this.lockedState();
      if (state.locked) { state = {...state,locked:false}; this.save(state); }
      this.manual = undefined;
      // A restore the server did not confirm goes on with the code that was entered here. The other computer may be
      // signed out by then and can show no code any more. "Finish setup" is the same decision once more.
      if (!state.owner && state.pending === "recover") {
        action = "recover";
        const route = await this.setup.route();
        if (!current()) return away();
        if (this.session && !this.host.uses(route)) { this.close(); return closed(); }
      }
    } else if (r.action === "signup" || r.action === "recover") {
      if (state && (this.manual === "lock" || state.locked)) return closed();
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
      } else if (state.pending !== r.action || state.name !== name ||
          (r.action === "recover" && state.password !== r.password)) return closed();
    } else return closed();
    // Managed profiles use a generated local secret. If setup is interrupted
    // before contacting the relay, return to that same form for an explicit retry.
    const interrupted = (): Answer => {
      if (turn !== this.generation || !state || state.owner || state.pending !== action) return closed();
      if (action === "signup")
        return lockView("retry", "Your local profile is ready. Choose Finish setup to create your account.", state.name);
      if (action === "recover")
        return lockView("recover", "Your local profile is ready. Choose Finish setup to restore your account.", state.name);
      return closed();
    };
    if (!this.session) {
      this.identity = state;
      const unlocked = await this.host.handle({action:"unlock",passphrase:state.local,create:!existing});
      if (!unlocked.ok) {
        this.clear();
        // A successful proof cleared the lock. A connection retry won't ask again.
        if (r.action === "resume" && this.afterSheet && turn === this.generation) {
          this.lastProblem = unlocked.error;
          return this.lockedState();
        }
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
          // The history may have been chosen anew at Finish setup.
          if (r.action === "signup" && r.history !== undefined && unlocked.inbox.history !== r.history) {
            this.present(unlocked);
            return this.present(await this.host.handle({action:"history",history:r.history}));
          }
        }
        return this.present(unlocked);
      }
    }
    if (action === "resume") return this.lockedState();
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
      this.lastProblem = e instanceof SignupBusy ? e.message : creating
        ? "The chat server didn’t confirm your account in time. Choose Finish setup to check and try again."
        : "The chat server didn’t confirm this in time. Choose Finish setup to check and try again.";
      this.close();
      // As after a restart. Nothing is asked again by itself. The next try
      // first reads whether this computer knows the account by now.
      this.identity = state;
      void Promise.resolve(this.setup.route(true)).catch(() => { /* Connection state is shown beside the form. */ });
      return lockView(creating ? "retry" : "recover",this.lastProblem,state.name);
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

  private backInMessages(parent: BrowserWindow, state: Identity, session: Session, turn: number) {
    return this.waitForWindow(parent, turn, () => this.open && this.identity === state &&
      this.session === session && this.owner === state.owner, performance.now() + 2000);
  }

  // A native sheet can leave the keyboard in the shell. Wait for the
  // original window, without activating it or changing focus for other requests.
  private async waitForWindow(parent: BrowserWindow, turn: number, current: () => boolean, deadline: number) {
    const page = this.samePage;
    const live = () => turn === this.generation && !this.suspended && !this.disposed &&
      !parent.isDestroyed() && (!page || page());
    const front = () => BrowserWindow.getFocusedWindow() === parent && (page ? parent.isFocused() : this.focused());
    for (;;) {
      if (!live() || !current()) return false;
      const left = deadline - performance.now();
      if (left <= 0) return false;
      if (front()) {
        this.afterSheet = () => live() && front();
        return true;
      }
      await new Promise<void>(resolve => setTimeout(resolve, Math.min(40, left)));
    }
  }

  private async profileForResume(turn: number) {
    // A first press can precede the background check. An older Mac
    // profile may gain the ability to ask between startup and Unlock.
    if (this.manual !== "lock" || !this.touchID) {
      const saved = this.vault.read();
      if (!saved || (!saved.locked && this.manual !== "lock")) return saved;
      this.rememberLock(saved);
    }
    if (this.touchID) {
      const parent = BrowserWindow.getFocusedWindow();
      const denied = new SafeError("Messages stayed locked.");
      if (!parent || !this.focused() || (this.samePage && !this.samePage())) throw denied;
      try { await systemPreferences.promptTouchID("open your private messages"); }
      catch { throw denied; }
      const locked = () => !this.open && !this.session && this.manual === "lock";
      if (!await this.waitForWindow(parent, turn, locked, performance.now() + 60_000) ||
          !locked() || !this.inMessages()) throw denied;
    }
    return this.vault.read();
  }

  private async reveal(): Promise<Answer> {
    const state = this.identity, session = this.session, turn = this.generation;
    const parent = BrowserWindow.getFocusedWindow();
    if (!parent || !session || !state?.owner || !state.password || state.owner !== this.owner || !this.focused()) return closed();
    if (!this.canPromptTouchID())
      throw new SafeError("Showing the sign-in code requires Touch ID on this computer.");
    const hidden = { ok:false, error:signInHidden } as const;
    // A public name can be confirmed while the sheet is open. Pin the
    // sign-in and the session, even across that save of the same account.
    const { owner, name, password } = state;
    const current = () => this.open && !this.refused && session === this.session && owner === this.owner &&
      this.identity?.owner === owner && this.identity.name === name && this.identity.password === password && !this.identity.locked;
    try {
      await systemPreferences.promptTouchID("show your Messages sign-in code");
      const deadline = performance.now() + 60_000;
      if (!await this.waitForWindow(parent, turn, current, deadline)) return hidden;
      const valid = () => performance.now() < deadline && current() && this.inMessages();
      let timer: NodeJS.Timeout | undefined;
      try {
        // Leaving Messages also cancels a slow final read of the account.
        const expired = new Promise<null>(resolve => {
          const check = () => {
            if (!valid()) return resolve(null);
            timer = setTimeout(check, Math.min(40, deadline - performance.now()));
          };
          check();
        });
        const me = await Promise.race([session.call("account"), expired]) as
          {id?:string; is_removed?:boolean; login_name?:string}|null;
        if (me?.id !== owner || me.is_removed !== false || me.login_name !== name || !valid()) return hidden;
      } finally { clearTimeout(timer); }
      const sheet = this.codeSheet = new AbortController();
      await dialog.showMessageBox(parent,{ type:"info",buttons:["Done"],title:"Messages",signal:sheet.signal,
        message:"Keep this sign-in private. Nobody at AgenC will ever ask for it.",
        detail:name + "\n" + password + "\n\nRestoring replaces this identity and signs out your previous devices." });
      if (sheet.signal.aborted) return hidden;
    } catch { return hidden; }
    finally { this.codeSheet = undefined; }
    return this.present(await this.host.handle({action:"show",chat:this.selected}));
  }

  private async removeLocal(target: string): Promise<Answer> {
    const state = this.identity, session = this.session, turn = this.generation;
    const parent = BrowserWindow.getFocusedWindow();
    if (!parent || !session || !state || target !== this.owner || !this.refused || this.vault.deletion() ||
        !this.focused() || parent.isDestroyed() || (this.samePage && !this.samePage())) return closed();
    const answer = await dialog.showMessageBox(parent, {
      type:"warning", buttons:["Cancel","Remove"], defaultId:0, cancelId:0,
      message:"Remove Messages from this computer?",
      detail:"This deletes your messages here. Your account on your other computer stays as it is.",
    });
    if (answer.response !== 1) return declined;
    if (!await this.backInMessages(parent, state, session, turn) ||
        !this.inMessages() || !this.refused || this.identity !== state || this.session !== session)
      return {ok:false,error:"Removal cancelled."};
    this.vault.beginDeletion(true);
    return this.confirmDeletion(session, true);
  }

  private async remove(target:string): Promise<Answer> {
    const state = this.identity, session = this.session, turn = this.generation;
    if (!session || !state?.owner || !state.password || state.owner !== this.owner || target !== this.owner) return closed();
    const parent = BrowserWindow.getFocusedWindow();
    if (!parent || !this.focused()) return closed();
    const current = () => this.generation === turn && this.session === session && this.owner === target &&
      this.inMessages() && (!this.samePage || this.samePage()) && BrowserWindow.getFocusedWindow() === parent && !parent.isDestroyed();
    const pending = this.vault.deletion() === "pending";
    const connected = async () => {
      if (pending) return; // A lost deletion answer can itself prevent login.
      const online = async () => {
        if (this.refused) throw new SafeError(signedOutError);
        if (!current()) return false;
        const now = await session.call("status").catch(() => null) as {status?: string} | null;
        if (this.refused) throw new SafeError(signedOutError);
        return now?.status === "online" && session.authenticated !== false;
      };
      if (!await online()) {
        if (current()) await session.call("connect").catch(() => {});
        if (!await online()) throw new SafeError(needConnection);
      }
    };
    const sameAccount = async () => {
      const me = await session.call("account") as {id?:string; is_removed?:boolean; login_name?:string}|null;
      return me?.id === target && me.is_removed === false && me.login_name === state.name && current();
    };
    let saidNo = false;
    const confirm = async (entries: string) => {
      await connected();
      const before = this.identity;
      if (!current() || !before) return false;
      const confirmation = await dialog.showMessageBox(parent,{ type:"warning", buttons:["Cancel","Delete account"],
        defaultId:0, cancelId:0, message:"Delete your Messages account permanently?",
        detail:entries + "This removes your account and its local profile. Other people may still have copies of messages." });
      if (confirmation.response !== 1) { saidNo = true; return false; }
      if (!await this.backInMessages(parent, before, session, turn) || !current()) return false;
      if (!await sameAccount() || this.identity !== before) return false;
      // Check before the marketplace can remove a public name, too.
      if (this.listing) await connected();
      return current() && this.identity === before;
    };
    // A failed connection check must leave agent permissions and public names alone.
    if (this.controls || this.listing) {
      await connected();
      if (!current()) return closed();
      await this.controls?.lock();
      // A read in flight may still update the profile before the native question.
      if (this.listing?.refreshing) await this.listing.refreshing;
      if (!current()) return closed();
    }
    const removal = this.listing && !pending
      ? await this.listing.removeAll(current, confirm) : await confirm("") ? "done" : "cancelled";
    if (removal === "cancelled") return saidNo ? declined : {ok:false,error:"Account deletion cancelled."};
    if (removal === "unconfirmed") {
      await connected();
      if (!current() || !this.identity) return closed();
      const before = this.identity;
      const decision = await dialog.showMessageBox(parent, { type:"warning", buttons:["Cancel","Delete anyway"],
        defaultId:0, cancelId:0, message:"AgenC could not confirm removal of your public Messages name.",
        detail:"Your name may stay on a marketplace page. Cancel to try again, or delete your account anyway." });
      if (decision.response !== 1) return declined;
      if (!await this.backInMessages(parent, before, session, turn)) return {ok:false,error:"Account deletion cancelled."};
    }
    if (!current()) return closed();
    if (this.listing && !await sameAccount()) return closed();
    await connected();
    if (this.refused) throw new SafeError(signedOutError);
    if (!pending && session.authenticated === false) throw new SafeError(needConnection);
    if (!current()) return closed();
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
    return this.confirmDeletion(session);
  }

  private confirmDeletion(session: Session, local = false) {
    try { this.vault.confirmDeletion(); }
    finally {
      this.exiting = session;
      this.close();
    }
    return this.finishDeletion(local);
  }

  private async recoverDeletion(stage: NonNullable<ReturnType<Vault["deletion"]>>, unlock = false): Promise<Answer> {
    if (stage === "removing") this.vault.confirmDeletion();
    if (stage === "removing" || stage === "removed") return this.finishDeletion(true);
    if (stage === "confirmed") return this.finishDeletion();
    if (!unlock && this.manual === "lock") return this.lockedState();
    const turn = this.generation;
    await this.prepare(this.setup);
    if (turn !== this.generation || (unlock && !this.focused())) return closed();
    const profile = unlock ? await this.profileForResume(turn) : this.vault.read();
    if (turn !== this.generation || (unlock && !this.inMessages())) return closed();
    if (profile?.locked && !unlock) this.rememberLock(profile);
    if (!profile?.owner || (this.manual && !unlock)) return this.lockedState();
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
    if (turn !== this.generation) return closed();
    this.exiting = undefined;
    this.manual = profile.locked ? "lock" : "deletion";
    this.lastProblem = now === "not begun" ? retryDeletion : unfinishedDeletion;
    return this.lockedState();
  }

  private async finishDeletion(local = false): Promise<Answer> {
    this.lastProblem = cleanupPending;
    if (this.exiting) {
      await waitForExit(this.exiting);
      this.exiting = undefined;
    }
    try { this.vault.finishDeletion(); }
    catch { throw new SafeError(cleanupPending); }
    this.manual = undefined;
    this.touchID = false;
    this.lastProblem = local ? removedHere : "Account deleted.";
    return lockView("new", this.lastProblem);
  }
}
