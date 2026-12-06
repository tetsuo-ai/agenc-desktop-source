import { zeroDataRetentionConfigKey } from "./providerCatalog.js";

export interface ConfigAccess {
  configGet(key: string): Promise<string>;
  configSet(key: string, value: string): Promise<void>;
}

/** The stored switch: true, false, or null when the key was never written. */
export function parseStoredSwitch(value: string): boolean | null {
  const text = value.trim().toLowerCase();
  if (text === "true") return true;
  if (text === "false") return false;
  return null;
}

/**
 * Zero data retention defaults to ON for a provider whose API takes it per
 * request (OpenRouter): the moment such a provider is connected, an unset
 * switch is written as true so prompts never route to a retaining endpoint
 * by default. An explicit false, set by the person, stays false. Returns
 * the resulting state, or null when the provider has no request-level
 * switch at all.
 */
export async function ensureZeroDataRetentionDefault(
  providerId: string,
  config: ConfigAccess,
): Promise<boolean | null> {
  const key = zeroDataRetentionConfigKey(providerId);
  if (key === null) return null;
  const stored = parseStoredSwitch(await config.configGet(key).catch(() => ""));
  if (stored !== null) return stored;
  await config.configSet(key, "true");
  return true;
}
