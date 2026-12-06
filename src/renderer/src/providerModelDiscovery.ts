export interface ProviderModelDiscoveryPolicy {
  /** Grok OAuth cannot use xAI's API-key `/models` endpoint. */
  readonly grokOauthCatalog: boolean;
  /** Whether Desktop may make a live model request with the provider's key. */
  readonly allowByokProbe: boolean;
}

/**
 * Cache identity for a provider's authenticated `/models` response. Any key
 * replacement invalidates every cloud probe; OpenAI additionally changes
 * identity when its OAuth/API-key mode changes.
 */
export function providerProbeCredentialRevision(
  providerId: string,
  credentialGeneration: number,
  openaiCredentialGeneration: number,
): string {
  return providerId.trim().toLowerCase() === "openai"
    ? `${credentialGeneration}:${openaiCredentialGeneration}`
    : `${credentialGeneration}`;
}

/**
 * Keep account OAuth and BYOK model discovery on separate auth paths.
 *
 * Core is the source of truth after an app restart (`keyStatus: "oauth"`),
 * while `grokAccount` covers the interval immediately after an in-app login.
 */
export function providerModelDiscoveryPolicy(options: {
  readonly providerId: string;
  readonly grokAccount: string | null;
  readonly keyStatus?: string;
  /** An explicit Desktop choice overrides the mere presence of OAuth tokens. */
  readonly effectiveAuthMode?: "oauth" | "api-key" | null;
}): ProviderModelDiscoveryPolicy {
  const grokOauthCatalog =
    options.providerId === "grok" &&
    (options.effectiveAuthMode !== undefined ? options.effectiveAuthMode === "oauth"
      : options.grokAccount !== null || options.keyStatus === "oauth");

  return {
    grokOauthCatalog,
    allowByokProbe: !grokOauthCatalog,
  };
}
