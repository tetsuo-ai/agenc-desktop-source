import type { ModelVerbosity } from "./types.js";

/**
 * Response detail: how much prose the model writes back. It maps onto Core's
 * per-session `modelVerbosity` and nothing else. Reasoning effort, the model,
 * permissions, tools and checks are separate settings and never read this.
 *
 * `null` means the session inherits Core's configuration, which is exactly
 * how requests are shaped today. Balanced is that inherited state, so an
 * untouched conversation sends nothing new.
 */
export type SessionVerbosity = ModelVerbosity | null;

export type ResponseDetailLevel = "concise" | "balanced" | "detailed";

export const RESPONSE_DETAIL_LEVELS: readonly {
  readonly level: ResponseDetailLevel;
  readonly label: string;
}[] = [
  { level: "concise", label: "Concise" },
  { level: "balanced", label: "Balanced" },
  { level: "detailed", label: "Detailed" },
];

/** Advertised by a Core whose `session.applyConfig` accepts `modelVerbosity`. */
export const MODEL_VERBOSITY_CAPABILITY = "session.applyConfig.modelVerbosity" as const;

export function supportsModelVerbosity(capabilities: unknown): boolean {
  if (capabilities === null || typeof capabilities !== "object" || Array.isArray(capabilities)) return false;
  return (capabilities as Record<string, unknown>)[MODEL_VERBOSITY_CAPABILITY] === true;
}

export function isModelVerbosity(value: unknown): value is ModelVerbosity {
  return value === "low" || value === "medium" || value === "high";
}

/** Valid on the wire: a level, or `null` to return to the inherited default. */
export function isSessionVerbosity(value: unknown): value is SessionVerbosity {
  return value === null || isModelVerbosity(value);
}

/**
 * Core's per-session verbosity from `agent.attach.runtimeSettings` or a
 * `run_runtime_settings_changed` payload. `null` is an explicit "inherited";
 * `undefined` means this reply did not say (an older Core, another shape).
 */
export function coreSessionVerbosity(value: unknown): SessionVerbosity | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  const runtime = coreSessionVerbosity(row.runtimeSettings);
  if (runtime !== undefined) return runtime;
  if (!Object.hasOwn(row, "modelVerbosity")) return undefined;
  return isSessionVerbosity(row.modelVerbosity) ? row.modelVerbosity : undefined;
}

export function responseDetailLevel(value: SessionVerbosity | undefined): ResponseDetailLevel {
  if (value === "low") return "concise";
  if (value === "high") return "detailed";
  // "medium" is a level Core may report; it reads as the middle stop.
  return "balanced";
}

export function responseDetailLabel(value: SessionVerbosity | undefined): string {
  const level = responseDetailLevel(value);
  return RESPONSE_DETAIL_LEVELS.find(entry => entry.level === level)?.label ?? "Balanced";
}

/**
 * The wire value for a picked level. Balanced returns to the inherited
 * default, except that a session already on Core's explicit "medium" keeps
 * it: picking the stop that is already shown must not become a change.
 */
export function verbosityForLevel(level: ResponseDetailLevel, current: SessionVerbosity | undefined): SessionVerbosity {
  if (level === "concise") return "low";
  if (level === "detailed") return "high";
  return current === "medium" ? "medium" : null;
}
