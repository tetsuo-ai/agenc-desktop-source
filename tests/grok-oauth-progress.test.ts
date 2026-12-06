import { describe, expect, it } from "vitest";

import { grokOauthProgressText } from "../src/renderer/src/components/GrokOauthProgress.js";

describe("Grok OAuth progress copy", () => {
  it("explains browser callback and exchange stages", () => {
    expect(grokOauthProgressText({ stage: "authorize" })).toMatch(/signing in/i);
    expect(grokOauthProgressText({ stage: "callback_received" })).toMatch(
      /received/i,
    );
    expect(grokOauthProgressText({ stage: "exchanging_code" })).toMatch(
      /connecting/i,
    );
  });

  it("gives actionable device-flow instructions", () => {
    expect(grokOauthProgressText({ stage: "device_fallback" })).toMatch(
      /device code/i,
    );
    expect(grokOauthProgressText({ stage: "device_authorize" })).toMatch(
      /enter this device code/i,
    );
  });
});
