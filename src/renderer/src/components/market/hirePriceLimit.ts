import type { ServiceView } from "../../../../vendor/agenc-wallet/types.js";

/**
 * The dollar limit a hire is quoted with when the person set none: never
 * below the listing's exact price (0.1.19 D3). A listing at 14,016,924
 * lamports was $1.0045 at the quote's rate and showed as $1.00; a limit of
 * the shown 100 cents made the wallet refuse the hire ("The service costs
 * more than the price limit."). The figures a service carries may be rounded
 * (to the cent, or to a hundredth of one), so the limit is the next whole
 * cent above the largest of them: $1.0045 becomes 101 cents, and so does a
 * price shown as $1.00. Null when no dollar figure is known.
 */
export function hirePriceLimitCents(service: Pick<ServiceView, "maxPriceCents" | "price">): number | null {
  const known = [service.maxPriceCents, service.price.usdCents].filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0);
  if (known.length === 0) return null;
  return Math.floor(Math.max(...known)) + 1;
}

/** The limit to quote a hire with: the one the person chose in the search, else the listing's own, never below its price. */
export function hireLimit(chosenCents: number | undefined, service: Pick<ServiceView, "maxPriceCents" | "price">): number | null {
  return chosenCents ?? hirePriceLimitCents(service);
}
