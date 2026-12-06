import { DISCOVERY_CAPABILITY, DISCOVERY_UPDATE, needsDiscovery, type DiscoveryPage, type DiscoveryQuery } from "../../../../vendor/agenc-wallet/discovery.js";
import { MarketError, marketCall } from "../../market.js";
import type { ServiceView } from "../../../../vendor/agenc-wallet/types.js";

export const SERVICES_PAGE = 50;
type Read = (params: DiscoveryQuery) => Promise<DiscoveryPage>;

/** Reconcile this snapshot's eligible rows with the positions already on screen. */
export function refreshServiceRows(shown: readonly ServiceView[], fresh: readonly ServiceView[]) {
  if (shown.length === 0) return [...fresh];
  const byId = new Map(fresh.map((row) => [row.listing, row]));
  const shownIds = new Set(shown.map((row) => row.listing));
  const additions = fresh.filter((row) => !shownIds.has(row.listing)).values();
  const services: ServiceView[] = [];
  for (const row of shown) {
    const updated = byId.get(row.listing) ?? additions.next().value;
    if (updated) services.push(updated);
  }
  return [...services, ...additions];
}

export async function readServicePage(params: DiscoveryQuery, current: () => boolean,
  read: Read = (query) => marketCall("market.find", query)) {
  for (let attempt = 0; ; attempt++) {
    if (!current()) throw new Error("Search changed.");
    try {
      const answer = await read(params);
      if (needsDiscovery(params) && answer.discovery !== DISCOVERY_CAPABILITY) {
        throw new MarketError("NOT_AVAILABLE", DISCOVERY_UPDATE);
      }
      return answer;
    } catch (error) {
      // The wallet already waited out a busy network before it said NETWORK: asking again at once only adds to the
      // storm (0.1.20 D4). A busy wallet (BUSY) answers again in a moment.
      if (attempt >= 2 || !(error instanceof MarketError) || error.code !== "BUSY") throw error;
      await new Promise((resolve) => setTimeout(resolve, 150 * 2 ** attempt));
    }
  }
}

/** Refresh page one first, then use its snapshot for the rest. One outstanding page per search. */
export async function readServiceWindow(query: DiscoveryQuery, rows: number, current: () => boolean, read?: Read) {
  const first = await readServicePage({ ...query, limit: SERVICES_PAGE }, current, read);
  const services = [...first.services];
  const seen = new Set(services.map(row => row.listing));
  let pending = !!first.pending;
  let recordsUnavailable = !!first.recordsUnavailable;
  while (services.length < Math.min(first.total, rows)) {
    if (!first.cursor) throw new MarketError("NOT_AVAILABLE", DISCOVERY_UPDATE);
    const page = await readServicePage({ ...query, limit: SERVICES_PAGE, offset: services.length, cursor: first.cursor }, current, read);
    if (page.services.length === 0 || page.cursor !== first.cursor || page.total !== first.total) {
      throw new MarketError("BAD_REQUEST", "The results changed. Search again.");
    }
    for (const row of page.services) {
      if (seen.has(row.listing)) throw new MarketError("BAD_REQUEST", "The results changed. Search again.");
      seen.add(row.listing);
    }
    pending ||= !!page.pending;
    recordsUnavailable ||= !!page.recordsUnavailable;
    services.push(...page.services);
  }
  return { ...first, services, pending, recordsUnavailable };
}
