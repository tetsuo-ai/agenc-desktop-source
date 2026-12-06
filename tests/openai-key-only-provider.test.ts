/**
 * Settings > Providers offers no "Sign in with ChatGPT" (product decision, 2026-11-26; provider terms audit V2): Core's sign-in
 * borrows the Codex CLI's client ID and ChatGPT's private backend. OpenAI keeps its API key, and the card says plainly
 * that OpenAI needs one in AgenC Desktop for now.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { PROVIDER_CATALOG } from "../src/renderer/src/providerCatalog.js";

const openai = PROVIDER_CATALOG.find(entry => entry.id === "openai")!;

describe("OpenAI in Settings > Providers", () => {
  it("offers no ChatGPT sign-in, keeps the API key and says why", () => {
    expect(openai.oauth).toBeUndefined();
    expect(openai.envVar).toBe("OPENAI_API_KEY");
    expect(openai.keyOnlyNote).toBe("OpenAI needs an API key in AgenC Desktop for now.");
    expect(`${openai.blurb} ${openai.keyOnlyNote}`).not.toMatch(/ChatGPT|sign in|[—–]/i);
    // Grok's own sign-in is not part of this decision.
    expect(PROVIDER_CATALOG.find(entry => entry.id === "grok")?.oauth?.flow).toBe("grok");
    expect(PROVIDER_CATALOG.some(entry => entry.oauth?.flow === "openai")).toBe(false);
  });

  it("draws the note on the API key row, and an old ChatGPT sign-in does not make the card connected", () => {
    const pane = readFileSync(new URL("../src/renderer/src/components/ProvidersPane.tsx", import.meta.url), "utf8");
    expect(pane).toContain("{meta.keyOnlyNote !== undefined && <div className=\"prov-line-desc prov-key-only-note\"");
    expect(pane).not.toContain('(meta.id === "openai" && api.openaiAccount !== null)');
    expect(pane).toContain("(meta.oauth !== undefined || meta.keyOnlyNote !== undefined) && auth.state !== null");
  });
});
