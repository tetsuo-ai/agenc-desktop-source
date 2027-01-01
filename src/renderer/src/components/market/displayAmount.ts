import { receiptAmount } from "../../../../shared/market.js";
import { creditAmount } from "../../../../shared/usdcCredits.js";
import { exactAmount, formatMoney, formatSol } from "../../../../vendor/agenc-wallet/format.js";
import type { Money } from "../../../../vendor/agenc-wallet/types.js";
import { marketDollars } from "../../market.js";

// Only for formatted amounts and Market's own cost lines. Never parse a form or rewrite a request.
export function shownAmounts(text: string): string {
  return text.replace(/(?<![\d.,])(\d{4,})(?=(?:\.\d+)? (?:USDC|SOL)\b)/g, digits => {
    const first = digits.length % 3 || 3;
    let result = digits.slice(0, first);
    for (let i = first; i < digits.length; i += 3) result += "," + digits.slice(i, i + 3);
    return result;
  });
}

export const shownReceipt = (value: Money) => shownAmounts(receiptAmount(value));
export const shownCredit = (value: Money) => shownAmounts(creditAmount(value));
export const shownExact = (value: Money) => shownAmounts(exactAmount(value));
export const shownMoney = (value: Money) => shownAmounts(formatMoney(value));
export const shownSol = (value: string | bigint) => shownAmounts(formatSol(value));
export function shownPrice(value: Money | null) {
  const price = marketDollars(value);
  return price === null ? null : shownAmounts(price);
}
