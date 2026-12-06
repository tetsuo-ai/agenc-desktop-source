/** What a daemon reload reports back to the app. */
export interface DaemonReloadSummary {
  /**
   * Open sessions that could not re-read their cross-provider settings. Core
   * narrows them (never widens), so only a change that allows more misses them.
   */
  readonly crossProviderFailures: number;
}

/** Counts `crossProviderSettings.failed` in a daemon.reload result (Core 1.18, optional). */
export function crossProviderReloadFailures(result: unknown): number {
  const settings = (result as { readonly crossProviderSettings?: { readonly failed?: unknown } } | null)
    ?.crossProviderSettings;
  return Array.isArray(settings?.failed) ? settings.failed.length : 0;
}
