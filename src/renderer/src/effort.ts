import type { ReasoningEffort } from "../../shared/types.js";
import { catalogDefaultEffort, catalogEfforts } from "./modelCatalog.js";

export interface EffortLevel {
  readonly value: string;
  readonly label: string;
  readonly short: string;
}

/**
 * The ladder the dial offers, low to high. `max` is the tier above
 * `xhigh`. Each model shows only the subset its own documentation lists.
 *
 * `none` is a real rung for APIs that expose it. In particular, Cerebras'
 * Gemma default is explicitly `none`; hiding that value made the pill claim
 * Low while the wire correctly sent None. Models include it only when their
 * own catalog contract accepts it.
 */
export const EFFORT_LEVELS: readonly EffortLevel[] = [
  { value: "none", label: "None", short: "none" },
  { value: "minimal", label: "Minimal", short: "min" },
  { value: "low", label: "Low", short: "low" },
  { value: "medium", label: "Medium", short: "med" },
  { value: "high", label: "High", short: "high" },
  { value: "xhigh", label: "Extra high", short: "xhigh" },
  { value: "max", label: "Max", short: "max" },
];

/**
 * What a model accepts. Only models the catalog has VERIFIED show a
 * dial — an unknown model gets none. Offering low/medium/high to a
 * model whose API has no effort parameter was a lie twice over: the
 * user picked a level, and core's wire stripped it before sending
 * anyway (reasoning_effort only survives for the verified reasoning
 * families).
 */
export function effortLevelsFor(
  model: string | null,
  provider?: string | null,
): readonly EffortLevel[] {
  const verified = model === null ? null : catalogEfforts(model, provider);
  if (verified === null) return [];
  return EFFORT_LEVELS.filter((level) => verified.levels.includes(level.value));
}

export function effortNoteFor(
  model: string | null,
  provider?: string | null,
): string | null {
  if (model === null) return null;
  return catalogEfforts(model, provider)?.note ?? null;
}

export function effortShort(value: string | null): string | null {
  return EFFORT_LEVELS.find((entry) => entry.value === value)?.short ?? null;
}

/**
 * The adjustment for a session when its model changes, or null when its
 * selection already fits. Two repairs:
 *
 *   - stored value invalid for this model → nearest level at or below
 *     it on the ladder, else the model's lowest. Never upgrades cost.
 *     DeepSeek is the exception: there Core runs a level the model does
 *     not list at DeepSeek's own default, so Desktop shows and sends that.
 *   - nothing stored yet → the catalog's `defaultEffort`, only where
 *     one is declared; models without it keep today's null semantics.
 */
export function clampEffortToModel(
  model: string | null,
  current: string | null,
  provider?: string | null,
): string | null {
  if (model === null) return null;
  const levels = effortLevelsFor(model, provider);
  if (levels.length === 0) return null;
  if (current === null) return catalogDefaultEffort(model, provider);
  if (levels.some((level) => level.value === current)) return null;
  // Native DeepSeek: Core sends no effort the model does not list, and
  // DeepSeek then runs its own default, High (its thinking mode guide). A
  // stored level outside the list, including the Medium Core reports when no
  // effort was ever set, therefore runs as High in the CLI and the TUI.
  // Clamping it down to Low ran Desktop's DeepSeek chats at a lower effort
  // than the same configuration in Core.
  if (provider === "deepseek") return catalogDefaultEffort(model, provider);
  const currentIndex = EFFORT_LEVELS.findIndex(
    (level) => level.value === current,
  );
  if (currentIndex === -1) return catalogDefaultEffort(model, provider);
  const atOrBelow = [...levels]
    .reverse()
    .find(
      (level) =>
        EFFORT_LEVELS.findIndex((entry) => entry.value === level.value) <=
        currentIndex,
    );
  return (atOrBelow ?? levels[0]!).value;
}

/** Resolve a session selection for both the pill and its next message. */
export function resolvedEffort(model: string | null, current: string | null | undefined, provider?: string | null): ReasoningEffort | null {
  const levels = effortLevelsFor(model, provider);
  const value = clampEffortToModel(model, current ?? null, provider) ?? current;
  return levels.some(level => level.value === value) ? value as ReasoningEffort : null;
}
