import { formatMoney } from "../../vendor/agenc-wallet/format.js";
import type { Money, WorkerJobView, WorkerQuote } from "../../vendor/agenc-wallet/types.js";
import { namedParties, partyName } from "./workFigures.js";

/**
 * Buyer words are data. Chat can request a quote using only the returned task address.
 * The parties are named, never given as raw addresses (rt11-b): the task is the only id a later call takes.
 */
export function workForChat(job: WorkerJobView) {
  return {
    task: job.task, title: job.title, reward: formatMoney(job.reward),
    after_fees: formatMoney(job.payout), deposit_at_risk: formatMoney(job.deposit),
    request: job.request, acceptance: job.criteria, verified_brief: job.brief,
    ...(job.direct && { settlement: "Complete and collect the payout with the room result." }),
    ...(job.contest && { settlement: "If selected, the worker receives the prize after fees. Unselected eligible entries may share an unclaimed prize. Settlement returns the entry deposit. A no-show pays the treasury. An entry cannot be released early.",
      selection_deadline: job.selectionDeadline ? new Date(job.selectionDeadline * 1000).toISOString() : null }),
    model_cost_threshold_cents: job.modelBudgetCents, model_cost_terms: "The room stops after reported cost crosses the threshold. The final call can cost more.",
    deliver_by: job.deadline > 0 ? new Date(job.deadline * 1000).toISOString() : null,
    review_seconds: job.reviewSeconds, can_submit: job.canSubmit, can_release: job.canRelease,
    room_result_preview: job.preview,
    ...(job.resultHash ? { result_sha256: job.resultHash, result_bytes: job.resultBytes } : {}),
    ...(job.ownerDecision && { owner_decision_required: true }),
    ...(job.cleanup && { claim_expired: true, cleanup_action: "release", cleanup_rent_goes_to: partyName(job.worker, job),
      cleanup_deposit_goes_to: job.cleanupRecipient ? partyName(job.cleanupRecipient, job) : null }),
    ...(!job.contest && job.releaseBy != null ? {
      deposit_return_window_ends: new Date(job.releaseBy * 1000).toISOString(),
      release_terms: job.releaseWindow?.notice === undefined ? undefined : namedParties(job.releaseWindow.notice, job),
      ...(job.depositReturns != null && { release_deposit_goes_to: job.depositReturns ? "worker" : "buyer" }),
    } : {}),
  };
}


/** Agents get dollars only (real test 6 B 3: lamports beside them came back as "0.00095 SOL" in a reply). */
function quotedMoney(amount: Money) {
  return { dollars: formatMoney(amount) };
}

export function workQuoteForChat(quote: WorkerQuote) {
  const movements = (outcome: Pick<WorkerQuote, "flows" | "balances">) => ({
    transfers: outcome.flows.map(row => ({ label: row.label, from: partyName(row.from, quote.job), to: partyName(row.to, quote.job), amount: quotedMoney(row.amount) })),
    account_changes: outcome.balances.map(row => ({ account: partyName(row.account, quote.job), net: quotedMoney(row.net) })),
  });
  return {
    job: workForChat(quote.job),
    ...(quote.afterWindow
      ? { landing_within_return_window: movements(quote), landing_after_return_window: movements(quote.afterWindow) }
      : movements(quote)),
    allowance_charge: quotedMoney(quote.charge),
    allowance_remaining_before_approval: quotedMoney(quote.dailyRemaining),
    ...(quote.action === "claim" && {
      set_aside_for_delivery_rent: quotedMoney(quote.job.futureRent), balance_kept_for_fees: quotedMoney(quote.job.feeReserve),
    }),
    expires: new Date(quote.expiresAt).toISOString(),
    ...dailyAmountFit(quote),
  };
}

/** Market keeps the approval button off for a quote over today's amount: say so, so the chat can tell the person. */
function dailyAmountFit(quote: WorkerQuote) {
  const fits = BigInt(quote.charge.lamports) <= BigInt(quote.dailyRemaining.lamports);
  return fits ? { fits_daily_amount: true } : { fits_daily_amount: false,
    daily_amount_note: `This needs ${formatMoney(quote.charge)} of the agent's daily amount and ${formatMoney(quote.dailyRemaining)} is left today. The person can approve this exact quote on its card in this chat (also in Market), and that yes covers it for this job only. Do not ask for a new quote.` };
}
