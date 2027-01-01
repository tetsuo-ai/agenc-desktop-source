import { shownReceipt, shownSol, shownPrice } from "./displayAmount.js";
import type { ReactNode } from "react";
import type { Money } from "../../../../vendor/agenc-wallet/types.js";

/**
 * Dollars only in the open; the SOL figure goes behind Details (rt5 A 6:
 * "Settled seller credit $0.10 (0.00095 SOL)", "rent $0.39 (0.00394632 SOL)").
 */
export function dollarsOnly(money: Money): string {
  return shownPrice(money) ?? shownSol(money.lamports);
}

export function Dollars({ amount }: { amount: Money }) {
  if (amount.mint) return <span data-market-exact-amount="">{shownReceipt(amount)}</span>;
  // With no dollar rate the figure can only be SOL: then it is the exact amount, as ExactAmount marks it.
  const dollars = shownPrice(amount);
  return dollars === null
    ? <span data-market-exact-amount="">{shownSol(amount.lamports)}</span>
    : <span data-market-dollars="">{dollars}</span>;
}

/** Every lamport in SOL, for Details: "0.00394632 SOL". */
export function exactSol(money: Money): string {
  return shownReceipt(money);
}

/** The SOL rows behind Details, for the figures shown above in dollars. */
export function SolDetails({ rows, children }: { rows: readonly (readonly [string, Money])[]; children?: ReactNode }) {
  return <details className="market-details"><summary>Details</summary>
    {children}
    {rows.map(([label, money]) => <p key={label}>{label} <span data-market-exact-amount="">{exactSol(money)}</span></p>)}
  </details>;
}
