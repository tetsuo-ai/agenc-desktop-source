import type { ApprovalView, Money, ServiceView } from "../../../../vendor/agenc-wallet/types.js";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";

function sameAmount(a: Money, b: Money | null | undefined) {
  return !!b && (a.mint ?? null) === (b.mint ?? null) && a.lamports === b.lamports &&
    (a.units ?? a.lamports) === a.lamports && (b.units ?? b.lamports) === b.lamports &&
    (!a.mint || (a.mint === USDC_MINT && a.decimals === 6 && b.decimals === 6));
}

/** Catalog rows may omit terms. Compare every term the buyer actually saw.
 * Market renders the wallet's full quote before it offers confirmation. */
export function matchesDisplayedHire(service: ServiceView, approval: ApprovalView) {
  const quoted = approval.service;
  const proceeds = ["marketFee", "operatorFee", "sellerNet", "sellerNetIfForfeited"] as const;
  return quoted?.listing === service.listing &&
    quoted.provider === service.provider &&
    sameAmount(service.price, approval.price) && sameAmount(service.price, quoted.price) &&
    (service.listingVersion === undefined || quoted.listingVersion === service.listingVersion) &&
    (service.operator === undefined || quoted.operator === service.operator) &&
    (service.operatorFeeBps === undefined || quoted.operatorFeeBps === service.operatorFeeBps) &&
    proceeds.every(key => !service.proceeds?.[key] || sameAmount(service.proceeds[key], quoted.proceeds?.[key]));
}

/** Description and seller history can finish loading separately from the price. */
export function sameHireQuote(shown: ApprovalView, checked: ApprovalView) {
  const figures = ({ service, ...terms }: ApprovalView) => JSON.stringify(terms);
  return figures(shown) === figures(checked) && !!shown.service && matchesDisplayedHire(shown.service, checked);
}
