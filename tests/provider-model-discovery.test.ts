import { describe, expect, it } from "vitest";

import {
  providerModelDiscoveryPolicy,
  providerProbeCredentialRevision,
} from "../src/renderer/src/providerModelDiscovery.js";

describe("providerModelDiscoveryPolicy", () => {
  it("uses explicit API-key mode even while OAuth credentials remain stored", () => {
    expect(providerModelDiscoveryPolicy({ providerId: "grok", grokAccount: "account@x.com",
      keyStatus: "oauth", effectiveAuthMode: "api-key" }))
      .toEqual({ grokOauthCatalog: false, allowByokProbe: true });
  });

  it("uses explicit OAuth mode without requiring a display account label", () => {
    expect(providerModelDiscoveryPolicy({ providerId: "grok", grokAccount: null,
      keyStatus: "present", effectiveAuthMode: "oauth" }))
      .toEqual({ grokOauthCatalog: true, allowByokProbe: false });
  });

  it("invalidates Cerebras discovery when any stored credential changes", () => {
    expect(providerProbeCredentialRevision("cerebras", 1, 8)).not.toBe(
      providerProbeCredentialRevision("cerebras", 2, 8),
    );
    expect(providerProbeCredentialRevision("cerebras", 1, 8)).toBe(
      providerProbeCredentialRevision("cerebras", 1, 9),
    );
    expect(providerProbeCredentialRevision("openai", 1, 8)).not.toBe(
      providerProbeCredentialRevision("openai", 1, 9),
    );
  });

  it("uses the curated catalog after Grok signs in during this app session", () => {
    expect(
      providerModelDiscoveryPolicy({
        providerId: "grok",
        grokAccount: "account@x.com",
        keyStatus: "present",
      }),
    ).toEqual({ grokOauthCatalog: true, allowByokProbe: false });
  });

  it("uses Core's OAuth status after an app restart", () => {
    expect(
      providerModelDiscoveryPolicy({
        providerId: "grok",
        grokAccount: null,
        keyStatus: "oauth",
      }),
    ).toEqual({ grokOauthCatalog: true, allowByokProbe: false });
  });

  it("keeps Grok API-key discovery available for BYOK", () => {
    expect(
      providerModelDiscoveryPolicy({
        providerId: "grok",
        grokAccount: null,
        keyStatus: "present",
      }),
    ).toEqual({ grokOauthCatalog: false, allowByokProbe: true });
  });

  it("does not apply Grok's OAuth catalog policy to other providers", () => {
    expect(
      providerModelDiscoveryPolicy({
        providerId: "openai",
        grokAccount: "account@x.com",
        keyStatus: "oauth",
      }),
    ).toEqual({ grokOauthCatalog: false, allowByokProbe: true });
  });
});
