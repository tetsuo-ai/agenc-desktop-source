/**
 * Speed, the daemon's `service_tier` config key: the one "Fast" dial that
 * maps to OpenAI and xAI priority processing and Anthropic fast mode. Like
 * effort it belongs to the model, so picking it writes the config the next
 * turn reads. Only models the catalog marks with a fast tier show the row; a
 * stored Fast on any other model is cleared so the pill and the wire agree.
 */

import { catalogSpeedTiers } from "./modelCatalog.js";
import { settingsCache } from "./settingsData.js";

/**
 * Whether a provider can run anything at Fast now. Core sends xAI priority
 * processing on API-key billing only, and a Grok account signed in with X
 * takes that route, so Grok offers no Fast while signed in.
 */
export function providerOffersFastSpeed(provider: string | null | undefined): boolean {
  return !(provider === "grok" && settingsCache.grokAccount !== null);
}

export type SpeedValue = "standard" | "priority";

export interface SpeedLevel {
  readonly value: SpeedValue;
  readonly label: string;
  readonly note?: string;
}

export const SPEED_LEVELS: readonly SpeedLevel[] = [
  { value: "standard", label: "Standard" },
  { value: "priority", label: "Fast", note: "Faster output at a higher price" },
];

/** The rows the Speed submenu offers for this model, empty when it has no fast tier. */
export function speedLevelsFor(
  model: string | null,
  provider?: string | null,
): readonly SpeedLevel[] {
  if (model === null || model.length === 0 || !providerOffersFastSpeed(provider)) return [];
  return catalogSpeedTiers(model, provider).length === 0 ? [] : SPEED_LEVELS;
}

/** The stored `service_tier` as a Speed value; anything but `priority` is Standard. */
export function speedFromServiceTier(value: string | null): SpeedValue {
  return value === "priority" ? "priority" : "standard";
}

/** The `service_tier` to write for a picked speed, or null to clear the key. */
export function serviceTierForSpeed(value: string): "priority" | null {
  return value === "priority" ? "priority" : null;
}
