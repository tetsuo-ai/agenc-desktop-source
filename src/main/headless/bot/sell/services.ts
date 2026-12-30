/** The bot's own services, as the wallet service keeps them, and the steps the bot may do with them alone. */
import type { MethodParams, MethodResult, WalletMethod } from "../../../../vendor/agenc-wallet/protocol.js";
import type { AgentView, OfferView } from "../../../../vendor/agenc-wallet/types.js";
import type { WalletClient } from "../../../../vendor/agenc-wallet/socket-client.js";
import { balanceOnItsWay } from "../background/balanceReading.js";
import { BotFailure, type Amount, type BotContext, type OwnerRun } from "../contract.js";
import { shortId } from "../ids.js";
import { amountOf, words } from "../money.js";
import { messagesRestricted } from "../money-policy.js";
import { plain, quoted } from "../words.js";
import { depositFor, priceOf, termsOf, type ServiceTerms } from "./terms.js";

/** Methods the wallet service has for a bot whose computer falls asleep (agenc-protocol, client/listing-methods.ts). */
interface SellMethods {
  /** Somebody is here to do orders for these services (without `offers`: for all) for so many seconds. 0: nobody is. */
  "earn.attend": { params: { seconds: number; offers?: string[] }; result: { until: number | null } };
  "earn.withdraw": { params: { offerId: string }; result: { status: OfferView["status"] } };
  "earn.retireOffer": { params: { agentId: string; offerId: string }; result: AgentView };
  /** With the passphrase, or without it to end it. */
  "earn.keepOnOffer": { params: { agentId: string; offerId: string; on: boolean }; result: AgentView };
}
/** Until the client that Desktop carries has them, their types stand here. */
export const ofBot = <M extends keyof SellMethods>(client: WalletClient, method: M, params: SellMethods[M]["params"]) =>
  client.call(method as unknown as WalletMethod, params as unknown as MethodParams<WalletMethod>) as unknown as Promise<SellMethods[M]["result"]>;
export const ofOwner = <M extends keyof SellMethods>(run: OwnerRun, method: M, params: SellMethods[M]["params"]) =>
  run(method as unknown as WalletMethod, params as unknown as MethodParams<WalletMethod>) as unknown as Promise<MethodResult<WalletMethod> & SellMethods[M]["result"]>;

/**
 * checking: it was approved and is on its way, or the marketplace looks at its text. live: buyers can order it.
 * offline: Messages has saved terms but no listing. away: wanted but off offer. paused: withdrawn.
 */
export type ServiceState = "checking" | "live" | "offline" | "away" | "paused" | "problem" | "retired";

export interface Service {
  /** What a chat calls it. */
  id: string;
  offerId: string;
  /** The wallet can derive this address before it creates the listing. */
  listing: string | null;
  listed: boolean;
  name: string;
  state: ServiceState;
  /** The wallet service's own sentence about a problem. */
  reason: string;
  price: Amount;
  terms: ServiceTerms;
  /** What the bot's wallet puts down for one order. */
  deposit: Amount;
  /** The owner keeps it on offer while the computer sleeps (asleep.ts). */
  asleep: boolean;
}

type SellerOffer = OfferView & { retired?: true; whileAsleep?: true; deposit?: OfferView["price"] };

export const hasListing = (offer: OfferView) => offer.listed === true && !!offer.listing?.trim();
export const savedOffline = (offer: OfferView) => offer.status === "paused" && offer.listed === false &&
  (offer.listing === null || !!offer.listing?.trim());

function stateOf(offer: SellerOffer, restricted: boolean): ServiceState {
  if (offer.retired) return "retired";
  // With Messages the wallet may still show a live listing after an earlier withdrawal
  // request. Keep its order reads available until the wallet reports it paused.
  if (!offer.wanted && (!restricted || offer.status === "paused")) return "paused";
  if (restricted && savedOffline(offer)) return "offline";
  switch (offer.status) {
    case "live": return restricted && !hasListing(offer) ? "checking" : "live";
    case "problem": return "problem";
    case "paused": return "away";
    default: return "checking";
  }
}

/** The wallet service says the approved one where it knows it. */
const depositOf = (offer: SellerOffer): Amount => offer.deposit ? amountOf(offer.deposit) : depositFor(offer.price.units ?? offer.price.lamports);

export interface Own {
  bot: AgentView;
  /** A restricted decision must see the same network and exactly one seller. */
  bound: boolean;
  services: Service[];
  /** What the bot's wallet has. Null: it was not read, which never means nothing. */
  usdc: Amount | null;
  /** The wallet service follows who is here (its start-up line, `earn.attended`). Without it it keeps services on offer by itself. */
  follows: boolean;
}

const READ_AGAIN_MS = 20_000;
const lastRead = new WeakMap<BotContext, number>();

/** Nothing is read from the network for this, except the USDC while a service is wanted and nobody read it yet. `asKept`: not that either. */
export async function readOwn(ctx: BotContext, asKept = false): Promise<Own> {
  const botIn = (overview: { agents: AgentView[] }) => {
    const bot = overview.agents.find(row => row.id === ctx.agentId);
    if (!bot) throw new BotFailure("failed", "The bot's wallet is not in this wallet service.");
    return bot;
  };
  const kept = await ctx.reader.call("overview", { localOnly: true });
  const restricted = messagesRestricted(ctx.paths);
  let bot = botIn(kept);
  if (!asKept && !restricted && bot.usdcBalance == null && bot.earn.offers.some(offer => offer.wanted) && !(ctx.now() - (lastRead.get(ctx) ?? -Infinity) < READ_AGAIN_MS)) {
    lastRead.set(ctx, ctx.now());
    // It only explains why a service is off offer. So the reading of a status that is on its way will do.
    bot = await (balanceOnItsWay(ctx) ?? ctx.reader.call("overview", { fresh: true })).then(view => view ? botIn(view) : bot, () => bot);
  }
  const services = (bot.earn.offers as SellerOffer[]).filter(offer => offer.price.mint != null).map((offer): Service => {
    const terms = termsOf(offer), state = stateOf(offer, restricted);
    return { id: shortId("service", offer.id), offerId: offer.id, listing: offer.listing, listed: offer.listed, name: offer.name, state,
      reason: state === "problem" ? plain(offer.statusText, 300) : "", price: priceOf(terms), terms, deposit: depositOf(offer), asleep: offer.whileAsleep === true };
  });
  const bound = kept.network === ctx.network &&
    kept.agents.filter(agent => agent.id === ctx.agentId || agent.address === ctx.bot).length === 1;
  return { bot, services, bound, usdc: bot.usdcBalance ? amountOf(bot.usdcBalance) : null, follows: kept.capabilities.includes("attended-offers-v1") };
}

const OVER: ReadonlySet<string> = new Set(["paid", "refunded", "failed", "declined"]);
/** How many orders of each service, by its listing, are not paid yet. The marketplace counts them against its places. */
export async function openOrders(ctx: BotContext): Promise<ReadonlyMap<string, number>> {
  const { jobs } = await ctx.wallet.call("jobs.list", { agentId: ctx.agentId, role: "working", limit: 50 });
  const open = new Map<string, number>();
  for (const { listing, status } of jobs) if (listing && !OVER.has(status)) open.set(listing, (open.get(listing) ?? 0) + 1);
  return open;
}

/**
 * An exact service ID takes priority over a display name, even after retirement. A second supplied name must agree.
 * A service that was taken off for good keeps its name, and a new one may have it too. Then the name means the new one.
 */
export function pick(services: readonly Service[], wanted: string | undefined, name?: string): Service {
  const asked = plain(wanted ?? "", 100), label = plain(name ?? "", 100).toLowerCase();
  const left = services.filter(row => row.state !== "retired");
  if (!asked && !label && left.length === 1) return left[0]!;
  const called = (as: string) => {
    const all = services.filter(row => row.name.toLowerCase() === as), now = all.filter(row => row.state !== "retired");
    return now.length ? now : all;
  };
  const exact = asked ? services.filter(row => row.id === asked) : [];
  const same = exact.length ? exact : asked || label ? called(asked.toLowerCase() || label) : [];
  if (same.length > 1)
    throw new BotFailure("bad_input", "Several services match. Use action list and confirm the exact service ID before changing anything.", "now");
  if (same.length === 1) {
    if (label && same[0]!.name.toLowerCase() !== label)
      throw new BotFailure("bad_input", "The service and name do not match. The name of a service cannot change.", "now");
    return same[0]!;
  }
  throw new BotFailure("gone", left.length
    ? `Say which service: ${left.map(row => `${quoted(row.name)} (${row.id})`).join(", ")}.`
    : "There is no service yet. Offer one first.");
}

export const line = (service: Service) => `${quoted(service.name)} for ${words(service.price)}`;
