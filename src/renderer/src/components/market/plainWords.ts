// Plain words for figures the wallet gives in raw units: lengths of time in
// seconds, the parties of a transfer by address, a capability mask.
import type { Money, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { receiptAmount } from "../../../../shared/market.js";
import { usdcWork } from "../../../../shared/usdcWork.js";
import { marketDollars } from "../../market.js";
import { capabilityWords } from "./sellerAmounts.js";

const UNITS: ReadonlyArray<readonly [number, string]> = [[86_400, "day"], [3_600, "hour"], [60, "minute"]];

/** A moment in the person's own time, in plain words: "Dec 2, 2:11 PM", with the year only when it is not this year. */
export function whenWords(ms: number, now: number = Date.now()): string {
  const date = new Date(ms);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleString("en-US", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" as const }), hour: "numeric", minute: "2-digit" });
}

/** A length of time in seconds as the largest whole unit: "24 hours", "1 hour", "30 minutes", "2 days". */
export function durationWords(secs: number): string {
  if (secs < 60) return "less than a minute";
  const whole = Math.round(secs);
  for (const [size, unit] of UNITS) {
    if (whole > 0 && whole % size === 0) {
      const count = whole / size;
      // One day reads in hours, the way a review window is usually said.
      if (unit === "day" && count === 1) return "24 hours";
      return `${count} ${unit}${count === 1 ? "" : "s"}`;
    }
  }
  return `${whole} seconds`;
}

/** "Starts in less than a minute" or "starts within 5 minutes". */
export function withinWords(secs: number): string {
  return `${secs < 60 ? "in" : "within"} ${durationWords(secs)}`;
}

/** Who an address in a worker's transfer is, in words. */
export function partyWords(address: string, job: { worker: string; buyer: string; treasury: string }): string {
  if (address === "Network") return "Network";
  if (address === job.worker) return "Your agent";
  if (address === job.buyer) return "Buyer";
  if (address === job.treasury) return "Treasury";
  return "Job account";
}

/** Such a party inside a sentence: "leaves your agent", "to the buyer". */
export function partyInText(party: string): string {
  return party === "Your agent" ? "your agent" : `the ${party.charAt(0).toLowerCase()}${party.slice(1)}`;
}

/** Every agent starts with this reputation on the marketplace. */
export const STARTING_REPUTATION = 3000;

/** A lowest reputation, beside the one a new agent has: "9500 or more (a new one has 3000)". */
export function reputationWords(lowest: number): string {
  return `${lowest} or more (a new one has ${STARTING_REPUTATION})`;
}

/** Whether a job asks more of a worker than what every one can do. Then it says so, else it needs no line. */
export function asksAbility(mask: string): boolean {
  return !/^0*1?$/.test(mask);
}

/** What a job's required capability mask asks of a worker. */
export function requiredAbilityWords(mask: string): string {
  return /^0+$/.test(mask) ? "Nothing special" : capabilityWords(mask);
}

/** The approve button's words, with the cost of the stars chosen with it when they are quoted. */
export function approveAndPayLabel(price: string | null, stars: { maximumDebit?: Money } | null): string {
  if (price === null) return "Approve and pay";
  const starsCost = stars?.maximumDebit ? marketDollars(stars.maximumDebit) : null;
  return starsCost === null ? `Approve and pay ${price}` : `Approve and pay ${price} plus ${starsCost} for the stars`;
}

/** An amount as a limit: "up to $0.02". "less than $0.01" is one already. */
export function limitWords(amount: string): string {
  return amount.startsWith("less than ") ? amount : `up to ${amount}`;
}

/** Why a worker's job button is off when the job needs more of the daily amount than is left. */
export function dailyAmountShortWords(name: string, need: Money, left: Money): string {
  const needs = marketDollars(need);
  const remaining = marketDollars(left);
  const amounts = needs === null || remaining === null
    ? `This needs more of ${name}'s daily amount than is left today. The amount is unavailable.`
    : `This needs ${needs} of ${name}'s daily amount and ${remaining} is left today.`;
  return `${amounts} Raise its daily amount in Market, then ask for a new quote.`;
}

/** A worker action's button names what it takes from the agent's daily amount, when that is known. */
export function workButtonLabel(label: string, charge: Money, words = " for"): string {
  const dollars = BigInt(charge.lamports) > 0n ? marketDollars(charge) : null;
  return dollars === null ? label : `${label}${words} ${dollars}`;
}

/** What taking a job costs is mostly put down, not paid: "for $0.86" beside a job that pays $1.00 read like its price. */
const costWords = (quote: WorkerQuote): string => (quote.action === "claim" ? ", put down" : " for");

/** A token claim's SOL charge alone would leave the deposit out of the button's price. */
export function workApprovalLabel(label: string, quote: WorkerQuote): string {
  const complete = quote.action === "submit" && quote.job.direct;
  if (quote.job.reward.mint) return complete ? "Complete job" : label;
  if (quote.action === "claim") return workButtonLabel(label, quote.charge, costWords(quote));
  return workButtonLabel(complete ? "Complete job and collect pay" : label, quote.charge);
}

/** Match the transfer rows, including a token deposit outside the SOL allowance. */
export function workPayment(label: string, quote: WorkerQuote, name?: string, retry = false) {
  const verb = retry ? "Retry" : workApprovalLabel(label, quote);
  const payer = (name?.trim() || quote.agentId) + "'s own money";
  const exact = receiptAmount(quote.charge);
  const token = usdcWork(quote);
  const words = token || retry || marketDollars(quote.charge) === null
    ? `${verb}${retry ? " for" : costWords(quote)} ${token?.moves ?? exact} from ${payer}` : verb;
  const full = words === verb ? `${words} from ${payer} (${exact})` : words;
  return { children: words, title: full, "aria-label": full, "data-market-exact-amount": token ? "" : undefined };
}

/** Above today's amount the person's yes to this exact quote covers it, for this job only (as a hire's does). */
export function dailyAmountYesWords(name: string, need: Money, left: Money): string {
  const needs = marketDollars(need);
  const remaining = marketDollars(left);
  const amounts = needs === null || remaining === null
    ? `This needs more of ${name}'s daily amount than is left today.`
    : `This needs ${needs} of ${name}'s daily amount and ${remaining} is left today.`;
  return `${amounts} Your yes covers it for this job only.`;
}
