import type { ProviderInfo } from "../../shared/types.js";

export interface DefaultSessionModelSettings {
  readonly defaultProvider: string;
  readonly defaultModel: string;
}

export interface DefaultSessionModelSnapshot {
  readonly defaultProvider: string | null;
  readonly defaultModel: string | null;
  readonly providers: readonly ProviderInfo[];
}

export interface ResolvedDefaultSessionModel {
  readonly provider: string;
  readonly model: string;
}

/** A picker or session-creation update must never leave half an identity. */
export function withDefaultSessionModel<T extends DefaultSessionModelSettings>(
  settings: T,
  selected: ResolvedDefaultSessionModel,
): T {
  return { ...settings, defaultProvider: selected.provider, defaultModel: selected.model };
}

export interface DefaultSessionCreationModels {
  /** Values sent to Core; empty means use its configured default. */
  readonly requested: ResolvedDefaultSessionModel;
  /** Concrete values shown by the welcome Composer and used by the UI. */
  readonly displayed: ResolvedDefaultSessionModel;
}

/**
 * Resolve the provider/model pair displayed by the welcome Composer.
 *
 * An empty saved model deliberately leaves model selection to Core, but the
 * renderer still knows which provider default it is showing. Keep that
 * resolved identity so attachment capability checks describe the model the
 * user actually picked rather than the sentinel string `default`.
 */
export function resolveDefaultSessionModel(
  settings: DefaultSessionModelSettings,
  snapshot: DefaultSessionModelSnapshot,
): ResolvedDefaultSessionModel {
  const provider =
    settings.defaultProvider.length > 0
      ? settings.defaultProvider
      : (snapshot.defaultProvider ?? "");
  // A model belongs to its provider: Core's global default is only this
  // provider's default when the provider is Core's default provider. Any
  // other provider without a listed default has no model yet, rather than
  // borrowing one that would die on arrival (an AgenC chip reading "5.5").
  const daemonDefaultProvider = snapshot.defaultProvider ?? "";
  const model =
    settings.defaultModel.length > 0
      ? settings.defaultModel
      : (snapshot.providers.find((entry) => entry.name === provider)
          ?.defaultModel ??
        (provider === daemonDefaultProvider ? (snapshot.defaultModel ?? "") : ""));
  return provider === "daemon" || model === "default" || model === "daemon"
    ? { provider: provider === "daemon" ? "" : provider, model: "" }
    : { provider, model };
}

/** Keep Core's default-selection sentinel separate from the visible model. */
export function defaultSessionCreationModels(
  settings: DefaultSessionModelSettings,
  snapshot: DefaultSessionModelSnapshot,
): DefaultSessionCreationModels {
  return {
    requested: {
      provider: settings.defaultProvider.trim(),
      model: settings.defaultModel.trim(),
    },
    displayed: resolveDefaultSessionModel(settings, snapshot),
  };
}

/** Metadata recorded for a newly-created session before its first prompt. */
export function createdSessionModelMetadata(
  requested: DefaultSessionModelSettings,
  snapshotProvider: string,
  resolved?: ResolvedDefaultSessionModel,
): ResolvedDefaultSessionModel {
  const provider =
    resolved?.provider ??
    (requested.defaultProvider.length > 0
      ? requested.defaultProvider
      : snapshotProvider);
  const resolvedModel = resolved?.model ?? requested.defaultModel;
  return {
    provider,
    model: resolvedModel.length > 0 ? resolvedModel : "default",
  };
}
