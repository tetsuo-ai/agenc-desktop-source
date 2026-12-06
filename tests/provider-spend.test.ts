import { afterEach, describe, expect, it, vi } from "vitest";
import { monthlyProviderSpend, parseProviderSpendWarning, sanitizeProviderSpendWarnings } from "../src/renderer/src/providerSpend.js";
import { listDays, recordTurnUsage, USAGE_LOCAL_CHANGED_EVENT, type DayBucket, type DimTotals } from "../src/renderer/src/usageLocal.js";
import { loadSettings, saveSettings } from "../src/renderer/src/settings.js";

const now = new Date(2026, 8, 15, 12);
const dimension = (costUsd: number, costKnown?: boolean): DimTotals => ({ totalTokens: 12, costUsd, costKnown });
function day(date: string, byProvider: Record<string, DimTotals>): DayBucket {
  return { date, turns: 1, inputTokens: 10, outputTokens: 2, totalTokens: 12,
    costUsd: 9999, costKnown: false, byProvider, byModel: {}, byPair: {} };
}
function storage(): Map<string, string> {
  const entries = new Map<string, string>();
  vi.stubGlobal("window", { localStorage: {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    key: (index: number) => [...entries.keys()][index] ?? null,
    get length() { return entries.size; },
  }, matchMedia: () => ({ matches: false }) });
  vi.useFakeTimers();
  vi.setSystemTime(now);
  return entries;
}
function record(costUsd: number, costKnown: boolean, model: string, id: string, provider = "meta"): void {
  recordTurnUsage({ inputTokens: 10, outputTokens: 2, totalTokens: 12, costUsd, costKnown }, provider, model, id);
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("local provider spend warnings", () => {
  it("keeps GPT-6.1 Sol's Core-attested native spend separate from estimated OpenRouter spend", () => {
    storage();
    record(0.277, true, "gpt-6.1-sol", "sol61-native", "openai");
    record(0.277, false, "openai/gpt-6.1-sol", "sol61-router", "openrouter");
    expect(monthlyProviderSpend(listDays(), "openai", null, now))
      .toMatchObject({ knownCostUsd: 0.277, incomplete: false });
    expect(monthlyProviderSpend(listDays(), "openrouter", null, now))
      .toMatchObject({ knownCostUsd: null, incomplete: true, hasRecordedUsage: true });
  });

  it("defaults off and distinguishes no local data from an attested zero", () => {
    expect(monthlyProviderSpend([], "meta", undefined, now)).toEqual({
      month: "2026-09", knownCostUsd: null, hasRecordedUsage: false,
      incomplete: false, hasUnattributedUsage: false, warningReached: false,
    });
    expect(monthlyProviderSpend([day("2026-09-01", { meta: dimension(0, true) })], "meta", 1, now))
      .toMatchObject({ knownCostUsd: 0, hasRecordedUsage: true, incomplete: false, warningReached: false });
  });

  it("uses provider dimensions in the local calendar month, never global or model totals", () => {
    const days = [day("2026-08-31", { meta: dimension(99, true) }),
      day("2026-09-01", { meta: dimension(2, true), qwen: dimension(80, true) }),
      day("2026-09-02", { meta: dimension(3, true) }), day("2026-10-01", { meta: dimension(99, true) })];
    expect(monthlyProviderSpend(days, "meta", 5, now))
      .toMatchObject({ knownCostUsd: 5, incomplete: false, warningReached: true });
    expect(monthlyProviderSpend(days, "meta", undefined, now).warningReached).toBe(false);
    expect(monthlyProviderSpend(days, "qwen", 100, now).knownCostUsd).toBe(80);
  });

  it("never treats unknown, missing, or malformed legacy costs as zero or known money", () => {
    const days = [day("2026-09-01", { meta: dimension(20, false) }),
      day("2026-09-02", { meta: dimension(30) }),
      day("2026-09-03", { meta: dimension(Infinity, true) }),
      day("2026-09-04", { meta: dimension(-1, true) })];
    expect(monthlyProviderSpend(days, "meta", 1, now))
      .toMatchObject({ knownCostUsd: null, hasRecordedUsage: true, incomplete: true, warningReached: false });
    expect(monthlyProviderSpend([...days, day("2026-09-05", { meta: dimension(2, true) })], "meta", 2, now))
      .toMatchObject({ knownCostUsd: 2, incomplete: true, warningReached: true });
  });

  it("keeps mixed-model/provider turns unassigned and flags coverage instead of guessing", () => {
    const days = [day("2026-09-01", { unknown: dimension(40, true), meta: dimension(1, true) }),
      day("2026-09-02", { daemon: dimension(50, true) })];
    expect(monthlyProviderSpend(days, "meta", 10, now))
      .toMatchObject({ knownCostUsd: 1, hasUnattributedUsage: true, incomplete: true, warningReached: false });
    expect(monthlyProviderSpend(days, "qwen", 1, now))
      .toMatchObject({ knownCostUsd: null, hasRecordedUsage: false, incomplete: true });
  });

  it("handles malformed current-month buckets without inventing totals", () => {
    const days = [day("2026-09-31", { meta: dimension(100, true) }),
      { ...day("2026-09-03", {}), byProvider: null },
      day("2026-09-04", { meta: null }),
      { ...day("2026-09-05", {}), date: undefined }] as unknown as DayBucket[];
    expect(monthlyProviderSpend(days, "meta", 1, now))
      .toMatchObject({ knownCostUsd: null, incomplete: true, warningReached: false });
  });

  it("preserves known spend across unpriced turns and sequential model changes, without double counting", () => {
    storage();
    record(3, true, "spark-1.3", "one");
    expect(monthlyProviderSpend(listDays(), "meta", 3, now).warningReached).toBe(true);
    record(999, false, "spark-1.2", "two");
    expect(monthlyProviderSpend(listDays(), "meta", 3, now))
      .toMatchObject({ knownCostUsd: 3, incomplete: true, warningReached: true });
    record(2, true, "spark-1.2", "three");
    record(2, true, "spark-1.2", "three");
    record(9, true, "qwen3", "four", "qwen");
    expect(monthlyProviderSpend(listDays(), "meta", 5, now).knownCostUsd).toBe(5);
    expect(listDays()[0]).toMatchObject({ turns: 4, knownCostUsd: 14,
      byProvider: { meta: { costUsd: 5, knownCostUsd: 5, costKnown: false } },
      byPair: { "meta:spark-1.3": { knownCostUsd: 3 }, "meta:spark-1.2": { knownCostUsd: 2 } } });
  });

  it.each([true, false, undefined])("seeds legacy subtotals only with explicit complete cost attestation (%s)", (known) => {
    const entries = storage();
    const legacy = { ...day("2026-09-15", { meta: dimension(50, known) }), costUsd: 50, costKnown: known };
    entries.set("agenc-desktop:usage-day:2026-09-15", JSON.stringify(legacy));
    record(2, true, "spark-1.3", "new");
    expect(monthlyProviderSpend(listDays(), "meta", 10, now).knownCostUsd).toBe(known === true ? 52 : 2);
    expect(listDays()[0]?.knownCostUsd).toBe(known === true ? 52 : 2);
  });

  it("does not manufacture an attested zero from a first unpriced turn", () => {
    storage();
    record(999, false, "spark", "unknown");
    expect(listDays()[0]?.knownCostUsd).toBeUndefined();
    expect(listDays()[0]?.byProvider.meta?.knownCostUsd).toBeUndefined();
    expect(monthlyProviderSpend(listDays(), "meta", 1, now).knownCostUsd).toBeNull();
    record(0, true, "spark", "zero");
    expect(monthlyProviderSpend(listDays(), "meta", 1, now))
      .toMatchObject({ knownCostUsd: 0, incomplete: true, warningReached: false });
  });

  it("notifies local consumers after persistence, not during a reducer, and skips duplicate turns", async () => {
    storage();
    const dispatchEvent = vi.fn();
    Object.assign(window, { dispatchEvent });
    record(2, true, "spark", "once");
    expect(dispatchEvent).not.toHaveBeenCalled();
    await vi.runAllTicks();
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
    expect(dispatchEvent.mock.calls[0]?.[0].type).toBe(USAGE_LOCAL_CHANGED_EVENT);
    expect(listDays()[0]?.knownCostUsd).toBe(2);
    record(2, true, "spark", "once");
    await vi.runAllTicks();
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
  });

  it("validates opt-in amounts and preserves no active default", () => {
    for (const value of [undefined, null, false, "", " ", 0, "0", -1, "-1", NaN, Infinity, "Infinity", "1e5", "0x10", {}, [], Number.MAX_VALUE]) {
      expect(parseProviderSpendWarning(value), String(value)).toBeNull();
    }
    expect(parseProviderSpendWarning(" 15.50 ")).toBe(15.5);
    expect(parseProviderSpendWarning(".5")).toBe(0.5);
    expect(parseProviderSpendWarning(20)).toBe(20);
    expect(sanitizeProviderSpendWarnings(JSON.parse('{"meta":15,"qwen":"20.5","kimi":0,"__proto__":100,"constructor":10}')))
      .toEqual({ meta: 15, qwen: 20.5 });
  });

  it("loads, validates, persists, and disables local warning preferences without touching usage history", () => {
    const entries = storage();
    expect(loadSettings().providerSpendWarnings).toEqual({});
    record(2, true, "spark", "history");
    const before = JSON.stringify(listDays());
    saveSettings({ ...loadSettings(), providerSpendWarnings: { meta: 15, qwen: Infinity, kimi: -1 } });
    expect(loadSettings().providerSpendWarnings).toEqual({ meta: 15 });
    saveSettings({ ...loadSettings(), providerSpendWarnings: {} });
    expect(loadSettings().providerSpendWarnings).toEqual({});
    expect(JSON.stringify(listDays())).toBe(before);
    entries.set("agenc-desktop:provider-spend-warnings", "not-json");
    expect(loadSettings().providerSpendWarnings).toEqual({});
    entries.set("agenc-desktop:provider-spend-warnings", "[]");
    expect(loadSettings().providerSpendWarnings).toEqual({});
  });
});
