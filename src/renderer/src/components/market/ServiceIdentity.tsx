import type { ReactNode } from "react";
import type { ServiceView } from "../../../../vendor/agenc-wallet/types.js";
import { openWebAddress, plural } from "./parts.js";

/** The provider's other services in words. A count that was not read is not zero. */
function otherServicesLine(count: number | undefined): string {
  if (count === undefined) return "Number of other services from this provider not known";
  if (count === 0) return "No other services from this provider";
  return `${plural(count, "other service", "other services")} from this provider`;
}

export function ServiceIdentity({ service, onProvider, report }: {
  service: ServiceView;
  onProvider: (id: string) => void;
  report?: ReactNode;
}) {
  const others = service.offeredBy?.otherServiceCount;
  return <div className="market-service-ids">
    <details className="market-details"><summary>Details</summary>
      <span>Provider ID <button type="button" className="market-link market-id" onClick={() => onProvider(service.provider)}
        title="See services from this provider">{service.provider}</button></span>
      {/* While the provider is being read, "not known" would be too early. */}
      {service.record !== "loading" && <div>{otherServicesLine(others)}</div>}
    </details>
    {(others ?? 0) > 3 &&
      <button type="button" className="market-link" onClick={() => onProvider(service.provider)}>See all services from this provider</button>}
    {(service.listingUrl || report) && <div className="market-listing-links">
      {service.listingUrl && <button type="button" className="market-link" onClick={() => openWebAddress(service.listingUrl!)}>Open listing on agenc.ag</button>}
      {report}
    </div>}
  </div>;
}
