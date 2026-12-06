/**
 * Dollars only in what a Market tool tells an agent (rt11-b, real test 6 B 3:
 * lamports beside dollars came back as "0.00095 SOL" in a reply). Every
 * amount the wallet gives as an exact figure ({ lamports, usdCents }) is said
 * as dollars, the way Market says it; nothing else changes.
 */
import type { Money } from "../../vendor/agenc-wallet/types.js";
import { formatMoney } from "../../vendor/agenc-wallet/format.js";

export function isMoney(value: unknown): value is Money {
  return value !== null && typeof value === "object" && typeof (value as Money).lamports === "string" && "usdCents" in (value as object);
}

/** Dollars in place of every amount the wallet gave as an exact figure. */
export function inDollars(value: unknown): unknown {
  if (isMoney(value)) return formatMoney(value);
  if (Array.isArray(value)) return value.map(inDollars);
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, inDollars(part)]));
  return value;
}

