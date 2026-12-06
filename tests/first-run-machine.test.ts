import { describe, expect, it } from "vitest";

import {
  EMPTY_RUNTIME_INVENTORY,
  runtimeInventoryIsReady,
} from "../src/shared/firstRun.js";

import {
  FIRST_RUN_PHASE_MS,
  REDUCED_FIRST_RUN_PHASE_MS,
  firstRunPhaseDelay,
  nextFirstRunPhase,
} from "../src/renderer/src/firstRunMachine.js";

describe("first-run animation state machine", () => {
  it("requires every Core-backed inventory before runtime readiness", () => {
    expect(runtimeInventoryIsReady(EMPTY_RUNTIME_INVENTORY)).toBe(false);
    expect(
      runtimeInventoryIsReady({
        health: true,
        providers: true,
        sessions: true,
        plugins: true,
        skills: false,
      }),
    ).toBe(false);
    expect(
      runtimeInventoryIsReady({
        health: true,
        providers: true,
        sessions: true,
        plugins: true,
        skills: true,
      }),
    ).toBe(true);
  });
  it("holds Welcome for the full approved beat", () => {
    const state = { phase: "welcome" as const, startedAt: 1_000 };
    expect(nextFirstRunPhase(state, 5_999, true)).toBeNull();
    expect(nextFirstRunPhase(state, 6_000, false)).toBe("preparing");
  });

  it("never leaves Preparing before Core is really connected", () => {
    const state = { phase: "preparing" as const, startedAt: 2_000 };
    const finishedBeat = 2_000 + FIRST_RUN_PHASE_MS.preparing;
    expect(nextFirstRunPhase(state, finishedBeat, false)).toBeNull();
    expect(nextFirstRunPhase(state, finishedBeat, true)).toBe("ready");
  });

  it("reports only the remaining minimum phase time", () => {
    const state = { phase: "ready" as const, startedAt: 10_000 };
    expect(firstRunPhaseDelay(state, 10_300)).toBe(4_700);
    expect(firstRunPhaseDelay(state, 20_000)).toBe(0);
  });

  it("reduces motion while keeping both five-second text confirmations", () => {
    const welcome = { phase: "welcome" as const, startedAt: 1_000 };
    expect(firstRunPhaseDelay(welcome, 1_000, true)).toBe(5_000);
    expect(
      nextFirstRunPhase(
        welcome,
        1_000 + REDUCED_FIRST_RUN_PHASE_MS.welcome,
        true,
        true,
      ),
    ).toBe("preparing");

    const ready = { phase: "ready" as const, startedAt: 2_000 };
    expect(firstRunPhaseDelay(ready, 2_000, true)).toBe(
      5_000,
    );
  });
});
