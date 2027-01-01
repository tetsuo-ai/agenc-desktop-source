import { describe, expect, it } from "vitest";
import { PRODUCT_SWITCHES, applyProductSwitchDefaults } from "./productSwitches.js";

describe("product switches", () => {
  it("turns the chat look and outside agents on when unset or empty", () => {
    const env: NodeJS.ProcessEnv = { AGENC_DESKTOP_OUTSIDE_AGENTS: " " };
    applyProductSwitchDefaults(env, "linux");
    for (const name of PRODUCT_SWITCHES) expect(env[name]).toBe("1");
  });

  it("keeps a person's own choice, including off", () => {
    const env: NodeJS.ProcessEnv = { AGENC_DESKTOP_TIMELINE: "0", AGENC_DESKTOP_OUTSIDE_AGENTS: "1" };
    applyProductSwitchDefaults(env, "linux");
    expect(env.AGENC_DESKTOP_TIMELINE).toBe("0");
    expect(env.AGENC_DESKTOP_OUTSIDE_AGENTS).toBe("1");
  });
});

it("requires a Windows opt-in for connected agents and keeps the normal chat", () => {
  for (const choice of [undefined, " ", "0", "1"]) {
    const env: NodeJS.ProcessEnv = { AGENC_DESKTOP_OUTSIDE_AGENTS: choice };
    applyProductSwitchDefaults(env, "win32");
    expect(env.AGENC_DESKTOP_TIMELINE).toBe("1");
    expect(env.AGENC_DESKTOP_OUTSIDE_AGENTS === "1").toBe(choice === "1");
  }
  for (const platform of ["darwin", "linux"] as const) {
    const env: NodeJS.ProcessEnv = {};
    applyProductSwitchDefaults(env, platform);
    expect(env.AGENC_DESKTOP_OUTSIDE_AGENTS).toBe("1");
  }
});
