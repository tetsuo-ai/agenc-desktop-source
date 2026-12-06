import { useEffect, useState } from "react";
import type { OutsideAgentId, OutsideAgentsState } from "../../shared/outsideAgents.js";
import { offeredAgents } from "../../shared/outsideAgents.js";
import type { ProviderStatusEntry } from "../../shared/types.js";
import type { ResolvedDefaultSessionModel } from "./defaultSessionModel.js";
import { PROVIDER_CATALOG } from "./providerCatalog.js";

export const MODEL_CHOICE_KEY = "agenc-desktop:model-choice-taken";
export const CHOOSE_MODEL_LINE = "Choose a model to start.";
export const LOCAL_MODEL_PROVIDERS = PROVIDER_CATALOG.filter(
  entry => entry.id === "ollama" || entry.id === "lmstudio",
);

export function availableCodingAgents(state: OutsideAgentsState | null) {
  if (!state?.enabled || state.unavailable !== undefined) return [];
  return offeredAgents(state.agents).filter(agent => agent.installed && agent.unavailable === undefined);
}

export function codingAgentUsable(agent: OutsideAgentId, state: OutsideAgentsState | null): boolean {
  return availableCodingAgents(state).some(entry => entry.id === agent);
}

export type ModelInventory = Readonly<Record<string, readonly string[]>>;

export function useLocalModelInventory(scope: string, revision: number): ModelInventory | null {
  const [inventory, setInventory] = useState<ModelInventory | null>(null);
  useEffect(() => {
    if (!scope) return;
    let live = true;
    void Promise.all(LOCAL_MODEL_PROVIDERS.map(async provider => {
      try {
        const savedUrl = await window.agenc.configGet(`providers.${provider.id}.base_url`).catch(() => "");
        const result = await window.agenc.probeLocalModels(provider.id, savedUrl?.trim() || provider.localUrl!);
        return [provider.id, result.ok ? result.models : []] as const;
      } catch {
        return [provider.id, []] as const;
      }
    })).then(entries => { if (live) setInventory(Object.fromEntries(entries)); });
    return () => { live = false; };
  }, [scope, revision]);
  return inventory;
}

export function usableCoreModel(
  pair: ResolvedDefaultSessionModel,
  status: readonly ProviderStatusEntry[] | undefined,
  localModels: ModelInventory | null,
  explicit: boolean,
): boolean {
  if (!pair.provider || !pair.model || pair.provider === "daemon" || pair.model === "default") return false;
  if (LOCAL_MODEL_PROVIDERS.some(provider => provider.id === pair.provider)) {
    return localModels?.[pair.provider]?.includes(pair.model) ?? false;
  }
  return status?.find(entry => entry.provider === pair.provider)?.usable ?? explicit;
}
