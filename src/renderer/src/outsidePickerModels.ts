import {
  findOutsideModel, outsideModelLabel, type OutsideChatState, type OutsideModelCatalog, type OutsideModelOption, type OutsideSpeedOption,
} from "../../shared/outsideAgents.js";

/**
 * The model the next message uses, by name. A pending pick without a model is
 * the CLI's own setting where the CLI offers one (Claude Code); where it does
 * not (Codex), the thread keeps the model it reported.
 */
export function modelForNextMessage(state: OutsideChatState | undefined, catalog: OutsideModelCatalog | null): string | undefined {
  const selected = state?.pick?.model ?? (state?.pickPending && catalog?.offersDefault !== false ? null : state?.reportedModel);
  if (selected) return findOutsideModel(catalog, selected)?.label ?? unlistedLabel(state, selected);
  return catalog?.defaultModel?.label ?? catalog?.models.find(model => model.isDefault)?.label;
}

/**
 * A model's name before the CLI's list is read (after a restart): a pick a turn
 * has used ran on the model the CLI reported, so that full name names it, as
 * the list does ("haiku 5.5", not "haiku").
 */
function unlistedLabel(state: OutsideChatState | undefined, selected: string): string {
  const named = outsideModelLabel(selected);
  if (state?.pick?.model !== selected || state.pickPending === true || !state.reportedModel) return named;
  const reported = outsideModelLabel(state.reportedModel);
  return reported === named || reported.startsWith(`${named} `) ? reported : named;
}

/**
 * The speed the pill names: a pick no turn has used yet (the next message's),
 * else what the CLI reported, which is the speed in effect even when it ran a
 * pick at another, else a pick it has not reported on. A model's own default
 * tier is only a new conversation's: a running thread keeps its tier.
 */
export function speedInEffect(state: OutsideChatState | undefined, speeds: readonly OutsideSpeedOption[],
  defaultSpeed: string | undefined): string | null {
  const listed = (id: string | null | undefined): string | null => id != null && speeds.some(entry => entry.id === id) ? id : null;
  return (state?.pickPending === true ? listed(state.pick?.speed) : null) ?? listed(state?.reportedSpeed) ?? listed(state?.pick?.speed)
    ?? (state?.hasConversation === true ? null : listed(defaultSpeed)) ?? speeds[0]?.id ?? null;
}

export function modelsNewestFirst(catalog: OutsideModelCatalog): readonly OutsideModelOption[] {
  if (catalog.harness !== "claude-code") return catalog.models;
  const version = (label: string) => label.match(/\b\d+(?:\.\d+)*/)?.[0] ?? "";
  return [...catalog.models].sort((a, b) => version(b.label).localeCompare(version(a.label), "en", { numeric: true }));
}
