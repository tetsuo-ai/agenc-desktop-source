/** Exact terms of one chosen worker step. Only the wallet's simulated transfers price a debit. */
import { createHash } from "node:crypto";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { Money, WorkerJobView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { BotFailure, type Ask, type BotContext, type Quote } from "../contract.js";
import { shortId } from "../ids.js";
import { amountOf, sol, sum, words } from "../money.js";
import { messagesRestricted, unsupported } from "../money-policy.js";
import type { WorkAsk } from "./asks.js";
import type { Row } from "./journal.js";

// 7ea22ad3: releaseOwnClaims skips chosen work. Only a *submission* enters the unsettled
// list. From there runUpkeep and the wallet's own frozen-work scan can spend again.
export const REVIEWED_FEES = "Delivery needs its own approval. Later collection fees fall outside the chat limit.";

export function messagesWorkBlocker(job: WorkerJobView): string | undefined {
  if (job.contest !== false || job.race || job.selectionDeadline != null)
    return import.meta.agencMarketOnly ? "This job needs a separate review." : "Contest jobs are unavailable in Messages.";
  if (!Number.isSafeInteger(job.reviewSeconds) || job.reviewSeconds < 0 || job.direct !== (job.reviewSeconds === 0))
    return "The wallet could not verify how this job is settled.";
  return undefined;
}

export function requireDeliveryAllowed(ctx: BotContext, row: Row): void {
  if (messagesRestricted(ctx.paths) && row.step === "held" &&
      (!row.final || !row.claimId || row.reviewSecs == null || row.reviewSecs < 0))
    throw unsupported("Check the confirmed claim and review time before handing in work.");
}

const different = () => unsupported("The wallet quoted a different job, agent or step. Nothing was sent.");
const invalid = () => unsupported("The wallet could not verify the currency, deposit, rent and network fees. Nothing was sent.");

export function checkTask(ctx: BotContext, ask: Ask<WorkAsk>): void {
  if (messagesRestricted(ctx.paths) && (!ask.subject || ask.data?.task !== ask.subject || ask.data.job !== shortId("job", ask.subject)))
    throw different();
}

function units(money: Money, mint: string | null = null): bigint {
  if (!money || (money.mint ?? null) !== mint || typeof money.lamports !== "string" ||
      !/^(0|[1-9]\d{0,19})$/.test(money.lamports) || BigInt(money.lamports) > 0xffff_ffff_ffff_ffffn ||
      (money.units !== undefined && money.units !== money.lamports) ||
      (mint === null ? money.decimals !== undefined && money.decimals !== 9
        : mint !== USDC_MINT || money.decimals !== 6 || money.units === undefined)) throw invalid();
  return BigInt(money.lamports);
}

/** Check the gross transfers. Neither a payout nor rent coming back can cover a fee in the question. */
export function messagesFigures(ctx: BotContext, task: string, expected: WorkerQuote["action"], quote: WorkerQuote, row?: Row) {
  const { job, action, flows } = quote;
  if (!ctx.agentId || !ctx.bot || quote.agentId !== ctx.agentId || job.worker !== ctx.bot || !job.buyer || job.buyer === ctx.bot ||
      action !== expected || !task || job.task !== task || !quote.id || !Number.isSafeInteger(quote.expiresAt) || quote.expiresAt <= ctx.now())
    throw different();
  const claim = action === "claim", release = action === "release";
  if (!release) {
    const why = messagesWorkBlocker(job);
    if (why) throw unsupported(why);
    if (!claim && row?.reviewSecs !== job.reviewSeconds) throw different();
  }
  const mint = job.reward?.mint ?? null;
  const reward = units(job.reward, mint), pay = units(job.payout, mint), deposit = units(job.deposit, mint);
  const charge = units(quote.charge), fee = units(job.networkFee), record = units(job.recordRent);
  if (!pay || pay > reward || !fee || !Array.isArray(flows) || !flows.length) throw invalid();
  if (!claim) {
    if (!row || row.task !== task || !job.claimId || row.claimId !== job.claimId ||
        row.buyer !== job.buyer || row.worker !== ctx.bot ||
        row.agentId !== ctx.agentId || !row.deposit || row.deposit.asset !== amountOf(job.deposit).asset ||
        row.deposit.units !== job.deposit.lamports || !row.pay || row.pay.asset !== amountOf(job.payout).asset) throw different();
    if (quote.afterWindow || job.cleanup || job.depositDeferred || (release && (!job.canRelease ||
        (deposit > 0n && (typeof job.depositReturns !== "boolean" || job.releaseWindow?.phase === "paused")))))
      throw unsupported("The wallet cannot guarantee who receives this deposit. Wait for a definite quote.");
    if (release && deposit && job.releaseWindow) {
      const { phase, lateRecipient } = job.releaseWindow;
      if (phase === "early" ? !job.depositReturns : phase !== "late" || lateRecipient !== (job.depositReturns ? ctx.bot : job.buyer))
        throw invalid();
    }
    if (!release && (!job.canSubmit || !job.resultHash)) throw different();
  }

  const lost = release && deposit > 0n && !job.depositReturns;
  const rent = claim ? units(job.rent) : 0n, growth = claim && job.ledgerGrowth ? units(job.ledgerGrowth) : 0n;
  const future = claim ? units(job.futureRent) : 0n;
  let submission = 0n;
  let network = 0n, recordPaid = 0n, rentPaid = 0n, ledgerPaid = 0n, collateral = 0n, rentBack = 0n, payout = 0n;
  for (const { from, to, label, amount } of flows) {
    if (!from || !to || from === to) throw invalid();
    if (from === ctx.bot) {
      if ((label === "Network fee" || label === "Priority fee") && to === "Network") network += units(amount);
      else if (label === "Claim deposit" && claim) collateral += units(amount, mint);
      else if (label === "Submission rent" && action === "submit" && !job.direct) submission += units(amount);
      else if (label === "Worker record rent") recordPaid += units(amount);
      else if (label === "Claim rent" && claim) rentPaid += units(amount);
      else if (label === "Token ledger rent" && claim && mint) ledgerPaid += units(amount);
      else throw invalid();
    } else if (label === "Claim deposit returned or paid") {
      if (claim || to !== (lost ? job.buyer : ctx.bot)) throw invalid();
      collateral += units(amount, mint);
    } else if (to === ctx.bot && (label === "Claim rent and remaining balance returned" ||
        label === "Submission rent returned" || label === "Token ledger rent returned")) rentBack += units(amount);
    else if (to === ctx.bot && label === "Worker payout" && action === "submit") payout += units(amount, mint);
    else if (to === ctx.bot || label === "Claim deposit deferred") throw invalid();
  }
  if (charge !== fee + record + rent + growth + submission + (claim && !mint ? deposit : 0n) ||
      network !== fee || recordPaid !== record || rentPaid !== rent || ledgerPaid !== growth || collateral !== deposit ||
      (action === "submit" && payout !== (job.direct ? pay : 0n))) throw invalid();

  const lines: Quote["lines"] = [
    { label: "Task", value: task }, { label: "Worker", value: ctx.bot }, { label: "Buyer", value: job.buyer },
  ];
  if (!release) lines.push({ label: "Pays you", value: words(amountOf(job.payout)) });
  if (deposit) lines.push({ label: "Deposit", value: words(amountOf(job.deposit)) + (claim
    ? ", returned on delivery or when given back within the first hour" : lost ? " goes to the buyer" : " comes back") });
  if (rent) lines.push({ label: "Claim rent", value: words(sol(rent)) });
  if (growth) lines.push({ label: "Token ledger rent", value: words(sol(growth)) });
  if (record) lines.push({ label: "Job record", value: words(sol(record)) + ", not returned" });
  lines.push({ label: "Network fee", value: words(sol(fee)) });
  if (submission) lines.push({ label: "Submission rent", value: words(sol(submission)) });
  if (rentBack) lines.push({ label: "Rent and balance returned", value: words(sol(rentBack)) });
  if (job.ledgerRentDeferred && units(job.ledgerRentDeferred)) lines.push({ label: "Rent still held", value: words(amountOf(job.ledgerRentDeferred)) });
  if (!release && !job.direct) {
    lines.push({ label: "Buyer review", value: `${job.reviewSeconds} seconds. Payment waits for review.` });
    // Bind this disclosure to the question without adding future attempts to the current debit.
    lines.push({ label: "Collection network fee", value: "Up to 0.000055 SOL per try, with no total cap" });
    // The pinned wallet checks for missing records at settlement. The current recordRent is for the claim.
    if (mint === USDC_MINT) lines.push({ label: "If the buyer turns it down", value: "You may also pay rent once for each missing record." });
  }
  if (future) lines.push({ label: "Later delivery rent", value: `${words(sol(future))}, separate from this claim` });
  if (release && job.releaseWindow?.phase === "early" && job.releaseBy)
    lines.push({ label: "Return by", value: new Date(job.releaseBy * 1000).toISOString() });
  if (action === "submit") lines.push({ label: "Delivery hash", value: job.resultHash! });
  const costs = sum([...(claim && mint ? [amountOf(job.deposit)] : []), sol(charge)]);
  return { lines, costs };
}

/** The wallet pins these transfers and the claim generation to its ID. Bind even a decrease
 * in fees to a fresh question. Include the local round so a draft cannot cross revisions. */
export function workMark(ctx: BotContext, ask: Ask<WorkAsk>, quote: Quote, row?: Row, lost = false): string {
  return createHash("sha256").update(JSON.stringify([ask.id, ask.kind, ask.subject, ctx.agentId, ctx.bot, row?.round ?? 0, row?.claimId, lost,
    quote.quoteId, quote.lines, quote.costs, quote.total])).digest("hex").slice(0, 32);
}

export function checkWorkAnswer(ctx: BotContext, ask: Ask<WorkAsk>, quote: Quote, row: Row): boolean {
  checkTask(ctx, ask);
  const lost = ask.kind === "give_back" && quote.fingerprint === workMark(ctx, ask, quote, row, true);
  if (!quote.messages || !quote.question || ask.quoteId !== quote.quoteId || ask.fingerprint !== quote.fingerprint ||
      row.task !== ask.subject || row.job !== ask.data.job || (!lost && quote.fingerprint !== workMark(ctx, ask, quote, row)))
    throw new BotFailure("changed", "The job changed. Read the new question first.", "now");
  return lost;
}
