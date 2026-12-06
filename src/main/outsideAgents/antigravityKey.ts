/**
 * Antigravity CLI runs here only on a Gemini API key (product decision, 2026-11-26). Google's Antigravity FAQ says wrapping agy
 * in third-party apps is not supported on its consumer plans (Google AI Free, Pro or Ultra) and points other apps to a
 * Gemini API key or a business account. agy reports no account type Desktop can read, so a business sign-in cannot be
 * told from a consumer one: Desktop offers Antigravity only when a Gemini API key is set, and hands that key to agy as
 * GEMINI_API_KEY, the name its docs give (agentEnvironmentNames.ts).
 */
export const ANTIGRAVITY_NEEDS_KEY = "Antigravity needs a Gemini API key in Settings > Providers.";
export const GEMINI_KEY_ENV = "GEMINI_API_KEY";

/** Where Desktop finds a Gemini API key: the one saved in Settings > Providers, then Desktop's own environment. */
export interface GeminiKeySource {
  readonly savedKeyNames: () => readonly string[];
  readonly savedKey: (name: string) => string | undefined;
  readonly environment: () => NodeJS.ProcessEnv;
}

const present = (value: string | undefined): value is string => typeof value === "string" && value.trim().length > 0;

/** Whether a key is set, without reading the key store's secret (no keychain prompt). */
export function hasGeminiKey(source: GeminiKeySource | undefined): boolean {
  if (source === undefined) return false;
  try {
    if (source.savedKeyNames().includes(GEMINI_KEY_ENV)) return true;
  } catch {
    // An unreadable key store holds no usable key.
  }
  return present(source.environment()[GEMINI_KEY_ENV]);
}

/** Why Antigravity cannot start a chat here, or undefined when a Gemini API key is set. */
export function antigravityUnavailable(source: GeminiKeySource | undefined): string | undefined {
  return hasGeminiKey(source) ? undefined : ANTIGRAVITY_NEEDS_KEY;
}

/** The variable agy starts with. Throws the plain reason when no key can be read. */
export function antigravityKeyEnv(source: GeminiKeySource | undefined): Record<string, string> {
  if (source !== undefined) {
    let saved: string | undefined;
    try { saved = source.savedKeyNames().includes(GEMINI_KEY_ENV) ? source.savedKey(GEMINI_KEY_ENV) : undefined; } catch { saved = undefined; }
    if (present(saved)) return { [GEMINI_KEY_ENV]: saved.trim() };
    const own = source.environment()[GEMINI_KEY_ENV];
    if (present(own)) return { [GEMINI_KEY_ENV]: own.trim() };
  }
  throw new Error(ANTIGRAVITY_NEEDS_KEY);
}
