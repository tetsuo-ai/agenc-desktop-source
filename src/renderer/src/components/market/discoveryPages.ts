import { DISCOVERY_CAPABILITY, DISCOVERY_UPDATE, needsDiscovery, type DiscoveryPage, type DiscoveryQuery } from "../../../../vendor/agenc-wallet/discovery.js";
import { MarketError, marketCall } from "../../market.js";
import type { ServiceView } from "../../../../vendor/agenc-wallet/types.js";

export const SERVICES_PAGE = 50;
/** A snapshot can check the seller behind an open service without refreshing the list. */
export type CatalogPage = DiscoveryPage & { recordCursor?: string; proving?: boolean };
type CatalogQuery = DiscoveryQuery & { recordCursor?: string; orderCursor?: string; proveListing?: string };
type Read = (params: DiscoveryQuery) => Promise<DiscoveryPage>;

/** Older services omit the seller's completion count when payments are unavailable. */
type SellerRow = ServiceView & { sellerFinished?: number };
const recordOf = ({ record, offeredBy, rating, ratingCount, jobsDone, paid, paidUsdc, buyers, sellerFinished }: SellerRow) =>
  ({ record, offeredBy, rating, ratingCount, jobsDone, paid, paidUsdc, buyers, sellerFinished });
/** Fill records alone. A local check can never change a quote, the terms or a row's position. */
export function fillRecords(shown: ServiceView[], fresh: readonly SellerRow[], waiting: ReadonlySet<string>) {
  const byId = new Map(fresh.map(row => [row.listing, row]));
  const filled = shown.map(row => {
    const next = byId.get(row.listing);
    if (!next || next.provider !== row.provider || next.specHashHex !== row.specHashHex
      || next.record === "loading" || !waiting.has(row.listing)
      || (row.record === "ready" && next.record !== "ready" && (!next.sellerFinished || row.jobsDone > 0))) return row;
    return { ...row, ...recordOf(next) };
  });
  return filled.some((row, i) => row !== shown[i]) ? filled : shown;
}

/** What the provider wrote about the service, as a whole. */
const wordsOf = ({ details, summary, description, tags, inputs, outputs, terms, supplier }: ServiceView & { readonly supplier?: unknown }) =>
  ({ details, summary, description, tags, inputs, outputs, terms, supplier });

/**
 * `service` with its seller's record, and the words it commits to, from the first of `views` that has read them
 * (0.1.35). A list read and a quote may each read both afresh: what was read stays on screen until it is read again,
 * never back to "Reading…".
 */
export function withRead(service: ServiceView, ...views: readonly SellerRow[]): ServiceView {
  // Keep a known payment through a gap. An older zero cannot overrule new completions.
  const ready = views.find(view => view.provider === service.provider && view.record === "ready");
  const seller = ready?.jobsDone ? ready : views.find(view => view.provider === service.provider && view.sellerFinished) ?? ready;
  const words = views.find((view) => view.details === "ready" && view.specHashHex === service.specHashHex);
  return { ...service, ...(seller && recordOf(seller)), ...(words && wordsOf(words)) };
}

/** Background reads begun under a form only fill gaps. An earlier read can still bring a new price. */
export function fillServiceRow(shown: readonly ServiceView[], fresh: readonly ServiceView[], listing: string, fillOnly: boolean) {
  const read = fresh.find((row) => row.listing === listing);
  return shown.map(row => {
    if (!read || row.listing !== listing) return row;
    return fillOnly ? withRead(row, row, read) : withRead(read, read, row);
  });
}

/** Reconcile this snapshot's eligible rows with the positions already on screen. */
export function refreshServiceRows(shown: readonly ServiceView[], fresh: readonly ServiceView[]) {
  if (shown.length === 0) return [...fresh];
  const byId = new Map(fresh.map((row) => [row.listing, row]));
  const shownIds = new Set(shown.map((row) => row.listing));
  const additions = fresh.filter((row) => !shownIds.has(row.listing)).values();
  const services: ServiceView[] = [];
  for (const row of shown) {
    const updated = byId.get(row.listing);
    const next = updated ? withRead(updated, updated, row) : additions.next().value;
    if (next) services.push(next);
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
export async function readServiceWindow(query: CatalogQuery, rows: number, current: () => boolean, read?: Read): Promise<CatalogPage> {
  const first = await readServicePage({ ...query, limit: SERVICES_PAGE }, current, read);
  const services = [...first.services];
  const seen = new Set(services.map(row => row.listing));
  let proving = !!(first as CatalogPage).proving;
  let pending = !!first.pending;
  let recordsUnavailable = !!first.recordsUnavailable;
  while (services.length < Math.min(first.total, rows)) {
    if (!first.cursor) throw new MarketError("NOT_AVAILABLE", DISCOVERY_UPDATE);
    const page = await readServicePage({ ...query, ...(query.recordCursor && { recordCursor: first.cursor }),
      limit: SERVICES_PAGE, offset: services.length, cursor: first.cursor }, current, read);
    if (page.services.length === 0 || page.cursor !== first.cursor || page.total !== first.total) {
      throw new MarketError("BAD_REQUEST", "The results changed. Search again.");
    }
    for (const row of page.services) {
      if (seen.has(row.listing)) throw new MarketError("BAD_REQUEST", "The results changed. Search again.");
      seen.add(row.listing);
    }
    proving ||= !!(page as CatalogPage).proving;
    pending ||= !!page.pending;
    recordsUnavailable ||= !!page.recordsUnavailable;
    services.push(...page.services);
  }
  return { ...first, services, pending, recordsUnavailable, ...(proving && { proving }) };
}
