/**
 * Money review item 4: one check, for the Market panel and the chat card, that
 * a service change costs something the wallet could not price. Such a change
 * waits ("Cost unavailable"), as a hire with no price does.
 */

import { completeOfferFunding, type MarketOfferAsk } from "../../../../shared/market.js";

export function offerUnpriced(ask: Pick<MarketOfferAsk, "funding" | "charged" | "cost">): boolean {
  return ask.funding !== null ? !completeOfferFunding(ask.funding) : ask.charged && ask.cost === null;
}
