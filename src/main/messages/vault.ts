import type { NoticeCounts } from "./alerts.js";
import type { DraftEdit } from "./conversationView.js";
import { nickname } from "./reserved.js";
import { validCode } from "./contactCode.js";
import { restoreUsage, validUsage, type AgentUsage } from "./agentUsage.js";
import { randomBytes } from "node:crypto";
import {
  closeSync, constants, existsSync, fstatSync, fsyncSync, linkSync, lstatSync, openSync,
  readdirSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { secureStorage } from "../secureStorage.js";
import { SafeError, type Setup } from "./process.js";

export type Peer = {
  accepted?: boolean; blocked?: boolean; keepThrough?: number; historyChat?: number; historyUnread?: number;
  readByPerson?: Record<number, number>;
  // The pin alone is a requirement, never proof that the comparison finished.
  contactCode?: string; codeMismatch?: boolean; replacing?: string;
  contactName?: string; marketName?: string; pendingMarket?: true;
  trimmed?: boolean; label?: string; muted?: true; syncContact?: boolean;
};
/** Readback only. No button or permission to write survives a restart. */
export type ListingCheck = {
  agent: string; publishing: boolean; until: number; signature?: string; name?: string; code?: string;
};
export type Identity = {
  local: string;
  name: string;
  password: string;
  owner?: string;
  pending: "signup" | "recover" | "legacy" | "ready";
  discoverable: boolean;
  /** Made on this computer, and the server has not confirmed its public name yet. */
  created?: true;
  listed?: boolean;
  /** "Only my contacts", as the server last confirmed it. */
  contactsOnly?: true;
  listingCheck?: ListingCheck;
  locked: boolean;
  /** Once a Mac can ask, a temporary lockout must not turn Lock into one click. */
  requireTouchID?: true;
  peers: Record<string, Peer>;
  // Optional v1 extension. Older readers preserve unknown fields.
  noticeCounts?: NoticeCounts;
  drafts?: Omit<DraftEdit, "action">[];
  agentUsage?: AgentUsage;
  /** A notice for the next visit. No permission, text or agent session survives quit. */
  endedChats?: Record<string, number[]>;
  marketStarts?: { day: number; used: number };
  marketRefusals?: string[];
};
type RecordV1 = Identity & { version: 1; relay: string };
const limit = 2 * 1024 * 1024;
const invalid = () => new SafeError("Could not unlock the saved Messages profile. Check your computer’s keychain.");
const account = /^a_[A-Za-z0-9_-]{22}$/;
function valid(state: RecordV1, setup: Setup) {
  if (state?.version !== 1 || (state.relay !== setup.pins.descriptor && (!setup.previous || state.relay !== setup.previous)) ||
    typeof state.local !== "string" || state.local.length < 12 ||
    typeof state.password !== "string" || typeof state.name !== "string" ||
    typeof state.locked !== "boolean" || typeof state.discoverable !== "boolean" ||
    (state.requireTouchID !== undefined && state.requireTouchID !== true) ||
    (state.created !== undefined && state.created !== true) ||
    (state.listed !== undefined && typeof state.listed !== "boolean") ||
    (state.contactsOnly !== undefined && state.contactsOnly !== true) ||
    (state.listingCheck !== undefined && (typeof state.listingCheck?.agent !== "string" ||
      !state.listingCheck.agent || state.listingCheck.agent.length > 64 ||
      typeof state.listingCheck.publishing !== "boolean" || !Number.isSafeInteger(state.listingCheck.until) ||
      ((state.listingCheck.name !== undefined || state.listingCheck.code !== undefined) &&
        (!state.listingCheck.publishing || !validCode(state.listingCheck.code) ||
         typeof state.listingCheck.name !== "string" || !/^[A-Za-z_][A-Za-z0-9_-]{2,31}$/.test(state.listingCheck.name))) ||
      (state.listingCheck.signature !== undefined && (typeof state.listingCheck.signature !== "string" ||
        !state.listingCheck.signature || state.listingCheck.signature.length > 128)))) ||
    (state.owner !== undefined && !account.test(state.owner)) ||
    !["signup","recover","legacy","ready"].includes(state.pending) ||
    (state.endedChats !== undefined && (!state.endedChats || typeof state.endedChats !== "object" ||
      Array.isArray(state.endedChats) || Object.entries(state.endedChats).some(([peer, chats]) =>
        !account.test(peer) || !Array.isArray(chats) || chats.some(n => !Number.isSafeInteger(n) || n < 0)))) ||
    (state.agentUsage !== undefined && !validUsage(state.agentUsage)) ||
    !state.peers || typeof state.peers !== "object" || Array.isArray(state.peers)) throw invalid();
  for (const [id, p] of Object.entries(state.peers)) {
    if (!account.test(id) || !p || typeof p !== "object" || Array.isArray(p) ||
      (p.contactCode !== undefined && !validCode(p.contactCode)) ||
      (p.contactName !== undefined && (!p.contactCode || !nickname(p.contactName) || p.marketName !== undefined)) ||
      (p.marketName !== undefined && (!p.contactCode || !nickname(p.marketName))) ||
      (p.pendingMarket !== undefined && (p.pendingMarket !== true || !p.contactCode || p.contactName || p.marketName)) ||
      (p.codeMismatch !== undefined && typeof p.codeMismatch !== "boolean") ||
      (p.replacing !== undefined && (!validCode(p.replacing) || !p.codeMismatch)) ||
      (p.label !== undefined && typeof p.label !== "string") ||
      (p.muted !== undefined && p.muted !== true) ||
      (p.keepThrough !== undefined && (!Number.isSafeInteger(p.keepThrough) || p.keepThrough < 0)) ||
      (p.historyChat !== undefined && (!Number.isSafeInteger(p.historyChat) || p.historyChat < 0)) ||
      (p.historyUnread !== undefined && (!Number.isSafeInteger(p.historyUnread) || p.historyUnread < 0)) ||
      (p.readByPerson !== undefined && (!p.readByPerson || typeof p.readByPerson !== "object" || Array.isArray(p.readByPerson) ||
        Object.entries(p.readByPerson).some(([chat, id]) => !Number.isSafeInteger(+chat) || +chat < 0 ||
          String(+chat) !== chat || !Number.isSafeInteger(id) || id < 0))) ||
      (p.syncContact !== undefined && typeof p.syncContact !== "boolean") ||
      (p.trimmed !== undefined && typeof p.trimmed !== "boolean") ||
      (p.blocked !== undefined && typeof p.blocked !== "boolean") ||
      (p.accepted !== undefined && typeof p.accepted !== "boolean")) throw invalid();
  }
}

export function newIdentity(name: string, password?: string): Identity {
  return {
    local: randomBytes(32).toString("base64url"), name,
    password: password ?? randomBytes(32).toString("base64url"),
    pending: password === undefined ? "signup" : "recover",
    locked: false, discoverable: false, listed: false, peers: {},
  };
}

// The credential is durable before ARC gets a chance to create any account.
// No fallback file, logging or storage in the shell or the Messages document.
export class Vault {
  private readonly path: string;
  private readonly pending: string;
  private readonly confirmed: string;
  private readonly removing: string;
  private readonly removed: string;
  constructor(private readonly setup: Setup) {
    this.path = join(setup.home, "desktop.sealed");
    this.pending = join(setup.home, ".deleting");
    this.confirmed = join(setup.home, ".deleted");
    this.removing = join(setup.home, ".removing");
    this.removed = join(setup.home, ".removed");
  }
  exists() { return existsSync(this.path); }
  profile() { return existsSync(join(this.setup.home, "inbox", "key")); }
  private checkHome() {
    const home = this.setup.home;
    const st = lstatSync(home);
    if (!st.isDirectory() || realpathSync(home) !== home || st.uid !== process.getuid?.() ||
        st.mode & 0o077) throw invalid();
  }
  private check() {
    this.checkHome();
    if (!secureStorage.isEncryptionAvailable())
      throw new SafeError("Unlock your computer’s login keychain or desktop keyring and try again. Messages needs secure storage.");
  }
  read(): Identity | undefined {
    if (!this.exists()) return;
    this.check();
    try {
      const file = openSync(this.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const st = fstatSync(file);
        if (!st.isFile() || st.uid !== process.getuid?.() || st.mode & 0o077 || st.size > limit || st.nlink !== 1)
          throw invalid();
        const state = JSON.parse(secureStorage.decryptString(readFileSync(file))) as RecordV1;
        if (state.agentUsage !== undefined) state.agentUsage = restoreUsage(state.agentUsage);
        valid(state, this.setup);
        const counts = state.noticeCounts;
        if (counts !== undefined && (!counts || typeof counts !== "object" || Array.isArray(counts) ||
            Object.entries(counts).some(([peer,c]) => !account.test(peer) || !c ||
              !Number.isSafeInteger(c.chat) || c.chat < 0 || !Number.isSafeInteger(c.unread) || c.unread < 1)))
          delete state.noticeCounts;
        // Damaged drafts cannot lock the person out of their messages.
        if (state.drafts !== undefined && (!Array.isArray(state.drafts) || state.drafts.some(d =>
          !d || d.owner !== state.owner || !account.test(d.account) || !Number.isSafeInteger(d.chat) ||
          typeof d.safety !== "string" || !d.safety || typeof d.text !== "string" || Buffer.byteLength(d.text) > 16384)))
          delete state.drafts;
        state.listed ??= false;
        return state;
      } finally { closeSync(file); }
    } catch { throw invalid(); }
  }
  write(state: Identity, first = false) {
    this.check();
    const data: RecordV1 = { ...state, version: 1, relay: this.setup.pins.descriptor };
    valid(data, this.setup);
    const tmp = this.path + "." + randomBytes(16).toString("hex");
    try {
      const sealed = secureStorage.encryptString(JSON.stringify(data));
      if (!sealed.length || sealed.length > limit) throw invalid();
      const f = openSync(tmp, "wx", 0o600);
      try { writeFileSync(f, sealed); fsyncSync(f); } finally { closeSync(f); }
      if (first) { linkSync(tmp, this.path); unlinkSync(tmp); }
      else renameSync(tmp, this.path);
      this.syncHome();
    } catch {
      try { unlinkSync(tmp); } catch { /* No temporary file remains. */ }
      throw new SafeError("Could not save Messages in secure storage. Check your keychain and disk space.");
    }
  }
  private syncHome() {
    const dir = openSync(this.setup.home, "r");
    try { fsyncSync(dir); } finally { closeSync(dir); }
  }

  // A rename records the relay's acknowledgement before any profile files go.
  // Recovery after that point needs neither the keychain nor a working profile.
  deletion() {
    // A crash between begin and confirm must never turn local removal into a relay request.
    for (const path of [this.removed, this.removing, this.confirmed, this.pending]) {
      const file = lstatSync(path, { throwIfNoEntry: false });
      if (!file) continue;
      this.checkHome();
      if (!file.isFile() || file.uid !== process.getuid?.() || file.mode & 0o077 ||
          file.nlink !== 1 || file.size !== 0) throw invalid();
      if (path === this.removed) return "removed";
      if (path === this.removing) return "removing";
      return path === this.confirmed ? "confirmed" : "pending";
    }
  }
  beginDeletion(local = false) {
    this.checkHome();
    const stage = this.deletion();
    // Asked again after an answer that never came.
    if (!local && stage === "pending") return;
    if (stage) throw invalid();
    const file = openSync(local ? this.removing : this.pending, "wx", 0o600);
    try { fsyncSync(file); } finally { closeSync(file); }
    this.syncHome();
  }
  cancelDeletion() {
    this.checkHome();
    unlinkSync(this.pending);
    this.syncHome();
  }
  confirmDeletion() {
    this.checkHome();
    if (this.deletion() === "removing") renameSync(this.removing, this.removed);
    else renameSync(this.pending, this.confirmed);
    this.syncHome();
  }
  finishDeletion() {
    const stage = this.deletion();
    if (stage !== "confirmed" && stage !== "removed") throw invalid();
    const marker = stage === "removed" ? this.removed : this.confirmed;
    // This directory belongs exclusively to this relay's one Messages profile.
    // Include interrupted writes and any files ARC left beside the profile.
    const home = this.setup.home;
    rmSync(join(home, "inbox"), { recursive: true, force: true });
    rmSync(this.path, { force: true });
    for (const name of readdirSync(home)) {
      const path = join(home, name);
      if (path !== marker) rmSync(path, { recursive: true, force: true });
    }
    this.syncHome();
    unlinkSync(marker);
    this.syncHome();
  }
}
