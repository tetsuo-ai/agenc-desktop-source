/** What is going on, in one answer. Reads only. */
import type { BotContext, BotModule, BotStatus, ToolAnswer } from "../contract.js";
import type { WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import { z } from "zod";
import { centsWords, shortSol, solRead, sumWords } from "../money.js";
import { allowanceWords } from "../allowance.js";
import { MESSAGES_LIMITS, MESSAGES_WARNING } from "../money-policy.js";
import { inRun, offerRoutine, ROUTINE, routineRuns } from "../routine.js";
import { howToAnswer, inChat, KEEP_WAITING, NOT_READ, OTHERS_WORDS, PAID_SOON, quoted, short, TO_BEGIN, toBegin, TO_DECIDE, when, WITH_BUYER } from "../words.js";
import { mayBeOrdered } from "../sell/module.js";
import { hasWork, openOrder } from "../work/module.js";
import { registrationStake, workReadiness } from "../work/asks.js";

export const NOT_SET_UP = "AgenC has no wallet on this computer yet. You can browse jobs and services. The first call of any other market tool makes one by itself.";
/** For whoever only looks. The first message of a chat starts it. */
export const NOT_RUNNING = "AgenC is set up. It starts with the next message.";

export function notSetUp(): ToolAnswer {
  return { ok: true, text: NOT_SET_UP, data: { setup: false } };
}

const madeBy = (what: string) => inChat() ? "market_wallet with action backup makes one: a file and its code, both for the person here in the chat." : `${what} is made on the page Backup of the AgenC screen.`;
const many = (count: number, one: string, more = one + "s") => `${count} ${count === 1 ? one : more}`;

// Only the panel overview carries marketplace stake. Zero can mean the read failed.
function paidWorkOf(ctx: BotContext, now: BotStatus, view?: WalletOverview | null) {
  const earn = view?.agents.find(agent => agent.id === ctx.agentId && ctx.bot && agent.address === ctx.bot)?.earn;
  const stake = registrationStake(earn?.setAside);
  const manual = earn ? earn.enabled && earn.chooseOpenJobs === true && !earn.retired : null;
  const state = earn ? workReadiness(earn) : "unknown";
  // The local switch can still be pending while the panel shows a running worker.
  const readiness = state === "ready" && (!now.registered || view?.offline)
    ? "unknown" : state;
  return { stake, manual, readiness };
}
type PaidWork = ReturnType<typeof paidWorkOf>;

function paidWorkWords(work?: PaidWork): string {
  const stake = work?.stake ? `Registration stake: ${work.stake}.` : "Registration stake unknown.";
  const manual = work?.manual == null ? "" : work.manual ? " Manual work is on." : " Manual work is off.";
  const state = {
    ready: "Ready to check a named job. Each claim needs approval.",
    starting: "Setup is pending.",
    busy: "The worker is busy.",
    problem: "The wallet reported a problem. The worker is not ready.",
    retired: "The worker has stopped for good.",
    off: "The worker is not ready.",
    unknown: "Worker readiness is unknown.",
  }[work?.readiness ?? "unknown"];
  return `${stake}${manual} ${state}`;
}

/**
 * A text for a phone is cut at its end, so what cannot wait and what the person has to do come first and the lists last.
 * `offer`: the question about a routine, always whole. `order`: the task of one that waits for a service that stays on offer during a sleep, false when none does, null when the marketplace did not answer, left out by whoever did not ask it. `unsaid`: notices that go out with this very answer. A routine asks this first, and says nothing when nothing is new. `run`: this is one, so it is not sent to wait for orders or to look for jobs. `late`: whether what others did meanwhile was not read in time, left out where nothing waits for others or nobody looked for it.
 */
export function statusWords(now: BotStatus & { paidWork?: PaidWork }, at = Date.now(), unsaid = 0, order?: string | false | null, offer = "", run = false, late?: boolean): string {
  if (!import.meta.agencMarketOnly && now.messages) {
    const rule = MESSAGES_WARNING + " " + MESSAGES_LIMITS + " " + allowanceWords(now.messageAllowance) + " " + (run
      ? "This routine can report updates only. Do not spend or take work."
      : "Every payment needs its own question. Check the recipient, amount and fees before you answer.");
    if (!now.setup) return rule + " Wallet setup is unavailable in this chat.";
    return short([rule, ...(!now.ready || now.offline ? ["Some information may be out of date."] : []),
      ...(now.purse?.known ? [`Balance: ${now.purse.sol} and ${now.purse.usdc ?? "USDC unknown"}.`] : []),
      paidWorkWords(now.paidWork),
      ...(order ? ["A buyer is waiting on task " + order + ". " + (run
        ? "Tell the person. This routine cannot take the job."
        : "Review only this task with the person. Ask before taking it. If it is gone, leave it there.")] :
        order === null ? ["Could not check new orders. Try again when online."] : []),
      ...now.services.slice(0, 3).map(service => quoted(service.name, 50) + " (" + service.state + ")"),
      ...now.jobs.map(job => `${quoted(job.title)} (${job.state})${job.deliverBy ? " due " + when(job.deliverBy) : ""}`),
      ...now.orders.map(order => `${quoted(order.title)} (${order.state})`),
      ...now.asks.map(ask => `Waiting: ${ask.title} (${ask.id})`),
      ...(now.pending ?? []).map(ask => `Pending: ${ask.title}. Do not repeat it.`),
      ...now.paid.slice(0, 3).map(row => `Payment ${row.way}: ${row.amount} for ${quoted(row.title)}.`),
    ].join("\n"), STATUS_TEXT);
  }
  if (!now.setup) return NOT_SET_UP;
  const lines: string[] = [];
  if (!now.ready) lines.push("AgenC is starting. Ask again in a few seconds.");
  // Only when nothing was answered at all. What is known is said, and what is not is named.
  else if (now.offline && late !== false) lines.push("The marketplace cannot be reached right now. These figures may be old.");
  else if (now.offline) lines.push("The balance could not be read right now, so it may be from before. What others did meanwhile is read.");
  else if (now.balanceLate) lines.push("The balance is still being read, so it may be from before. Ask for market_status once more when the person wants to know it exactly.");
  // Minutes and hours are the same in every time zone.
  const due = now.jobs.find(job => job.deliverBy !== null && job.deliverBy > at);
  const reminder = due?.finishBy && due.finishBy > at && due.finishBy < due.deliverBy!;
  const finish = reminder ? due.finishBy : due?.deliverBy;
  const minutes = finish ? Math.floor((finish - at) / 60_000) : 0;
  // With changes to do the deposit is back already: it came with the first delivery.
  if (due && finish) lines.push(`${quoted(due.title)} is in hand and not handed in. ${reminder ? `Delivery is due ${when(due.deliverBy!)}. To leave time to send it or return the job, finish` : "That has to happen"} within ${minutes > 180 ? many(Math.floor(minutes / 60), "hour") : many(Math.max(1, minutes), "minute")}, by ${
    when(finish)}, or its pay ${due.deposit ? "and its deposit " : ""}can be lost. ${due.atWork ? `A conversation is at work on it. If that is this one, go on now: call market_work with action read and job ${due.job}, then hand it in. AgenC never sends it twice, also when an answer was lost.`
    : `${!due.deposit ? "Do it" : `${now.limits?.state === "on" ? "The limits allow it and its" : "Its"} deposit is paid, so do it`} before you answer: call market_work with action read and job ${due.job}.`}`);
  const { pending = [] } = now;
  if (pending.length) lines.push(`On its way after a yes: ${pending.slice(0, 3).map(ask => ask.title).join(", ")}${pending.length > 3 ? " and more" : ""}. The network has not said yet how ${pending.length === 1 ? "it" : "they"} ended. AgenC looks it up and sends nothing twice. Do not repeat it. Ask for market_status again in a minute.`);
  const toRead = now.orders.filter(order => order.state.startsWith(TO_DECIDE));
  if (toRead.length) lines.push(`${toRead.length === 1 ? `${quoted(toRead[0]!.title, 40)} is` : `${toRead.length} orders are`} delivered and not decided. ${inChat() ? `Read it before you answer, and tell the person what came: market_buy with action read and order ${toRead[0]!.order}.` : `Look now: market_buy with action read and order ${toRead[0]!.order}.`}${
    toRead[0]!.until ? ` Without a decision it is paid by itself on ${when(toRead[0]!.until)}.` : ""}`);
  const soon = now.jobs.filter(job => job.state === PAID_SOON), inHand = now.jobs.filter(job => job.state !== PAID_SOON);
  if (soon.length) lines.push(`Paid, and the network still confirms it: ${soon.map(job => quoted(job.title, 40) + (job.pay && `, ${job.pay}`)).join("; ")}. Ask for market_status once more before you answer, its notice with the time is here then. If it says this again, tell the person so.`);
  const unseen = now.services.filter(row => row.look), whose = `An order for ${unseen.length === 1 ? quoted(unseen[0]!.name) : "a service of the bot"}`;
  // A service that is there only while a bot waits hardly ever has one. For that alone nobody is sent to ask again.
  const likely = unseen.some(row => !row.waits);
  if (now.ready && (!now.offline || late === false) && !now.jobs.some(job => job.busy)) {
    // By its address: an order that its buyer took back in the meantime must not become a search for some other job.
    if (unseen.length && order) lines.push(`${whose} waits, its buyer has paid. That is work in hand, so do it before you answer: call market_work with action take and task ${order}. If it is gone, take no other job for it.`);
    else if (likely && order === null) lines.push(`${whose} may have come meanwhile, but the marketplace did not answer. Ask for market_status once more before you answer. If it says this again, tell the person so and start no other job.`);
    else if (likely && order === undefined) lines.push(`${whose} may have come meanwhile. This command does not ask the marketplace, market_status does.`);
    else if (late && !soon.length) lines.push(NOT_READ);
    else if (!(unseen.length && order === null) && !unsaid && !toRead.length && !soon.length && !now.asks.length && !pending.length) lines.push("Nothing new.");
  }
  // What paying a delivery costs comes with the look at it (buy/desk.ts). Named here too it was asked about twice.
  const asks = inChat() && toRead.length ? now.asks.filter(ask => ask.kind !== "pay") : now.asks;
  if (asks.length) lines.push(`${many(asks.length, "request")} ${asks.length === 1 ? "waits" : "wait"} for a yes${
    inChat() ? `: ${asks.slice(0, 3).map(ask => `${ask.title} (${ask.id})`).join(", ")}${asks.length > 3 ? " and more" : ""}.` : ` on the AgenC screen.${now.screen ? " It is open." : ""}`} ${howToAnswer()}`);
  const offered = now.services.slice(0, 3);
  // In the chat a routine looks for orders where one service stays on offer. Nobody is held here for the others then.
  const wait = !run && offered.some(row => row.waits) && !(inChat() && now.services.some(row => row.stays));
  if (offered.length) lines.push(`Services: ${offered.map(row => `${quoted(row.name)} (${row.state})`).join(", ")}.${wait ? " " + KEEP_WAITING : ""}`);
  if (now.purse?.known) {
    const none = inChat() && Number.parseFloat(now.purse.heldUsdc) === 0 && Number.parseFloat(now.purse.heldSol) === 0, held = none ? "" : ` Held for orders: ${now.purse.heldUsdc} and ${shortSol(now.purse.heldSol)}.`;
    lines.push(`The bot's wallet has ${now.purse.usdc ? now.purse.usdc + " and " : ""}${solRead(now.purse)}${now.purse.usdc ? "" : ". The USDC could not be read right now"}.${held}${inChat() ? "" : " Money goes in and out on the page Money of the AgenC screen."}`);
    // Not where the person's own money waits to come over: nobody has to send any.
    const lacks = now.asks.some(ask => ask.kind === "gather") ? "" : inChat() ? toBegin(now.purse) : /^0(\.0+)? SOL$/.test(now.purse.sol) ? `Without SOL the bot can neither take a paid job nor order. ${TO_BEGIN}` : "";
    if (lacks) lines.push(lacks);
    if (now.deposits.length) lines.push(`Deposits out for jobs in hand: ${sumWords(now.deposits)}.`);
  }
  // An empty wallet needs none, and the person has other things to hear first.
  const empty = inChat() && now.purse?.known === true && Number.parseFloat(now.purse.sol) === 0 && Number.parseFloat(now.purse.usdc ?? "0") === 0;
  if (now.backup === null) { if (!empty) lines.push(inChat() ? `There is no backup of this wallet yet. ${madeBy("It")}` : `There is no backup yet. If this computer is deleted, the money is gone. ${madeBy("It")}`); }
  else if (now.backup.older) lines.push(`The backup is older than the newest wallet or service. ${madeBy("A new one")}`);
  // In the chat nobody can say that it is, so each one is named once, the next day (owner/keeping.ts).
  else if (!now.backup.safe && !inChat()) lines.push(`The backup is not safe on another device yet. When the person asks for it, attach this file here: ${now.backup.file}`);
  const { limits, state, left, endedBy } = now.limits ?? {};
  if (state === "on" && limits && left) {
    const parts = [
      limits.work && `${many(left.jobs, "more job")}, up to ${centsWords(left.riskCents)} at risk`,
      limits.buy && `${many(left.orders, "more order")}, up to ${centsWords(left.spendCents)}`,
    ].filter(Boolean);
    lines.push(`The limits hold until ${when(limits.until)}: ${parts.join("; ") || "nothing"}.${now.limits?.note ? ` ${now.limits.note}` : ""}`);
  } else if (state === "ended") lines.push(`The limits ended (${endedBy === "time" ? "the time is over" : "used up"}). Nothing new is started.`);
  else if (state === "off") lines.push(`${now.limits?.note ?? "No limits are set."} ${inChat() ? "The bot asks before it spends." : "Every job and every order waits for a yes on the AgenC screen."}`);
  if (now.registered === false && !run && !inChat()) lines.push("The bot may not take paid jobs yet. If the person wants it to, market_work with action next asks for it.");
  else if (now.registered) lines.push("The bot is registered for paid work.");
  for (const row of now.paid.slice(0, 3)) lines.push(`Payment ${row.way}: ${row.amount} for ${quoted(row.title)}, ${when(row.at)}.`);
  if (inHand.length) lines.push(`Jobs in hand: ${inHand.slice(0, 3).map(job => `${quoted(job.title)} (${job.state}${job.next && job !== due ? `: ${job.next}` : ""})`).join(", ")}${inHand.length > 3 ? " and more" : ""}.`);
  if (now.orders.length) lines.push(`Orders: ${now.orders.slice(0, 3).map(order =>
    `${quoted(order.title)} (${order.state}${order.delivery && order.until ? `, delivery due ${when(order.until)}` : ""})`).join(", ")}${now.orders.length > 3 ? " and more" : ""}.`);
  return short(lines.join("\n"), STATUS_TEXT - offer.length) + offer;
}
/** So long the status waits for the marketplace. A slow answer is none, the rest of the status is known here. */
const LOOK_MS = 12_000;
const orLate = <T, L>(work: Promise<T>, late: L): Promise<T | L> => Promise.race([work, new Promise<L>(resolve => { setTimeout(resolve, LOOK_MS, late).unref(); })]);
/** Room for the three last payments and for the sentence about waiting beside everything else. */
const STATUS_TEXT = 2_000;

export const status: BotModule = {
  name: "status",
  tools: [{
    name: "market_status", readOnly: true, maxText: STATUS_TEXT,
    input: { routine: z.boolean().optional().describe("true only in a run of a routine.") },
    description: "What AgenC is doing here, in one answer: new payments, the job in hand with the time left, deliveries to look at, what waits for a yes, the bot's wallet, limits, services. Ask this first in a routine, in a new conversation, and whenever you do not know what the person speaks of. " +
      "You sleep when nobody writes, and AgenC does nothing then. An answer asks you once to offer a routine, never offer one by yourself. " +
      "Set it up only after the person's yes or when they want one, for example every 2 hours, with this instruction, their language put in: " + ROUTINE,
    async run(ctx, { routine }, call) {
      if (routine) routineRuns(ctx, call.session);
      // Only the marketplace knows of an order that came while nobody looked. On one connection whoever asks later waits longer, so this goes out beside the rest.
      const looked = () => openOrder(ctx).then(task => task ?? false, () => null), wanted = async () => !hasWork(ctx) && await mayBeOrdered(ctx);
      const beside = await wanted().catch(() => false) ? looked() : undefined;
      // What others did comes first so the balance includes any payment booked with it.
      const late = await orLate(ctx.news().then(out => out ? false : undefined, () => true), true);
      const now: BotStatus & { paidWork?: PaidWork } = { ...await ctx.status() };
      if (!import.meta.agencMarketOnly && now.messages && now.setup) {
        // The shared status keeps only the balance. Use the wallet's cached panel read, never a setup quote.
        const view = now.ready && !now.offline && !now.balanceLate
          ? await orLate(ctx.reader.call("overview", {}).catch(() => null), null) : null;
        now.paidWork = paidWorkOf(ctx, now, view);
        if (now.paidWork.manual === null || view?.offline) delete now.registered;
        else if (now.paidWork.readiness !== "ready" && now.paidWork.readiness !== "unknown" && now.registered)
          now.registered = false;
      }
      // Somebody else has the next step, and nothing waits for the person.
      const looks = !now.asks.length && (now.orders.some(row => row.out) || now.jobs.some(job => job.state === WITH_BUYER));
      // Beside a job in hand no other is taken.
      const order = now.jobs.some(job => job.busy) || !now.services.some(row => row.look) ? false : await orLate(beside ?? looked(), null);
      return { ok: true, text: statusWords(now, ctx.now(), ctx.notices.unsaid(), order, looks ? offerRoutine(ctx, call.session) : "", inRun(ctx, call.session), late), data: { about: OTHERS_WORDS, ...now, ...(order && { order_waits: order }) } };
    },
  }],
};
