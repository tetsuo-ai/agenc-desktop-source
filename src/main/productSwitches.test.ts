import { describe, expect, it } from "vitest";
import { PRODUCT_SWITCHES, applyProductSwitchDefaults } from "./productSwitches.js";

describe("product switches", () => {
  it("turns the chat look and outside agents on when unset or empty", () => {
    const env: NodeJS.ProcessEnv = { AGENC_DESKTOP_OUTSIDE_AGENTS: " " };
    applyProductSwitchDefaults(env);
    for (const name of PRODUCT_SWITCHES) expect(env[name]).toBe("1");
  });

  it("keeps a person's own choice, including off", () => {
    const env: NodeJS.ProcessEnv = { AGENC_DESKTOP_TIMELINE: "0", AGENC_DESKTOP_OUTSIDE_AGENTS: "1" };
    applyProductSwitchDefaults(env);
    expect(env.AGENC_DESKTOP_TIMELINE).toBe("0");
    expect(env.AGENC_DESKTOP_OUTSIDE_AGENTS).toBe("1");
  });
});
