// Plain words for figures the wallet gives in raw units: lengths of time in
// seconds, the parties of a transfer by address, a capability mask.
import type { Money } from "../../../../vendor/agenc-wallet/types.js";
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
  const whole = Math.max(0, Math.round(secs));
  for (const [size, unit] of UNITS) {
    if (whole > 0 && whole % size === 0) {
      const count = whole / size;
      // One day reads in hours, the way a review window is usually said.
      if (unit === "day" && count === 1) return "24 hours";
      return `${count} ${unit}${count === 1 ? "" : "s"}`;
    }
  }
  return `${whole} ${whole === 1 ? "second" : "seconds"}`;
}

/** Who an address in a worker's transfer is, in words. */
export function partyWords(address: string, job: { worker: string; buyer: string; treasury: string }): string {
  if (address === "Network") return "Network";
  if (address === job.worker) return "Your agent";
  if (address === job.buyer) return "Buyer";
  if (address === job.treasury) return "Treasury";
  return "Job account";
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
export function workButtonLabel(label: string, charge: Money): string {
  const dollars = BigInt(charge.lamports) > 0n ? marketDollars(charge) : null;
  return dollars === null ? label : `${label} for ${dollars}`;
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
