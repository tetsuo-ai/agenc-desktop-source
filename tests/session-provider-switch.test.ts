import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { confirmedSessionModelIdentity, restoredSessionModelIdentity } from "../src/renderer/src/sessionMeta.js";
import type { SetSessionModelResult } from "../src/shared/types.js";
import { clampEffortToModel } from "../src/renderer/src/effort.js";

const app = readFileSync(
  new URL("../src/renderer/src/App.tsx", import.meta.url),
  "utf8",
);

describe("active-session provider switch", () => {
  it("restores a persisted Cerebras provider/model pair atomically", () => {
    expect(
      restoredSessionModelIdentity(
        { provider: "cerebras", model: "qwen-3.8-27b" },
        "openai",
      ),
    ).toEqual({ provider: "cerebras", model: "qwen-3.8-27b" });
    expect(
      restoredSessionModelIdentity({ model: "gpt-5.6-sol" }, "openai"),
    ).toEqual({ provider: "openai", model: "gpt-5.6-sol" });
    expect(
      restoredSessionModelIdentity({ model: "gpt-5.6-sol" }, ""),
    ).toBeNull();
  });

  it("restores a persisted Z.AI provider/model pair atomically", () => {
    expect(
      restoredSessionModelIdentity(
        { provider: "zai", model: "glm-5.3-flash" },
        "openai",
      ),
    ).toEqual({ provider: "zai", model: "glm-5.3-flash" });
    expect(clampEffortToModel("glm-5.3", null, "zai")).toBe("max");
    expect(clampEffortToModel("glm-5.3", "medium", "zai")).toBe("low");
  });

  it("keeps default provider changes isolated from the active session", () => {
    const defaultsEffect = app.slice(
      app.indexOf(
        "One truth for the default provider/model used by NEW sessions",
      ),
      app.indexOf("Permission mode of a LIVE session"),
    );

    expect(defaultsEffect).toContain("window.agenc.setDefaultModel(provider, pairedModel)");
    expect(defaultsEffect).not.toContain('configSet("reasoning_effort"');
    expect(defaultsEffect).not.toContain("applyModelSwitch(");
    expect(defaultsEffect).not.toContain("setSessionModel(");
  });

  it("stores the selected provider instead of retaining the prior provider", () => {
    expect(app).not.toContain("previous?.provider ?? provider");
    expect(app).toContain("confirmedSessionModelIdentity(result, { provider, model })");
    expect(app).toContain("sessionMetaRef.current[sessionId] = confirmed");
    expect(app).toContain("changeSessionMeta(sessionId, confirmed)");
  });

  it("reapplies both persisted identity fields after an app restart", () => {
    expect(app).toContain(
      ".setSessionModel({ sessionId, ...storedIdentity, expectedLightMode: expectedSessionLightMode(sessionId) })",
    );
    expect(app).toContain(
      "confirmedSessionModelIdentity(result, storedIdentity)",
    );
    expect(app).toContain(
      "sessionEffort.restore(sessionId, usage?.reasoningEffort, effortRevision)",
    );
    expect(clampEffortToModel("gemma-4-31b", "xhigh", "cerebras")).toBe(
      "high",
    );
  });

  it("does not invalidate context or claim cache loss for a confirmed no-op", () => {
    const manual = app.slice(app.indexOf("const applyModelSwitch = useCallback"), app.indexOf("One truth for the default provider/model"));
    const restore = app.slice(app.indexOf("const modelReappliedRef"), app.indexOf("applyTheme(settings)"));
    for (const source of [manual, restore]) {
      expect(source).toContain('if (result.applied) dispatch({ type: "invalidateContext", sessionId })');
    }
    expect(manual).toContain("!result.applied\n                ? `Already using");
  });

  it("serializes a user pick behind an in-flight restore", () => {
    const switchHandler = app.slice(
      app.indexOf("const switchSessionModel = useCallback"),
      app.indexOf("const modelReappliedRef"),
    );
    expect(switchHandler).toContain(
      "modelSwitchesInFlightRef.current.has(sessionId)",
    );
    expect(switchHandler).toContain("queuedModelSwitchRef.current.set");
    expect(switchHandler).toContain("modelSwitchRevision");
  });

  it("routes retry through the same switch-aware queue as a new prompt", () => {
    const retryHandler = app.slice(
      app.indexOf("onRetry={(item) =>", app.indexOf("<SessionView")),
      app.indexOf("onAttachSelection=", app.indexOf("<SessionView")),
    );
    expect(retryHandler).toContain("submitOrQueue(");
    expect(retryHandler).toContain("failedAdmissionRetryItem(item)");
    expect(retryHandler).not.toContain("sendPrompt(");
  });
});

describe("authoritative model-selection confirmation", () => {
  const selected = { provider: "ollama", model: "qwen3.5:9b" };
  const unchanged: SetSessionModelResult = { ...selected, applied: false,
    runtimeSettingsEventId: "run-runtime-settings:session:1:cursor", summary: "Unchanged" };

  it("retains the exact already-active pair without claiming a new switch", () => {
    expect(confirmedSessionModelIdentity(unchanged, selected)).toEqual(selected);
    expect(unchanged.applied).toBe(false);
  });
  it("does not infer success from an unchanged-looking summary", () => {
    expect(confirmedSessionModelIdentity({ applied: false, summary: "Model unchanged: ollama/qwen3.5:9b." }, selected)).toBeNull();
  });
  it.each([undefined, "", " ", "cursor\n", "cursor\u0000"])("rejects a missing or invalid authority cursor %j", runtimeSettingsEventId => {
    expect(confirmedSessionModelIdentity({ ...unchanged, runtimeSettingsEventId }, selected)).toBeNull();
  });
  it.each([{ model: "qwen2.5-coder:7b" }, { provider: "other" }, { provider: undefined }, { model: undefined }, { unsupported: true }])("preserves refusal for a nonmatching/unsupported result %j", patch => {
    expect(confirmedSessionModelIdentity({ ...unchanged, ...patch }, selected)).toBeNull();
  });
  it("uses the actual accepted canonical pair, not the requested alias", () => {
    expect(confirmedSessionModelIdentity({ ...unchanged, applied: true }, { ...selected, model: "alias" })).toEqual(selected);
  });
  it("keeps older explicit successful-switch replies compatible without accepting old no-ops", () => {
    expect(confirmedSessionModelIdentity({ applied: true, summary: "Switched" }, selected)).toEqual(selected);
    expect(confirmedSessionModelIdentity({ applied: false, summary: "Refused" }, selected)).toBeNull();
  });
});
