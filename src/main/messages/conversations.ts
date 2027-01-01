import type { BrowserWindow } from "electron";
import type { ConversationControls } from "./managed.js";
import type { ConversationState } from "./conversationView.js";
import { peerBudget } from "./agentContext.js";
import { sameIdentity, type MessageIdentity } from "./agentTools.js";

// The host alone knows turn provenance and enforces Ask across the session.
// A tool argument, UI setting, caller label or model promise cannot attest it.
export interface IdleBinding {
  goal: string;
  reply(prompt: string, signal: AbortSignal): Promise<string>;
  display(text: string, idlePaused?: boolean): void;
}
export interface CoreConfirmation {
  current(): boolean;
  // The successor checks before starting and again at delivery.
  resume?(content: string, allowed: (delivering?: boolean) => boolean): void;
}
export interface MessageGrantPolicy {
  limitCore?(id: string, signal: AbortSignal, callId?: string): Promise<CoreConfirmation>;
  coreReady?(id: string): boolean;
  handingOver?(id: string): boolean;
  revokeCore?(id?: string): void;
  idle?(id: string, agent: string): IdleBinding | undefined;
  canGrant?(sessionId: string, agent: string): boolean;
  turn?(sessionId: string, agent: string): string | undefined;
  restrictToAsk(sessionId: string, agent: string): Promise<boolean>;
  valid(sessionId: string, agent: string): boolean;
  paused?(sessionId: string, text: string): void;
  stopped?(sessionId: string, agent: string): void;
}

type EmptyWaits = { turn: string; count: number; ms: number };

export type Grant = {
  waits?: EmptyWaits;
  sessionId: string;
  agent: string;
  label: string;
  stopId: number;
  parent: BrowserWindow;
  contact: string;
  pin: MessageIdentity;
  cursor: number;
  idle?: IdleBinding;
  automatic?: number;
  peerBytes?: number;
  pauseReason?: string;
  pending?: { texts: string[]; cursor: number; readNotice?: string };
  away?: { from: "peer" | "me"; text: string }[];
  history?: { from: "peer" | "me"; text: string }[];
  controller: AbortController;
};
type Operation = { controller: AbortController; pin?: MessageIdentity; done: Promise<void> };

export const remaining = (g: Grant) => peerBudget - (g.peerBytes ?? 0);
export const idlePaused = (g: Grant) => !!g.pauseReason || (g.automatic ?? 0) >= 50 || remaining(g) <= 0;
const movedOn = "This conversation goes on in another chat with an agent.";
const reasons = {
  turns: "after 50 turns without you",
  bytes: "at the 100,000-byte reading limit",
  long: "because a message exceeds 4,000 bytes",
  backlog: "because too many messages are waiting for you to check in Messages",
};

export function contactTitle(pin: MessageIdentity & { display?: string }) {
  if (pin.contactName) return "@" + pin.contactName;
  if (pin.display) return pin.display;
  return pin.name && /^[A-Za-z_][A-Za-z0-9_-]{0,31}$/.test(pin.name)
    ? "@" + pin.name : /^a_[A-Za-z0-9_-]{22}$/.test(pin.peer) ? pin.peer : "this contact";
}

export class Conversations implements ConversationControls {
  readonly grants = new Map<string, Grant>();
  // Only skips the opening question. No message or read permission survives a wait.
  readonly previews = new Map<string, { turn: string; agent: string; contact: string; pin?: MessageIdentity; waits?: EmptyWaits }>();
  // Keep the first delivery revocable until the limited runtime receives it.
  // Share this message has only this pin and never creates a grant.
  readonly pendingShares = new Map<string, MessageIdentity>();
  readonly running = new Map<string, Operation>();
  // Only the owner's Stop button sets this. A block, pause or lock has its own outcome.
  readonly stoppedByOwner = new Set<string>();
  private nextStopId = 0;
  private readonly paused = new Map<string, ConversationState>();
  // Keep the most recent source for the native disclosure only.
  private readonly shared = new Map<string, string>();
  // The shell keeps an idle reply until the next turn. Its Block button
  // still means that same peer if Stop has since ended the permission.
  readonly lastReply = new Map<string, {account:string; chat:number}>();
  changed?: () => void;
  starting?: (id: string, owner?: boolean) => void;
  incoming?: (peer: string, chat: number, unread?: number, newest?: string, lastPeer?: () => Promise<number>) => boolean;
  interrupt?: () => void;

  constructor(private readonly policy: MessageGrantPolicy | undefined,
      private readonly getShell: () => BrowserWindow | null) {}

  get busy() {
    if (this.running.size) return true;
    for (const {sessionId,agent} of this.grants.values()) if (this.policy?.turn?.(sessionId,agent)) return true;
    return false;
  }

  begin(id: string, controller: AbortController, pin?: MessageIdentity) {
    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    const work = { controller, pin, done, finish };
    this.running.set(id, work);
    return work;
  }

  compared(peer: string) {
    for (const { pin } of this.grants.values()) if (pin.peer === peer && pin.verified) return true;
    return false;
  }

  source(id: string) { return this.shared.get(id); }
  received(id: string, pin: MessageIdentity) {
    // The name can belong to somebody else by the next question.
    this.shared.set(id, pin.peer);
  }

  suspend() {
    this.previews.clear();
    this.interrupt?.();
    // A replacement process cannot recheck the account after reconnect.
    for (const id of this.pendingShares.keys()) this.revoke(id);
    // Drop open questions. An allowed conversation rests and goes on: every later
    // operation checks both account identities and the safety number again.
    for (const [id, work] of this.running) if (!this.grants.has(id)) work.controller.abort();
    // The interrupted draft may have spent the last turn or byte.
    for (const grant of this.grants.values()) this.hold(grant);
  }

  valid(id: string, agent: string): boolean {
    try { return this.policy?.valid(id, agent) === true; }
    catch { return false; }
  }

  active(id: string, agent: string): boolean {
    const grant = this.grants.get(id);
    if (!grant || grant.agent !== agent) return false;
    if (grant.parent !== this.getShell() || grant.parent.isDestroyed() || !this.valid(id, agent)) {
      this.revoke(id);
      return false;
    }
    return this.grants.get(id) === grant && !grant.controller.signal.aborted;
  }

  openChats() {
    return Array.from(this.grants.values(), ({ pin: { owner, peer, chat } }) => ({ owner, peer, chat }));
  }

  add(grant: Omit<Grant, "stopId">, sent = false) {
    // The chat allowed last gets this contact's lines. An older one ends as with Stop,
    // so a reply it is still writing is never sent.
    for (const [id, older] of this.grants) {
      const { pin, label } = older;
      if (id === grant.sessionId || pin.peer !== grant.pin.peer || pin.chat !== grant.pin.chat) continue;
      // A new send samples the end of the chat after the question. Keep
      // the earlier boundary and any already charged, undispatched batch.
      // A Share has its own exact preview and cursor. Never copy history.
      if (sent && sameIdentity(pin, grant.pin) && this.active(id, older.agent)) {
        grant.cursor = older.cursor;
        grant.pending = older.pending;
      }
      this.revoke(id);
      this.pause(id, pin, label, movedOn);
    }
    this.paused.delete(grant.sessionId);
    this.grants.set(grant.sessionId, { ...grant, stopId: ++this.nextStopId });
    this.changed?.();
  }

  // A pause leaves the original pin and Stop button in place. Only the
  // trusted composer can reset both counters, even on a receive-only grant.
  hold(g: Grant, why?: keyof typeof reasons) {
    if (g.pauseReason || this.grants.get(g.sessionId) !== g) return;
    if (!why && !idlePaused(g)) return;
    const name = contactTitle(g.pin);
    const reason = reasons[why ?? (remaining(g) <= 0 ? "bytes" : "turns")];
    g.pauseReason = "I paused with " + name + " " + reason + ". Write in the agent chat to resume.";
    this.showPause(g.sessionId, g.pauseReason);
    this.changed?.();
  }

  resume(g: Grant) {
    g.peerBytes = g.automatic = 0;
    if (!g.pauseReason) return;
    g.pauseReason = undefined;
    this.showPause(g.sessionId, "");
    this.changed?.();
  }

  private showPause(id: string, text: string) {
    try { this.policy?.paused?.(id, text); } catch { /* The shell may already be closing. */ }
  }

  notifyStopped(id: string, agent: string) {
    try { this.policy?.stopped?.(id, agent); } catch { /* Already revoked locally. */ }
  }

  revoke(id: string) {
    this.previews.delete(id);
    this.policy?.revokeCore?.(id);
    const grant = this.grants.get(id);
    this.grants.delete(id);
    this.pendingShares.delete(id);
    this.running.get(id)?.controller.abort();
    grant?.controller.abort();
    if (grant) {
      grant.pending = grant.history = grant.away = undefined;
      if (grant.pauseReason) this.showPause(id, "");
      this.notifyStopped(id, grant.agent);
    }
    if (this.paused.delete(id) || grant) this.changed?.();
  }

  pause(id: string, pin: MessageIdentity, agent: string, reason: string) {
    if (this.grants.has(id)) return;
    this.paused.set(id, { account: pin.peer, chat: pin.chat, agent, paused: reason, stopId: ++this.nextStopId });
    this.changed?.();
  }

  close(id: string) {
    this.revoke(id);
    this.stoppedByOwner.delete(id);
    this.shared.delete(id);
    this.lastReply.delete(id);
  }

  async lock() {
    this.policy?.revokeCore?.();
    const pending = Array.from(this.running.values(), work => work.done);
    this.lastReply.clear();
    this.previews.clear();
    this.pendingShares.clear();
    this.interrupt?.();
    for (const id of new Set([...this.running.keys(), ...this.grants.keys(), ...this.paused.keys()])) this.revoke(id);
    await Promise.all(pending);
  }

  target(id: string) {
    const reply = this.lastReply.get(id);
    const pin = this.grants.get(id)?.pin;
    if (reply && (reply.account !== pin?.peer || reply.chat !== pin.chat)) return reply;
    return pin ? { account: pin.peer, chat: pin.chat, title: contactTitle(pin) } : this.paused.get(id);
  }

  // Cancel the call, including an idle draft, without cancelling the
  // permission. Only a confirmed Block stops the conversation.
  async beforeBlock(account: string) {
    const calls = [...this.running.values()].filter(work => !work.pin || work.pin.peer === account);
    for (const work of calls) work.controller.abort();
    await Promise.all(calls.map(work => work.done));
  }

  stop(account: string, chat: number, stopId?: number) {
    // A block revokes every session for this contact. A Stop button is
    // scoped to its displayed row, even across a grant replacement.
    if (stopId === undefined) for (const [id, { pin }] of this.previews) {
      if (!pin || pin.peer === account) this.previews.delete(id);
    }
    if (stopId === undefined) for (const [id,pin] of this.pendingShares) {
      if (pin.peer === account) this.revoke(id);
    }
    if (stopId === undefined) for (const [id, work] of this.running) {
      // Also cancel a question which has not yet resolved the contact.
      if (!work.pin || work.pin.peer === account) {
        this.policy?.revokeCore?.(id);
        work.controller.abort();
      }
    }
    for (const [id, grant] of this.grants) {
      if (grant.pin.peer === account &&
          (stopId === undefined || (grant.pin.chat === chat && grant.stopId === stopId))) {
        // An idle grant can also end between turns. With no live call or
        // turn, a later request still needs a fresh review by the person.
        if (stopId !== undefined && (this.running.has(id) || this.policy?.turn?.(id, grant.agent)))
          this.stoppedByOwner.add(id);
        this.revoke(id);
      }
    }
    for (const [id, state] of this.paused) {
      if (state.account === account &&
          (stopId === undefined || (state.chat === chat && state.stopId === stopId))) this.revoke(id);
    }
  }

  view(inbox: Parameters<ConversationControls["view"]>[0]): ConversationState[] {
    const result: ConversationState[] = [];
    const current = inbox.current;
    // The display name may be a local label. A checked chat reports the
    // name the person compared and any newer public name separately.
    const changed = (pin: MessageIdentity) =>
      pin.owner !== inbox.account || !inbox.contacts.some(c => c.chat === pin.chat && c.account === pin.peer) ||
      (current?.chat === pin.chat && (current.account !== pin.peer || current.changed || current.request ||
        current.codeMismatch || (pin.checked && !current.checked) ||
        pin.contactName?.toLowerCase() !== current.contactName?.toLowerCase() ||
        (current.contactName && pin.name?.toLowerCase() !== (current.renamed ?? current.contactName).toLowerCase()) ||
        current.safety !== pin.safety || (pin.verified && !current.verified)));
    for (const [id, { pin }] of this.previews) if (pin && changed(pin)) this.previews.delete(id);
    for (const [id, pin] of this.pendingShares) if (!this.grants.has(id) && changed(pin)) this.revoke(id);
    for (const [id, grant] of this.grants) {
      const { pin, label, agent, stopId } = grant;
      if (changed(pin)) {
        this.revoke(id);
      } else if (this.active(id, agent)) {
        result.push({ account: pin.peer, chat: pin.chat, agent: label, stopId, idle: !!grant.idle,
          ...(grant.pauseReason && { idlePaused: true, pauseReason: grant.pauseReason }) });
      }
    }
    // An older chat's note is true only while the newer chat it speaks of goes on.
    return result.concat([...this.paused.values()].filter(note => note.paused !== movedOn ||
      result.some(row => row.account === note.account && row.chat === note.chat)));
  }
}
