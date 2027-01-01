import { parseContactLink, validCode } from "../../shared/contactLink.js";
import { createHash } from "node:crypto";
import type { Peer } from "./vault.js";
import type { PeerStore } from "./inbox.js";
import { IdentityDiffers, SafeError, type Session } from "./process.js";
import { sameName } from "./reserved.js";

export { validCode };

export const cannotCheck = "This version of Messages cannot check contacts. Update AgenC and try again.";
export const stillConnecting = "Messages is still connecting. Try again in a moment.";
export const sellerChanged = "This Messages name now belongs to another account.";
export const pausedChat = "This chat is paused. Paste their contact text in Contact details.";
const changedContact = "This contact has a new identity. Check it in Contact details.";
export const staleSeller = "This seller's public contact has changed.";
export type Comparison = { account: string; name: string; code: string; market?: boolean };
export const sellerMismatch = "This account does not match the seller's public entry. Nothing was sent.";
export const contactMismatch = "This account does not match the contact code. Nothing was sent.";
const wrongAccount = "This contact text belongs to another account.";
const waitingForKey = "Waiting for this account's identity. Check again in a moment.";
const invalid = "Paste the complete contact text without changing it.";
// Block the fragment itself, independent of how a browser spells or normalizes
// the host. Decode ASCII escapes here only, never when accepting a contact.
export function containsContact(text: string) {
  const visible = text.replace(/[\t\r\n]/g, "")
    .replace(/%([0-7][\da-f])/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/agenc:/gi, "agenc:");
  return /(?:(?:agenc:|#)[A-Za-z_][A-Za-z0-9_-]{2,31}:|agenc-messages:1:[A-Za-z_][A-Za-z0-9_-]{2,31}:a_[A-Za-z0-9_-]{22}:)[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]/.test(visible);
}

export function readContactText(text: unknown) {
  // A copied link or contact text often brings spaces or line breaks along.
  const pasted = typeof text === "string" && /^[ \r\n]*(\S+)[ \r\n]*$/.exec(text);
  const contact = parseContactLink(pasted ? pasted[1] : text);
  if (!contact) throw new SafeError(invalid);
  return contact;
}

export async function ownCode(session: Session): Promise<string> {
  const result = await session.call("identity").catch(() => { throw new SafeError(stillConnecting); }) as { code?: unknown } | null;
  if (!validCode(result?.code)) throw new SafeError(cannotCheck);
  return result.code;
}

type Call = Session["call"];
type Person = { account?: unknown; is_removed?: unknown; nickname?: unknown; code?: unknown; has_new_identity?: unknown; is_verified?: unknown; safety_number?: unknown };
function sameReport(a: Person | null | undefined, b: Person | null | undefined) {
  if (!a || !b) return a === b;
  return a.account === b.account && a.nickname === b.nickname && a.code === b.code &&
    a.has_new_identity === b.has_new_identity && a.is_verified === b.is_verified &&
    a.safety_number === b.safety_number && a.is_removed === b.is_removed;
}

export const differs = (error: unknown) => (error as { code?: unknown })?.code === "IDENTITY_DIFFERS";

export class ContactMismatch extends IdentityDiffers {
  constructor(readonly account: string, message: string) { super(message); }
}

// ARC enforces the pin even for queued lines. Keep the decision in the sealed
// profile too: a reported code alone is never evidence of a comparison.
export class ContactCodes {
  private readonly active = new Map<string, string>();
  // Stay paused in this session even if secure storage refused a write.
  private readonly paused = new Set<string>();
  constructor(private readonly peers: PeerStore, private readonly signal: AbortSignal) {}

  mismatch(account: string, market = false, message = contactMismatch) {
    this.signal.throwIfAborted();
    const saved = this.peers.get(account);
    // A public entry is only the seller's claim. For somebody who is no contact here yet, a wrong one is refused and
    // leaves nothing behind. It must not shut out the person it names. The next entry is compared anew.
    if (market && !saved && !this.paused.has(account)) return new ContactMismatch(account, sellerMismatch);
    this.active.delete(account);
    this.paused.add(account);
    if (!saved?.codeMismatch) this.peers.set(account, { ...saved, codeMismatch: true });
    return new ContactMismatch(account, market ? sellerMismatch : message);
  }

  held(account: string) {
    return this.paused.has(account) || !!this.peers.get(account)?.codeMismatch;
  }

  // A stale public row has no authority over a local decision. In particular
  // it cannot turn an interrupted personal comparison into a Market contact.
  seller(account: string, code: string) {
    const saved = this.peers.get(account);
    if (saved?.contactCode && (saved.contactCode !== code ||
        (!saved.contactName && !saved.marketName && !saved.pendingMarket)))
      throw new SafeError(staleSeller);
    if (this.held(account)) throw new SafeError(sellerMismatch);
  }

  incomplete(account: string) {
    const saved = this.peers.get(account);
    return !!saved?.contactCode && !saved.contactName && !saved.marketName;
  }

  // Commit only after the name, account, helper and selected chat all agree.
  finish({ account, code, name, market }: Comparison) {
    this.signal.throwIfAborted();
    if (market) this.seller(account, code);
    const saved = this.peers.get(account);
    if (saved?.blocked || saved?.contactCode !== code || this.active.get(account) !== code || this.held(account))
      throw new SafeError("The contact changed. Check again.");
    if (market && (saved.contactName || saved.marketName)) return;
    if (!market && saved.contactName === name) return;
    const updated = { ...saved };
    delete updated.pendingMarket;
    if (market) updated.marketName = name;
    else {
      delete updated.marketName;
      updated.contactName = name;
    }
    this.peers.set(account, updated);
  }

  // A fresh lookup can precede an older local person record.
  observe(account: string, person: Person, market = false, expected = this.peers.get(account)?.contactCode) {
    if (expected && person.code != null && person.code !== expected) throw this.mismatch(account, market);
  }

  // Only definite refusals count as a mismatch. A dropped reply is still uncertain.
  bound(call: Call, account: string, market = false): Call {
    return async (method, params) => {
      try { return await call(method, params); }
      catch (e) {
        if (method !== "expect_identity" && differs(e)) throw this.mismatch(account, market);
        throw e;
      }
    };
  }

  // The pane and agents can overlap. Check the latest decision again immediately
  // before dispatch, including after a long native question.
  allowed(account: string, market = false, comparing?: string) {
    const saved = this.peers.get(account);
    if (this.held(account)) throw this.mismatch(account, market);
    if (this.incomplete(account) && saved?.contactCode !== comparing)
      throw new ContactMismatch(account, "Paste their contact text in Contact details first.");
    if (saved?.contactCode && this.active.get(account) !== saved.contactCode) throw new SafeError(cannotCheck);
  }

  private async direct(call: Call, account: string) {
    const chats = await call("chats");
    if (!Array.isArray(chats)) throw new SafeError(cannotCheck);
    return chats.find(c => c?.with?.person === account) as { id: number; hold: unknown } | undefined;
  }

  // A first expectation can break an existing conversation even when the
  // pasted code is right. Only the person in Contact details can choose that.
  async guardChat(call: Call, account: string, market: boolean, changed?: boolean) {
    const chat = await this.direct(call, account);
    if (!chat) return;
    const moved = changed ?? ((await call("person", { account }) as Person)?.has_new_identity === true);
    if (chat.hold === "identity-differs" || moved || this.peers.get(account)?.replacing) {
      if (market) throw new SafeError(sellerChanged);
      throw new ContactMismatch(account, changedContact);
    }
  }

  private async conflicts(call: Call, account: string, code: string, market: boolean) {
    const first = !this.peers.get(account)?.contactCode;
    const known = await call("person", { account }).catch(() => undefined) as Person | undefined;
    let latest: Person | undefined;
    if (first && known?.code !== code) {
      try { latest = await call("look_up", { account }) as Person; }
      catch (e) {
        if (!differs(e) && known?.code == null) throw e;
      }
    }
    const moved = known?.has_new_identity === true || latest?.has_new_identity === true ||
      (validCode(known?.code) && validCode(latest?.code) && known.code !== latest.code);
    await this.guardChat(call, account, market, moved);
    return first && (latest?.code ?? known?.code ?? code) !== code;
  }

  // A refusal just after accept_identity can leave the right key on a
  // working chat. A second expectation alone would also succeed on a broken one.
  private async canRetry(call: Call, account: string, code: string) {
    const person = await call("person", { account }) as Person;
    if (person?.account !== account || person.is_removed || person.code !== code || person.has_new_identity !== false)
      return false;
    const chat = await this.direct(call, account);
    if (!chat) return true;
    if (chat.hold === "identity-differs") return false;
    const fresh = await call("chat", { chat: chat.id }) as { id?: number; with?: { person?: string }; hold?: unknown };
    return fresh?.id === chat.id && fresh.with?.person === account && fresh.hold !== "identity-differs";
  }

  async expect(call: Call, account: string, code: string, { market = false } = {}) {
    if (market) this.seller(account, code);
    if (this.held(account)) throw this.mismatch(account, market);
    await this.pin(call, account, code, market);
  }

  private async pin(call: Call, account: string, code: string, market: boolean, replaces?: string) {
    if (!validCode(code)) throw new SafeError(cannotCheck);
    if (replaces) await this.guardChat(call, account, market);
    else if (await this.conflicts(call, account, code, market)) throw this.mismatch(account, market);
    let saved = this.peers.get(account);
    if (replaces ? saved?.contactCode !== replaces : saved?.contactCode && saved.contactCode !== code)
      throw this.mismatch(account, market);
    // ARC saves the first expectation even on a conflict. Record the
    // requirement before dispatch so a lost reply cannot downgrade a send.
    if (replaces && !saved?.codeMismatch) {
      // The helper may commit a replacement before the reply or sealed
      // write is lost. Never resume the old comparison on restart.
      this.signal.throwIfAborted();
      saved = { ...saved, codeMismatch: true };
      this.peers.set(account, saved);
      this.active.delete(account);
    } else if (!saved?.contactCode) {
      this.signal.throwIfAborted();
      saved = { ...saved, contactCode: code, ...(market && { pendingMarket: true as const }) };
      this.peers.set(account, saved);
    }
    if (!await this.tryCode(call, account, code, replaces)) {
      if (replaces || !await this.canRetry(call, account, code).catch(() => false) ||
          !await this.tryCode(call, account, code).catch(() => false))
        throw this.mismatch(account, market);
    }
    this.record(account, code, saved);
  }

  private async tryCode(call: Call, account: string, code: string, replaces?: string) {
    try {
      if (await call("expect_identity", { account, code, ...(replaces && { replaces }) }) !== null)
        throw new SafeError(cannotCheck);
      return true;
    } catch (e) {
      this.signal.throwIfAborted();
      if (differs(e)) return false;
      throw new SafeError(cannotCheck);
    }
  }

  // Only an explicit refusal means the held expectation hides the key.
  // Use the unbound call so this read cannot itself change the sealed decision.
  private async lookup(raw: Call, account: string): Promise<Person | null> {
    try {
      const result = await raw("look_up", { account });
      if (!result || typeof result !== "object") throw new SafeError(cannotCheck);
      return result as Person;
    } catch (e) {
      this.signal.throwIfAborted();
      if (differs(e)) return null;
      throw new SafeError(cannotCheck);
    }
  }

  private async replace(raw: Call, account: string, code: string, before: Peer | undefined, reopen: () => Promise<void>) {
    this.signal.throwIfAborted();
    const saved = before?.contactCode;
    const tried = before?.replacing;
    const latest = this.peers.get(account);
    if (latest?.blocked || latest?.contactCode !== saved || latest?.replacing !== tried)
      throw new SafeError("The contact changed. Check again.");
    const third = createHash("sha256").update("AgenC Messages replacement:" + account).digest("base64url");
    if (third === code || third === saved || third === tried) throw new SafeError(cannotCheck);

    // Write the attempt down before the first call. An earlier attempt stays
    // on record until ARC cannot still hold it.
    const paused = { ...latest, codeMismatch: true };
    const pending = { ...paused, replacing: code };
    // A code that replaces itself is accepted, but a chat it closed stays closed. It takes the long way too.
    const direct = saved && saved !== code && !tried;
    this.peers.set(account, tried ? paused : pending);
    this.active.delete(account);
    if (!direct || !await this.tryCode(raw, account, code, saved)) {
      await this.tryCode(raw, account, third);
      for (const held of new Set([saved, tried, code])) {
        if (held) await this.tryCode(raw, account, third, held);
      }
      this.signal.throwIfAborted();
      this.peers.set(account, pending);
      if (!await this.tryCode(raw, account, code, third)) throw this.mismatch(account);
    }

    // A replacement always returns null, even for an obsolete key. Prove
    // the new expectation against the relay before opening or recording it.
    const proof = await this.lookup(raw, account);
    if (!proof || (validCode(proof.code) && proof.code !== code)) {
      if (!await this.tryCode(raw, account, saved ?? third, code)) throw new SafeError(cannotCheck);
      if (saved) {
        // This lookup normally refuses. It restores the rejected person's
        // flags and makes the old incoming lines visible under the saved key.
        const restored = await this.lookup(raw, account);
        if (restored && (restored.account !== account || restored.code !== saved)) throw new SafeError(cannotCheck);
        this.signal.throwIfAborted();
        delete paused.replacing;
        this.peers.set(account, paused);
      }
      throw this.mismatch(account);
    }
    if (proof.account !== account || proof.code !== code || proof.is_removed === true || proof.has_new_identity !== false)
      throw new SafeError(cannotCheck);
    await reopen();
    this.record(account, code, pending);
  }

  private record(account: string, code: string, saved: Peer) {
    this.signal.throwIfAborted();
    const latest = this.peers.get(account);
    if (latest?.blocked || latest?.contactCode !== saved.contactCode || latest?.codeMismatch !== saved.codeMismatch ||
        latest?.replacing !== saved.replacing)
      throw new SafeError("The contact changed. Check again.");
    if (latest?.contactCode !== code || latest?.codeMismatch) {
      const updated = { ...latest, contactCode: code };
      delete updated.codeMismatch;
      delete updated.replacing;
      delete updated.contactName;
      delete updated.marketName;
      delete updated.pendingMarket;
      this.peers.set(account, updated);
    }
    this.paused.delete(account);
    this.active.set(account, code);
  }

  async status(call: Call, account: string, person: Person, comparing?: string) {
    const saved = this.peers.get(account);
    const code = saved?.contactCode;
    const unavailable = person.code !== null && !validCode(person.code);
    if (this.held(account)) return { matched: false, codeMismatch: true, cannotCheck: unavailable };
    if (!code || (this.incomplete(account) && comparing !== code)) return { matched: false, cannotCheck: unavailable };
    if (unavailable) return { matched: false, cannotCheck: true };
    try {
      if ((person.code !== null && person.code !== code) || person.has_new_identity !== false) throw this.mismatch(account);
      // Reassert once per unlock. An older helper must never inherit a check.
      if (this.active.get(account) !== code) await this.expect(call, account, code);
      return { matched: person.code === code };
    } catch (e) {
      return differs(e) ? { matched: false, codeMismatch: true } : { matched: false, cannotCheck: true };
    }
  }

  async check(call: Call, account: string, person: Person, { market = false, opening = false, comparing }: { market?: boolean; opening?: boolean; comparing?: string } = {}) {
    if (person.account !== account || person.is_removed === true) throw new SafeError(wrongAccount);
    const result = await this.status(call, account, person, comparing);
    if (result.codeMismatch) throw this.mismatch(account, market);
    // ARC can pin an account before the devices meet. A null code is
    // pending. Allow that handshake but wait for the key before sending.
    if (!result.matched && this.peers.get(account)?.contactCode) {
      if (result.cannotCheck) throw new SafeError(cannotCheck);
      if (!opening) throw new SafeError(waitingForKey);
    }
    this.allowed(account, market, comparing);
    return result.matched && !!this.peers.get(account)?.contactName;
  }

  // ARC refuses the lookup once the relay shows another key.
  private async unchanged(call: Call, account: string, saved: string) {
    try {
      const latest = await call("look_up", { account }) as Person;
      return latest?.account === account && latest.code === saved;
    } catch (e) {
      if (differs(e)) return false;
      throw e;
    }
  }

  // Only Contact details can supply a displayed chat and reopen it.
  async decide(raw: Call, account: string, displayed: {
      safety: string; changed: boolean; closedForIdentity?: boolean; reopen(): Promise<void>;
    } | undefined, pasted: string | undefined, current: () => boolean, opening?: "existing" | (() => Promise<void>)) {
    const call = this.bound(raw, account);
    const before = this.peers.get(account);
    const saved = before?.contactCode;
    if (pasted === undefined) {
      const person = await call("person", { account }) as Person;
      if (!current() || person?.account !== account || person.is_removed === true ||
          person.has_new_identity !== displayed?.changed || (person.safety_number ?? "") !== displayed?.safety)
        throw new SafeError("The contact changed. Check again.");
      if (displayed?.closedForIdentity) throw new SafeError(contactMismatch);
      if (!displayed?.changed || !displayed.safety || saved || this.held(account))
        throw new SafeError("Paste their new contact text first.");
      await call("accept_identity", { account });
      return;
    }

    const contact = readContactText(pasted);
    // New conversation may repeat a simple check, never replace a key, reopen
    // closed history or turn a Market comparison into a personal one.
    const existing = opening === "existing";
    if (existing && (before?.marketName || before?.pendingMarket || before?.replacing || (saved && saved !== contact.code)))
      throw new ContactMismatch(account, pausedChat);
    const resolve = async () => {
      if (typeof opening === "function") await opening();
      const found = await call("find_person", { nickname: contact.name }) as Person;
      if (found?.account !== account) throw this.mismatch(account, false, wrongAccount);
      // The lookup itself can change the local key, flags and safety number.
      const lookup = displayed || existing ? await this.lookup(raw, account) : undefined;
      const person = await call("person", { account }) as Person;
      if (!current() || person?.account !== account || person.is_removed === true)
        throw new SafeError("The contact changed. Check again.");
      if (!sameName(person.nickname, contact.name)) throw this.mismatch(account, false, wrongAccount);
      if (person.code !== null && !validCode(person.code)) throw new SafeError(cannotCheck);
      if (lookup) {
        if (lookup.account !== account || lookup.is_removed === true ||
            (lookup.nickname !== undefined && !sameName(lookup.nickname, contact.name)))
          throw this.mismatch(account, false, wrongAccount);
        if (lookup.code !== contact.code) throw this.mismatch(account, false, existing ? pausedChat : contactMismatch);
      } else if (lookup === null) {
        if (!before?.replacing && contact.code === saved) throw this.mismatch(account);
      } else {
        // Preserve the single correction of a failed first meeting.
        if (opening && person.code !== null && (person.code !== contact.code || person.has_new_identity !== false))
          throw this.mismatch(account);
        if (!saved || person.code !== saved) this.observe(account, person, false, contact.code);
      }
      return { lookup, person };
    };

    const first = await resolve();
    if (existing && (!first.lookup || first.lookup.has_new_identity === true ||
        first.person.has_new_identity !== false || first.person.code !== contact.code))
      throw new ContactMismatch(account, pausedChat);
    const replacing = displayed && (first.lookup === null || first.lookup?.has_new_identity === true ||
      first.person.has_new_identity === true || displayed.changed || displayed.closedForIdentity || before?.replacing);
    const correcting = !displayed && !existing && (saved ? saved !== contact.code : opening && this.held(account));
    if (correcting && saved && await this.unchanged(raw, account, saved)) throw this.mismatch(account);
    if (replacing || correcting) {
      const confirmed = await this.peers.confirmReplacement?.(account, contact.name, this.signal);
      if (confirmed === false) throw new SafeError(""); // Cancel leaves the form alone.
      if (!confirmed || !current()) throw new SafeError("The contact changed. Check again.");
      const second = await resolve();
      if (!current() || (displayed && (!sameReport(first.lookup, second.lookup) || !sameReport(first.person, second.person))))
        throw new SafeError("The contact changed. Check again.");
    }
    if (replacing) await this.replace(raw, account, contact.code, before, displayed.reopen);
    else await this.pin(call, account, contact.code, false, correcting ? saved : undefined);
  }
}
