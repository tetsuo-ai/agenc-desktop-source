import type { PeerStore } from "./inbox.js";
import { IdentityDiffers, SafeError, type Session } from "./process.js";
import { isReservedName, sameName } from "./reserved.js";

export const cannotCheck = "This version of Messages cannot check contacts. Update AgenC and try again.";
export const stillConnecting = "Messages is still connecting. Try again in a moment.";
export const staleSeller = "This seller's public contact has changed.";
export type Comparison = { account: string; name: string; code: string; market?: boolean };
export const sellerMismatch = "This account does not match the seller's public entry. Nothing was sent.";
export const contactMismatch = "This account does not match the contact code. Nothing was sent.";
const wrongAccount = "This contact text belongs to another account.";
const waitingForKey = "Waiting for this account's identity. Check again in a moment.";
const invalid = "Paste the complete contact text without changing it.";
const codePattern = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
export const validCode = (code: unknown): code is string => typeof code === "string" && codePattern.test(code);
export const containsContact = (text: string) =>
  /(?:agenc:[A-Za-z_][A-Za-z0-9_-]{2,31}:|agenc-messages:1:[A-Za-z_][A-Za-z0-9_-]{2,31}:a_[A-Za-z0-9_-]{22}:)[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]/.test(text);

export function readContactText(text: unknown) {
  const match = typeof text === "string" &&
    /^[ \r\n]*agenc:([A-Za-z_][A-Za-z0-9_-]{2,31}):([A-Za-z0-9_-]{43})[ \r\n]*$/.exec(text);
  if (!match || isReservedName(match[1]!) || !validCode(match[2])) throw new SafeError(invalid);
  return { name: match[1]!, code: match[2] };
}

export async function ownCode(session: Session): Promise<string> {
  const result = await session.call("identity").catch(() => { throw new SafeError(stillConnecting); }) as { code?: unknown } | null;
  if (!validCode(result?.code)) throw new SafeError(cannotCheck);
  return result.code;
}

type Call = Session["call"];
type Person = { account?: unknown; is_removed?: unknown; nickname?: unknown; code?: unknown; has_new_identity?: unknown; safety_number?: unknown };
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
        if (differs(e)) throw this.mismatch(account, market);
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

  // ARC keeps the first code it is told, also a wrong one, and gives up the running conversation for it. The right text
  // cannot bring that back. So compare here first, with the key ARC holds and else with the one the relay shows now.
  // Without an answer from either, ARC is told nothing.
  private async conflicts(call: Call, account: string, code: string) {
    const known = await call("person", { account }).catch(() => undefined) as Person | undefined;
    if (known?.code === code) return false;
    let latest: Person | undefined;
    try { latest = await call("look_up", { account }) as Person; }
    catch (e) {
      if (!differs(e) && known?.code == null) throw e;
    }
    return (latest?.code ?? known?.code ?? code) !== code;
  }

  async expect(call: Call, account: string, code: string, { market = false } = {}) {
    if (market) this.seller(account, code);
    if (this.held(account)) throw this.mismatch(account, market);
    await this.pin(call, account, code, market);
  }

  private async pin(call: Call, account: string, code: string, market: boolean, replaces?: string) {
    if (!validCode(code)) throw new SafeError(cannotCheck);
    if (!replaces && !this.peers.get(account)?.contactCode && await this.conflicts(call, account, code))
      throw this.mismatch(account, market);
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
    try {
      if (await call("expect_identity", { account, code, ...(replaces && { replaces }) }) !== null)
        throw new SafeError(cannotCheck);
    } catch (e) {
      this.signal.throwIfAborted();
      if (differs(e)) throw this.mismatch(account, market);
      throw new SafeError(cannotCheck);
    }
    this.signal.throwIfAborted();
    const latest = this.peers.get(account);
    if (latest?.blocked || latest?.contactCode !== saved?.contactCode || latest?.codeMismatch !== saved?.codeMismatch)
      throw new SafeError("The contact changed. Check again.");
    if (latest?.contactCode !== code || latest?.codeMismatch) {
      const updated = { ...latest, contactCode: code };
      delete updated.codeMismatch;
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

  // Only an explicit native decision can replace a pin. Outside Contact
  // details, require a matching current key and no conversation on both reads.
  async decide(call: Call, account: string, displayed: { safety: string; changed: boolean; closedForIdentity?: boolean } | undefined,
      pasted: string | undefined, current: () => boolean, stillNew?: () => Promise<void>) {
    const contact = pasted === undefined ? undefined : readContactText(pasted);
    const saved = this.peers.get(account)?.contactCode;
    const resolve = async () => {
      if (stillNew) await stillNew();
      if (contact) {
        const found = await call("find_person", { nickname: contact.name }) as Person;
        if (found?.account !== account || found.is_removed === true ||
            (found.nickname !== undefined && !sameName(found.nickname, contact.name)))
          throw this.mismatch(account, false, wrongAccount);
        // The helper may still have the old key, but never accept a third one.
        if (stillNew || !saved || found.code !== saved) this.observe(account, found, false, contact.code);
      }
      const person = await call("person", { account }) as Person;
      if (!current() || person?.account !== account || person.is_removed === true ||
          (displayed && !(displayed.closedForIdentity && saved && contact?.code === saved) &&
           (person.has_new_identity !== displayed.changed || (person.safety_number ?? "") !== displayed.safety)))
        throw new SafeError("The contact changed. Check again.");
      if (contact) {
        if (!sameName(person.nickname, contact.name)) throw this.mismatch(account, false, wrongAccount);
        if (person.code !== null && !validCode(person.code)) throw new SafeError(cannotCheck);
        // After a refused code the helper knows no key. It compares the new one itself before anything is sent.
        if (stillNew && person.code !== null && (person.code !== contact.code || person.has_new_identity !== false))
          throw this.mismatch(account);
        if (!saved || person.code !== saved) this.observe(account, person, false, contact.code);
      }
      return person;
    };
    const person = await resolve();
    if (contact) {
      // The directory can reject a first paste before ARC has a pin.
      // Require the same consent without inventing a key to replace.
      if (saved ? saved !== contact.code : stillNew && this.held(account)) {
        // A new code needs a new key. While the relay still shows the saved one, the pasted text is wrong. ARC would
        // give up the running conversation for it, and the right text could not bring it back.
        if (saved && await this.unchanged(call, account, saved)) throw this.mismatch(account);
        if (!await this.peers.confirmReplacement?.(account, contact.name, this.signal) || !current())
          throw new SafeError("Contact unchanged.");
        await resolve();
        // Only this decision can supply the old code.
        // Never release the old chat's waiting lines with accept_identity.
        await this.pin(call, account, contact.code, false, saved);
        return true;
      }
      if (person.code === null && displayed?.changed && !displayed.closedForIdentity)
        throw new SafeError(waitingForKey);
      await this.pin(call, account, contact.code, false);
      if (displayed?.closedForIdentity) return true;
    } else {
      if (displayed?.closedForIdentity) throw new SafeError(contactMismatch);
      if (!displayed?.changed || !displayed.safety || saved || this.held(account))
        throw new SafeError("Paste their new contact text first.");
    }
    if (displayed?.changed && !displayed.closedForIdentity && current()) {
      if (contact) {
        const after = await call("person", { account }) as Person;
        if (after?.account !== account || after.code !== contact.code) throw this.mismatch(account);
        if (!after.has_new_identity) return false;
        if (!current() || after.safety_number !== displayed.safety || !displayed.safety) throw new SafeError(waitingForKey);
      }
      await call("accept_identity", { account });
    }
    return false;
  }
}
