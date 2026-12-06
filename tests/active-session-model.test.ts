import { describe, expect, it } from "vitest";
import { resolveActiveSessionModel } from "../src/renderer/src/activeSessionModel.js";

const defaults = { provider: "meta", model: "muse-spark-1.3" };
const restored = { provider: "kimi", model: "kimi-k2.6" };

describe("active session model identity", () => {
  it("uses the restored pair before local metadata has been seeded", () => {
    expect(resolveActiveSessionModel({ session: restored, defaults }))
      .toEqual(restored);
  });

  it.each(["default", " default ", "", "   "])(
    "ignores stored and creation model placeholders (%j) without mixing their provider",
    (model) => {
      expect(resolveActiveSessionModel({
        stored: { model, provider: "grok" },
        created: { model, provider: "meta" },
        session: restored,
        defaults,
      })).toEqual(restored);
    },
  );

  it("keeps an accepted current switch ahead of creation and restored metadata", () => {
    const current = { provider: "kimi", model: "kimi-k3" };
    expect(resolveActiveSessionModel({
      stored: current,
      created: { provider: "meta", model: "muse-spark-1.1" },
      session: restored,
      defaults,
    })).toEqual(current);
  });

  it("uses an explicit creation pair when the stored model is a placeholder", () => {
    const created = { provider: "grok", model: "grok-4.1" };
    expect(resolveActiveSessionModel({
      stored: { model: "default", provider: "meta" },
      created,
      session: restored,
      defaults,
    })).toEqual(created);
  });

  it("fills a legacy model-only selection with a session provider, not the global provider", () => {
    expect(resolveActiveSessionModel({
      stored: { model: "kimi-k3" },
      session: restored,
      defaults,
    })).toEqual({ provider: "kimi", model: "kimi-k3" });
  });

  it("keeps the active session identity stable when future-session defaults change", () => {
    for (const nextDefaults of [
      defaults,
      { provider: "grok", model: "grok-4.1" },
      { provider: "kimi", model: "kimi-k3" },
    ]) {
      expect(resolveActiveSessionModel({ session: restored, defaults: nextDefaults }))
        .toEqual(restored);
      expect(resolveActiveSessionModel({
        stored: { provider: "kimi", model: "kimi-k3" },
        session: restored,
        defaults: nextDefaults,
      })).toEqual({ provider: "kimi", model: "kimi-k3" });
    }
  });

  it("does not pair a provider-only restored session with a different global model", () => {
    expect(resolveActiveSessionModel({ session: { provider: "kimi" }, defaults }))
      .toEqual({ provider: "kimi", model: null });
  });

  it("uses defaults only when there is no concrete session model", () => {
    expect(resolveActiveSessionModel({ defaults })).toEqual(defaults);
    expect(resolveActiveSessionModel({
      session: { provider: "meta", model: "default" },
      defaults,
    })).toEqual(defaults);
    expect(resolveActiveSessionModel({ defaults: { provider: "meta", model: "default" } }))
      .toEqual({ provider: "meta", model: null });
  });
});

it("uses the reported model when legacy metadata only named the daemon default", () => {
  expect(resolveActiveSessionModel({
    stored: { provider: "daemon", model: "default" },
    reported: { provider: "deepseek", model: "deepseek-v4-pro" },
    defaults: { provider: "grok", model: "grok-4.6" },
  })).toEqual({ provider: "deepseek", model: "deepseek-v4-pro" });
});
