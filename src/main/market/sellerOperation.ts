import type { SellerOperationReceipt } from "../../vendor/agenc-wallet/money-operations.js";
// Only an authenticated wallet receipt can resolve a lost seller reply.
// Listing state can change after signing. The funding receipt remains authoritative.
export type SellerPaymentReceipt = SellerOperationReceipt;

export function recoverSellerPayment(intent: { network: string; quoteId: string; seller: string }, receipt: SellerPaymentReceipt | null) {
  if (receipt === null || receipt.network !== intent.network || receipt.quoteId !== intent.quoteId ||
      receipt.seller !== intent.seller || !receipt.listingId || !receipt.offerId || !receipt.terms ||
      !/^(?:0|[1-9]\d*)$/.test(receipt.fundedLamports) || (receipt.fundedLamports !== "0" && !receipt.fundingSignature))
    return { state: "unknown", receipt: null } as const;
  return { state: receipt.state, receipt };
}

export interface ApprovedSellerPayment {
  operationId: string;
  quoteId: string;
  seller: string;
  network: string;
}

/** Read-only recovery for both the lost socket reply and a saved call after restart. */
export async function lookupSellerPayment(intent: ApprovedSellerPayment, lookup: (quoteId: string) => Promise<SellerPaymentReceipt | null>) {
  const found = recoverSellerPayment(intent, await lookup(intent.quoteId));
  const receipt = found.receipt;
  if (!receipt || found.state === "pending") return {
    ok: false, outcome: "unknown" as const, operation_id: intent.operationId, payment: receipt,
    message: "The seller payment is awaiting a verified receipt. Check this operation again.",
  };
  if (found.state === "failed") return {
    ok: false, outcome: "refused" as const, operation_id: intent.operationId, payment: receipt,
    message: "The wallet confirmed that the funding transaction failed.",
  };
  return {
    ok: true, outcome: "pending" as const, operation_id: intent.operationId, payment: receipt,
    message: `Funding confirmed for listing ${receipt.listingId}. Check the listing for its publication status.`,
  };
}
