import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DESKTOP_RICH_RENDERER_CLIENT } from "../src/shared/rendererContract.js";

describe("Desktop renderer capability ingress", () => {
  it("uses the exact versioned Core capability", () => {
    expect(DESKTOP_RICH_RENDERER_CLIENT).toBe("agenc-desktop-rich-v1");
  });

  it("advertises the fixed capability in both fresh sessions and canonical cold resumes", () => {
    const source = readFileSync(new URL("../src/main/daemon.ts", import.meta.url), "utf8");
    const environments = [...source.matchAll(/const envOverrides: Record<string, string> = \{([\s\S]*?)\n    \};/g)].map((match) => match[1]);
    expect(environments).toHaveLength(2);
    for (const environment of environments) {
      expect(environment).toContain("AGENC_AGENT_SDK_CLIENT_APP: DESKTOP_RICH_RENDERER_CLIENT");
      expect(environment).not.toContain("AGENC_AGENT_SDK_CLIENT_APP: process.env");
    }
    expect(source).toContain("resumeSessionId: resumeId");
    expect(source).toContain("deferInitialTurn: true");
    expect(source).not.toMatch(/instructions:\s*DESKTOP_RICH_RENDERER_CLIENT/);
  });
});
