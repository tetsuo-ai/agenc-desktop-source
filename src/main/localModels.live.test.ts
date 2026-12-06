/** Live probe against the real binary. Skipped unless AGENC_LIVE_LLM_CHECKER=1. */
import { describe, expect, it } from "vitest";
import { scanLocalModels, localRuntimeStatus, llmCheckerAvailable } from "./localModels.js";

const live = process.env["AGENC_LIVE_LLM_CHECKER"] === "1";
describe.skipIf(!live)("live llm-checker", () => {
  it("scans this machine", async () => {
    expect(await llmCheckerAvailable()).toBe(true);
    const scan = await scanLocalModels(3);
    console.log("HARDWARE:", JSON.stringify(scan.hardware));
    console.log("DROPPED:", scan.droppedWithoutInstall);
    for (const c of scan.candidates) {
      console.log(` - ${c.label} | ${c.tag} | ${c.sizeGb}GB | ${c.tokensPerSecond} tps | ${c.installCommand}`);
    }
    expect(scan.candidates.length).toBeGreaterThan(0);
    for (const c of scan.candidates) expect(c.installCommand).toMatch(/^ollama (pull|run) /);
  }, 120_000);

  it("reports runtime status", async () => {
    console.log("RUNTIME:", JSON.stringify(await localRuntimeStatus()));
    expect(true).toBe(true);
  }, 20_000);
});
