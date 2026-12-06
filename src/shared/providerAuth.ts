export type SelectableAuthProvider = "openai" | "grok";
export type ProviderAuthPreference = "auto" | "oauth" | "api-key";
export interface ProviderAuthState {
  readonly provider: SelectableAuthProvider;
  readonly preference: ProviderAuthPreference;
  /** The next newly created or cold-resumed agent, not an existing live turn. */
  readonly effectiveMode: "oauth" | "api-key" | null;
  readonly available: { readonly oauth: boolean; readonly apiKey: boolean };
  readonly appliesTo: "new-sessions";
}

export const PROVIDER_AUTH_ENV = Object.freeze({
  openai: "OPENAI_AUTH_MODE",
  grok: "GROK_AUTH_MODE",
} as const);

export function isSelectableAuthProvider(value: unknown): value is SelectableAuthProvider {
  return value === "openai" || value === "grok";
}

export function isProviderAuthPreference(value: unknown): value is ProviderAuthPreference {
  return value === "auto" || value === "oauth" || value === "api-key";
}
