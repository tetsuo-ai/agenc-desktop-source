import { describe, expect, it } from "vitest";
import { needsMoneyGapMs, NEEDS_MONEY_EVENT_GAP_MS } from "./ServiceNeedsMoney.js";
import { panelReadMs, PANEL_READ_MS } from "../../market.js";

describe("the screens follow the server's pace but never go faster than the built-in one", () => {
  it("Market panel", () => {
    expect(panelReadMs({})).toBe(PANEL_READ_MS);
    expect(panelReadMs({ refreshSeconds: { marketPanel: 240, settingsOverview: 800 } })).toBe(240_000);
    expect(panelReadMs({ refreshSeconds: { marketPanel: 5, settingsOverview: 800 } })).toBe(PANEL_READ_MS);
    expect(panelReadMs({ refreshSeconds: { marketPanel: Number.NaN, settingsOverview: 800 } })).toBe(PANEL_READ_MS);
  });
  it("Settings > Market", () => {
    expect(needsMoneyGapMs(undefined)).toBe(NEEDS_MONEY_EVENT_GAP_MS);
    expect(needsMoneyGapMs(800)).toBe(800_000);
    expect(needsMoneyGapMs(3)).toBe(NEEDS_MONEY_EVENT_GAP_MS);
  });
});
