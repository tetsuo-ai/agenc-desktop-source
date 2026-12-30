import { randomUUID } from "node:crypto";
import { plainName, wordsForMessage } from "../../shared/strangersWords.js";
import type { MethodResult } from "../../vendor/agenc-wallet/protocol.js";
import type { WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import type { MarketToolHost } from "./marketTools.js";
import { publicContact, type PublicContact } from "../messages/publicContact.js";

type Contacts = MethodResult<"market.contacts">;
export type ReadContacts = (agents: string[]) => Promise<Contacts>;
export function readContacts(client: WalletClient, agents: string[]) {
  return client.call("market.contacts", { agents }, { signal: AbortSignal.timeout(10_000) });
}

export type Seller = PublicContact & {
  agent: string; authority: string; finished: number; service: string; token: string; read: ReadContacts;
};
type Answer = { at: number; seller?: Seller };
const fiveMinutes = 300_000;
const hour = 3_600_000;
const answers = new Map<string, Answer>();
const pending = new Map<string, Promise<void>>();

function recent(answer: Answer, duration: number) {
  const age = Date.now() - answer.at;
  return age >= 0 && age < duration;
}

function parsed(row: Contacts["contacts"][number], service: string, read: ReadContacts): Seller | undefined {
  const { agent, authority, finished, contact } = row;
  if (!service || !Number.isSafeInteger(finished) || finished < 0 || typeof authority !== "string" || !authority ||
      typeof contact?.name !== "string" || typeof contact.account !== "string") return;
  const pin = publicContact(contact);
  if (!pin) return;
  const prior = answers.get(agent)?.seller;
  const token = prior && prior.name === pin.name && prior.account === pin.account && prior.code === pin.code &&
    prior.authority === authority ? prior.token : randomUUID();
  return { ...pin, agent, authority, finished, service, token, read };
}

async function batch(agents: string[], services: Map<string, string>, read: ReadContacts) {
  try {
    const { contacts } = await read(agents);
    if (!Array.isArray(contacts)) return;
    for (const agent of agents) {
      const rows = contacts.filter(row => row?.agent === agent);
      const seller = rows.length === 1 ? parsed(rows[0], services.get(agent)!, read) : undefined;
      answers.set(agent, { at: Date.now(), seller });
    }
  } catch { /* An older or unavailable service must not break search or leak its error. */ }
}

// Only actual search results supply these pairs. Cache misses as well as hits.
// A cache hit never moves the time at which Desktop saw the registration.
export function readSellers(rows: readonly { provider: string; name: string }[], read: ReadContacts) {
  const services = new Map<string, string>();
  for (const { provider, name } of rows) {
    if (typeof provider === "string" && provider && typeof name === "string" && !services.has(provider))
      services.set(provider, plainName(wordsForMessage(name.slice(0, 256)).words).replace(/[“”]/g, '"') +
        (name.length > 256 ? "…" : ""));
  }
  for (const [agent, answer] of answers) if (!recent(answer, hour)) answers.delete(agent);
  const needed: string[] = [];
  for (const [agent, service] of services) {
    const answer = answers.get(agent);
    if (!pending.has(agent) && (!answer || !recent(answer, fiveMinutes))) needed.push(agent);
    else if (answer?.seller && service && answer.seller.service !== service) {
      // Another search may show a different service from this same agent.
      answer.seller = { ...answer.seller, service };
    }
  }
  for (let i = 0; i < needed.length; i += 100) {
    const agents = needed.slice(i, i + 100);
    const task = batch(agents, services, read).finally(() => { for (const agent of agents) pending.delete(agent); });
    for (const agent of agents) pending.set(agent, task);
  }
  return Promise.all(new Set([...services.keys()].map(agent => pending.get(agent))));
}

export function sellerForRow(agent: string) {
  const answer = answers.get(agent);
  return answer && recent(answer, fiveMinutes) ? answer.seller : undefined;
}

// Check the selected registration without renewing an agent's search window.
// A person's draft can outlive that window and the cache.
export async function stillListed(seller: Seller): Promise<boolean> {
  try {
    const { contacts } = await seller.read([seller.agent]);
    const rows = contacts.filter(row => row?.agent === seller.agent);
    const entry = rows[0];
    return rows.length === 1 && entry.authority === seller.authority && entry.contact?.name === seller.name &&
      entry.contact.account === seller.account && entry.contact.code === seller.code;
  } catch { return false; }
}

export async function sellerForButton(token: unknown): Promise<Seller | undefined> {
  if (typeof token !== "string") return;
  for (const answer of answers.values()) {
    const seller = answer.seller;
    if (seller?.token === token && recent(answer, fiveMinutes) && await stillListed(seller))
      return seller;
  }
}

// A person selected one row. A tool has only a name and cannot choose between sellers.
export function sellerForName(name: string): Seller | null | undefined {
  let match: Seller | undefined;
  const target = name.toLowerCase();
  for (const answer of answers.values()) {
    if (!answer.seller || answer.seller.name.toLowerCase() !== target || !recent(answer, hour)) continue;
    if (match) return null;
    match = answer.seller;
  }
  return match;
}

type Found = { message: string; services?: { provider_id: string; name: string }[] };

export async function withSellerNames<T extends Found>(result: T, read?: ReadContacts): Promise<T> {
  const rows = result.services;
  if (!read || !rows?.length) return result;
  // MCP replies once. A slow read can still populate the cache after the deadline.
  const loading = readSellers(rows.map(row => ({ provider: row.provider_id, name: row.name })), read);
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([loading, new Promise<void>(resolve => { timer = setTimeout(resolve, 700); })]);
  } finally { clearTimeout(timer); }
  return cachedSellerNames(result);
}

function cachedSellerNames<T extends Found>(result: T): T {
  const rows = result.services;
  if (!rows?.length) return result;
  const later = rows.some(row => pending.has(row.provider_id));
  const services = rows.map(row => {
    const seller = sellerForRow(row.provider_id);
    return seller ? { ...row, messages: "@" + seller.name } : row;
  });
  let message = result.message;
  if (services.some(row => "messages" in row))
    message += " Sellers name their contacts. AgenC cannot check that the contacts agree." +
      " If asked to write, use desktop_messages_send with the messages value as the recipient (to). This is separate from hiring.";
  if (later) message += " Messages names are loading. Search again to see them.";
  return { ...result, message, services };
}

/** The names in one search, for a chat with the Messages tools. Other connections get the plain list, and no other build holds this file. */
export const sellerNames = {
  cached: cachedSellerNames,
  /** For the description of market_find. */
  words: " If the user asks to write, use desktop_messages_send with the seller's messages value (@name) as the to argument. Never promise payment or work. Hiring needs a separate market_hire.",
  add<T extends Found>(found: T, host: Pick<MarketToolHost, "publicContacts" | "callScope">, client?: WalletClient) {
    if (!client) return withSellerNames(found, host.publicContacts?.bind(host));
    return withSellerNames(found, host.callScope?.() === "mainnet" ? agents => readContacts(client, agents) : undefined);
  },
};
export type SellerNames = typeof sellerNames;

// The public Market remains available. Do not enrich an agent's results if
// permission ended during the read, even when a name is cached for the UI.
export function agentSellerNames(messages: Pick<import("../messages/agentTools.js").MessageToolHost, "enabled" | "onChange">): SellerNames {
  const enabled = () => messages.enabled?.() !== false;
  return {
    words: sellerNames.words,
    cached: found => enabled() ? sellerNames.cached(found) : found,
    async add(found, host, client) {
      if (!enabled()) return found;
      let changed = false;
      const unsubscribe = messages.onChange?.(() => { changed = true; });
      try {
        const result = await sellerNames.add(found, host, client);
        return !changed && enabled() ? result : found;
      } finally { unsubscribe?.(); }
    },
  };
}
