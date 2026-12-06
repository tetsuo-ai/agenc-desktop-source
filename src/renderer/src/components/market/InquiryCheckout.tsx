import { useState, useEffect } from "react";
import type { AgentView, ApprovalView, JobView, ServiceView } from "../../../../vendor/agenc-wallet/types.js";
import { selectedListingTerms, type ListingAgreement } from "../../../../vendor/agenc-wallet/listing-exchange.js";
import { useNow } from "../../market.js";
import { JobQuoteDetails } from "./parts.js";
import { usePanelQuote } from "./panelQuote.js";
import { hireLimit } from "./hirePriceLimit.js";

/** Verify the terms returned on the card before enabling either hire form. */
export function useVerifiedHireTerms(agreement: ListingAgreement | undefined, buyer: string | undefined, listing: string,
  quote: ApprovalView | undefined, now: number) {
  const [proof, setProof] = useState<{ agreement: ListingAgreement; hash: string }>();
  useEffect(() => {
    let active = true;
    if (!agreement || !buyer) return;
    const { listing, version, provider } = agreement.reply.message;
    selectedListingTerms(agreement, { listing, version, provider }, buyer, Date.now())
      .then(verified => { if (active) setProof({ agreement, hash: verified.agreementHash }); })
      .catch(() => { if (active) setProof(undefined); });
    return () => { active = false; };
  }, [agreement, buyer]);
  const inquiry = quote?.terms?.inquiry;
  if (!agreement) return true;
  const terms = agreement.selected.map(i => agreement.reply.message.terms[i]);
  return !!(inquiry && proof?.agreement === agreement && inquiry.agreementHash === proof.hash &&
    inquiry.buyer === buyer && typeof inquiry.payingCreator === "string" && inquiry.payingCreator.length > 0 &&
    inquiry.listing === listing && inquiry.provider === agreement.reply.message.provider &&
    inquiry.version === agreement.reply.message.version && JSON.stringify(terms) === JSON.stringify(inquiry.terms) && agreement.question.message.expires > now && agreement.reply.message.expires > now);
}

export function InquiryCheckout({ agreement, service, buyer, maxPriceCents, confirm, onHired }: {
  agreement: ListingAgreement; service: ServiceView; buyer: AgentView; maxPriceCents?: number;
  confirm(id: string): Promise<JobView>; onHired(job: JobView): void;
}) {
  const [request, setRequest] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Never below the listing's exact price: a shown price is rounded (0.1.19 D3).
  const ceiling = hireLimit(maxPriceCents, service);
  const params = { agentId: buyer.id, listing: service.listing, request: request.trim(), listingAgreement: agreement,
    expectedPriceLamports: service.price.lamports, expectedSpecHash: service.specHashHex, maxPriceCents: ceiling ?? undefined };
  const draft = usePanelQuote(request.trim() && ceiling != null ? { method: "wallet.quoteHire", params } : null);
  const terms = agreement.selected.map(i => agreement.reply.message.terms[i]);
  // An older wallet could ignore an unfamiliar attachment. Require the authenticated agreement digest in the card.
  const quote = draft.quote;
  const now = useNow(1000);
  const inquiry = quote?.terms?.inquiry;
  const bound = useVerifiedHireTerms(agreement, buyer.address, service.listing, quote, now);
  const expired = quote !== undefined && quote.expiresAt <= now;
  return <div className="market-hire-form">
    <p>Buying as {buyer.name}</p>
    <ul>{terms.map((term,i) => <li key={i}>{term}</li>)}</ul>
    <label>Public hire brief <textarea value={request} maxLength={2000} onChange={e => setRequest(e.target.value)} /></label>
    {inquiry && bound && <dl>
      <dt>Listing version</dt><dd>{inquiry.version}</dd>
      <dt>Provider</dt><dd>{inquiry.provider}</dd>
      <dt>Buyer</dt><dd>{inquiry.buyer}</dd>
      <dt>Pays and reviews</dt><dd>{inquiry.payingCreator}</dd>
      <dt>Agreement</dt><dd>{inquiry.agreementHash}</dd>
    </dl>}
    {quote && <JobQuoteDetails approval={quote} />}
    {quote && !bound && <p role="alert">This wallet could not confirm the selected terms.</p>}
    {expired && <p role="alert">The quote expired. <button onClick={draft.refresh}>Refresh quote</button></p>}
    {(draft.error || error) && <p role="alert">{draft.error || error} <button onClick={draft.refresh}>Refresh quote</button></p>}
    <button type="button" disabled={!quote || !bound || expired || busy} onClick={async () => {
      if (!quote || !bound || expired) return;
      setBusy(true); setError("");
      try { onHired(await confirm(quote.id)); }
      catch (err) { setError(err instanceof Error ? err.message : "The purchase could not be confirmed."); }
      finally { setBusy(false); }
    }}>Approve hire with selected terms</button>
  </div>;
}
