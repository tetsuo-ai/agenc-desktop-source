import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  TOKEN_EFFICIENCY_ENV_KEYS,
  tokenEfficiencyEnvOverrides,
} from "../src/main/tokenEfficiencyEnvOverrides.js";

const daemon = readFileSync(
  new URL("../src/main/daemon.ts", import.meta.url),
  "utf8",
);

describe("token-efficiency switches reach the session", () => {
  it("forwards the on and off spellings Core accepts", () => {
    expect(
      tokenEfficiencyEnvOverrides({
        AGENC_CACHE_SESSION_TAIL: "0",
        AGENC_LEAN_SYSTEM_PROMPT: " off ",
        AGENC_SHARED_PREFIX_TAIL: "false",
        AGENC_SPARSE_LINE_NUMBERS: "1",
        AGENC_DEFER_RARE_TOOLS: "Yes",
      }),
    ).toEqual({
      AGENC_CACHE_SESSION_TAIL: "0",
      AGENC_LEAN_SYSTEM_PROMPT: "off",
      AGENC_SHARED_PREFIX_TAIL: "false",
      AGENC_SPARSE_LINE_NUMBERS: "1",
      AGENC_DEFER_RARE_TOOLS: "Yes",
    });
  });

  it("forwards nothing when a switch is unset, empty or not an on or off value", () => {
    expect(tokenEfficiencyEnvOverrides({})).toEqual({});
    expect(
      tokenEfficiencyEnvOverrides({
        AGENC_CACHE_SESSION_TAIL: "",
        AGENC_LEAN_SYSTEM_PROMPT: "   ",
        AGENC_SHARED_PREFIX_TAIL: "2",
        AGENC_SPARSE_LINE_NUMBERS: "enabled",
      }),
    ).toEqual({});
  });

  it("forwards only its own keys", () => {
    expect(
      tokenEfficiencyEnvOverrides({
        AGENC_DEFER_RARE_TOOLS: "1",
        AGENC_XAI_STORE: "0",
        DEEPSEEK_API_KEY: "not forwarded here",
      }),
    ).toEqual({ AGENC_DEFER_RARE_TOOLS: "1" });
    expect([...TOKEN_EFFICIENCY_ENV_KEYS].sort()).toEqual([
      "AGENC_CACHE_SESSION_TAIL",
      "AGENC_DEFER_RARE_TOOLS",
      "AGENC_LEAN_SYSTEM_PROMPT",
      "AGENC_SHARED_PREFIX_TAIL",
      "AGENC_SPARSE_LINE_NUMBERS",
    ]);
  });

  it("is applied wherever the desktop builds a session's env overrides", () => {
    const sites = daemon.match(/const envOverrides: Record<string, string> = \{/g) ?? [];
    const forwarded = daemon.match(/\.\.\.tokenEfficiencyEnvOverrides\(process\.env\),/g) ?? [];
    expect(sites.length).toBeGreaterThanOrEqual(2);
    expect(forwarded).toHaveLength(sites.length);
  });
});
