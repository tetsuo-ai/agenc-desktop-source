/** Local recorded costs only. Never a provider balance, billing forecast, or hard cap. */

import { ownValue } from "../../shared/ownValue.js";
import type { DayBucket, DimTotals } from "./usageLocal.js";

export interface ProviderMonthlySpend {
  /** Calendar month on this device, matching the local ledger's recording dates. */
  readonly month: string;
  /** Explicitly attested subtotal; null means no known cost, not zero spend. */
  readonly knownCostUsd: number | null;
  readonly hasRecordedUsage: boolean;
  /** Known subtotal may exclude unknown prices, unattributed turns, or legacy data. */
  readonly incomplete: boolean;
  readonly hasUnattributedUsage: boolean;
  /** Informational only. Never blocks calls or predicts the provider's bill. */
  readonly warningReached: boolean;
}

/** Empty/invalid values disable the opt-in warning. No implicit default budget. */
export function parseProviderSpendWarning(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) return null;
  const amount = typeof value === "number" ? value : Number(value.trim());
  return Number.isFinite(amount) && amount > 0 && amount <= Number.MAX_SAFE_INTEGER ? amount : null;
}

export function sanitizeProviderSpendWarnings(value: unknown): Readonly<Record<string, number>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([provider, raw]) => {
    const amount = parseProviderSpendWarning(raw);
    return /^[a-z0-9][a-z0-9._-]*$/i.test(provider) && provider.length <= 100 &&
      !["__proto__", "constructor", "prototype"].includes(provider) && amount !== null
      ? [[provider, amount]] : [];
  }));
}

function knownSubtotal(dimension: DimTotals): number | null {
  const valid = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0;
  // New records retain a known subtotal after unpriced turns. Old records need
  // explicit complete-cost attestation before any numeric aggregate is trusted.
  if (valid(dimension.knownCostUsd)) return dimension.knownCostUsd;
  return dimension.costKnown === true && valid(dimension.costUsd) ? dimension.costUsd : null;
}

/** Includes all auth modes observed here (API key and OAuth), never current-model attribution. */
export function monthlyProviderSpend(
  days: readonly DayBucket[],
  provider: string,
  thresholdUsd?: number | null,
  now: Date = new Date(),
): ProviderMonthlySpend {
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  let knownCostUsd: number | null = null;
  let hasRecordedUsage = false;
  let incomplete = false;
  let hasUnattributedUsage = false;
  for (const day of days) {
    if (typeof day?.date !== "string" || !day.date.startsWith(`${month}-`)) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day.date) || Number(day.date.slice(8)) < 1 ||
      Number(day.date.slice(8)) > new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()) {
      incomplete = true;
      continue;
    }
    if (!day.byProvider || typeof day.byProvider !== "object" || Array.isArray(day.byProvider)) {
      incomplete = true;
      continue;
    }
    for (const unattributed of ["unknown", "daemon", ""]) {
      if (Object.hasOwn(day.byProvider, unattributed)) hasUnattributedUsage = true;
    }
    // Model names, active sessions, OAuth state, and provider balances are not
    // valid evidence for reassigning unowned historical costs to this provider.
    if (!Object.hasOwn(day.byProvider, provider)) continue;
    hasRecordedUsage = true;
    const dimension = ownValue(day.byProvider, provider);
    if (!dimension || typeof dimension !== "object") {
      incomplete = true;
      continue;
    }
    const subtotal = knownSubtotal(dimension);
    if (dimension.costKnown !== true || subtotal === null) incomplete = true;
    if (subtotal !== null) {
      const total: number = (knownCostUsd ?? 0) + subtotal;
      if (Number.isFinite(total)) knownCostUsd = total;
      else incomplete = true;
    }
  }
  const threshold = parseProviderSpendWarning(thresholdUsd);
  return {
    month, knownCostUsd, hasRecordedUsage,
    incomplete: incomplete || hasUnattributedUsage,
    hasUnattributedUsage,
    warningReached: threshold !== null && knownCostUsd !== null && knownCostUsd >= threshold,
  };
}
