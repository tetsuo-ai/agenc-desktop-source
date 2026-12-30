/** One picture from every part. A module that cannot answer leaves its lines empty, it never stops the others. */
import { readAllowance } from "../allowance.js";
import { messagesRestricted } from "../money-policy.js";
import type { WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import type { AskBook, BotContext, BotModule, BotPaths, BotStatus, EventStore, PaidEvent, SpentEvent } from "../contract.js";
import { amountOf, sum, words, worth } from "../money.js";
import { backupNeed, readBackupNote } from "../owner/backups.js";
import { moneyBeside } from "../owner/beside.js";
import { owedMoney } from "../owner/owed.js";
import { Home } from "../owner/home.js";
import { screenAnswers } from "../owner/windows.js";
import { plain, SENT_OUT } from "../words.js";

import { lastBalance as last } from "./balanceReading.js";

/** Whoever asks may have sent money a moment ago. So the balance is read anew, at most this often. */
const FRESH_MS = 10_000;
/** On a slow connection the figures from before are better than none. */
const LATE_MS = 8_000;

/** Money that the person had sent out of the bot's wallet, from the notes of that step (owner/chat.ts). */
const sentOut = (events: EventStore): BotStatus["paid"] => events.last("step", 200).flatMap(({ key, what, state, at, ref }) => {
  const [, amount, to] = state === "done" && key.startsWith("step:send:") ? SENT_OUT.exec(what) ?? [] : [];
  return amount && to ? [{ way: "sent" as const, title: `money out to ${to}`, amount, at, ...(ref && { signature: ref }) }] : [];
});

/** From the finalized receipts and those notes alone, so a payment can be found here also when its one notice went into another chat. */
function lastPayments(events: EventStore, limit = 5): BotStatus["paid"] {
  const row = (way: "received" | "sent") => (event: PaidEvent & { at: number } | SpentEvent & { at: number }) =>
    ({ way, title: plain(event.title, 120), amount: words(event.amount), at: event.paidAt ?? event.at,
      ...(event.task && { task: event.task }), signature: event.signature, slot: event.slot });
  return [...events.last("paid", limit).map(row("received")), ...events.last("spent", limit).map(row("sent")), ...sentOut(events)]
    .sort((a, b) => b.at - a.at).slice(0, limit);
}

/**
 * The wallet service keeps a balance for two minutes and reads USDC only when it is asked for it. Null in its answer is
 * "not read", never "nothing". `anew`: somebody asked about the money itself.
 */
async function overviewOf(ctx: BotContext, anew: boolean): Promise<{ view: WalletOverview | null; late: boolean }> {
  const before = last.get(ctx), began = ctx.now(), again = !anew && before !== undefined && began - before.at < FRESH_MS;
  const known = (view: WalletOverview | undefined, at: number) => { if (!again) last.set(ctx, { at, ...(view && { view }) }); };
  const read = ctx.reader.call("overview", again ? {} : { fresh: true }).then(view => { known(view, ctx.now()); return view; }, () => { known(before?.view, began); return null; });
  const inTime = Promise.race([read, new Promise<undefined>(resolve => { setTimeout(resolve, LATE_MS, undefined).unref(); })]);
  if (!again) last.set(ctx, { ...before, at: began, reading: inTime });
  const view = await inTime;
  if (view) return { view, late: false };
  const old = before?.view ?? await ctx.reader.call("overview", { localOnly: true }).catch(() => null);
  // Not in time is another thing than no answer: the network may be slow, and then the rest of the status is as good as ever.
  return view === undefined ? { view: old, late: true } : { view: old && { ...old, offline: true }, late: false };
}

export async function collectStatus({ version, newer, paths, network, setup, ready, ctx, modules, asks, events, anew = false, goes = () => false }: {
  version: string; newer?: string | undefined; paths: BotPaths; network: BotStatus["network"]; setup: boolean; ready: boolean; ctx: BotContext | null;
  modules: readonly BotModule[]; asks: AskBook; events: EventStore; anew?: boolean;
  /** Whether a yes to this request is being carried out right now. Then it waits for nobody, also while the book still has it open (chat.ts). */
  goes?: (id: string) => boolean;
}): Promise<BotStatus> {
  const home = new Home(paths);
  const note = setup && !messagesRestricted(paths) ? readBackupNote(home) : null;
  const open = () => asks.list("open").filter(({ id }) => !goes(id)).map(({ id, kind, title, until }) => ({ id, kind, title, until }));
  const pending = () => { const rows = [...asks.list("open").filter(({ id }) => goes(id)), ...asks.list("approved"), ...asks.list("unknown")].map(({ id, kind, title }) => ({ id, kind, title })); return rows.length ? rows : undefined; };
  const status: BotStatus = {
    version, ...(newer && { newerVersion: newer }), setup, ...(ctx?.chat && { wallet: ctx.bot }), ready, offline: false, network, purse: null, limits: null, jobs: [], orders: [], services: [],
    asks: open(), pending: pending(),
    paid: [], deposits: [],
    backup: note && { file: note.file, madeAt: note.madeAt, safe: note.confirmedAt !== null, older: false },
    screen: await screenAnswers(home),
  };
  if (!ctx && messagesRestricted(paths)) {
    status.messages = true;
    status.backup = null;
    status.messageAllowance = readAllowance(paths, Date.now());
  }
  if (!ctx) {
    status.paid = lastPayments(events);
    return status;
  }
  const read = async () => {
    const [limits, ...parts] = await Promise.all([
      ctx.limits().catch(() => null),
      ...modules.map(module => Promise.resolve(module.status?.(ctx)).catch((error): Partial<BotStatus> => { ctx.log(`${module.name} status: ${error?.message}`); return {}; })),
    ]);
    return { limits, parts };
  };
  const going = status.pending ?? [], [{ view: overview, late }, first] = await Promise.all([overviewOf(ctx, anew), read()]);
  if (overview) try { moneyBeside(ctx, overview, "status"); owedMoney(ctx, overview, "status"); } catch (error) { ctx.log(`money beside the bot's: ${(error as Error)?.message}`); }
  // One of these can have asked for something just now, and what was on its way can have ended meanwhile.
  Object.assign(status, { asks: open(), pending: pending() });
  // The balance takes seconds. A step that ended in them is over in the jobs and orders too, or they ask for a decision that was made.
  const { limits, parts } = going.every(({ id }) => status.pending?.some(row => row.id === id)) ? first : await read();
  status.limits = limits;
  const bot = overview?.agents.find(row => row.id === ctx.agentId);
  status.offline = !overview || (!late && overview.offline);
  if (late) status.balanceLate = true;
  if (messagesRestricted(paths)) {
    status.messages = true;
    status.backup = null;
    status.messageAllowance = readAllowance(paths, ctx.now());
    if (status.limits?.state !== "off") status.limits = null;
  }
  if (status.backup) {
    const need = backupNeed(note, overview);
    status.backup.safe = need === "good" || (need === "unconfirmed" && !!ctx.chat && "only when the person has both, its file and its code");
    status.backup.older = need === "older";
  }
  const solWorth = bot && worth(bot.balance);
  if (bot) status.purse = {
    known: bot.balanceKnown, sol: words(amountOf(bot.balance)), ...(solWorth && { solWorth }), usdc: bot.usdcBalance ? words(amountOf(bot.usdcBalance)) : null,
    heldSol: words(amountOf(bot.held)), heldUsdc: bot.usdcHeld ? words(amountOf(bot.usdcHeld)) : "0.00 USDC",
  };
  status.deposits = sum(parts.flatMap(part => part?.deposits ?? []));
  for (const part of parts) {
    if (!part) continue;
    if (part.registered !== undefined) status.registered = part.registered;
    status.jobs.push(...part.jobs ?? []);
    status.orders.push(...part.orders ?? []);
    status.services.push(...part.services ?? []);
  }
  // A receipt can finalize while another module is still reading. Match only the settled task.
  status.paid = lastPayments(events);
  if (status.jobs.length) {
    const received = new Set(events.last("paid", 20).map(row => row.task).filter(Boolean));
    status.jobs = status.jobs.filter(job => !job.task || !received.has(job.task));
  }
  return status;
}
