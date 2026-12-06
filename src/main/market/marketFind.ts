import { readPublicJson } from "./marketPublicReads.js";
import { verifiedExchange, type ListingExchangeView } from "../../vendor/agenc-wallet/listing-exchange.js";
import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { DiscoveryPage, DiscoveryQuery } from "../../vendor/agenc-wallet/discovery.js";
import { findServices as formatPublicSearch } from "../../vendor/agenc-wallet/discovery-tool.js";
import type { MethodParams } from "../../vendor/agenc-wallet/protocol.js";
import { WalletClientError, type WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import { runMarketTool } from "../../vendor/agenc-wallet/tools.js";
import type { ServiceView } from "../../vendor/agenc-wallet/types.js";
import { inDollars } from "./answerDollars.js";

/**
 * A service as an agent needs it to choose and hire (rt11-b): dollars only,
 * no raw lamports and no operator address. Every id a later call takes stays
 * (the service id for a hire, provider_id for a search by provider, the
 * supplier digest).
 */
export function serviceForAgent(service: Record<string, unknown>): Record<string, unknown> {
  const { price_lamports: _lamports, operator, proceeds, ...rest } = service;
  return {
    ...rest,
    ...(operator !== undefined ? { operator_paid: typeof operator === "string" && operator.length > 0 } : {}),
    ...(proceeds !== undefined ? { proceeds: inDollars(proceeds) } : {}),
  };
}

/** A market_find answer with each service as an agent needs it. */
export function findForAgent<T>(answer: T): T {
  const services = (answer as { services?: unknown }).services;
  if (!Array.isArray(services)) return answer;
  return { ...answer, services: services.map((row) => row !== null && typeof row === "object" ? serviceForAgent(row as Record<string, unknown>) : row) };
}

/** Keep one ranking and its diagnostics when a chat asks for the whole list. */
async function readSnapshot(search: (query: DiscoveryQuery) => Promise<DiscoveryPage>, params: DiscoveryQuery,
  singlePage: boolean, signal: AbortSignal): Promise<DiscoveryPage> {
  let offset = params.offset ?? 0;
  let cursor = params.cursor;
  const listings = new Set<string>();
  const services: ServiceView[] = [];
  let total: number | undefined;
  let pending = false;
  let recordsUnavailable = false;
  for (;;) {
    signal.throwIfAborted();
    const page = await search({ ...params, offset, ...(cursor && { cursor }) });
    total ??= page.total;
    if (total !== page.total || (cursor && page.cursor !== cursor))
      throw new WalletClientError("NETWORK", "The service list changed while reading it. Search again.");
    for (const row of page.services) {
      if (listings.has(row.listing)) throw new WalletClientError("NETWORK", "The service list repeated a listing. Search again.");
      listings.add(row.listing);
      services.push(row);
    }
    pending ||= !!page.pending;
    recordsUnavailable ||= !!page.recordsUnavailable;
    offset += page.services.length;
    if (offset >= total || singlePage || !page.cursor)
      return { ...page, services, pending, recordsUnavailable };
    if (!page.services.length) throw new WalletClientError("NETWORK", "Market could not read the next page. Search again.");
    cursor = page.cursor;
  }
}

export async function findServices(client: WalletClient, agentId: string, args: Record<string, unknown>, signal: AbortSignal) {
  let legacyLimit = false;
  const read = async (_method: string, params: DiscoveryQuery) => {
    const page = await readSnapshot(q => client.call("market.find", q, { signal }), params, args.limit !== undefined, signal);
    legacyLimit = !page.discovery && page.total >= 300;
    return page;
  };
  const answer = await runMarketTool({ ...client, call: read as WalletClient["call"] }, agentId, "market_find", { ...args, limit: args.limit ?? 20 }, { signal });
  if (legacyLimit && answer.ok) return findForAgent({ ...answer, message: answer.message + " The 0.1.15 wallet reads at most 300 listings. More services may exist." });
  return findForAgent(answer);
}

/**
 * A managed instance keeps the ranking cursor alive across panel and chat reads. It runs on `node`, the runtime the
 * wallet itself runs on (resolveNode): the wallet bundle needs node:sqlite, which Electron's own Node (20) lacks, so a
 * public discovery started on Electron died at load and Hire on Real money said "Public search is unavailable" (0.1.18).
 */
export function createPublicCatalogClient(serviceFile: string, node: string) {
  let child: ChildProcess | undefined;
  const pending = new Map<string, { resolve: (page: DiscoveryPage) => void; reject: (e: Error) => void }>();
  function close() {
    child?.kill();
    child = undefined;
    for (const call of pending.values()) call.reject(new Error("Public discovery closed. Start the search again."));
    pending.clear();
  }
  return { close, async search(query: DiscoveryQuery): Promise<DiscoveryPage> {
    if (!child) {
      // Nothing of Desktop's environment but what Node needs to reach the network on Windows.
      const env = Object.fromEntries(["SystemRoot", "windir", "TEMP", "TMP"].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []));
      const worker = fork(serviceFile, ["public-discovery"], {
        stdio: ["ignore", "ignore", "ignore", "ipc"], execArgv: [], execPath: node, env,
      });
      child = worker;
      const stopped = () => { if (child === worker) close(); };
      worker.once("exit", stopped);
      worker.once("error", stopped);
      worker.on("message", (reply: { id: string; page: DiscoveryPage; error?: string }) => {
        if (reply.error) pending.get(reply.id)?.reject(new Error(reply.error));
        else pending.get(reply.id)?.resolve(reply.page);
      });
    }
    const id = randomUUID();
    let timer: NodeJS.Timeout | undefined;
    try {
      return await new Promise<DiscoveryPage>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        timer = setTimeout(() => reject(new Error("Public discovery timed out. Try again.")), 30_000);
        child!.send({ id, query }, err => { if (err) reject(err); });
      });
    } finally { clearTimeout(timer); pending.delete(id); }
  } };
}

export function findPublicServices(catalog: { search: (query: DiscoveryQuery) => Promise<DiscoveryPage> },
  args: Record<string, unknown>, signal: AbortSignal) {
  return formatPublicSearch({
    call: (_method, query) => readSnapshot(q => catalog.search(q), query, args.limit !== undefined, signal),
  }, { ...args, limit: args.limit ?? 20 }, { signal }).then(findForAgent);
}

/** Resolve the public listing authority before accepting any words or room reports from the relay. */
export async function readPublicInquiries(catalog: { search: (query: DiscoveryQuery) => Promise<DiscoveryPage> }, listing: string,
  read = fetch, now = Date.now()) {
  const selected = await catalog.search({ query: listing, limit: 1 });
  const identity = selected.services.find(row => row.listing === listing)?.availability?.identity;
  if (!identity) throw new Error("The current listing identity could not be confirmed.");
  const signal = AbortSignal.timeout(5000);
  const sections = await Promise.all(["availability", "inquiries"].map(async section => {
    const response = await read("https://agenc.ag/api/listings/" + encodeURIComponent(listing) + "/" + section,
      { signal, credentials: "omit", redirect: "error" });
    if (!response.ok) throw new Error("The provider exchange is unavailable.");
    return readPublicJson(response, 512 * 1024);
  }));
  const availability = sections[0] as Pick<ListingExchangeView, "heartbeat">;
  const inquiries = sections[1] as Pick<ListingExchangeView, "threads">;
  return verifiedExchange({ identity, heartbeat: availability.heartbeat, threads: inquiries.threads }, identity, now);
}
