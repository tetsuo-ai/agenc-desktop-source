import type { HirePayoutQuote } from "../../../../vendor/agenc-wallet/hire-quote.js";
import { Dollars, SolDetails } from "./DollarsFirst.js";

/** The hire's exact terms: dollars in the open, every exact figure and the operator's address behind Details (real test 8). */
export function HirePayout({ quote }: { quote: HirePayoutQuote }) {
  const operatorShare = `Operator share (${quote.operatorFeeBps / 100}%)`;
  const marketplace = `Maximum marketplace fee (${quote.marketplaceFeeBps / 100}%)`;
  return <>
    <dl className="market-costs market-seller-details" style={{ overflowWrap: "anywhere" }}>
      <div><dt>Listing version</dt><dd>{quote.listingVersion}</dd></div>
      <div><dt>Exact price</dt><dd data-lamports={quote.price.lamports}><Dollars amount={quote.price} /></dd></div>
      <div><dt>Operator</dt><dd>{quote.operator ? "Takes a share, named in Details" : "None"}</dd></div>
      <div><dt>{operatorShare}</dt><dd><Dollars amount={quote.operatorFee} /></dd></div>
      <div><dt>{marketplace}</dt><dd><Dollars amount={quote.maximumMarketplaceFee} /></dd></div>
      <div><dt>Seller keeps at least</dt><dd><Dollars amount={quote.minimumSellerNet} /></dd></div>
      {quote.operatorFee.lamports !== "0" && <div><dt>If the operator cannot receive the fee</dt>
        <dd>The operator receives zero. The seller keeps at least <Dollars amount={quote.minimumSellerNetIfOperatorCannotReceive} />.</dd>
      </div>}
    </dl>
    <SolDetails rows={[["Exact price", quote.price], [operatorShare, quote.operatorFee], [marketplace, quote.maximumMarketplaceFee],
      ["Seller keeps at least", quote.minimumSellerNet],
      ...(quote.operatorFee.lamports !== "0" ? [["If the operator cannot receive the fee, the seller keeps at least", quote.minimumSellerNetIfOperatorCannotReceive] as const] : [])]}>
      {quote.operator && <p>Operator <code style={{ overflowWrap: "anywhere" }}>{quote.operator}</code></p>}
    </SolDetails>
  </>;
}
