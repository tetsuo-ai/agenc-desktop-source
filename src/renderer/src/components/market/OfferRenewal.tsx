import type { OfferView } from "../../../../vendor/agenc-wallet/types.js";
import { useRef } from "react";
import { marketCall } from "../../market.js";
import { ActionError, useAction } from "./parts.js";
import { SellerReviewCard, useSellerReview } from "./SellerQuote.js";

export function renewalDue(offer: OfferView, now: number): boolean {
  const end = (offer.approvalEndsAt ?? 0) * 1000;
  return offer.wanted && offer.listed && !offer.retired && offer.status === "live" &&
    (offer.renewal === "waiting" || offer.renewal === "refused" || offer.renewal === "needs_money") &&
    end > now && end - now <= 14 * 86_400_000;
}

/** The services a person asked for, as they stood when Market answered. */
const asked = new Map<string, OfferView>();
const keyOf = (agentId: string, offer: OfferView): string => `${agentId}:${offer.id}`;

export function renewalLine(agentId: string, offer: OfferView): string {
  const end = new Date(offer.approvalEndsAt! * 1000);
  const date = end.toLocaleDateString(undefined, { month: "long", day: "numeric" });
  const time = end.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (offer.renewal === "refused") return `Market can't approve this wording again. Change it to stay in Hire after ${date}, ${time}.`;
  const line = `To stay in Hire after ${date}, ${time}, this service needs a new approval.`;
  // Said only on a later read, so an approval that did come never passes by this sentence.
  const before = asked.get(keyOf(agentId, offer));
  return offer.renewal === "waiting" && before && before !== offer && before.approvalEndsAt === offer.approvalEndsAt
    ? `${line} There is none yet. AgenC tries again by itself.` : line;
}

export const RENEW_LABEL = "Renew approval";

interface Props {
  agentId: string;
  agentName: string;
  offer: OfferView;
  refresh: () => void;
  disabled?: boolean;
}

/** Use only the saved service. A draft price or description on Home stays in its editor. */
export function RenewButton({ agentId, agentName, offer, refresh, disabled }: Props) {
  const action = useAction(refresh);
  const seller = useSellerReview(agentId, action.run);
  const shown = useRef(offer);
  shown.current = offer;
  const retry = () => {
    if (offer.renewal === "needs_money") seller.start({ renew: offer.id, name: offer.name });
    else void action.run(async () => {
      await marketCall("earn.renew", { agentId, offerId: offer.id }, true);
      asked.set(keyOf(agentId, offer), shown.current);
    });
  };
  return <>
    {!seller.review && <button type="button" className="market-button market-button-primary"
      disabled={disabled || action.busy} onClick={retry}>{RENEW_LABEL}</button>}
    <SellerReviewCard flow={seller} agentName={agentName} disabled={disabled || action.busy} />
    <ActionError {...action} />
  </>;
}

export function OfferRenewal({ now, ...props }: Props & { now: number }) {
  if (!renewalDue(props.offer, now)) return null;
  return <>
    <small>{renewalLine(props.agentId, props.offer)}</small>
    {props.offer.renewal !== "refused" && <RenewButton {...props} />}
  </>;
}
