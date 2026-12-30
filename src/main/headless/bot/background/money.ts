/** Wallet entry points used by existing backgrounds as well as newly connected conversations. */
import { createHash } from "node:crypto";
import { WalletClientError } from "../../../../vendor/agenc-wallet/socket-client.js";
import { BotFailure, type Amount, type Ask, type AskKind, type BotContext, type BotPaths, type OwnerRun, type Quote, type ToolCall } from "../contract.js";
import { amounts, requireMarketChat, MESSAGES_WARNING, messagesRestricted, requireUnrestricted, reserveMoney, unsupported, withMoneyLock } from "../money-policy.js";
import { consumeSetup, freeSetup } from "../work/freeSetup.js";
import { checkDisputeCall } from "../work/disputeQuestion.js";
import { checkServiceCall } from "../sell/messages.js";
import { onceMore, routineActive } from "../routine.js";

/** Only known reads, local work drafts and turning limits off can pass without an individual approval.
 * In particular work.apply, jobs.refund, earn.attend and future wallet methods do not belong here. */
const FREE = new Set([
  "overview", "backup.check", "activity.list", "polls.set", "chain.finality", "business.status", "market.find",
  "limits.mine", "limits.off", "wallet.moneyHistory", "wallet.operationOutcome",
  "wallet.pendingTransfers", "wallet.transferQuote", "wallet.creditQuote", "wallet.usdcCredits",
  "work.list", "work.write", "work.quote", "work.quoteManual",
  "jobs.list", "jobs.get", "jobs.wait", "jobs.delivery", "jobs.file", "jobs.callOutcome", "jobs.reviewRecord",
  "jobs.draftReview", "jobs.ratingQuote", "jobs.turnDownQuote",
  "approvals.outcome", "approvals.list", "earn.operation", "earn.quote",
]);

export function walletCall<T>(paths: BotPaths, method: string, params: unknown, send: () => Promise<T>): Promise<T> {
  // askOwner is set in Desk, never taken from the model. The pinned wallet
  // returns a quote only. Approval must go through approvedRun below.
  if ((method === "market.hire" || method === "market.post") &&
      (params as { askOwner?: unknown })?.askOwner === true) return send();
  if (FREE.has(method) || method === "approvals.decide" && (params as { approve?: boolean })?.approve === false) return send();
  return withMoneyLock(paths, () => {
    requireUnrestricted(paths);
    return send();
  });
}

async function pendingPurchase(ctx: BotContext): Promise<boolean> {
  const seen = new Set<string>();
  let before: string | undefined;
  for (;;) {
    const { jobs } = await ctx.reader.call("jobs.list", {
      agentId: ctx.agentId, role: "buying", limit: 200, ...(before && { before }),
    });
    if (jobs.some(job => job.status === "starting")) return true;
    if (jobs.length < 200) return false;
    before = jobs[jobs.length - 1].id;
    if (!before || seen.has(before)) return true;
    seen.add(before);
  }
}

/** Called while the connector holds the grant lock. Existing funded orders
 * keep the terms the owner accepted before this conversation. */
export async function moneyReady(ctx: BotContext): Promise<{ ready: true }> {
  if (ctx.asks.list("approved").length || ctx.asks.list("unknown").length ||
      (await ctx.reader.call("wallet.pendingTransfers", {})).some(item => item.outcome.state === "pending") ||
      (!messagesRestricted(ctx.paths) && await pendingPurchase(ctx)))
    throw new BotFailure("off", "Wait for pending wallet steps to finish before enabling Messages.", "later", { messagesRestore: true });
  const view = await ctx.reader.call("overview", { localOnly: true });
  if (!view.agents.some(agent => agent.id === ctx.agentId) || view.restoredOrders?.state === "looking" ||
      view.agents.some(({ earn }) => earn.switchPending))
    throw new BotFailure("off", "Finish the wallet change before enabling Messages.", "later", { messagesRestore: true });
  return { ready: true };
}

const METHODS: Partial<Record<AskKind, string>> = {
  offer: "earn.offer", offer_change: "earn.offer", retire_service: "earn.retireOffer", cancel: "jobs.refund", hire: "approvals.decide", post: "approvals.decide",
  gather: "wallet.confirmTransfer", send: "wallet.confirmTransfer", top_up: "wallet.confirmTransfer", collect: "wallet.confirmTransfer",
  register: "work.startManual", claim: "work.decide", deliver: "work.decide", give_back: "work.decide",
  dispute: "jobs.confirmReview", accept_turn_down: "jobs.acceptTurnDown",
  pay: "jobs.approve", changes: "jobs.confirmReview", turn_down: "jobs.confirmReview", rate: "jobs.rate",
};

export function requireSupported(kind: AskKind): void {
  if (!METHODS[kind]) throw unsupported(kind === "limits" ? "This bot cannot use limits for working alone."
    : "This action cannot be limited to one separately approved step with exact fees. It is unavailable here.");
}

// Fees may fall between display and the answer. Preserve the terms, identity,
// principal and recipient. Compare the maximum for each asset separately.
export function questionId(ask: Ask, quote: Quote): string {
  return !quote.messages ? quote.fingerprint : createHash("sha256").update(JSON.stringify([
    "messages-v2", ask.id, ask.kind, ask.subject, quote.fingerprint, quote.heading,
    quote.lines.filter(line => !line.idle && !["Network", "Network fee", "Then left"].includes(line.label)),
    quote.paidBy, quote.text, quote.fundedJob, ...(quote.reviewJob ? [quote.reviewJob] : []),
  ])).digest("hex");
}

// A written review of an already funded public job is free. A service
// rating is on-chain and always carries a positive network quote.
function publicReview(kind: AskKind, quote: Quote) {
  return kind === "rate" && quote.costs.length === 0 && quote.total === "nothing" &&
    quote.quoteId === "review:" + quote.fingerprint;
}

export function restrictedQuote(kind: AskKind, quote: Quote): Quote {
  requireSupported(kind);
  if (!quote.quoteId || !Number.isSafeInteger(quote.expiresAt) || quote.paidBy === "nobody")
    throw unsupported("This step has no verified maximum including network fees.");
  if (!publicReview(kind, quote) && !freeSetup(kind, quote)) amounts(quote.costs);
  if (kind === "rate" && !quote.reviewJob) throw unsupported("Check the job before rating it.");
  // Keep the handler's exact quote object. A gather quote owns its private move list by identity.
  if (!quote.messages) {
    quote.messages = true;
    quote.warning = [MESSAGES_WARNING, quote.warning].filter(Boolean).join(" ");
  }
  return quote;
}

/** Replies remain model-mediated. A separate local marker and the wallet
 * reservation apply even to a valid answer. No tool accepts this type. */
export type Decision = { screen: unknown } | "automatic" | ToolCall | {
  reply: ToolCall; asked: string; fingerprint: string; costs: Amount[];
};

export function checkDecision(ctx: BotContext, ask: Ask, quote: Quote, decision: Decision): void {
  requireSupported(ask.kind);
  if (!quote.messages) throw new BotFailure("changed", "The money rules changed. Read the new question first.");
  if (decision !== "automatic" && "screen" in decision) {
    if (decision.screen !== quote.question || decision.screen !== questionId(ask, quote))
      throw new BotFailure("changed", "Read the new question first.");
    return;
  }
  if (decision === "automatic") throw unsupported("Every money step needs a separate question.");
  const call = "reply" in decision ? decision.reply : decision;
  if (!call.session || call.signal.aborted || routineActive(ctx, call.session))
    throw unsupported("A routine cannot spend or take jobs. " + onceMore(ctx, call.session));
  requireMarketChat(ctx.paths, call.session);
  const id = questionId(ask, quote);
  const mark = "reply" in decision ? decision : call.tap && JSON.parse(call.tap.mark);
  if (!mark || mark.fingerprint !== id) throw new BotFailure("changed", "Read the new question first.");
  if (publicReview(ask.kind, quote) || freeSetup(ask.kind, quote)) {
    if (!Array.isArray(mark.costs) || mark.costs.length) throw unsupported("Read the question again.");
  } else {
    const offered = amounts(mark.costs), current = amounts(quote.costs);
    if (current.SOL > offered.SOL || current.USDC > offered.USDC)
      throw new BotFailure("changed", "Costs increased. Read the new question first.");
  }
  if ("reply" in decision) {
    if (call.cards === "tapped" || call.tap || decision.asked !== ask.id || decision.fingerprint !== id)
      throw new BotFailure("changed", "Read the new question first.");
  } else if (!call.tap) {
    throw new BotFailure("changed", "Read the new question first.");
  }
}

/** Only a refusal of the quote itself proves that a transfer never left. Keep the maximum on
 * timeouts, lost answers and ambiguous refusals. An insufficient balance can be reported after a fee. */
export function sendReserved<T>(undo: () => void, send: () => Promise<T>): Promise<T> {
  return send().catch((error: unknown) => {
    if (error instanceof WalletClientError && error.code === "PRICE_CHANGED") undo();
    throw error;
  });
}

/** Keep the full amount in the question, but do not count escrow twice.
 * The review handler builds [held price, network fee] from the wallet.
 * Only the matching release can use this accounting. */
export function newDebits(quote: Quote, method: string, jobId?: string): Amount[] {
  if (method !== "jobs.approve" || !quote.fundedJob) return quote.costs;
  const [principal, fee] = quote.costs;
  if (jobId !== quote.fundedJob || quote.costs.length !== 2 || !principal ||
      !/^\d+$/.test(principal.units) || BigInt(principal.units) <= 0n || fee?.asset !== "SOL")
    throw unsupported("Check the amount held for this job and ask again.");
  amounts(quote.costs);
  amounts([fee]);
  return [fee];
}

/** This is the only way an ask can reach owner.run. Check again here, after the last asynchronous
 * read by the handler. A second wallet operation cannot use the same question. */
export function approvedRun(ctx: BotContext, ask: Ask, quote: Quote, decision: Decision, run: OwnerRun, onSend: () => void): OwnerRun {
  return (method, params) => withMoneyLock(ctx.paths, () => {
    if (messagesRestricted(ctx.paths)) {
      checkDecision(ctx, ask, quote, decision);
      checkDisputeCall(ctx, ask, quote, method, params);
      const at = ctx.now();
      if (quote.expiresAt <= at || ask.until <= at) throw new BotFailure("expired", "These figures ran out. Nothing was sent.");
      if (ask.kind === "rate") {
        const rating = params as { jobId?: string; ratingQuoteId?: string; score?: number };
        if (!quote.reviewJob || rating.jobId !== quote.reviewJob ||
            (method === "jobs.rate" && (rating.ratingQuoteId !== quote.quoteId || rating.score !== (ask.data as { stars: number }).stars)))
          throw unsupported("The job or rating changed. Read the question first.");
      }
      if (publicReview(ask.kind, quote)) {
        const requested = params as { stars?: number; text?: string };
        const chosen = ask.data as { stars?: number; words?: string };
        if (method !== "jobs.publishReview" || !chosen.stars || requested.stars !== chosen.stars || requested.text !== chosen.words)
          throw unsupported("The review changed. Read the question first.");
        onSend();
        return run(method, params);
      }
      if (METHODS[ask.kind] !== method) throw unsupported("This step is outside the question.");
      if (method === "jobs.refund" && (params as { jobId?: string }).jobId !== (ask.data as { job?: string }).job)
        throw unsupported("The order changed. Nothing was cancelled.");
      if (method === "approvals.decide") {
        const purchase = params as { approvalId?: string; approve?: boolean };
        if (purchase.approvalId !== quote.quoteId || purchase.approve !== true)
          throw new BotFailure("changed", "The order changed. Nothing was sent.");
      }
      if (method === "work.decide" || method === "wallet.confirmTransfer") {
        const step = params as { id?: string; approve?: boolean };
        if (step.id !== quote.quoteId || (method === "work.decide" && step.approve !== true))
          throw unsupported("This step is outside the question.");
      }
      if (method === "work.startManual") {
        const step = params as { agentId?: string; fundingQuoteId?: string };
        const target = (ask.data as { task?: string } | null)?.task;
        if (!ctx.bot || !ctx.agentId || !target || ask.subject !== ctx.agentId || step.agentId !== ctx.agentId ||
            quote.paidBy !== "bot" || quote.quoteId.startsWith("resume:") || step.fundingQuoteId !== quote.quoteId ||
            !quote.lines.some(row => row.label === "Job" && row.value === target) ||
            !quote.lines.some(row => row.label === "Worker" && row.value === ctx.bot))
          throw unsupported("The registration changed. Check the job and fees again.");
        if (freeSetup(ask.kind, quote)) {
          if (!consumeSetup(quote, ctx.agentId, ctx.bot, target))
            throw unsupported("Check the job again before turning on paid work.");
          onSend();
          return run(method, params);
        }
      }
      if (method === "earn.offer") checkServiceCall(ctx, ask, quote, method, params);
      if (method === "earn.retireOffer" && ((params as { offerId?: string }).offerId !== ask.subject ||
          (params as { agentId?: string }).agentId !== ctx.agentId))
        throw unsupported("The service changed. Nothing was retired.");
      const costs = newDebits(quote, method, (params as { jobId?: string })?.jobId);
      // Only a checked operation on existing work can use the completion reserve.
      // Neither tool arguments nor the quote can request it.
      const finish = ask.kind === "deliver" || ask.kind === "give_back" || ask.kind === "retire_service" ||
        ask.kind === "cancel" || ask.kind === "pay" ||
        (ask.kind === "changes" && (params as { review?: { action?: string } }).review?.action === "change") ||
        (ask.kind === "turn_down" && (params as { review?: { action?: string } }).review?.action === "reject") ||
        (ask.kind === "offer_change" && (params as { offer?: unknown }).offer === null);
      const undo = reserveMoney(ctx.paths, { ask: ask.id, quote: quote.quoteId, at, costs }, finish ? "finish" : false);
      onSend();
      return sendReserved(undo, () => run(method, params));
    }
    onSend();
    return run(method, params);
  });
}
