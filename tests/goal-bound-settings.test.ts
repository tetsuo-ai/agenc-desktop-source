import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_GOAL_MAX_COST_USD, DEFAULT_GOAL_MAX_HOURS } from "../src/renderer/src/goalBounds.js";

const store = new Map<string, string>();

const storage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => void store.set(key, value),
  removeItem: (key: string) => void store.delete(key),
  clear: () => store.clear(),
};
// settings.ts reads through `window.localStorage`, not the bare global.
vi.stubGlobal("window", {
  localStorage: storage,
  matchMedia: () => ({ matches: false }),
});
vi.stubGlobal("localStorage", storage);

const { loadSettings } = await import("../src/renderer/src/settings.js");

describe("goal bounds a fresh install starts with", () => {
  beforeEach(() => store.clear());

  it("uses the defaults when nothing was ever saved", () => {
    // `Number(null)` is 0 and 0 is inside this setting's range, so a missing
    // key used to read as a deliberate zero — which means "no bound" and would
    // have left every goal on a new install unbounded, the opposite of #196.
    const settings = loadSettings();
    expect(settings.goalMaxCostUsd).toBe(DEFAULT_GOAL_MAX_COST_USD);
    expect(settings.goalMaxHours).toBe(DEFAULT_GOAL_MAX_HOURS);
  });

  it("keeps a stored zero, which is the operator removing the bound", () => {
    store.set("agenc-desktop:goal-max-cost-usd", "0");
    store.set("agenc-desktop:goal-max-hours", "0");
    const settings = loadSettings();
    expect(settings.goalMaxCostUsd).toBe(0);
    expect(settings.goalMaxHours).toBe(0);
  });

  it("keeps a stored bound", () => {
    store.set("agenc-desktop:goal-max-cost-usd", "5");
    store.set("agenc-desktop:goal-max-hours", "1.5");
    const settings = loadSettings();
    expect(settings.goalMaxCostUsd).toBe(5);
    expect(settings.goalMaxHours).toBe(1.5);
  });

  it("falls back when the stored value is out of range or junk", () => {
    store.set("agenc-desktop:goal-max-cost-usd", "9999");
    store.set("agenc-desktop:goal-max-hours", "later");
    const settings = loadSettings();
    expect(settings.goalMaxCostUsd).toBe(DEFAULT_GOAL_MAX_COST_USD);
    expect(settings.goalMaxHours).toBe(DEFAULT_GOAL_MAX_HOURS);
  });
});
