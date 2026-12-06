import type { AppSettings } from "./settings.js";

/** Every local model the picker can install is served by this runtime. */
export const LOCAL_MODEL_PROVIDER = "ollama";

/**
 * The defaults a machine should carry once it has installed a local model.
 *
 * The app remembers its default provider and its default model separately,
 * and choosing a local model used to write only the model. The two then
 * disagreed for every session afterwards: the composer showed the local model
 * that had just been installed while each new session was still created on
 * whatever provider came before it. On a machine with no subscription that is
 * not a quiet mismatch, it is the whole session:
 *
 *   AgencRpcError: Hosted AgenC model routing requires an active AgenC
 *   subscription
 *
 * The session the flow itself creates was always right, which is what made
 * this hard to see: the model worked once, then every session after it failed.
 *
 * A model and the provider that serves it are one choice, so they are returned
 * together and written together.
 */
export function defaultsForInstalledLocalModel(
  current: AppSettings,
  tag: string,
): AppSettings {
  return {
    ...current,
    defaultProvider: LOCAL_MODEL_PROVIDER,
    defaultModel: tag,
  };
}
