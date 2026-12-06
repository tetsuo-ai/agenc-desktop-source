import { createRoot } from "react-dom/client";
import { ServiceRehearsal } from "../../src/renderer/src/components/market/ServiceRehearsal";
import { FundingFigures } from "../../src/renderer/src/components/market/SellerQuote";
import { OfferAskCard } from "../../src/renderer/src/components/market/parts";
import { JobMargin } from "../../src/renderer/src/components/market/JobMargin";

// A disposable Electron window. The parent test supplies a real sandbox quote,
// and receives only the quote ID selected on its card.
const host = (window as any).fixture;
const root = createRoot(document.getElementById("root")!);
void host.fixture().then((data: any) => {
  if (data.mode === "rehearse") {
    root.render(<ServiceRehearsal disabled={false} rehearse={host.rehearse} onChange={() => {}} />);
  } else if (data.mode === "approve") {
    const ask = { id: "sample", kind: "new", agentName: "Seller", name: data.offer.name,
      description: data.offer.summary, priceCents: data.quote.offerPrice.usdCents, quote: data.quote,
      charged: true, cost: data.quote.listings, note: null, funding: null, enableEarns: true, network: "sandbox", createdAt: Date.now(),
      expiresAt: data.quote.expiresAt } as any;
    const onDecide = async (yes: boolean) => host.decide(yes ? data.quote.quoteId : null);
    root.render(<><article><FundingFigures quote={data.quote} /></article>
      <section><OfferAskCard ask={ask} onDecide={onDecide} /></section>
      <aside><OfferAskCard ask={ask} compact onDecide={onDecide} /></aside></>);
  } else root.render(<JobMargin credit={data.credit} usage={data.usage} />);
});
