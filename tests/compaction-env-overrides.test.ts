import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { compactionEnvOverrides } from "../src/main/compactionEnvOverrides.js";

const daemon = readFileSync(
  new URL("../src/main/daemon.ts", import.meta.url),
  "utf8",
);

describe("compaction window overrides reach the session", () => {
  it("forwards a positive integer window and a valid percentage", () => {
    expect(
      compactionEnvOverrides({
        AGENC_AUTO_COMPACT_WINDOW: " 100000 ",
        AGENC_AUTOCOMPACT_PCT_OVERRIDE: "60",
      }),
    ).toEqual({
      AGENC_AUTO_COMPACT_WINDOW: "100000",
      AGENC_AUTOCOMPACT_PCT_OVERRIDE: "60",
    });
  });

  it("ignores garbage, zero, negatives, and out-of-range percentages", () => {
    expect(compactionEnvOverrides({})).toEqual({});
    expect(
      compactionEnvOverrides({
        AGENC_AUTO_COMPACT_WINDOW: "0",
        AGENC_AUTOCOMPACT_PCT_OVERRIDE: "0",
      }),
    ).toEqual({});
    expect(
      compactionEnvOverrides({
        AGENC_AUTO_COMPACT_WINDOW: "-5",
        AGENC_AUTOCOMPACT_PCT_OVERRIDE: "101",
      }),
    ).toEqual({});
    expect(
      compactionEnvOverrides({
        AGENC_AUTO_COMPACT_WINDOW: "12",
        AGENC_AUTOCOMPACT_PCT_OVERRIDE: "abc",
      }),
    ).toEqual({});
  });

  it("is applied wherever the desktop builds a session's env overrides", () => {
    const sites = daemon.match(/const envOverrides: Record<string, string> = \{/g) ?? [];
    const forwarded = daemon.match(/\.\.\.compactionEnvOverrides\(process\.env\),/g) ?? [];
    expect(sites.length).toBeGreaterThanOrEqual(2);
    expect(forwarded).toHaveLength(sites.length);
  });
});
