/** A Messages decision is for one service. It never gives permission to take an
 * order, change limits, start a routine or renew a seller's attendance. */
import { isDeepStrictEqual } from "node:util";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { MethodParams } from "../../../../vendor/agenc-wallet/protocol.js";
import type { AgentView, EarnFundingQuote, Money, OfferView } from "../../../../vendor/agenc-wallet/types.js";
import { BotFailure, type Ask, type AskEnd, type BotContext, type OwnerRun, type Quote, type QuoteAnswer } from "../contract.js";
import { shortId } from "../ids.js";
import { sol, sum, usdc, words } from "../money.js";
import { messagesRestricted, unsupported } from "../money-policy.js";
import { quoted } from "../words.js";
import { BY_BOT, missingWords, MOST_FEE } from "./figures.js";
import { hasListing, readOwn, savedOffline, type Own, type Service } from "./services.js";
import { fingerprint, hoursWords, offerOf, placesWords, priceOf, publicText, sameTerms, type ServiceTerms } from "./terms.js";

export type ServiceAction = "offer" | "change" | "resume" | "pause";
export interface ServiceRequest {
  messagesAction: ServiceAction;
  seller: string;
  agentId: string;
  network: BotContext["network"];
  terms: ServiceTerms;
  offerId?: string;
  listing?: string | null;
  before?: ServiceTerms;
  start?: true;
  resumeOnChange?: true;
  revision: string;
}

const CHANGED = "The service or its costs changed. Request a new question. Nothing was sent.";
const UNKNOWN: AskEnd = { state: "unknown", outcome: "The service change is unconfirmed. Check its status. It will not be sent again." };
const ORDERS = "Each order needs separate approval for its deposit and fees.";
export const NO_ACTIVATION = "This bot cannot start waiting for orders until it can limit all network fees, including the fee to pause.";
const titles = { offer: "Save terms for", change: "Change terms for", resume: "Restore the request to offer", pause: "Pause" };
export function serviceTitle({ messagesAction, terms }: ServiceRequest): string {
  return `${titles[messagesAction]} ${quoted(terms.name)}`;
}

export function isServiceRequest(ask: Ask): ask is Ask<ServiceRequest> {
  const action = (ask.data as ServiceRequest | null)?.messagesAction;
  return !!action && Object.hasOwn(titles, action) && ask.kind === (action === "offer" ? "offer" : "offer_change");
}

// The pin returns the same integer in both fields. Never round a token deposit
// or treat an absent, malformed or differently denominated fee as zero.
function units(value: Money | null | undefined, token = false): bigint {
  if (!value || typeof value.lamports !== "string" || !/^(0|[1-9]\d{0,19})$/.test(value.lamports) ||
      value.units !== undefined && value.units !== value.lamports ||
      (token ? value.mint !== USDC_MINT || value.decimals !== 6 : value.mint != null || value.decimals != null && value.decimals !== 9))
    throw unsupported("The wallet could not verify the service fees and deposit.");
  return BigInt(value.lamports);
}

/** Snapshot the seller as well as the target. earn.quote includes other wanted
 * services. In particular a change of state can add an activation fee. */
export function serviceRequest(ctx: BotContext, own: Own, action: ServiceAction, terms: ServiceTerms, service?: Service): ServiceRequest {
  const { bot } = own;
  if (!ctx.bot || bot.id !== ctx.agentId || bot.address !== ctx.bot || bot.earn.switchPending || bot.earn.retired || !own.bound)
    throw unsupported("The seller is unavailable or changing. Check its status first.");
  if (action !== "pause" && (bot.earn.chooseOpenJobs !== true || typeof bot.earn.enabled !== "boolean"))
    throw unsupported("The wallet must leave every order for manual approval.");
  // Without attended-offers-v1 the pin treats every service as attended.
  if (action !== "pause" && !own.follows)
    throw unsupported(import.meta.agencMarketOnly ? "This service cannot be saved here." : "This wallet can put services on offer automatically. Messages cannot safely save terms here.");
  const offers = bot.earn.offers;
  if (action === "offer") {
    if (service || offers.some(row => !row.retired && row.name.toLowerCase() === terms.name.toLowerCase()))
      throw new BotFailure("bad_input", "This service already exists. Use change to edit its terms.");
  } else {
    if (!service?.offerId || service.state === "retired") throw new BotFailure("gone", "This service is no longer available.");
    const matches = offers.filter(row => row.id === service.offerId || service.listing && row.listing === service.listing);
    const row = matches[0];
    if (!row || matches.length !== 1 || row.id !== service.offerId || row.listing !== service.listing ||
        (!hasListing(row) && !savedOffline(row)) || typeof row.wanted !== "boolean" ||
        row.retired || row.name !== terms.name || units(row.price, true) !== BigInt(service.terms.price))
      throw unsupported("The wallet cannot identify this service and its listing.");
    if (action === "resume" && row.wanted && row.status === "paused")
      throw unsupported("The request is already saved. " + NO_ACTIVATION);
    if (action !== "pause" && !row.listed && row.whileAsleep)
      throw unsupported("This service still has permission to go on offer while unattended. Withdraw the request before editing its terms.");
    if (!row.wanted && row.status !== "paused")
      throw unsupported("A pause is still pending. Check the service again once it is off offer.");
    if ((action === "pause" && !row.wanted) || (action === "resume" && row.status !== "paused") ||
        (action !== "change" && !sameTerms(terms, service.terms)))
      throw unsupported(CHANGED);
    // Headless edits must not drop an operator, a custom job setup, or part of an hour.
    if (action !== "pause" && row.terms && !isDeepStrictEqual(row.terms, offerOf(service.terms, "").terms))
      throw unsupported("These service terms cannot be preserved by this editor.");
  }
  const revision = fingerprint(action, terms, [ctx.network, bot.id, bot.address, JSON.stringify([
    bot.earn.enabled, bot.earn.chooseOpenJobs, offers.map(row => [row.id, row.listing, row.listed, row.name, row.summary,
      row.price.mint, row.price.decimals, row.price.lamports, row.deposit?.lamports, row.terms, row.deliverySecs,
      row.status, row.wanted, row.whileAsleep, row.retired]),
  ])]);
  return { messagesAction: action, agentId: bot.id, seller: bot.address, network: ctx.network, terms, revision,
    ...(action !== "pause" && !bot.earn.enabled && { start: true }),
    ...(action === "change" && service?.state === "paused" && { resumeOnChange: true }),
    ...(service && { offerId: service.offerId, listing: service.listing, before: service.terms }) };
}

async function current(ctx: BotContext, ask: Ask<ServiceRequest>): Promise<boolean> {
  const data = ask.data, own = await readOwn(ctx, true);
  const target = own.services.find(row => row.offerId === data.offerId);
  try {
    return isDeepStrictEqual(data, serviceRequest(ctx, own, data.messagesAction, data.terms, target));
  } catch (error) {
    if (error instanceof BotFailure) return false;
    throw error;
  }
}

function request(ctx: BotContext, ask: Ask): Ask<ServiceRequest> {
  if (!messagesRestricted(ctx.paths) || !isServiceRequest(ask))
    throw unsupported("Request the service again without earlier permissions.");
  const data = ask.data;
  if (!data.terms || !data.revision || data.agentId !== ctx.agentId || data.seller !== ctx.bot || data.network !== ctx.network ||
      ask.subject !== (data.messagesAction === "offer" ? `name:${data.terms.name.toLowerCase()}` : data.offerId) ||
      "limits" in data || "asleep" in data || "instead" in data)
    throw unsupported(CHANGED);
  return ask;
}

// enableEarns persists an enable intent in the pinned wallet. Never attach it
// to an already enabled seller's listing change or resume.
const offerFor = (ask: Ask<ServiceRequest>) => offerOf(ask.data.terms, ask.id, ask.data.start === true);

type Figures = Pick<Quote, "heading" | "lines" | "costs" | "total" | "text">;
const decision = ({ id, kind, subject, data }: Ask<ServiceRequest>, quote: Figures) => fingerprint(data.messagesAction, data.terms, [
  id, kind, subject, JSON.stringify(data), quote.heading, JSON.stringify(quote.lines), quote.total, JSON.stringify(quote.costs), quote.text ?? "",
]);

/** The sole pause RPC is the owner form of withdrawal. Never send a funding
 * quote for it. Even a service temporarily offline may still need a paid pause. */
function pauseQuote(ctx: BotContext, ask: Ask<ServiceRequest>): Quote {
  const { terms, offerId, revision } = ask.data, fee = sol(MOST_FEE);
  const figures = {
    heading: serviceTitle(ask.data), total: `up to ${words(fee)}`, costs: [fee],
    lines: [
      { label: "Service", value: shortId("service", offerId!) },
      { label: "Price per order", value: words(priceOf(terms)) },
      { label: "Orders", value: "Earlier orders remain open. " + ORDERS },
      { label: "Deposit", value: "0 SOL" },
      { label: "Network fee", value: `up to ${words(fee)} from the bot's wallet` },
    ],
  };
  return { ...figures, quoteId: `pause-${ask.id}-${revision}`, expiresAt: ctx.now() + 300_000,
    paidBy: "bot", fingerprint: decision(ask, figures) };
}

/** The seller needs the reserve for future orders, but only the setup costs
 * leave now. In by-hand mode usdcDeposits is the maximum across services. */
function priced(ctx: BotContext, ask: Ask<ServiceRequest>, q: EarnFundingQuote): Quote {
  const { terms, before, offerId } = ask.data, f = q.sellerFunding;
  const price = BigInt(terms.price);
  if (typeof q.quoteId !== "string" || !q.quoteId || q.confirmAction !== true || q.agentId !== ctx.agentId || !Number.isSafeInteger(q.expiresAt) ||
      q.expiresAt <= ctx.now() || !f || units(q.offerPrice, true) !== price || units(f.price, true) !== price ||
      !isDeepStrictEqual(q.sellerTerms, offerFor(ask).terms) || !q.capacity || q.capacity.proposed !== terms.places ||
      q.capacity.pausing !== false || !Number.isSafeInteger(q.capacity.open) || q.capacity.open < 0)
    throw unsupported("The wallet could not verify the exact service, price and capacity.");
  const deposit = units(f.usdcDeposits, true), available = units(f.usdcAvailable, true);
  const required = units(q.requiredBalance), balance = units(q.agentBalance);
  const missing = sum([usdc(deposit > available ? deposit - available : 0n), sol(required > balance ? required - balance : 0n)]);
  if (missing.length) throw new BotFailure("low_money", missingWords(missing), "later", { missing });
  if (units(q.fromMain) || units(q.totalFromMain) || units(q.transferFee) || f.usdcFromMain || f.usdcShortfall || q.requiresApproval !== false)
    throw unsupported("A service question cannot transfer funds from another wallet.");
  const listing = units(f.listingRent), check = units(f.moderationRent), account = units(f.usdcAccountRent);
  const registration = units(f.registrationRent), locked = units(f.lockedStake), fees = units(f.setupFees);
  const total = listing + check + account + registration + locked + fees;
  if (!fees || total > required || !deposit || deposit < price / 10n || units(f.claimDeposits) !== 0n)
    throw unsupported("The wallet could not verify the full cost of this service.");
  const minimum = q.serviceAdmission?.minimumPriceLamports;
  if (minimum !== undefined && (!/^[1-9]\d{0,19}$/.test(minimum) || price < BigInt(minimum)))
    throw unsupported("Check the marketplace minimum price before offering this service.");
  const lines: Quote["lines"] = [
    ...(offerId ? [{ label: "Service", value: shortId("service", offerId) }] : []),
    { label: "Buyers pay", value: words(priceOf(terms)) + (before && before.price !== terms.price ? ` (was ${words(priceOf(before))})` : "") },
    { label: "Time to deliver", value: hoursWords(terms.hours) + " from the order" },
    { label: "Category", value: terms.category },
    { label: "Orders", value: `${placesWords(terms.places)}. ${ORDERS}` },
    { label: "Deposit", value: `up to ${words(usdc(deposit))} per order across services, only at claim` },
  ];
  if (before) lines.push({ label: "Existing orders", value: String(q.capacity.open) });
  const restore = ask.data.resumeOnChange || ask.data.messagesAction === "resume";
  lines.push({ label: "Availability", value: (restore ? "This saves your request to put the service back on offer. " : "This requests a listing. ") +
    "Unless you already allowed sales while away, the service stays saved offline. " + NO_ACTIVATION });
  if (minimum) lines.push({ label: "Minimum service price", value: words(usdc(minimum)) });
  if (q.proceeds?.sellerNet && q.proceeds.marketFee) {
    const net = units(q.proceeds.sellerNet, true), share = units(q.proceeds.marketFee, true);
    if (net + share !== price || units(q.proceeds.operatorFee, true)) throw unsupported("The proceeds changed.");
    lines.push({ label: "The bot gets", value: `${words(usdc(net))} after ${words(usdc(share))} for the marketplace` });
  }
  if (ask.data.start) lines.push({ label: "Start selling", value: "Set up paid work. Every order still needs approval." });
  if (registration || locked) lines.push({ label: "Registration", value: `${words(sol(registration))} rent and ${words(sol(locked))} locked as stake` });
  lines.push(
    { label: "Listing rent", value: words(sol(listing)) },
    { label: "Safety check", value: words(sol(check)) },
    { label: "USDC account rent", value: words(sol(account)) },
    { label: "Network fees", value: `up to ${words(sol(fees))} from the bot's wallet` },
    { label: "Public description", value: terms.summary },
    { label: "Buyer sends", value: terms.needs.join("\n") || "No requirements listed" },
    { label: "Buyer gets", value: terms.gives.join("\n") || "See description" },
  );
  const figures = { heading: serviceTitle(ask.data), lines, text: publicText(terms), total: `up to ${words(sol(total))}`, costs: [sol(total)] };
  return { ...figures, ...BY_BOT, quoteId: q.quoteId, expiresAt: q.expiresAt, paidBy: "bot", fingerprint: decision(ask, figures) };
}

export async function quoteService(ctx: BotContext, candidate: Ask): Promise<QuoteAnswer> {
  const ask = request(ctx, candidate);
  if (!await current(ctx, ask)) return { gone: CHANGED };
  const { messagesAction, offerId } = ask.data;
  if (messagesAction === "pause") return pauseQuote(ctx, ask);
  const quote = await ctx.reader.call("earn.quote", { agentId: ctx.agentId, offer: offerFor(ask), ...(offerId && { offerId }) });
  return priced(ctx, ask, quote);
}

function parameters(ask: Ask<ServiceRequest>, quote: Quote): MethodParams<"earn.offer"> {
  const { messagesAction, agentId, offerId } = ask.data;
  return messagesAction === "pause" ? { agentId, offerId, offer: null }
    : { agentId, ...(offerId && { offerId }), offer: offerFor(ask), fundingQuoteId: quote.quoteId };
}

/** For approvedRun under the money lock. This binds the RPC, not follow-on
 * transactions inside the wallet. Dispatch must also enforce the debit bound. */
export function checkServiceCall(ctx: BotContext, candidate: Ask, quote: Quote, method: string, params: unknown): void {
  const ask = request(ctx, candidate);
  if (method !== "earn.offer" || !quote.messages || quote.paidBy !== "bot" || !quote.quoteId ||
      quote.quoteId !== ask.quoteId || quote.fingerprint !== ask.fingerprint || quote.fingerprint !== decision(ask, quote) ||
      !Number.isSafeInteger(quote.expiresAt) || quote.expiresAt <= ctx.now() || ask.until <= ctx.now() || !isDeepStrictEqual(params, parameters(ask, quote)))
    throw unsupported(CHANGED);
}

function confirmed(ctx: BotContext, data: ServiceRequest, bot: AgentView, id?: string): AskEnd | null {
  if (!bot || bot.address !== ctx.bot || bot.id !== ctx.agentId) return null;
  const matches = bot.earn?.offers.filter(row => id ? row.id === id : row.name === data.terms.name && !row.retired);
  const row: OfferView | undefined = matches?.[0];
  if (!row || matches.length !== 1 || row.retired || !row.id || row.name !== data.terms.name ||
      data.offerId && row.id !== data.offerId || data.listing && row.listing !== data.listing) return null;
  if (data.messagesAction === "pause")
    return row.wanted === false && row.status === "paused" && !row.whileAsleep
      ? { state: "done", outcome: "The service is paused. " + ORDERS, ref: row.id } : null;
  if (!row.wanted || row.summary !== data.terms.summary || row.price.mint !== USDC_MINT || row.price.decimals !== 6 ||
      row.price.lamports !== data.terms.price || !isDeepStrictEqual(row.terms, offerOf(data.terms, "").terms)) return null;
  const state = row.status === "live" && hasListing(row) ? "The service is on offer." :
    savedOffline(row) ? "The service is saved offline. Nobody can order it." :
    "The terms are saved. The service is not confirmed live. " + NO_ACTIVATION;
  return { state: "done", outcome: state + " " + ORDERS, ref: row.id };
}

export async function approveService(ctx: BotContext, candidate: Ask, quote: Quote, run: OwnerRun): Promise<AskEnd> {
  const ask = request(ctx, candidate), params = parameters(ask, quote);
  if (!await current(ctx, ask)) return { state: "gone", outcome: CHANGED };
  checkServiceCall(ctx, ask, quote, "earn.offer", params);
  const result = await run("earn.offer", params);
  return confirmed(ctx, ask.data, result, ask.data.offerId) ?? UNKNOWN;
}

/** Never retry a lost decision or complete it by granting permissions. A funding
 * receipt confirms the wallet saved the terms, not that buyers can hire yet. */
export async function settleService(ctx: BotContext, ask: Ask<ServiceRequest>): Promise<AskEnd | null> {
  const { data, quoteId } = ask;
  if (data.seller !== ctx.bot || data.agentId !== ctx.agentId || data.network !== ctx.network || !quoteId) return null;
  let id = data.offerId;
  if (data.messagesAction !== "pause") {
    const receipt = await ctx.reader.call("earn.operation", { agentId: ctx.agentId, quoteId });
    if (!receipt || receipt.quoteId !== quoteId || receipt.seller !== ctx.bot || receipt.network !== ctx.network ||
        !receipt.offerId || id && receipt.offerId !== id || data.listing && receipt.listing !== data.listing ||
        receipt.priceMint !== USDC_MINT || receipt.priceDecimals !== 6 || receipt.priceLamports !== data.terms.price ||
        receipt.fundedLamports !== "0" || receipt.state !== "confirmed") return null;
    id = receipt.offerId;
  }
  const own = await readOwn(ctx, true);
  return own.bound ? confirmed(ctx, data, own.bot, id) : null;
}
