import { describe, expect, it } from "vitest";
import { goalCostProjection } from "../src/main/goalCost.js";
import { goalCostText } from "../src/shared/goalCostDisplay.js";
import { goalClosingMessage, goalNarrationDisplayText } from "../src/renderer/src/goalNarration.js";
import type { RunResultResult, RunStatusResult } from "../src/vendor/agenc-sdk/index.js";

const runId = "wf-cost";
const status = (admission?: Record<string, unknown>, terminal = false) => ({ runId, terminal, admission }) as RunStatusResult;
const result = (usage: Record<string, unknown>) => ({ runId, output: { available: true, usage } }) as RunResultResult;

describe("Goal cost accounting", () => {
  it("distinguishes known zero from unavailable or invalid accounting", () => {
    expect(goalCostProjection(status(), null)).toEqual({ tokens: 0, costUnknown: "unavailable" });
    expect(goalCostProjection(status({ actualCostUsd: 0, present: false }), null).costUnknown).toBe("unavailable");
    expect(goalCostProjection(status({ actualCostUsd: 0, sources: { reservations: false } }), null).costUnknown).toBe("unavailable");
    expect(goalCostProjection(status({ actualCostUsd: 0, present: true }), null)).toEqual({ tokens: 0, costUsd: 0 });
    for (const actualCostUsd of [NaN, Infinity, -1]) expect(goalCostProjection(status({ actualCostUsd }), null).costUnknown).toBe("unavailable");
  });

  it("preserves terminal usage when admission tables are unavailable", () => {
    const usage = { totalTokens: 300, costUsd: 0.0032, costEstimated: true };
    expect(goalCostProjection(status(undefined, true), result(usage))).toEqual({ tokens: 300, costUsd: 0.0032, costEstimated: true });
    expect(goalCostProjection(status({ actualCostUsd: 0.001, usedTokens: 1 }, true), result(usage))).toEqual({ tokens: 300, costUsd: 0.0032, costEstimated: true });
    expect(goalCostProjection(status(undefined, true), result({ ...usage, costKnown: false }))).toEqual({ tokens: 300, costUnknown: "unavailable" });
    expect(goalCostProjection(status(undefined, true), { ...result(usage), runId: "wf-other" }).costUnknown).toBe("unavailable");
  });

  it("does not present a partial priced total or held reservation as the full charge", () => {
    expect(goalCostProjection(status({ actualCostUsd: 0.4, unpricedActualReservationCount: 1 }), null)).toMatchObject({ costUnknown: "unpriced" });
    for (const admission of [
      { actualCostUsd: 0, currentStatus: "held_unknown" },
      { actualCostUsd: 0, reservationStatusCounts: { held_unknown: 1 } },
    ]) expect(goalCostProjection(status(admission), null)).toMatchObject({ costUnknown: "unresolved" });
    expect(goalCostProjection(status({ actualCostUsd: 0.4, openReservationCount: 1 }, true), null).costUnknown).toBe("unresolved");
    expect(goalCostProjection(status({ actualCostUsd: 0.4, actualTokens: 12, usedTokens: 9000 }), null).tokens).toBe(12);
  });
});

describe("Goal cost words", () => {
  it("never rounds a positive sub-cent charge to zero", () => {
    for (const costUsd of [0.000001, 0.0032, 0.0099]) {
      expect(goalCostText({ costUsd })).toBe("Cost: <$0.01.");
      const saved = goalClosingMessage({ runId, status: "completed", costUsd });
      expect(saved).toContain("Cost: <$0.01.");
      expect(goalNarrationDisplayText(saved, false)).not.toContain("Cost:");
      expect(goalNarrationDisplayText(saved, true)).toBe(saved);
    }
    expect(goalCostText({ costUsd: 0 })).toBe("Cost: $0.00.");
    expect(goalCostText({ costUsd: 1.23, costEstimated: true })).toBe("Estimated cost: $1.23.");
  });

  it("retains honest unknown totals under the same visibility preference", () => {
    for (const costUnknown of ["unavailable", "unpriced", "unresolved"] as const) {
      const saved = goalClosingMessage({ runId, status: "failed", costUnknown });
      expect(saved).toContain("Cost unavailable");
      expect(saved).not.toContain("$0.00");
      expect(goalNarrationDisplayText(saved, false)).not.toContain("Cost unavailable");
      expect(goalNarrationDisplayText(saved, true)).toBe(saved);
    }
  });
});
