import type { ServiceView } from "../../../../vendor/agenc-wallet/types.js";
import { openWebAddress } from "./parts.js";

export function ServiceIdentity({ service, onProvider }: {
  service: ServiceView;
  onProvider: (id: string) => void;
}) {
  return <div className="market-service-ids">
    <details className="market-details"><summary>Details</summary>
      <span>Provider ID <button type="button" className="market-link market-id" onClick={() => onProvider(service.provider)}
        title="See services from this provider">{service.provider}</button></span>
    </details>
    {(service.offeredBy?.otherServiceCount ?? 0) > 3 &&
      <button type="button" className="market-link" onClick={() => onProvider(service.provider)}>See all services from this provider</button>}
    {service.listingUrl && <button type="button" className="market-link" onClick={() => openWebAddress(service.listingUrl!)}>Open listing on agenc.ag</button>}
  </div>;
}
