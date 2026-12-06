import type { ApprovalView, ServiceView } from "../../../../vendor/agenc-wallet/types.js";

/** Catalog rows may omit terms. Compare every term the buyer actually saw.
 * Market renders the wallet's full quote before it offers confirmation. */
export function matchesDisplayedHire(service: ServiceView, approval: ApprovalView) {
  const quoted = approval.service;
  const proceeds = ["marketFee", "operatorFee", "sellerNet", "sellerNetIfForfeited"] as const;
  return quoted?.listing === service.listing && approval.price.lamports === service.price.lamports &&
    (service.listingVersion === undefined || quoted.listingVersion === service.listingVersion) &&
    (service.operator === undefined || quoted.operator === service.operator) &&
    (service.operatorFeeBps === undefined || quoted.operatorFeeBps === service.operatorFeeBps) &&
    proceeds.every(key => !service.proceeds?.[key] || quoted.proceeds?.[key]?.lamports === service.proceeds[key]?.lamports);
}
