import { useState, useEffect, useRef, type ReactNode } from "react";
import type { AgentView, ApprovalView, JobView, ServiceView } from "../../../../vendor/agenc-wallet/types.js";
import { selectedListingTerms, type ListingAgreement } from "../../../../vendor/agenc-wallet/listing-exchange.js";
import { useNow } from "../../market.js";
import { JobQuoteDetails, focusOnLoss } from "./parts.js";
import { usePanelQuote, type QuotePress } from "./panelQuote.js";
import { useKeptFields, type FormSlot } from "./purchaseJournal.js";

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

export function InquiryCheckout({ agreement, service, inquiries, buyer, maxPriceCents, confirm, onHired, form, shown, paused }: {
  agreement: ListingAgreement; service: ServiceView; buyer: AgentView; maxPriceCents?: number;
  inquiries?: ReactNode;
  form?: FormSlot; shown?: boolean; paused?: boolean;
  confirm(id: string, revision: string | undefined, press: QuotePress): Promise<JobView>; onHired(job: JobView): void;
}) {
  const saved = form?.saved?.fields;
  const [request, setRequest] = useState(saved?.request ?? "");
  const revision = useKeptFields(form, {
    request, agentId: buyer.id, criteria: saved?.criteria ?? "", date: saved?.date ?? "",
    reviewUnit: saved?.reviewUnit ?? "86400", reviewText: saved?.reviewText ?? "1",
  });
  const heading = useRef<HTMLParagraphElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Only a limit the person set binds in dollars, as in the hire form.
  const params = { agentId: buyer.id, listing: service.listing, request: request.trim(), listingAgreement: agreement,
    expectedPriceLamports: service.price.lamports, ...(service.price.mint && {expectedMint:service.price.mint}), expectedSpecHash: service.specHashHex, maxPriceCents };
  const draft = usePanelQuote(request.trim() && (service.price.mint || (maxPriceCents ?? service.price.usdCents) != null) ? { method: "wallet.quoteHire", params } : null, { shown, paused: busy || paused });
  const terms = agreement.selected.map(i => agreement.reply.message.terms[i]);
  // An older wallet could ignore an unfamiliar attachment. Require the authenticated agreement digest in the card.
  const quote = draft.quote;
  const now = useNow(1000);
  const inquiry = quote?.terms?.inquiry;
  const bound = useVerifiedHireTerms(agreement, buyer.address, service.listing, quote, now);
  const expired = quote !== undefined && quote.expiresAt <= now;
  return <div className="market-hire-form">
    {inquiries && <div className="market-service-details">{inquiries}</div>}
    <p ref={heading} tabIndex={-1}>Buying as {buyer.name}</p>
    <ul>{terms.map((term,i) => <li key={i}>{term}</li>)}</ul>
    <label>Public hire brief <textarea disabled={busy} value={request} maxLength={2000} onChange={e => setRequest(e.target.value)} /></label>
    {inquiry && bound && <dl>
      <dt>Listing version</dt><dd>{inquiry.version}</dd>
      <dt>Provider</dt><dd>{inquiry.provider}</dd>
      <dt>Buyer</dt><dd>{inquiry.buyer}</dd>
      <dt>Pays and reviews</dt><dd>{inquiry.payingCreator}</dd>
      <dt>Agreement</dt><dd>{inquiry.agreementHash}</dd>
    </dl>}
    {quote && <JobQuoteDetails approval={quote} />}
    <p className={draft.change ? "market-muted" : "market-sr"} data-market-exact-amount="" role="status">{draft.change}</p>
    {quote && !bound && <p role="alert">Market could not confirm the selected terms.</p>}
    {expired && <p role="alert">The quote expired. <button ref={focusOnLoss(heading)} onClick={draft.refresh}>Refresh quote</button></p>}
    {(draft.error || error) && <p role="alert">{draft.error || error} <button ref={focusOnLoss(heading)} onClick={draft.refresh}>Refresh quote</button></p>}
    <button ref={focusOnLoss(heading)} type="button" key={quote?.id} disabled={!quote || !bound || expired || busy || paused || shown === false} onClick={async () => {
      const press = draft.press();
      if (!press || !bound) return;
      setBusy(true); setError("");
      try { onHired(await confirm(press.quote.id, revision.current, press)); }
      catch (err) { setError(err instanceof Error ? err.message : "The purchase could not be confirmed."); }
      finally { setBusy(false); }
    }}>Approve hire with selected terms</button>
  </div>;
}
