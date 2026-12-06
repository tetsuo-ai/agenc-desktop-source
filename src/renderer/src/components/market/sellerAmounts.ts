// Amounts on a seller's card that the wallet gives in lamports only: shown in
// dollars first, at the same rate as the price on that card, then in SOL.
import type { Money } from "../../../../vendor/agenc-wallet/types.js";

/** A decimal dollar text as a whole number over a power of ten. */
function decimal(text: string): { readonly units: bigint; readonly scale: bigint } | null {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (match === null) return null;
  const fraction = match[2] ?? "";
  return { units: BigInt(match[1]! + fraction), scale: 10n ** BigInt(fraction.length) };
}

/** `lamports` as Money at the rate `price` was given in. Without a dollar price, SOL only. */
export function atPriceRate(lamports: string, price: Money): Money {
  const base: Money = { lamports, usdCents: null };
  const priceLamports = BigInt(price.lamports);
  const usd = price.quotedUsd !== undefined ? decimal(price.quotedUsd)
    : price.usdCents === null ? null : { units: BigInt(price.usdCents), scale: 100n };
  if (!/^\d+$/.test(lamports) || usd === null || priceLamports === 0n) return base;
  // Cents, rounded half up: lamports * dollars * 100 / (price lamports * scale).
  const numerator = BigInt(lamports) * usd.units * 100n;
  const denominator = priceLamports * usd.scale;
  return { lamports, usdCents: Number((numerator * 2n + denominator) / (denominator * 2n)) };
}

const CAPABILITY_WORDS: Readonly<Record<string, string>> = {
  "1": "General computation",
  "5": "General computation and file storage",
};

/** What a service's capability mask lets it promise, in plain words. */
export function capabilityWords(mask: string): string {
  return CAPABILITY_WORDS[mask] ?? "Other capabilities";
}
