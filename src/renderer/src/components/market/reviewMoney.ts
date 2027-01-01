import { shownExact } from "./displayAmount.js";
import { useEffect } from "react";
import type { useAction } from "./parts.js";
import { usdcUnits } from "../../../../shared/market.js";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { ReviewAction, ReviewQuote } from "../../../../vendor/agenc-wallet/reviews.js";
import type { Money, WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import { marketDollars } from "../../market.js";

/**
 * The smallest balance a wallet may keep after a payment (the network's rent
 * minimum for a plain wallet account, the wallet's `#floor()`).
 */
export const WALLET_FLOOR_LAMPORTS = 890_880n;

/** Who may pay a review decision: the main balance, or one agent's own money. */
export interface ReviewPayer {
  readonly address: string;
  /** Null for the main balance. */
  readonly agentId: string | null;
  readonly name: string;
  readonly balance: Money;
  readonly usdcBalance?: Money | null;
  readonly balanceKnown: boolean;
  /** The overview's dollars per SOL, or null. */
  readonly solUsd?: number | null;
}

/** The payers the overview knows, for the turn-down and dispute forms. */
export function reviewPayers(overview: Pick<WalletOverview, "agents" | "main"> & Partial<Pick<WalletOverview, "solUsd">> | null | undefined): ReviewPayer[] {
  if (!overview) return [];
  const rate = typeof overview.solUsd === "number" && Number.isFinite(overview.solUsd) && overview.solUsd > 0 ? overview.solUsd : null;
  const payers: ReviewPayer[] = [];
  // A partial overview (an older wallet, a test page) names fewer payers; the wallet then still decides.
  const main = overview.main as WalletOverview["main"] | undefined;
  if (main?.address && main.balance) payers.push({ address: main.address, agentId: null, name: "Your main balance", balance: main.balance, usdcBalance: main.usdcBalance, balanceKnown: main.balanceKnown === true, solUsd: rate });
  for (const agent of overview.agents ?? []) {
    if (agent?.address && agent.balance) payers.push({ address: agent.address, agentId: agent.id, name: agent.name, balance: agent.balance, usdcBalance: agent.usdcBalance, balanceKnown: agent.balanceKnown === true, solUsd: rate });
  }
  return payers;
}

/** Why a turn-down or a dispute cannot be paid yet, before the press. */
export interface ReviewShortfall {
  readonly text: string;
  /** The agent to add money to, or null when the main balance is short. */
  readonly agentId: string | null;
  readonly agentName: string | null;
  /** The whole cents to add, rounded up so they are always enough, or null without a price. */
  readonly cents: number | null;
  /** The exact lamports still missing: what the Add asks the transfer to move. */
  readonly lamports: string;
  /** A separate token transfer. Never add this to the SOL cost. */
  readonly usdcUnits?: string;
  readonly dollars: string | null;
}

/** What this decision needs now, as the form shows it. */
export function reviewTotal(action: ReviewAction, quote: Pick<ReviewQuote, "rejectionTotal" | "disputeTotal" | "fee">): Money {
  return action === "dispute" ? quote.disputeTotal : action === "reject" ? quote.rejectionTotal : quote.fee;
}

export function usdcText(units: bigint): string {
  return shownExact({ mint: USDC_MINT, decimals: 6, lamports: String(units), usdCents: null });
}

export function reviewMoneyText(amount: Money | null): string | null {
  const units = usdcUnits(amount);
  return units === null ? marketDollars(amount) : usdcText(units);
}

type ReviewCosts = Pick<ReviewQuote, "rejectionTotal" | "disputeTotal" | "fee" | "payer"> & Partial<Pick<ReviewQuote, "bond">>;

/** The overview can warn about a known shortfall. The wallet verifies both accounts again. */
export function reviewShortfall(action: ReviewAction, quote: ReviewCosts, payers: readonly ReviewPayer[]): ReviewShortfall | null {
  const payer = payers.find(entry => entry.address === quote.payer);
  if (!payer) return null;
  const sol = payer.balanceKnown ? solShortfall(action, quote, payer) : null;
  const bond = action === "dispute" ? usdcUnits(quote.bond) : null;
  const balance = usdcUnits(payer.usdcBalance);
  if (bond === null) return sol;
  const who = payer.agentId === null ? "your main balance" : payer.name;
  if (balance === null || balance < 0n || balance >= bond) {
    if (!sol) return null;
    const amount = shownExact({ lamports: sol.lamports, usdCents: null });
    return { ...sol, text: `Add ${amount} to ${who} for dispute rent, fees and the minimum balance.` };
  }
  const missing = bond - balance;
  const additional = sol ? ` and ${shownExact({ lamports: sol.lamports, usdCents: null })}` : "";
  return { agentId: payer.agentId, agentName: payer.agentId === null ? null : payer.name,
    usdcUnits: String(missing), lamports: sol?.lamports ?? "0", cents: null, dollars: null,
    text: `Add ${usdcText(missing)}${additional} to ${who}. The bond uses USDC. Rent and fees use SOL.` };
}

function solShortfall(action: ReviewAction, quote: ReviewCosts, payer: ReviewPayer): ReviewShortfall | null {
  const total = reviewTotal(action, quote);
  if (!/^\d+$/u.test(total.lamports) || !/^\d+$/u.test(payer.balance.lamports)) return null;
  const need = BigInt(total.lamports);
  const have = BigInt(payer.balance.lamports);
  // A payment may empty the wallet, or must leave it the network's minimum (the wallet refuses anything between).
  if (have === need || have >= need + WALLET_FLOOR_LAMPORTS) return null;
  // What is added is rounded up to whole cents, so it never empties the wallet exactly: it keeps the minimum.
  const short = need + WALLET_FLOOR_LAMPORTS - have;
  // Dollars come from the lamports at the overview's rate. A rate worked out from the rounded total is
  // up to 7% off for a fee-only need (review MAJOR 3: "Add $0.13" moved less than was short).
  const centsOf = (lamports: bigint): number | null => payer.solUsd ? Number(lamports) * payer.solUsd / 1e7
    : total.usdCents === null || need === 0n ? null : Number(lamports) * total.usdCents / Number(need);
  const exact = centsOf(short);
  const cents = exact === null ? null : Math.max(1, Math.ceil(payer.solUsd ? exact : exact - 1e-6));
  const dollars = exact === null ? null : marketDollars({ lamports: short.toString(), usdCents: Math.max(1, exact) });
  const needs = marketDollars(total);
  const has = marketDollars(payer.balance);
  const what = action === "dispute" ? "This dispute" : action === "reject" ? "This turn-down" : "This decision";
  const floorCents = centsOf(WALLET_FLOOR_LAMPORTS);
  const floor = floorCents === null ? null : marketDollars({ lamports: WALLET_FLOOR_LAMPORTS.toString(), usdCents: floorCents });
  const keep = ` A balance has to keep at least ${floor ?? "a few cents"} after a payment.`;
  const text = payer.agentId === null
    ? `${what} needs ${needs ?? "more money"}, and your main balance has ${has ?? "less"}.${keep} Add ${dollars ?? "money"} to your main balance first.`
    : `${what} needs ${needs ?? "more money"} from ${payer.name}'s own money, which has ${has ?? "less"}.${keep} Add ${dollars ?? "the rest"} to ${payer.name} first.`;
  return { text, agentId: payer.agentId, agentName: payer.agentId === null ? null : payer.name, cents, lamports: short.toString(), dollars };
}

/**
 * What the form's Add asks the transfer to move: the exact lamports short, so
 * the decision passes after it (review MAJOR 3). The transfer quote shows the
 * dollars before the person approves it.
 */
export function reviewAddAmount(short: Pick<ReviewShortfall, "lamports">): { lamports: string } {
  return { lamports: short.lamports };
}

/**
 * Which money pays a turn-down or a dispute, as the form names it (rt16-b bug 1: the turn-down form
 * showed "Total needed now $0.18" and named no balance, while the dispute form named "My assistant's
 * own money"). Null when the quote names no payer the overview knows.
 */
export function reviewPayerWords(quote: Pick<ReviewQuote, "payer">, payers: readonly ReviewPayer[]): string | null {
  const payer = payers.find(entry => entry.address === quote.payer);
  if (!payer) return null;
  return payer.agentId === null ? "Your main balance" : `${payer.name}'s own money`;
}

type Balance = Pick<ReviewPayer, "address" | "balance" | "usdcBalance" | "balanceKnown">;

/** Keep a wallet refusal until a later overview or quote shows sufficient funds.
 * This only clears the message. The wallet still checks the payment on the next press. */
export function useFundingScope(action: Pick<ReturnType<typeof useAction>, "code" | "errorScope" | "clear">,
  payer: Balance | null | undefined, sol: Money | undefined, token?: Money, mayEmpty = false) {
  const available = payer?.balanceKnown ? payer.balance?.lamports : undefined;
  const tokens = usdcUnits(payer?.usdcBalance);
  const required = sol?.lamports;
  const units = usdcUnits(token);
  const scope = JSON.stringify([payer?.address, available, String(tokens), required, String(units)]);
  useEffect(() => {
    if (action.code !== "NOT_ENOUGH_MONEY" || !action.errorScope || action.errorScope === scope ||
        !available || !required || !/^\d+$/.test(available) || !/^\d+$/.test(required)) return;
    if (token?.mint && (tokens === null || units === null || tokens < units)) return;
    const have = BigInt(available), need = BigInt(required);
    if ((mayEmpty && have === need) || have >= need + WALLET_FLOOR_LAMPORTS) action.clear();
  }, [scope, action.code, action.errorScope, action.clear, available, required, tokens, units, token?.mint, mayEmpty]);
  return scope;
}
