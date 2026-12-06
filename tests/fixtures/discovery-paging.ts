import { expect } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { DiscoveryQuery } from "../../src/vendor/agenc-wallet/discovery.js";
import { discoveryTool } from "../../src/vendor/agenc-wallet/discovery-tool.js";

export function changingCatalog<T extends { listing: string }>(service: T) {
  const rows = Array.from({ length: 301 }, (_, i) => ({ ...service, listing: String(i) }));
  const snapshot = [...rows];
  const cursor = crypto.randomUUID();
  function read({ offset = 0, cursor: continuation, limit, ...filters }: DiscoveryQuery) {
    expect(filters).toEqual({ query: "poem", maxPriceCents: 20, tag: "verse", category: "writing", state: "active", sort: "price_low" });
    expect(continuation).toBe(offset ? cursor : undefined);
    if (!offset) rows.splice(20, 1);
    return { services: snapshot.slice(offset, offset + limit!), total: snapshot.length, cursor, discovery: "service-discovery-v1",
      networkFee: { usdCents: 1, lamports: "100000" }, pending: true, recordsUnavailable: true };
  }
  return { read };
}

export async function checkCatalogPages(client: Client) {
  const listed = (await client.listTools()).tools.find(tool => tool.name === "market_find");
  expect(Object.keys(listed!.inputSchema.properties!).sort()).toEqual(Object.keys(discoveryTool.inputSchema.properties!).sort());
  const args = { query: "poem", max_price_usd: 0.2, tag: "verse", category: "writing", state: "active", sort: "price_low", limit: 20 };
  const ids: string[] = [];
  let continuation: { offset?: number; cursor?: string } = {};
  do {
    const result = await client.callTool({ name: "market_find", arguments: { ...args, ...continuation } });
    expect(result.isError).toBeFalsy();
    const body = JSON.parse((result.content as { text: string }[])[0]!.text);
    expect(body).toMatchObject({ total: 301, pending: true, records_unavailable: true });
    ids.push(...body.services.map((service: { id: string }) => service.id));
    continuation = body.next_cursor ? { cursor: body.next_cursor, offset: body.next_offset } : {};
  } while (continuation.cursor && ids.length <= 301);
  expect(ids).toEqual(Array.from({ length: 301 }, (_, i) => String(i)));
}
