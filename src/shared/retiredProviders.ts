/**
 * Providers Desktop no longer offers. `agenc` was the AgenC account's managed
 * provider, gone with the AgenC sign-in (product decision, 2026-11-22). A Core from
 * before its removal still lists it, so Desktop leaves it out of Core's
 * provider status and configured providers, and drops it as a saved default.
 */
const RETIRED_PROVIDER_IDS: ReadonlySet<string> = new Set(["agenc"]);

export function isRetiredProvider(provider: string | null | undefined): boolean {
  return typeof provider === "string" && RETIRED_PROVIDER_IDS.has(provider.trim().toLowerCase());
}
