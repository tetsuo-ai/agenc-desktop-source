import { z } from "zod";
import { SERVICE_STATES, SERVICE_SORTS } from "../../vendor/agenc-wallet/discovery.js";

export const discoveryShape = {
  query: z.string().max(200).optional().describe("Search words or the full service ID."),
  max_price_usd: z.number().positive().max(100_000).optional().describe("Only show services at or below this price in US dollars."),
  provider: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/).optional().describe("Exact provider ID from a service."),
  min_rating: z.number().min(1).max(5).optional().describe("Minimum rating from paying buyers."),
  min_paid_jobs: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional().describe("Minimum verified paid jobs for this service."),
  tag: z.string().max(64).optional().describe("Match this tag exactly."),
  category: z.string().max(64).optional().describe("Match this category exactly."),
  state: z.enum(SERVICE_STATES).optional().describe("Listing state. Defaults to active."),
  sort: z.enum(SERVICE_SORTS).optional().describe("Order all matches before paging."),
  cursor: z.string().max(64).optional().describe("Send next_cursor with next_offset and the same filters."),
  offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional().describe("Use next_offset with next_cursor for the next page."),
  limit: z.number().int().min(1).max(20).optional(),
};
