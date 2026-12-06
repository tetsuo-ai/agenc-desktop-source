import type { ReactNode } from "react";
import type { Money } from "../../../../vendor/agenc-wallet/types.js";
import { formatSol } from "../../../../vendor/agenc-wallet/format.js";
import { marketDollars } from "../../market.js";

/**
 * Dollars only in the open; the SOL figure goes behind Details (rt5 A 6:
 * "Settled seller credit $0.10 (0.00095 SOL)", "rent $0.39 (0.00394632 SOL)").
 */
export function dollarsOnly(money: Money): string {
  return marketDollars(money) ?? formatSol(money.lamports);
}

export function Dollars({ amount }: { amount: Money }) {
  // With no dollar rate the figure can only be SOL: then it is the exact amount, as ExactAmount marks it.
  const dollars = marketDollars(amount);
  return dollars === null
    ? <span data-market-exact-amount="">{formatSol(amount.lamports)}</span>
    : <span data-market-dollars="">{dollars}</span>;
}

/** Every lamport in SOL, for Details: "0.00394632 SOL". */
export function exactSol(money: Money): string {
  const negative = money.lamports.startsWith("-");
  const digits = (negative ? money.lamports.slice(1) : money.lamports).padStart(10, "0");
  const fraction = digits.slice(-9).replace(/0+$/, "");
  return (negative ? "-" : "") + digits.slice(0, -9) + (fraction ? "." + fraction : "") + " SOL";
}

/** The SOL rows behind Details, for the figures shown above in dollars. */
export function SolDetails({ rows, children }: { rows: readonly (readonly [string, Money])[]; children?: ReactNode }) {
  return <details className="market-details"><summary>Details</summary>
    {children}
    {rows.map(([label, money]) => <p key={label}>{label} <span data-market-exact-amount="">{exactSol(money)}</span></p>)}
  </details>;
}
