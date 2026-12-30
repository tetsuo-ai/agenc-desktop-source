/** What the bot wants to sell, checked by the rules AgenC Desktop has for a service. Everything in it becomes public. */
import { createHash } from "node:crypto";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { SellerOfferInput } from "../../../../vendor/agenc-wallet/protocol.js";
import type { SellerTerms } from "../../../../vendor/agenc-wallet/seller-terms.js";
import type { OfferView } from "../../../../vendor/agenc-wallet/types.js";
import { OFFER_DESCRIPTION_MAX, OFFER_NAME_MAX } from "../../../market/marketOffers.js";
import { SellerInputError, toolTerms, usdcPrice } from "../../../market/sellerToolTerms.js";
import { BotFailure, type Amount } from "../contract.js";
import { usdc } from "../money.js";
import { plain } from "../words.js";

/**
 * An order nobody can start gives the buyer the price back when its time to deliver ends, and that time runs from the
 * order. So it stays within a day.
 */
export const MIN_HOURS = 1, MAX_HOURS = 24;

export interface ServiceTerms {
  name: string;
  summary: string;
  /** Millionths of a USDC per order. */
  price: string;
  hours: number;
  /** What the buyer sends, and what the buyer gets. */
  needs: string[];
  gives: string[];
  category: string;
  /** How many orders may be open at a time, from the order to the pay. */
  places: number;
}

/**
 * A buyer may look at a delivery for a day, and the marketplace counts an order until it is paid: with room for one alone, a
 * delivered order would keep the next one away for that long. The bot still does one after the other, and a service is off
 * offer while a job is in hand, so a computer that falls asleep leaves about one waiting. A service that stays on offer
 * during a sleep has nobody to take it off meanwhile, so it has one place.
 */
export const PLACES = 3, PLACES_ASLEEP = 1;

export interface TermsInput {
  name?: string; summary?: string; price_usdc?: string; delivery_hours?: number; needs?: string[]; gives?: string[]; category?: string;
}

const bad = (message: string) => new BotFailure("bad_input", message, "now");
const line = (value: string) => plain(value, 2_000).replace(/\s+/g, " ").trim();

const sellerTerms = (terms: Pick<ServiceTerms, "category" | "hours" | "needs" | "gives" | "places">): SellerTerms => toolTerms({
  category: terms.category, inputs: terms.needs, outputs: terms.gives, delivery_secs: terms.hours * 3600, max_open_jobs: terms.places,
})!;

/** A new service, or `before` with what was given changed. Every sentence of a refusal says what to do. */
export function readTerms(input: TermsInput, before?: ServiceTerms): ServiceTerms {
  const name = before?.name ?? line(input.name ?? "");
  if (!name) throw bad("Give the service a name.");
  if (Buffer.byteLength(name) > OFFER_NAME_MAX) throw bad(`Use a shorter name: up to ${OFFER_NAME_MAX} letters.`);
  if (before && input.name?.trim() && line(input.name) !== name)
    throw bad("The name of a service cannot change. Offer a new one with that name and retire this one.");
  const summary = input.summary === undefined ? before?.summary ?? "" : line(input.summary);
  if (!summary) throw bad("Say in a sentence what the buyer gets.");
  if (summary.length > OFFER_DESCRIPTION_MAX) throw bad(`Use a shorter summary: up to ${OFFER_DESCRIPTION_MAX} letters.`);
  const hours = input.delivery_hours ?? before?.hours ?? MIN_HOURS;
  if (!Number.isInteger(hours) || hours < MIN_HOURS || hours > MAX_HOURS)
    throw bad(`Set the time to deliver to ${MIN_HOURS} to ${MAX_HOURS} full hours.`);
  const terms = {
    name, summary, hours, price: before?.price ?? "",
    needs: input.needs?.map(line).filter(Boolean) ?? before?.needs ?? [],
    gives: input.gives?.map(line).filter(Boolean) ?? before?.gives ?? [],
    category: input.category ?? before?.category ?? "other", places: PLACES,
  };
  if (before && terms.category !== before.category) throw bad("The category of a service cannot change once it exists.");
  if (!before && (!terms.needs.length || !terms.gives.length))
    throw bad("Say what the buyer has to send (needs) and what the buyer gets (gives), one short line each.");
  try {
    if (input.price_usdc !== undefined) terms.price = usdcPrice({ price_usdc: input.price_usdc.trim().replace(/\s*USDC$/i, "") })!.units;
    sellerTerms(terms);
  } catch (error) {
    if (error instanceof SellerInputError) throw bad(error.message);
    throw error;
  }
  if (!terms.price) throw bad("Give the price per order in USDC, for example \"2.00\".");
  return terms;
}

export const priceOf = (terms: Pick<ServiceTerms, "price">): Amount => usdc(terms.price);
/** What the bot puts down for one order: a tenth of the price, at least 0.30 USDC. */
export const depositFor = (price: string): Amount => usdc(BigInt(price) / 10n > 300_000n ? BigInt(price) / 10n : 300_000n);

/** For the wallet service. `setupId` makes a yes that was sent twice one step. */
export function offerOf(terms: ServiceTerms, setupId: string, enableEarns = true): SellerOfferInput {
  return { name: terms.name, summary: terms.summary, price: { mint: USDC_MINT, decimals: 6, units: terms.price },
    terms: sellerTerms(terms), ...(enableEarns && { enableEarns: true }), setupId };
}

/** A service as the wallet service keeps it. */
export function termsOf(offer: OfferView): ServiceTerms {
  if (offer.price.mint !== USDC_MINT) throw new BotFailure("bad_input", "This service is priced in SOL. Offer a new one in USDC instead.");
  return { name: offer.name, summary: offer.summary, price: offer.price.units ?? offer.price.lamports,
    hours: Math.max(MIN_HOURS, Math.ceil((offer.terms?.deliverySecs ?? offer.deliverySecs ?? 3600) / 3600)),
    needs: [...offer.terms?.inputs ?? []], gives: [...offer.terms?.outputs ?? []], category: offer.terms?.category ?? "other", places: offer.terms?.maxOpenJobs ?? 1 };
}

export const sameTerms = (a: ServiceTerms, b: ServiceTerms) => digest(a) === digest(b);
const digest = ({ name, summary, price, hours, needs, gives, category, places }: ServiceTerms) =>
  JSON.stringify([name, summary, price, hours, needs, gives, category, places]);

/** Names one exact decision: the same thing is not asked again within a day after a no. */
export const fingerprint = (what: string, terms: ServiceTerms, figures: readonly string[] = []) =>
  createHash("sha256").update(JSON.stringify([what, digest(terms), ...figures])).digest("hex").slice(0, 32);

/** What everybody can read, as the owner sees it before the yes. */
export function publicText(terms: ServiceTerms): string {
  const list = (title: string, lines: string[]) => lines.length ? [`${title}:`, ...lines.map(row => `- ${row}`)] : [];
  return [terms.name, terms.summary, ...list("The buyer sends", terms.needs), ...list("The buyer gets", terms.gives)].join("\n");
}

export const placesWords = (places: number) => places === 1 ? "one at a time" : `up to ${places} open, done one by one`;
export const hoursWords = (hours: number) => hours === 1 ? "1 hour" : `${hours} hours`;
