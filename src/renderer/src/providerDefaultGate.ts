import type { ProviderStatusEntry } from "../../shared/types.js";

/**
 * Why a provider cannot become the default right now, or null when it can.
 *
 * The default provider is written into the daemon's config and used by every
 * new session (and staged into the active one). Making an unusable provider
 * the default sent a whole afternoon of soak turns to a provider with no
 * credentials after one try in Settings (#184). Judge from Core's own status
 * when it is known; an unlisted provider (Core older than the catalog) is
 * allowed through as before.
 */
export function defaultProviderChangeBlockedReason(
  provider: string,
  model: string,
  entries: readonly ProviderStatusEntry[] | null,
): string | null {
  if (model.trim().length === 0) {
    return "Pick a model first; the default was not changed.";
  }
  const entry = entries?.find((candidate) => candidate.provider === provider);
  if (entry === undefined || entry.usable) return null;
  const detail = entry.detail?.trim() || entry.status;
  const remedy =
    entry.keyEnvVar !== undefined
      ? `Add its key (${entry.keyEnvVar}) or sign in first.`
      : "Sign in or configure it first.";
  return `${provider} is not usable yet (${detail}). ${remedy} The current default stays.`;
}
