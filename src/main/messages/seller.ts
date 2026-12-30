import { sellerForName, stillListed, type Seller } from "../market/marketContacts.js";
import { untilStopped, type MessageAccess, type MessageReview } from "./agentTools.js";
import { differs, type ContactCodes } from "./contactCode.js";
import { sameName } from "./reserved.js";
import type { Session } from "./process.js";
import type { PublicContact } from "./publicContact.js";
import type { Identity } from "./vault.js";

export const unavailableSeller = "The seller’s Messages name could not be confirmed.";
export class SellerUnavailable extends Error {}

export const sellerChanged = "This Messages name now belongs to another account.";
export const sellerBlocked = "You blocked this contact.";

// Update the current sealed profile synchronously. A refusal outlives the
// turn. The ten starts are shared across chats and survive a restart.
export function marketStart(profile: Identity, save: (next: Identity) => void, refusalKey: string,
    action: "check" | "reserve" | "refuse") {
  const refused = profile.marketRefusals ?? [];
  if (!Array.isArray(refused) || refused.includes(refusalKey)) return false;
  if (action === "refuse") {
    save({ ...profile, marketRefusals: [...refused, refusalKey] });
    return true;
  }
  const day = Math.floor(Date.now() / 86_400_000);
  const count = profile.marketStarts;
  if (count !== undefined && (!Number.isSafeInteger(count?.day) || count.day > day ||
      !Number.isSafeInteger(count.used) || count.used < 0)) return false;
  const used = count?.day === day ? count.used : 0;
  if (used >= 10) return false;
  if (action === "reserve") save({ ...profile, marketStarts: { day, used: used + 1 } });
  return true;
}

export async function sellerMatches(call: Session["call"], { name, account, code }: PublicContact, codes: ContactCodes) {
  codes.seller(account, code);
  const found = await call("find_person", { nickname: name }).catch(error => {
    if (differs(error)) throw codes.mismatch(account, true);
    return null;
  }) as { account?: unknown; nickname?: unknown; code?: unknown; is_removed?: unknown } | null;
  codes.seller(account, code);
  if (typeof found?.account !== "string") return; // No answer is distinct from a confirmed change.
  if (found.is_removed === true) return false;
  if (found.account === account) codes.observe(account, found, true, code);
  return found.account === account && (found.nickname === undefined || sameName(found.nickname, name));
}

export async function checkSellerCode(call: Session["call"], codes: ContactCodes, seller: PublicContact) {
  const { name, account, code } = seller;
  await codes.expect(call, account, code, { market: true });
  const lookup = await call("look_up", { account }) as { account?: string; nickname?: string; is_removed?: boolean };
  if (lookup.is_removed === true || lookup.account !== account || (lookup.nickname !== undefined && !sameName(lookup.nickname, name))) throw new SellerUnavailable();
  codes.seller(account, code);
  codes.observe(account, lookup, true);
  const person = await call("person", { account }) as { account?: string; nickname?: string };
  if (person.account !== account || !sameName(person.nickname, name)) throw new SellerUnavailable();
  codes.seller(account, code);
  await codes.check(call, account, person, { market: true, opening: true, comparing: code });
}

// Only the exact native preview can authorize adding a contact. The ordinary
// send checks pin the chat and safety number afterwards, before any text leaves.
export async function startSeller(seller: Seller, text: string, context: {
  codes: ContactCodes; checked: boolean; call: Session["call"]; review: MessageReview; access: MessageAccess; signal: AbortSignal;
  active(): Promise<boolean>; current(): boolean; owner: string; existing?: number;
}) {
  const { call, review, access, signal, active, current, owner, existing } = context;
  const { name, account } = seller;
  const valid = () => current() && sellerForName(name) === seller;
  if (!valid() || !access.marketStart?.("check")) return;
  const status = await call("status") as { status?: string; has_chats?: boolean };
  if (status.status !== "online" || status.has_chats !== true || !valid()) return;
  if (!await untilStopped(signal, review({ account, text, verified: false, checked: context.checked }, signal))) return;
  if (!current() || !await active() || !current()) return;
  if (sellerForName(name) !== seller) throw new SellerUnavailable();
  const mine = await call("account") as { id?: string; is_removed?: boolean };
  if (mine.id !== owner || mine.is_removed !== false) return;
  if (!await sellerMatches(call, seller, context.codes)) throw new SellerUnavailable();
  if (!await untilStopped(signal, stillListed(seller))) throw new SellerUnavailable();
  await checkSellerCode(call, context.codes, seller);
  // Charge before dispatch. A lost open_chat reply can still have created a request.
  if (!await active() || !valid() || !access.marketStart("reserve")) return;
  context.codes.allowed(account, true, seller.code);
  const chat = existing ?? (await call("open_chat", { person: account }) as { chat: number }).chat;
  if (!Number.isSafeInteger(chat) || !valid()) return;
  return { chat, text };
}
