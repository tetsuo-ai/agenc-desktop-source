import { ownValue } from "../../shared/ownValue.js";
import { EFFORT_LEVELS, type EffortLevel } from "./effort.js";
import { MODEL_CATALOG } from "./modelCatalog.js";
import { providerOffersFastSpeed } from "./speed.js";
import type { ConfigAccess } from "./zeroDataRetentionDefault.js";

/** Core's `[agents.subagent_limits.<provider>]` tables. */
export const SUBAGENT_LIMITS_KEY = "agents.subagent_limits";

export interface SubagentLimit {
  readonly effort?: string;
  readonly speed?: string;
}

export type SubagentLimits = Readonly<Record<string, SubagentLimit>>;

/** The value Core uses when a limit is unset. */
export const SUBAGENT_LOWEST_EFFORT = "lowest";
export const SUBAGENT_STANDARD_SPEED = "standard";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * `agenc config get` prints the tables as JSON, or nothing when none is set.
 * Anything else was not printed by Core as the tables, so it is not read.
 */
export function parseSubagentLimits(value: string): SubagentLimits | null {
  const text = value.trim();
  if (text.length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const limits: Record<string, SubagentLimit> = Object.create(null);
  for (const [provider, entry] of Object.entries(parsed)) {
    if (!isRecord(entry)) return null;
    const { effort, speed } = entry;
    if ((effort !== undefined && typeof effort !== "string") || (speed !== undefined && typeof speed !== "string")) return null;
    limits[provider] = {
      ...(typeof effort === "string" ? { effort } : {}),
      ...(typeof speed === "string" ? { speed } : {}),
    };
  }
  return limits;
}

/** A failed or unreadable load throws, so a later save cannot act on a guess. */
export async function loadSubagentLimits(config: ConfigAccess): Promise<SubagentLimits> {
  const limits = parseSubagentLimits(await config.configGet(SUBAGENT_LIMITS_KEY));
  if (limits === null) throw new Error("Core returned a value this version of AgenC cannot read.");
  return limits;
}

/**
 * Stores one limit. The lowest effort and standard speed are Core's defaults,
 * so choosing them removes the stored value instead of writing it.
 */
export async function saveSubagentLimit(
  config: ConfigAccess & { readonly configUnset: (key: string) => Promise<void> },
  provider: string,
  field: "effort" | "speed",
  value: string,
): Promise<void> {
  const key = `${SUBAGENT_LIMITS_KEY}.${provider}.${field}`;
  const isDefault = field === "effort" ? value === SUBAGENT_LOWEST_EFFORT : value === SUBAGENT_STANDARD_SPEED;
  if (isDefault) await config.configUnset(key);
  else await config.configSet(key, value);
}

/**
 * The efforts a provider's sub-agents can be limited to: every level its
 * catalog models list, except none, low to high. Empty when no model of the
 * provider has an effort setting.
 */
export function subagentEffortLevels(provider: string): readonly EffortLevel[] {
  const listed = new Set((ownValue(MODEL_CATALOG, provider) ?? []).flatMap((model) => model.efforts ?? []));
  return EFFORT_LEVELS.filter((level) => level.value !== "none" && listed.has(level.value));
}

/** Whether any of the provider's catalog models sells a fast tier that Core can send now. */
export function subagentOffersFast(provider: string): boolean {
  return providerOffersFastSpeed(provider) &&
    (ownValue(MODEL_CATALOG, provider) ?? []).some((model) => model.speedTiers?.includes("fast") === true);
}
