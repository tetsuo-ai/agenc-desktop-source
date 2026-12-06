import { describe, expect, it } from "vitest";

import type {
  RuntimeInventoryReadiness,
  RuntimeReadiness,
} from "../src/shared/firstRun.js";
import {
  FIRST_RUN_PROGRESS_STAGES,
  READY_PROGRESS_STAGE_INDEX,
  firstRunProgressStage,
  firstRunProgressStageIndex,
  firstRunProgressView,
} from "../src/renderer/src/firstRunProgress.js";

const inventory = (
  patch: Partial<RuntimeInventoryReadiness>,
): RuntimeInventoryReadiness => ({
  health: false,
  providers: false,
  sessions: false,
  plugins: false,
  skills: false,
  ...patch,
});

const readiness = (
  phase: RuntimeReadiness["phase"],
  current: RuntimeInventoryReadiness,
): RuntimeReadiness => ({ phase, detail: null, inventory: current });

describe("first-run readiness progress", () => {
  it("maps each authoritative inventory milestone without reaching ready early", () => {
    const sequence = [
      readiness("starting", inventory({})),
      readiness("hydrating", inventory({ health: true })),
      readiness("hydrating", inventory({ health: true, providers: true })),
      readiness("hydrating", inventory({
        health: true,
        providers: true,
        sessions: true,
      })),
      readiness("hydrating", inventory({
        health: true,
        providers: true,
        sessions: true,
        plugins: true,
      })),
      readiness("hydrating", inventory({
        health: true,
        providers: true,
        sessions: true,
        plugins: true,
        skills: true,
      })),
      readiness("ready", inventory({
        health: true,
        providers: true,
        sessions: true,
        plugins: true,
        skills: true,
      })),
    ];

    expect(sequence.map((current) =>
      firstRunProgressStage(firstRunProgressStageIndex(current)).percent
    )).toEqual([0, 20, 40, 60, 80, 95, 100]);
  });

  it("uses short action labels without ellipses", () => {
    // A tester's captions (2026-09-11), kept when setup stopped downloading
    // the speech model (2026-11-21).
    expect(FIRST_RUN_PROGRESS_STAGES.map(({ label }) => label)).toEqual([
      "getting things ready",
      "setting up the essentials",
      "preparing your workspace",
      "bringing your tools together",
      "taking care of the details",
      "making sure everything is ready",
      "you're all set",
    ]);
    for (const { label } of FIRST_RUN_PROGRESS_STAGES) {
      expect(label).not.toMatch(/\.{3}|…|[\u2013\u2014]/u);
      expect(label).toBe(label.toLowerCase());
    }
  });

  it("does not overstate out-of-order inventory or a reconnect reset", () => {
    expect(firstRunProgressStageIndex(readiness("hydrating", inventory({
      providers: true,
      sessions: true,
    })))).toBe(0);
    expect(firstRunProgressStageIndex(readiness("starting", inventory({
      health: true,
      providers: true,
      sessions: true,
      plugins: true,
      skills: true,
    })))).toBe(0);
    expect(firstRunProgressStageIndex(readiness("ready", inventory({
      health: true,
      providers: true,
      sessions: true,
      plugins: true,
      skills: false,
    })))).toBe(4);
    expect(firstRunProgressStage(Number.NaN)).toEqual(FIRST_RUN_PROGRESS_STAGES[0]);
  });
});

describe("the first-run bar after the speech model left setup", () => {
  it("is Core's milestones and nothing else", () => {
    const views = FIRST_RUN_PROGRESS_STAGES.map((_, index) => firstRunProgressView(index));
    expect(views.map((view) => view.percent)).toEqual([0, 20, 40, 60, 80, 95, 100]);
    expect(views.map((view) => view.label)).toEqual(FIRST_RUN_PROGRESS_STAGES.map(({ label }) => label));
    expect(views.map((view) => view.valueText)).toEqual(views.map((view) => view.label));
    expect(JSON.stringify(views)).not.toMatch(/speech|whisper|MB/iu);
  });

  it("reaches 100% as soon as Core is ready", () => {
    const ready: RuntimeReadiness = readiness("ready", inventory({
      health: true, providers: true, sessions: true, plugins: true, skills: true,
    }));
    expect(firstRunProgressView(firstRunProgressStageIndex(ready))).toEqual({
      percent: 100, label: "you're all set", valueText: "you're all set",
    });
  });

  it("says setup paused in place of a step that is not running, and keeps the bar where it was", () => {
    const stuck = firstRunProgressView(3, "setup paused. let's try that again.");
    expect(stuck).toEqual({
      percent: 60,
      label: "setup paused. let's try that again.",
      valueText: "setup paused. let's try that again.",
    });
    expect(firstRunProgressView(3, null)).toEqual(firstRunProgressView(3));
  });

  it("clamps a stage index it was not built for", () => {
    expect(firstRunProgressView(-4).percent).toBe(0);
    expect(firstRunProgressView(99).percent).toBe(100);
    expect(firstRunProgressView(Number.NaN).label).toBe("getting things ready");
    expect(firstRunProgressView(READY_PROGRESS_STAGE_INDEX).label).toBe("you're all set");
  });
});
