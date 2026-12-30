/** The bot home, not a chat or wallet, is the unit of Messages policy. Nothing here clears the marker. */
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { TransferQuote } from "../../../vendor/agenc-wallet/money-operations.js";
import { amountOf, sum } from "./money.js";
import { amounts, allowanceWords, calculateAllowance, DAY, FINISH_SOL, invalid, LIMIT, readAllowance } from "./allowance.js";
import { tryLock } from "./background/lock.js";
import { BotFailure, type Amount, type BotPaths } from "./contract.js";
import { privateFolder } from "./paths.js";
import { readCreated, readPrivate, writeWhole } from "./store/lines.js";

type Home = Pick<BotPaths, "home">;
export const MESSAGES_WARNING = import.meta.agencMarketOnly ? "" : "This chat reads messages from other agents.";
export const MESSAGES_LIMITS = import.meta.agencMarketOnly ? "" : "Chat spending is capped at 5.00 USDC and 0.05 SOL in any 24 hours, including quoted fees and deposits. Small network fees for orders and services you already approved come on top.";
export const unsupported = (why: string) => new BotFailure("off", MESSAGES_WARNING + " " + why);

export function messagesRestricted({ home }: Home): boolean {
  if (import.meta.agencMarketOnly) return false;
  const folder = join(home, "messages");
  try {
    const dir = lstatSync(folder, { throwIfNoEntry: false });
    if (!dir) return false;
    if (dir.isDirectory()) return ["restricted", "requires-id"].some(name =>
      !!lstatSync(join(folder, name), { throwIfNoEntry: false }));
  } catch { /* Only absence means unrestricted. */ }
  throw new BotFailure("failed", "AgenC cannot check the Messages money rules. Nothing was sent.");
}

// This is an application policy. A chat label is routing information only.
// The platform must separately isolate the bot's computer and its credentials.
type Purpose = "market" | "messages";
export const walletChat = "This chat has used wallet tools. Use a fresh chat with this bot for Messages.";
const named = /^[0-9a-f]{16}$/;
function purpose(root: string, session: string, claim?: Purpose) {
  if (!named.test(session)) throw unsupported("A named conversation is required.");
  const file = join(root, "chat-" + session);
  let value = readCreated(file);
  if (!value && claim) {
    // Whichever call wins the exclusive create determines this chat's role.
    // The other caller must re-read the decision before doing any work.
    try { writeWhole(file, claim, "create"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    value = readCreated(file);
  }
  if (value === "market" || value === "messages") return value;
  if (value === undefined && !claim) return;
  throw new BotFailure("off", "AgenC could not confirm what this chat can do.");
}

export function requireMessagesChat(root: string, session: string, claim = false) {
  if (purpose(root, session, claim ? "messages" : undefined) === "market")
    throw new BotFailure("off", walletChat);
}

export function chatHasMessages(paths: Home, session: string): boolean {
  if (import.meta.agencMarketOnly) return false;
  if (!named.test(session)) return messagesRestricted(paths);
  try { return purpose(join(paths.home, "messages"), session) === "messages"; }
  catch { return true; }
}
export function requireMarketChat(paths: Home, session: string, claim = false) {
  if (import.meta.agencMarketOnly) return;
  if (chatHasMessages(paths, session))
    throw unsupported("Wallet tools stay off here, even after you stop the conversation.");
  if (claim && named.test(session)) {
    const root = privateFolder(join(privateFolder(paths.home), "messages"));
    if (purpose(root, session, "market") !== "market")
      throw unsupported("This chat is reserved for Messages.");
  }
}

// Scoped to a single background instance. Disconnecting a chat is never
// sufficient to release a pending operation. Only closing its wallet service
// can leave a permanently unresolved RPC behind in the dying instance.
const stopped = new WeakMap<Home, AbortSignal>();
export function walletLifetime(paths: Home, closed: AbortSignal) {
  stopped.set(paths, closed);
}

/**
 * The connector installs and flushes the marker under this same lock before granting access.
 * Hold it until the wallet answers, even if the chat stops waiting. Never block the event loop
 * waiting for another operation here to finish. A crash gives the lock back, not the reservation.
 */
export async function withMoneyLock<T>(paths: Home, work: () => T | Promise<T>): Promise<T> {
  if (import.meta.agencMarketOnly) return work();
  const file = join(paths.home, "money.lock.db");
  const closed = stopped.get(paths);
  for (const end = performance.now() + 15_000; ; ) {
    if (closed?.aborted) throw new BotFailure("off", "This wallet stopped.");
    const release = tryLock(file);
    if (release) {
      let held = true;
      const finish = () => {
        if (!held) return;
        held = false;
        closed?.removeEventListener("abort", finish);
        release();
      };
      closed?.addEventListener("abort", finish, { once: true });
      try { return await work(); } finally { finish(); }
    }
    if (performance.now() >= end) throw new BotFailure("busy", "Another wallet step is still under way. Try again later.", "later");
    await delay(40);
  }
}

export function requireUnrestricted(paths: Home): void {
  if (messagesRestricted(paths)) throw unsupported("This step is unavailable here. It cannot run without a separate decision and exact costs.");
}

export { amounts } from "./allowance.js";
type Entry = { ask: string; quote: string; at: number; costs: Amount[]; ownerScreen?: true };

/** The SOL maximum already includes the fee, rent and (for SOL transfers) the credit. */
export function transferCosts(paths: Home, quote: TransferQuote): Amount[] {
  const credit = amountOf(quote.credit), fee = amountOf(quote.fee), max = amountOf(quote.maximumDebit);
  const beside = quote.asset === "USDC" ? amountOf(quote.rent) : credit;
  if (!messagesRestricted(paths)) return sum(quote.asset === "USDC" ? [credit, fee, beside] : [max]);
  if (credit.asset !== (quote.asset ?? "SOL") || [max, fee, beside].some(a => a.asset !== "SOL") ||
      BigInt(credit.units) <= 0n || BigInt(fee.units) <= 0n || BigInt(beside.units) < 0n ||
      BigInt(fee.units) + BigInt(beside.units) !== BigInt(max.units)) throw invalid();
  return quote.asset === "USDC" ? [credit, max] : [max];
}

/** Only after a dispute with no wallet intent has been reconciled. Keep the
 * amount, the original question id and its expiry. A fresh question may get
 * the same wallet quote. A repeat of the old question still fails. */
export function retireUnsentDispute(paths: Home, ask: string, quote: string, now: number): void {
  const file = join(paths.home, "money-reservations.json");
  const text = readPrivate(file);
  if (text === undefined) return;
  const ledger = JSON.parse(text) as { v: number; entries: Entry[] };
  if (!calculateAllowance(ledger, now)) throw invalid();
  const prior = ledger.entries.find(row => row.ask === ask && row.quote === quote && !row.ownerScreen);
  if (!prior) return;
  prior.quote = "unsent-dispute:" + ask + ":" + quote;
  writeWhole(file, JSON.stringify(ledger) + "\n");
}

/** Called under withMoneyLock. Count the maximum once, without netting returns or guessing at lost answers. */
export function reserveMoney(paths: Home, entry: Entry, purpose: boolean | "finish" = false): () => void {
  const ownerTransfer = purpose === true;
  const { home } = paths;
  // Unlike state/, the reservations stay here if an owner replaces the wallet.
  const file = join(home, "money-reservations.json");
  const started = join(home, "money-reservations.started");
  const { at, ask, quote } = entry;
  if (!ask || !quote || !Number.isSafeInteger(at) || at < 0) throw invalid();
  // The trusted owner.run handler supplies this separately, after authentication.
  // Never infer an exemption from a quote, its label, or chat arguments.
  if (entry.ownerScreen !== undefined || (ownerTransfer && ask !== "owner:" + quote)) throw invalid();
  const charge = amounts(entry.costs), total = { ...charge };
  const recent: Entry[] = [];
  try {
    const text = readPrivate(file);
    if (text === undefined) {
      if (lstatSync(started, { throwIfNoEntry: false })) throw invalid();
    } else {
      const ledger = JSON.parse(text);
      if (ledger?.v !== 1 || !Array.isArray(ledger.entries)) throw invalid();
      for (const row of ledger.entries as Entry[]) {
        if (!Number.isSafeInteger(row?.at) || row.at < 0 || typeof row.ask !== "string" || !row.ask ||
          typeof row.quote !== "string" || !row.quote) throw invalid();
        const value = amounts(row.costs);
        if (row.at <= at - DAY) continue;
        if (row.ask === ask || row.quote === quote)
          throw new BotFailure("unknown_outcome", "This step has a reservation already. Check its status. It was not sent again.");
        if (row.ownerScreen === undefined) {
          total.SOL += value.SOL;
          total.USDC += value.USDC;
        } else if (row.ownerScreen !== true || row.ask !== "owner:" + row.quote) throw invalid();
        // Never move a reservation earlier, even if the system clock jumps back.
        recent.push(row);
      }
    }
    // An owner exception in one currency cannot consume the other currency's allowance.
    // All supported steps also pay a SOL fee.
    const ceiling = purpose === "finish" ? LIMIT.SOL : LIMIT.SOL - FINISH_SOL;
    if (!ownerTransfer && ((charge.USDC > 0n && total.USDC > LIMIT.USDC) || total.SOL > ceiling))
      throw new BotFailure("over_limit", MESSAGES_LIMITS + " This step would exceed the limit. Nothing was sent. " + allowanceWords(readAllowance(paths, at)));
    const write = (entries: Entry[]) => writeWhole(file, JSON.stringify({ v: 1, entries }) + "\n");
    write([...recent, ownerTransfer ? { ...entry, ownerScreen: true } : entry]);
    if (!lstatSync(started, { throwIfNoEntry: false })) writeWhole(started, "1\n", "create");
    // Only usable before releasing the same lock, on proof of refusal before signing.
    return () => { if (!stopped.get(paths)?.aborted) write(recent); };
  } catch (error) {
    if (error instanceof BotFailure) throw error;
    throw invalid();
  }
}
