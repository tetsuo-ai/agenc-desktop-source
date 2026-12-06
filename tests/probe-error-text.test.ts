import { describe, expect, it } from "vitest";

import { describeProbeError } from "../src/renderer/src/probeErrorText.js";

describe("provider card error text", () => {
  it("turns a bare HTTP status into a sentence", () => {
    expect(describeProbeError("HTTP 403", "cloud")).toBe("The key was rejected (HTTP 403).");
    expect(describeProbeError("HTTP 401", "local")).toBe("The key was rejected (HTTP 401).");
    expect(describeProbeError("HTTP 404", "local")).toBe("The server has no model list at this address (HTTP 404).");
    expect(describeProbeError("HTTP 429", "cloud")).toBe("The provider is limiting requests right now (HTTP 429).");
    expect(describeProbeError("HTTP 502", "cloud")).toBe("The server had an error (HTTP 502).");
    expect(describeProbeError("HTTP 418", "cloud")).toBe("The server answered with HTTP 418.");
  });

  it("explains an unreachable or silent server in the card's own words", () => {
    expect(describeProbeError("fetch failed", "local")).toBe("No server answered at this address.");
    expect(describeProbeError("fetch failed", "cloud")).toBe("The provider could not be reached. Check the network.");
    expect(describeProbeError("connect ECONNREFUSED 127.0.0.1:11434", "local")).toBe("No server answered at this address.");
    expect(describeProbeError("This operation was aborted", "cloud")).toBe("The server did not answer in time.");
  });

  it("keeps a message that already is a sentence and fills in a missing one", () => {
    expect(describeProbeError("Model discovery failed. Try again.", "cloud")).toBe("Model discovery failed. Try again.");
    expect(describeProbeError(undefined, "local")).toBe("No server answered there.");
    expect(describeProbeError("  ", "cloud")).toBe("The provider did not answer.");
  });
});
