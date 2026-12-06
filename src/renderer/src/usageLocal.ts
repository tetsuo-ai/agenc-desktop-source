/**
 * Local usage ledger, owned by the desktop app: validated turn deltas are
 * accumulated into per-day buckets in localStorage,
 * dimensioned by provider and model. Independent of any hosted endpoint
 * it counts what this app actually ran.
 */

import { ownValue } from "../../shared/ownValue.js";

import type { UsageInfo } from "../../shared/types.js";

export interface DimTotals {
  readonly totalTokens: number;
  readonly costUsd: number;
  readonly costKnown?: boolean;
  readonly costEstimated?: boolean;
  /** Sum of explicitly attested costs, even when other recorded costs are unknown. */
  readonly knownCostUsd?: number;
}

export interface DayBucket {
  readonly date: string; // YYYY-MM-DD
  readonly turns: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly costUsd: number;
  readonly costKnown?: boolean;
  readonly costEstimated?: boolean;
  /** Known subtotal, not an invoice, provider balance, or complete usage history. */
  readonly knownCostUsd?: number;
  /** Durable turn identities make result re-delivery and StrictMode idempotent. */
  readonly recordedTurnIds?: readonly string[];
  readonly byProvider: Readonly<Record<string, DimTotals>>;
  readonly byModel: Readonly<Record<string, DimTotals>>;
  /** Crossed dimension ("provider:model"), recorded going forward so a
   * model filter can stay scoped to its provider. Older days lack it. */
  readonly byPair?: Readonly<Record<string, DimTotals>>;
}

const PREFIX = "agenc-desktop:usage-day:";
/** No payload: consumers re-read their local summary after a successful write. */
export const USAGE_LOCAL_CHANGED_EVENT = "agenc-desktop:usage-local-changed";

function dayKey(date: Date): string {
  return `${PREFIX}${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function emptyBucket(date: string): DayBucket {
  return {
    date,
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    costKnown: true,
    byProvider: {},
    byModel: {},
    byPair: {},
  };
}

function readBucket(key: string): DayBucket | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as DayBucket;
    return typeof parsed === "object" && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
}

function bumpDim(
  dims: Readonly<Record<string, DimTotals>>,
  name: string,
  usage: UsageInfo,
): Record<string, DimTotals> {
  const current = ownValue(dims, name) ?? { totalTokens: 0, costUsd: 0, costKnown: true };
  const knownCostUsd = accumulateKnownCost(ownValue(dims, name), usage);
  return {
    ...dims,
    [name]: {
      totalTokens: current.totalTokens + usage.totalTokens,
      costUsd: current.costUsd + (usage.costKnown === true ? usage.costUsd : 0),
      costKnown: current.costKnown === true && usage.costKnown === true,
      ...(current.costEstimated === true || usage.costEstimated === true ? { costEstimated: true } : {}),
      ...(knownCostUsd !== undefined ? { knownCostUsd } : {}),
    },
  };
}

function accumulateKnownCost(
  current: Pick<DimTotals, "costUsd" | "costKnown" | "knownCostUsd"> | undefined,
  usage: UsageInfo,
): number | undefined {
  const valid = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0;
  // Never promote a legacy partial/unknown aggregate into attested spend.
  const prior = valid(current?.knownCostUsd) ? current.knownCostUsd :
    current?.costKnown === true && valid(current.costUsd) ? current.costUsd : undefined;
  if (usage.costKnown !== true || !valid(usage.costUsd)) return prior;
  const next = (prior ?? 0) + usage.costUsd;
  return Number.isFinite(next) ? next : prior;
}

export function recordTurnUsage(
  usage: UsageInfo,
  provider = "daemon",
  model = "default",
  dedupeKey?: string,
): void {
  if (dedupeKey !== undefined && listDays().some((day) => day.recordedTurnIds?.includes(dedupeKey))) return;
  const key = dayKey(new Date());
  const date = key.slice(PREFIX.length);
  const stored = readBucket(key);
  const current = stored ?? emptyBucket(date);
  const knownCostUsd = accumulateKnownCost(stored ?? undefined, usage);
  const next: DayBucket = {
    date,
    turns: current.turns + 1,
    inputTokens: current.inputTokens + usage.inputTokens,
    outputTokens: current.outputTokens + usage.outputTokens,
    totalTokens: current.totalTokens + usage.totalTokens,
    costUsd: current.costUsd + (usage.costKnown === true ? usage.costUsd : 0),
    costKnown: current.costKnown === true && usage.costKnown === true,
    ...(current.costEstimated === true || usage.costEstimated === true ? { costEstimated: true } : {}),
    ...(knownCostUsd !== undefined ? { knownCostUsd } : {}),
    recordedTurnIds: [...(current.recordedTurnIds ?? []), ...(dedupeKey !== undefined ? [dedupeKey] : [])],
    byProvider: bumpDim(current.byProvider, provider, usage),
    byModel: bumpDim(current.byModel, model, usage),
    byPair: bumpDim(current.byPair ?? {}, `${provider}:${model}`, usage),
  };
  try {
    window.localStorage.setItem(key, JSON.stringify(next));
    // A turn may be recorded during the store reducer. Notify after that render,
    // never synchronously update another React component from inside it.
    queueMicrotask(() => {
      try { window.dispatchEvent?.(new Event(USAGE_LOCAL_CHANGED_EVENT)); } catch { /* preview closed */ }
    });
  } catch {
    // storage unavailable: counting just pauses
  }
}

export function listDays(): readonly DayBucket[] {
  const buckets: DayBucket[] = [];
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key === null || !key.startsWith(PREFIX)) continue;
      const bucket = readBucket(key);
      if (bucket !== null) buckets.push(bucket);
    }
  } catch {
    // storage unavailable
  }
  return buckets.sort((a, b) => a.date.localeCompare(b.date));
}

export interface LocalUsageSummary {
  readonly thisMonth: {
    readonly month: string;
    readonly turns: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly totalTokens: number;
    readonly costUsd: number;
  };
  readonly allTime: {
    readonly turns: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly totalTokens: number;
    readonly costUsd: number;
  };
  readonly months: number;
}

export function loadLocalUsage(): LocalUsageSummary {
  const now = new Date();
  const monthPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const days = listDays();
  const monthsSeen = new Set<string>();
  const thisMonth = {
    month: monthPrefix,
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    costUsd: 0,
  };
  const allTime = {
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    costUsd: 0,
  };
  for (const day of days) {
    monthsSeen.add(day.date.slice(0, 7));
    allTime.turns += day.turns;
    allTime.inputTokens += day.inputTokens;
    allTime.outputTokens += day.outputTokens;
    allTime.totalTokens += day.totalTokens;
    allTime.costUsd += day.costUsd;
    if (day.date.startsWith(monthPrefix)) {
      thisMonth.turns += day.turns;
      thisMonth.inputTokens += day.inputTokens;
      thisMonth.outputTokens += day.outputTokens;
      thisMonth.totalTokens += day.totalTokens;
      thisMonth.costUsd += day.costUsd;
    }
  }
  return { thisMonth, allTime, months: monthsSeen.size };
}

/** Distinct provider / model names seen across the ledger. */
export function usageDimensions(days: readonly DayBucket[]): {
  readonly providers: readonly string[];
  readonly models: readonly string[];
} {
  const providers = new Set<string>();
  const models = new Set<string>();
  for (const day of days) {
    for (const name of Object.keys(day.byProvider)) providers.add(name);
    for (const name of Object.keys(day.byModel)) models.add(name);
  }
  return { providers: [...providers].sort(), models: [...models].sort() };
}
