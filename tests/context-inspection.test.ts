import { describe, expect, it } from "vitest";
import type { UsageInfo } from "../src/shared/types.js";
import { contextWindowFor, inspectContext, sessionContextWindow } from "../src/renderer/src/contextInspection.js";

const snapshot: UsageInfo = {
  inputTokens: 52_800, outputTokens: 903, totalTokens: 53_703, costUsd: 0,
  contextProvider: "kimi", contextModel: "kimi-k3",
  contextBreakdown: {
    windowTokens: 65_536, messageTokens: 8500, systemPromptTokens: 0,
    systemToolTokens: 11700, systemToolCount: 41, mcpToolTokens: 0, mcpToolCount: 0,
    deferredToolTokens: 9800, deferredToolCount: 58, memoryFileTokens: 0, memoryFileCount: 0,
  },
};
const inspect = (changes = {}) => inspectContext({ model: "kimi-k3", provider: "kimi", snapshot, reportedTokens: 18_300, ...changes });

describe("session context presentation", () => {
  it("uses the same reported basis for the meter and free space, keeping estimates separate", () => {
    const context = inspect();
    expect(context.used).toBe(18_300);
    expect(context.estimatedTotal).toBe(20_200);
    expect(context.free).toBe(47_236);
    expect(context.used! + context.free!).toBe(context.window);
    expect(context.fraction).toBe(18_300 / 65_536);
    expect(context.sources).toHaveLength(2);
    expect(context.deferredTokens).toBe(9800);
    expect(context.kind).toBe("reported");
  });
  it("labels a snapshot-only reading as an estimate", () => {
    const context = inspect({ reportedTokens: null });
    expect(context.kind).toBe("estimated");
    expect(context.used).toBe(20_200);
    expect(context.free).toBe(45_336);
  });
  it("measures a daemon-default session against the model the runtime reports", () => {
    const context = inspectContext({ model: null, provider: "daemon", snapshot, reportedTokens: null });
    expect(context).toMatchObject({ model: "kimi-k3", provider: "kimi", modelFromRuntime: true, kind: "estimated", window: 65_536, used: 20_200 });
    expect(sessionContextWindow(null, snapshot, "daemon")).toBe(65_536);
    expect(inspectContext({ model: null, provider: "daemon", snapshot: null, reportedTokens: null })).toMatchObject({ model: null, modelFromRuntime: false, kind: "unknown" });
    // A real selection is never replaced by what the runtime happened to run.
    expect(inspectContext({ model: "kimi-k2.6", provider: "kimi", snapshot, reportedTokens: null })).toMatchObject({ model: "kimi-k2.6", modelFromRuntime: false, kind: "unknown" });
  });
  it("never carries a previous model's source or window into the selected model", () => {
    const context = inspect({ model: "kimi-k2.6", reportedTokens: null });
    expect(context.kind).toBe("unknown");
    expect(context.sources).toEqual([]);
    expect(context.used).toBeNull();
    expect(context.window).toBe(contextWindowFor("kimi-k2.6", "kimi"));
    expect(context.window).not.toBe(65_536);
  });
  it("does not trust a legacy anonymous window or invent a family-wide limit", () => {
    expect(sessionContextWindow("grok-future-unknown", { ...snapshot, contextModel: undefined, contextProvider: undefined }, "grok")).toBeNull();
    expect(contextWindowFor("grok-future-unknown", "grok")).toBeNull();
    expect(inspect({ provider: "openai-compatible", reportedTokens: null }).sources).toEqual([]);
  });
  it("retains numeric overflow while saturating only the visual meter", () => {
    const context = inspect({ reportedTokens: 70_000 });
    expect(context.used).toBe(70_000);
    expect(context.free).toBe(0);
    expect(context.fraction).toBe(1);
    expect(context.percent).toBeGreaterThan(100);
  });
  it("does not display non-finite data or synthetic zero as reported context", () => {
    expect(inspect({ reportedTokens: NaN }).kind).toBe("estimated");
    expect(inspect({ reportedTokens: 0, snapshot: null }).kind).toBe("unknown");
  });
});
