import { describe, expect, it } from "vitest";

import {
  DEFAULT_GOAL_MAX_COST_USD,
  DEFAULT_GOAL_MAX_HOURS,
  goalRunBounds,
} from "../src/renderer/src/goalBounds.js";

describe("bounds carried by a goal started from the app", () => {
  const startedAtMs = Date.parse("2026-09-07T12:00:00.000Z");

  it("bounds an unconfigured goal by default", () => {
    // Nothing in the app bounded a goal before this: one soak run reached
    // $17.61 in an hour and would have gone to about $25 (#196).
    expect(goalRunBounds({ startedAtMs })).toEqual({
      maxCostUsd: DEFAULT_GOAL_MAX_COST_USD,
      deadlineAt: new Date(startedAtMs + DEFAULT_GOAL_MAX_HOURS * 3_600_000).toISOString(),
    });
  });

  it("carries the operator's own bounds", () => {
    expect(goalRunBounds({ maxCostUsd: 5, maxHours: 0.5, startedAtMs })).toEqual({
      maxCostUsd: 5,
      deadlineAt: "2026-09-07T12:30:00.000Z",
    });
  });

  it("treats a zero or negative bound as no bound", () => {
    // Sending 0 would ask the daemon to cancel the run immediately, so an
    // operator clearing the field must remove the cap, not set it to nothing.
    expect(goalRunBounds({ maxCostUsd: 0, maxHours: 0, startedAtMs })).toEqual({});
    expect(goalRunBounds({ maxCostUsd: -1, maxHours: -2, startedAtMs })).toEqual({});
  });

  it("ignores a bound that is not a number", () => {
    expect(goalRunBounds({ maxCostUsd: Number.NaN, maxHours: Number.POSITIVE_INFINITY, startedAtMs })).toEqual({});
  });
});
