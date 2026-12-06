/**
 * A worker card's figures, said in the `market_work` answer that raised it
 * (rt7, rt8-a, rt11-b: Claude Code said "the quote doesn't say how much of the
 * $0.90 you'd get back, or when" beside the card's "Deposit, back on delivery
 * $0.50"). The take, submit and give back answers say, in cents, what moves
 * from the agent's own money, the deposit and when it comes back, the rent
 * and the network fee, each from the wallet's own quote.
 *
 * And who an address is, in words (rt11-b): an agent gets the parties named,
 * never their raw addresses.
 *
 * Words only: nothing here decides, sends or checks anything.
 */
import type { Money, WorkerJobView, WorkerQuote } from "../../vendor/agenc-wallet/types.js";
import { centsOf, centsText, said, type CardFigures, type FigureLine } from "./answerFigures.js";

type Parties = Pick<WorkerJobView, "worker" | "buyer" | "treasury">;

/** Who an address in a worker's quote is, the way the card names it (plainWords.ts partyWords). */
export function partyName(address: string | null | undefined, job: Parties): string {
  if (address === "Network") return "the network";
  if (address === job.worker) return "your agent";
  if (address === job.buyer) return "the buyer";
  if (address === job.treasury) return "the marketplace treasury";
  return "a job account";
}

/** The wallet's words about a job with each party's address said as who it is. */
export function namedParties(words: string, job: Parties): string {
  let out = words;
  for (const address of [job.worker, job.buyer, job.treasury]) {
    if (!address) continue;
    out = out.split(` (${address})`).join("").split(address).join(partyName(address, job));
  }
  return out;
}

function positive(money: Money | undefined): money is Money {
  if (money === undefined) return false;
  try { return BigInt(money.lamports) > 0n; } catch { return false; }
}

function lineOf(label: string, money: Money): FigureLine | null {
  const cents = centsOf(money);
  return cents === null ? null : { label, amount: centsText(cents) };
}

/** When the deposit comes back, as the card says it. */
function depositWords(quote: WorkerQuote): string {
  const { job } = quote;
  // The card says no note on a contest entry.
  if (quote.action === "claim") return job.contest ? "" : "The deposit comes back on delivery, or if the job is given back within its first hour.";
  if (quote.action === "release" && job.releaseWindow?.notice) return namedParties(job.releaseWindow.notice, job);
  return "";
}

/**
 * A take, submit or give back card's figures: exactly its open lines, with
 * its labels and cents (ChatWorkCards.tsx `shortWorkCard`, rt14-b bug 1): the
 * reward, and for a take what the agent gets after fees, the deposit, the
 * claim rent and the first worker record, then what comes from the agent's
 * own money; and the card's note on when the deposit comes back. The network
 * fee and each transfer stay behind Details, as on the card.
 */
export function workFigures(quote: WorkerQuote): CardFigures | null {
  const totalCents = centsOf(quote.charge);
  if (totalCents === null) return null;
  const { job } = quote;
  const take = quote.action === "claim";
  const lines = [
    positive(job.reward) ? lineOf("Reward", job.reward) : null,
    take && positive(job.payout) ? lineOf(job.contest ? "Prize after fees if selected" : "Your agent gets after fees", job.payout) : null,
    take && positive(job.deposit) ? lineOf("Deposit, back on delivery", job.deposit) : null,
    take && positive(job.rent) ? lineOf("Claim rent", job.rent) : null,
    take && positive(job.recordRent) ? lineOf("First worker record cost", job.recordRent) : null,
    positive(quote.charge) ? lineOf("From your agent's own money", quote.charge) : null,
  ].filter((line): line is FigureLine => line !== null);
  const words = [
    `Its card says: ${said(lines)}.`,
    depositWords(quote),
  ].filter((part) => part.length > 0).join(" ");
  return { moves: centsText(totalCents), from: "your agent's own money", lines, words };
}
