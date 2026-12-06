import type { LocalModelDetail } from "../../shared/types.js";

/**
 * A provider's last live model listing, shared by every composer, so a new
 * chat's model browser shows it at once instead of fetching it again.
 */
export interface LiveModelListing {
  readonly models: readonly string[];
  readonly details: Readonly<Record<string, LocalModelDetail>>;
  /** When the listing was read, in epoch milliseconds. */
  readonly at: number;
}

/** A listing younger than this is shown without a refresh. */
export const LIVE_MODEL_FRESH_MS = 60_000;

const listings = new Map<string, LiveModelListing>();

/** One listing per provider and endpoint, so a changed server URL reads anew. */
export function liveModelKey(providerId: string, url: string): string {
  return JSON.stringify([providerId, url]);
}

export function cachedLiveModels(key: string): LiveModelListing | undefined {
  return listings.get(key);
}

export function storeLiveModels(
  key: string,
  models: readonly string[],
  details: Readonly<Record<string, LocalModelDetail>>,
  at: number = Date.now(),
): void {
  listings.set(key, { models, details, at });
}
