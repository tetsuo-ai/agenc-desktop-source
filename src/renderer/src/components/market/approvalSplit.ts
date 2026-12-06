/**
 * One split of a hire's or a request's money, for Market's approval card and
 * the chat card alike (rt9 bug 2, rt10 bug 3: the chat said "Comes back $1.39"
 * and "Fees, not returned $0.27" where Market said "Deposit, returned $1.40"
 * and "Rent kept $0.26" for the same $1.86). Every line is the wallet's own
 * figure, rounded to the cent on its own, the one way both cards round it.
 *
 * Display only: no amount that moves changes.
 */

import type { ApprovalView, Money } from "../../../../vendor/agenc-wallet/types.js";

export interface SplitLine {
  readonly label: string;
  readonly amount: Money;
  /** A part of the line above it, set in under it. */
  readonly part?: boolean;
  /** "network", "rent", "first", "deposit": which figure it is. */
  readonly key: "network" | "rent" | "first" | "deposit";
}

export const DEPOSIT_LABEL = "Deposit, returned when the job ends";
export const RENT_LABEL = "Rent kept by the marketplace";
export const NETWORK_LABEL = "Network fees";
export const FIRST_RECORD_LABEL = "First time only: your marketplace record";

function positive(money: Money | undefined): money is Money {
  if (money === undefined) return false;
  try { return BigInt(money.lamports) > 0n; } catch { return false; }
}

function minus(money: Money, part: Money): Money {
  let lamports = 0n;
  try { lamports = BigInt(money.lamports) - BigInt(part.lamports); } catch { return money; }
  const cents = money.usdCents === null || part.usdCents === null ? null : Math.max(0, money.usdCents - part.usdCents);
  return { lamports: (lamports > 0n ? lamports : 0n).toString(), usdCents: cents };
}

/**
 * The network fees, the rent kept (with the first time's marketplace record
 * set in under it when the wallet names one) and the deposit that comes back,
 * or null when the wallet's quote does not split them (an older wallet).
 */
export function approvalSplit(approval: ApprovalView): SplitLine[] | null {
  if (!approval.networkFees || !approval.retainedRent) return null;
  const deposit = approval.refundableDeposit ?? minus(approval.deposits, approval.fees);
  const lines: SplitLine[] = [
    { key: "network", label: NETWORK_LABEL, amount: approval.networkFees },
    { key: "rent", label: RENT_LABEL, amount: approval.retainedRent },
  ];
  if (positive(approval.firstRecordRent)) lines.push({ key: "first", label: FIRST_RECORD_LABEL, amount: approval.firstRecordRent, part: true });
  lines.push({ key: "deposit", label: DEPOSIT_LABEL, amount: deposit });
  return lines;
}

export const CREATOR_RENT_LABEL = "Creator registration rent, kept";
export const CREATOR_STAKE_LABEL = "Creator stake, held until retirement";

/**
 * A contest's poster registers on its first contest: the rent kept and the stake held until it is retired,
 * the two lines Market's own approval card shows (`parts.tsx`). None when the wallet charges neither.
 */
export function contestRegistration(approval: Pick<ApprovalView, "contestCosts">): Array<{ readonly label: string; readonly amount: Money }> {
  const costs = approval.contestCosts;
  if (!costs || !positive(costs.registrationRent)) return [];
  return [{ label: CREATOR_RENT_LABEL, amount: costs.registrationRent }, { label: CREATOR_STAKE_LABEL, amount: costs.registrationStake }];
}
