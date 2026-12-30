/**
 * When the bot's services may be on offer.
 *
 * The marketplace leaves a service on offer until its seller's own transaction takes it off, and a Grok computer falls
 * asleep about a minute after the bot's last answer, without a word to its programs. So a service has to be off before
 * that. It is on offer only while a bot waits for work, and 20 seconds after that it goes. The wallet service holds each
 * word from here for a few seconds only and then takes the services off by itself, also when this process is gone.
 */
import { messagesRestricted } from "../money-policy.js";
import type { Amount, BotContext, LimitsInput, LimitsView } from "../contract.js";
import { withOrders } from "../owner/limits.js";
import { moneyComesIn } from "../words.js";
import type { Own, Service } from "./services.js";
import { ofBot, readOwn } from "./services.js";

/** A bot that waits calls again right after an answer. This long after its last call it is taken to be gone. */
export const GRACE_MS = 20_000;
/** How long one word to the wallet service holds, and how long before its end it is said again. */
export const WORD_SECS = 28, AGAIN_MS = 10_000;
const BEAT_MS = 1_000;

export type Away = "nobody" | "limits" | "busy" | "money";
export interface Reason { why: Away; text: string }

/** Taking an order, delivering it and coming off offer: a few fees of the network, in lamports. */
const ORDER_FEES = 50_000n;
const cents = (units: string) => Math.ceil(Number(units) / 10_000);

/** Why no order for this service could be taken now. Null: one could. */
export function whyAway(service: Pick<Service, "deposit" | "asleep">, now: { here: boolean; limits: LimitsView | null; own: Own }): Reason | null {
  const { limits, own } = now;
  const work = limits?.limits?.work;
  if (limits?.state !== "on" || !limits.left) return { why: "limits",
    text: limits?.state === "ended" ? "The limits are used up or over, so no order can be taken." : "No limits are set, so the bot may not take orders alone." };
  if (!work?.kinds.includes("service")) return { why: "limits", text: "The limits do not include orders for the bot's own services." };
  if (limits.left.jobs < 1) return { why: "limits", text: "The number of jobs in the limits is used up." };
  const deposit = cents(service.deposit.units);
  if (deposit > work.perJobCents || deposit > limits.left.riskCents) return { why: "limits", text: "The deposit for an order is above the limits." };
  if (BigInt(limits.left.networkLamports) < ORDER_FEES) return { why: "limits", text: "The network cost in the limits is nearly used up." };
  if (own.usdc && BigInt(own.usdc.units) < BigInt(service.deposit.units))
    return { why: "money", text: `The bot's wallet has too little USDC for the deposit of an order. ${moneyComesIn()}` };
  if (own.bot.earn.needsMoney) return { why: "money", text: `The bot's wallet has too little SOL to take an order. ${moneyComesIn()}` };
  // Its orders wait anyway, so neither a job in hand nor an empty chat takes it off.
  if (service.asleep) return null;
  // The wallet service says "working" until every buyer paid. Only a job in hand keeps the next order away.
  if (own.bot.earn.heldChosenJob) return { why: "busy", text: "The bot has a job in hand and takes the next order after it." };
  if (!now.here) return { why: "nobody", text: "No bot waits for orders. It is on offer again when a bot starts waiting." };
  return null;
}

/** The limits that are missing for an order with this deposit to be taken alone. Undefined: what holds is enough. */
export async function missingLimits(ctx: BotContext, own: Own, deposit: Amount): Promise<LimitsInput | undefined> {
  const limits = await ctx.limits();
  return whyAway({ deposit, asleep: false }, { here: true, limits, own })?.why === "limits" ? withOrders(limits, ctx.now(), cents(deposit.units)) : undefined;
}

export interface Shop {
  /** True while a bot waits for work, and shortly after. */
  here(): boolean;
  /** Services are on offer, as far as the wallet service was told. */
  readonly open: boolean;
  /** Takes off now what was put on offer from here. It goes back on by itself once a bot waits. */
  close(): Promise<void>;
  /** Looks no more. The wallet service ends the last word by itself. */
  stop(): void;
}

export function openShop(ctx: BotContext): Shop {
  /** What the wallet service was told last, and until when that holds. */
  let told: { offers: string; until: number } | null = null;
  /** The wallet service said that something changed: a service, a job, the limits. */
  let changed = false;
  let looking = false;
  let notBefore = 0;
  const here = () => {
    const seen = ctx.presence.seen();
    const ago = seen === null ? Infinity : ctx.now() - seen;
    // A clock that was set back says nothing about who is here.
    return ago >= 0 && ago < GRACE_MS;
  };
  const say = async (seconds: number, offers: string[] = []) => {
    // A grant can arrive after look() began or before wake() closes a previous lease.
    if (messagesRestricted(ctx.paths)) { told = null; return; }
    told = seconds ? { offers: offers.join(" "), until: ctx.now() + seconds * 1000 } : null;
    await ofBot(ctx.wallet, "earn.attend", { seconds, ...(seconds && { offers }) });
  };
  async function look(): Promise<void> {
    if (messagesRestricted(ctx.paths)) { told = null; return; }
    if (!here()) return void (told && await say(0));
    const fading = told !== null && told.until - ctx.now() <= AGAIN_MS;
    if (told && !fading && !changed) return;
    changed = false;
    const own = await readOwn(ctx);
    if (!own.follows) return;
    const wanted = own.services.filter(row => row.state !== "retired" && row.state !== "paused");
    const limits = wanted.length ? await ctx.limits() : null;
    const able = wanted.filter(row => whyAway(row, { here: here(), limits, own }) === null).map(row => row.offerId);
    if (!able.length) return void (told && await say(0));
    if (fading || told?.offers !== able.join(" ")) await say(WORD_SECS, able);
  }
  const timer = setInterval(() => {
    if (looking || ctx.now() < notBefore) return;
    looking = true;
    void look().catch(error => {
      // The last word ends by itself. Look again a little later, not every second.
      told = null;
      changed = true;
      notBefore = ctx.now() + 5_000;
      ctx.log(`services: ${(error as Error)?.message}`);
    }).finally(() => { looking = false; });
  }, BEAT_MS);
  timer.unref?.();
  const deaf = ctx.onWallet(() => { changed = true; });
  const stop = () => { clearInterval(timer); deaf(); };
  ctx.signal.addEventListener("abort", stop, { once: true });
  return { here, stop, get open() { return told !== null; }, async close() { if (told) await say(0); } };
}
