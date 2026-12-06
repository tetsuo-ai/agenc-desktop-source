import { describe, expect, it } from "vitest";

import {
  MODEL_VERBOSITY_CAPABILITY,
  RESPONSE_DETAIL_LEVELS,
  coreSessionVerbosity,
  responseDetailLabel,
  responseDetailLevel,
  supportsModelVerbosity,
  verbosityForLevel,
} from "../src/shared/responseDetail.js";
import {
  initialSessionVerbosity,
  pickSessionVerbosity,
  restoreSessionVerbosity,
  sessionVerbosityToSend,
  shownSessionVerbosity,
} from "../src/renderer/src/sessionVerbosity.js";
import { hasSessionPresentation } from "../src/renderer/src/sessionMeta.js";
import { recoverySessionRequest } from "../src/renderer/src/sessionRecovery.js";

describe("response detail mapping", () => {
  it("names three English levels and maps them onto Core's verbosity, Balanced inheriting", () => {
    expect(RESPONSE_DETAIL_LEVELS.map(entry => entry.label)).toEqual(["Concise", "Balanced", "Detailed"]);
    expect(verbosityForLevel("concise", null)).toBe("low");
    expect(verbosityForLevel("balanced", "low")).toBeNull();
    expect(verbosityForLevel("detailed", null)).toBe("high");
    // Core's explicit medium already reads as Balanced; picking it is no change.
    expect(verbosityForLevel("balanced", "medium")).toBe("medium");
    expect([null, undefined, "low", "medium", "high"].map(value => responseDetailLabel(value as never)))
      .toEqual(["Balanced", "Balanced", "Concise", "Balanced", "Detailed"]);
    expect(responseDetailLevel(null)).toBe("balanced");
  });

  it("detects only Core's explicit capability flag", () => {
    expect(MODEL_VERBOSITY_CAPABILITY).toBe("session.applyConfig.modelVerbosity");
    expect(supportsModelVerbosity({ "session.applyConfig.modelVerbosity": true })).toBe(true);
    for (const capabilities of [undefined, null, {}, [], { "session.applyConfig.modelVerbosity": "true" },
      { "daemon.methods": { "session.applyConfig": true } }]) {
      expect(supportsModelVerbosity(capabilities)).toBe(false);
    }
  });

  it("tells an inherited report from a silent one", () => {
    expect(coreSessionVerbosity({ runtimeSettings: { modelVerbosity: null } })).toBeNull();
    expect(coreSessionVerbosity({ runtimeSettings: { modelVerbosity: "high" } })).toBe("high");
    expect(coreSessionVerbosity({ modelVerbosity: "low", reasoningEffort: "max" })).toBe("low");
    expect(coreSessionVerbosity({ runtimeSettings: { reasoningEffort: "high" } })).toBeUndefined();
    expect(coreSessionVerbosity({ runtimeSettings: { modelVerbosity: "verbose" } })).toBeUndefined();
    expect(coreSessionVerbosity(undefined)).toBeUndefined();
  });
});

describe("response detail per conversation", () => {
  it("shows local metadata at once, then Core's durable value on reopen", () => {
    let state = initialSessionVerbosity({ a: { title: "A", modelVerbosity: "low" }, b: { title: "B" } });
    expect(shownSessionVerbosity(state, "a")).toBe("low");
    expect(shownSessionVerbosity(state, "b")).toBeNull();
    // Nothing the user picked is waiting, so a stale local value is never sent.
    expect(sessionVerbosityToSend(state, "a")).toBeUndefined();
    state = restoreSessionVerbosity(state, "a", null);
    expect(shownSessionVerbosity(state, "a")).toBeNull();
    // An older Core says nothing, which is not "inherited".
    const silent = restoreSessionVerbosity(state, "b", undefined);
    expect(silent).toBe(state);
  });

  it("keeps each conversation's own pick and sends it until Core confirms it", () => {
    let state = initialSessionVerbosity({});
    state = restoreSessionVerbosity(state, "a", null);
    state = restoreSessionVerbosity(state, "b", null);
    state = pickSessionVerbosity(state, "a", "low");
    expect(shownSessionVerbosity(state, "a")).toBe("low");
    expect(shownSessionVerbosity(state, "b")).toBeNull();
    expect(sessionVerbosityToSend(state, "a")).toBe("low");
    expect(sessionVerbosityToSend(state, "b")).toBeUndefined();
    // A stale report does not undo the pick.
    state = restoreSessionVerbosity(state, "a", null);
    expect(shownSessionVerbosity(state, "a")).toBe("low");
    expect(sessionVerbosityToSend(state, "a")).toBe("low");
    // Core's confirmation ends it.
    state = restoreSessionVerbosity(state, "a", "low");
    expect(sessionVerbosityToSend(state, "a")).toBeUndefined();
    expect(shownSessionVerbosity(state, "a")).toBe("low");
  });

  it("restores an unconfirmed pick as pending and keeps it over Core's stale report", () => {
    let state = initialSessionVerbosity({ a: {
      modelVerbosity: "low", modelVerbosityPending: true,
    } });
    expect(sessionVerbosityToSend(state, "a")).toBe("low");
    state = restoreSessionVerbosity(state, "a", null);
    expect(shownSessionVerbosity(state, "a")).toBe("low");
    expect(sessionVerbosityToSend(state, "a")).toBe("low");
    state = restoreSessionVerbosity(state, "a", "low");
    expect(state.pending.has("a")).toBe(false);
    expect(sessionVerbosityToSend(state, "a")).toBeUndefined();

    const balanced = initialSessionVerbosity({ b: {
      modelVerbosity: null, modelVerbosityPending: true,
    } });
    expect(sessionVerbosityToSend(balanced, "b")).toBeNull();
  });

  it("does not send a level Core already holds, and sends a return to Balanced", () => {
    let state = restoreSessionVerbosity(initialSessionVerbosity({}), "a", "high");
    state = pickSessionVerbosity(state, "a", "high");
    expect(sessionVerbosityToSend(state, "a")).toBeUndefined();
    state = pickSessionVerbosity(state, "a", null);
    expect(sessionVerbosityToSend(state, "a")).toBeNull();
    state = pickSessionVerbosity(state, "a", "high");
    expect(sessionVerbosityToSend(state, "a")).toBeUndefined();
  });

  it("is a setting, not presentation: it never lists a foreign session", () => {
    expect(hasSessionPresentation({ modelVerbosity: "low" })).toBe(false);
    expect(hasSessionPresentation({ modelVerbosity: null, reasoningEffort: "high" })).toBe(false);
    expect(hasSessionPresentation({ modelVerbosity: "low", modelVerbosityPending: true })).toBe(false);
    expect(hasSessionPresentation({ modelVerbosity: "low", title: "Mine" })).toBe(true);
  });

  it("uses Core's live level for recovery unless a local pick is pending", () => {
    const defaults = { cwd: "/work", model: "gpt-6", provider: "openai", permissionMode: "default" as const };
    expect(recoverySessionRequest({ cwd: "/work", modelVerbosity: null }, { modelVerbosity: "low" }, undefined, defaults))
      .not.toHaveProperty("modelVerbosity");
    expect(recoverySessionRequest({ cwd: "/work", modelVerbosity: "high" }, { modelVerbosity: "low" }, undefined, defaults))
      .toMatchObject({ modelVerbosity: "high" });
    expect(recoverySessionRequest({ cwd: "/work", modelVerbosity: null },
      { modelVerbosity: "low", modelVerbosityPending: true }, undefined, defaults))
      .toMatchObject({ modelVerbosity: "low" });
    expect(recoverySessionRequest({ cwd: "/work", modelVerbosity: "high" },
      { modelVerbosity: "low" }, undefined, defaults, undefined, null))
      .not.toHaveProperty("modelVerbosity");
    expect(recoverySessionRequest({ cwd: "/work", modelVerbosity: "high" }, undefined, undefined, defaults))
      .toMatchObject({ modelVerbosity: "high" });
    expect(recoverySessionRequest({ cwd: "/work" }, { modelVerbosity: null }, undefined, defaults))
      .not.toHaveProperty("modelVerbosity");
  });
});
