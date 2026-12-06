/** Shared contract for the native first-run gate. */

export const FIRST_RUN_MARKER_SCHEMA_VERSION = 1 as const;
export const FIRST_RUN_MARKER_FILENAME = "first-run.json";

/** "open-anyway": the person left setup while Core could not start. */
export type FirstRunCompletionSource = "onboarding" | "legacy-install" | "open-anyway";

/** Durable evidence that a new profile has entered, but not finished, setup. */
export interface FirstRunPendingMarker {
  readonly schemaVersion: typeof FIRST_RUN_MARKER_SCHEMA_VERSION;
  readonly status: "pending";
  readonly startedAt: string;
}

/** Durable evidence that the first-run experience has been completed. */
export interface FirstRunCompletionMarker {
  readonly schemaVersion: typeof FIRST_RUN_MARKER_SCHEMA_VERSION;
  readonly status: "completed";
  readonly completedAt: string;
  readonly source: FirstRunCompletionSource;
}

export type FirstRunMarker =
  | FirstRunPendingMarker
  | FirstRunCompletionMarker;

/** State exposed to the renderer before it chooses its initial surface. */
export interface FirstRunState {
  readonly needsOnboarding: boolean;
  /** True only for the explicit development/test replay override. */
  readonly forced: boolean;
}

export type RuntimeReadinessPhase = "starting" | "hydrating" | "ready";

export interface RuntimeInventoryReadiness {
  readonly health: boolean;
  readonly providers: boolean;
  readonly sessions: boolean;
  readonly plugins: boolean;
  readonly skills: boolean;
}

/**
 * One authoritative startup barrier, owned by Electron main. A connected
 * socket is deliberately not enough: first run can finish only after Core
 * answers its health probe and every inventory the initial UI depends on has
 * been read at least once.
 */
export interface RuntimeReadiness {
  readonly phase: RuntimeReadinessPhase;
  readonly detail: string | null;
  readonly inventory: RuntimeInventoryReadiness;
}

/**
 * The details the main process sets while Core is on its way. Any other
 * detail is Core's own account of a failed start or a failed read.
 */
export const RUNTIME_LOADING_DETAIL = "Loading local runtime inventories";
export const RUNTIME_RECONNECTING_DETAIL = "Reconnecting to the daemon.";
/**
 * Why the main process drops Core on purpose (`DaemonBridge.#disconnect`):
 * setup's try again reconnects, and Settings can restart Core. Not failures.
 */
export const RUNTIME_PLANNED_DISCONNECTS = ["reconnecting", "daemon restarting", "app shutdown"] as const;

const IN_PROGRESS_DETAILS: ReadonlySet<string> = new Set([
  RUNTIME_LOADING_DETAIL,
  RUNTIME_RECONNECTING_DETAIL,
  ...RUNTIME_PLANNED_DISCONNECTS,
]);

/** What went wrong, in Core's words, or null while nothing has. */
export function runtimeReadinessProblem(readiness: RuntimeReadiness): string | null {
  if (readiness.phase === "ready") return null;
  const detail = readiness.detail?.trim() ?? "";
  if (detail.length === 0 || IN_PROGRESS_DETAILS.has(detail)) return null;
  return detail;
}

export const EMPTY_RUNTIME_INVENTORY: RuntimeInventoryReadiness = {
  health: false,
  providers: false,
  sessions: false,
  plugins: false,
  skills: false,
};

export function runtimeInventoryIsReady(
  inventory: RuntimeInventoryReadiness,
): boolean {
  return (
    inventory.health &&
    inventory.providers &&
    inventory.sessions &&
    inventory.plugins &&
    inventory.skills
  );
}

/**
 * Parse, rather than cast, the on-disk marker. Unknown schema versions are
 * intentionally not accepted: a later migration must make that choice
 * explicitly instead of accidentally treating arbitrary JSON as completion.
 */
export function parseFirstRunMarker(value: unknown): FirstRunMarker | null {
  if (typeof value !== "object" || value === null) return null;

  const candidate = value as Readonly<Record<string, unknown>>;
  if (candidate.schemaVersion !== FIRST_RUN_MARKER_SCHEMA_VERSION) return null;
  if (candidate.status === "pending") {
    if (
      typeof candidate.startedAt !== "string" ||
      !Number.isFinite(Date.parse(candidate.startedAt))
    ) {
      return null;
    }
    return {
      schemaVersion: FIRST_RUN_MARKER_SCHEMA_VERSION,
      status: "pending",
      startedAt: candidate.startedAt,
    };
  }
  if (candidate.status !== "completed") return null;
  if (
    candidate.source !== "onboarding" &&
    candidate.source !== "legacy-install" &&
    candidate.source !== "open-anyway"
  ) {
    return null;
  }
  if (
    typeof candidate.completedAt !== "string" ||
    !Number.isFinite(Date.parse(candidate.completedAt))
  ) {
    return null;
  }

  return {
    schemaVersion: FIRST_RUN_MARKER_SCHEMA_VERSION,
    status: "completed",
    completedAt: candidate.completedAt,
    source: candidate.source,
  };
}

export function parseFirstRunCompletionMarker(
  value: unknown,
): FirstRunCompletionMarker | null {
  const marker = parseFirstRunMarker(value);
  return marker?.status === "completed" ? marker : null;
}
