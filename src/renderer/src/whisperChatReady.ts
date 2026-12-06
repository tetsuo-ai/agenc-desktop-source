import type { ProviderStatusEntry } from "../../shared/types.js";

export interface WhisperChatModel { readonly provider: string; readonly model: string | null }
export const WHISPER_CHAT_SETUP_REQUIRED = "Set up a chat model before using Whisper. Sign in or configure a provider in Settings > Providers, or install a local model.";

export function whisperChatBlockedReason(selection: WhisperChatModel, entries: readonly ProviderStatusEntry[]): string | null {
  const entry = entries.find(value => value.provider === selection.provider);
  if (!selection.model?.trim() || selection.model === "default" || !entry?.usable) return WHISPER_CHAT_SETUP_REQUIRED;
  return null;
}

/** Readiness is checked on each manual start/resume, never inferred from login alone. */
export async function requireWhisperChatReady(selection: WhisperChatModel, dependencies: {
  status: () => Promise<readonly ProviderStatusEntry[]>;
  localModels?: () => Promise<{ readonly ok: boolean; readonly models: readonly string[] }>;
}): Promise<void> {
  let entries: readonly ProviderStatusEntry[];
  try { entries = await dependencies.status(); }
  catch { throw new Error("Could not verify the chat provider. Check Settings > Providers and try Whisper again."); }
  const blocked = whisperChatBlockedReason(selection, entries);
  if (blocked) throw new Error(blocked);
  if (dependencies.localModels) {
    const installed = await dependencies.localModels().catch(() => ({ ok: false, models: [] }));
    // Ollama omits :latest in user selections but includes it in its inventory.
    const canonical = (model: string): string => selection.provider === "ollama" && !model.includes(":") ? `${model}:latest` : model;
    if (!installed.ok || !installed.models.some(model => canonical(model) === canonical(selection.model!))) {
      throw new Error("The selected local chat model is not running or installed. Set it up in Settings > Providers before using Whisper.");
    }
  }
}
