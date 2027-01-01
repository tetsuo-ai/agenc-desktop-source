/**
 * Before "Take it all back" on an agent whose service is on offer (rt6-a, rt8-b): the service stops
 * taking jobs until money comes back, and how much it needs, from the wallet's own funding quote
 * (`earn.quote`: what it keeps for running jobs). Display only: the transfer is quoted and confirmed
 * as before.
 */
import { shownExact } from "./displayAmount.js";
import type { AgentView, EarnFundingQuote, Money, OfferView } from "../../../../vendor/agenc-wallet/types.js";
import { marketDollars } from "../../market.js";
import { useOfferEditQuote } from "./offerEditQuote.js";

/** The agent's service on offer now, if it takes jobs. */
export function offerOnOffer(agent: Pick<AgentView, "earn">): OfferView | null {
  if (!agent.earn.enabled) return null;
  return agent.earn.offers.find((offer) => offer.status === "live") ?? null;
}

/** What the agent keeps to take its jobs: claim deposits, claim rent and its fee reserve. */
export function runningNeeds(quote: EarnFundingQuote | undefined): Money | null {
  const seller = quote?.sellerFunding;
  if (!quote || !seller) return null;
  let lamports = 0n;
  let cents: number | null = 0;
  for (const part of [seller.claimDeposits, seller.refundableClaimRent, seller.feeReserve, quote.networkReserve]) {
    if (part === undefined) continue;
    try { lamports += BigInt(part.lamports); } catch { return null; }
    cents = cents === null || part.usdCents === null ? null : cents + part.usdCents;
  }
  return lamports > 0n ? { lamports: lamports.toString(), usdCents: cents } : null;
}

export function takeBackWarningText(service: string, needs: Money | null): string {
  const amount = needs === null ? null : marketDollars(needs);
  return amount === null
    ? `${service} is on offer. With all of its money taken back it stops taking jobs until money comes back.`
    : `${service} is on offer. With all of its money taken back it stops taking jobs until money comes back: it needs ${amount} to take them.`;
}

export function usdcTakeBackWarning(service: string, deposits?: Money): string {
  return deposits
    ? `${service} is on offer. Leave ${shownExact(deposits)} for job deposits.`
    : `${service} is on offer. Taking USDC back may leave too little for job deposits.`;
}

export function TakeBackWarning({ agent, usdc = false }: { readonly agent: AgentView; readonly usdc?: boolean }) {
  const offer = offerOnOffer(agent);
  const { quote } = useOfferEditQuote(offer === null ? null : { agentId: agent.id, offerId: offer.id });
  if (offer === null) return null;
  return <p className="market-warn-box" role="note">{usdc
    ? usdcTakeBackWarning(offer.name, quote?.sellerFunding?.usdcDeposits)
    : takeBackWarningText(offer.name, runningNeeds(quote))}</p>;
}
