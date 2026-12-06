import { expect, it } from "vitest";
import { goalStartErrorNotice } from "../src/renderer/src/goalStart.js";
it("names a genuinely missing credential", () => {
  expect(goalStartErrorNotice(new Error("deepseek authentication failed (HTTP 401): deepseek provider requires credentials. Set DEEPSEEK_API_KEY."), "deepseek").text).toBe("DeepSeek has no API key in AgenC. Add it in Settings > Providers, then try again.");
});
it("does not claim a key is absent for an upstream rejection or different provider", () => {
  expect(goalStartErrorNotice("deepseek authentication failed (HTTP 401)", "deepseek").text).toContain("rejected authentication");
  expect(goalStartErrorNotice("openai provider requires credentials. Set OPENAI_API_KEY.", "deepseek").text).not.toContain("has no API key");
});
it("keeps connection text for network failures", () => {
  expect(goalStartErrorNotice("fetch failed", "deepseek").text).toContain("could not connect to the selected provider");
  expect(goalStartErrorNotice("ECONNREFUSED", "deepseek").text).toContain("could not connect to AgenC");
});
