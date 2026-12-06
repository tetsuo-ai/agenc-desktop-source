import type {
  RoutineCapabilities as CoreRoutineCapabilities, RoutineCreateParams as CoreRoutineCreateParams,
  RoutineUpdateParams as CoreRoutineUpdateParams,
} from "../vendor/agenc-sdk/routines.generated.js";

/** Routine shapes come from Core's canonical, generated SDK mirror. */
export type {
  Routine, RoutineConfig, RoutineWorkspaceExpectation, RoutineSchedule, RoutineRun, RoutineRunStatus,
  RoutinePermissionMode,
  RoutineIdParams, RoutineDeleteParams,
  RoutineRunParams, RoutineRunsParams, RoutineCancelParams, RoutineResult,
  RoutineRunResult, RoutineListResult, RoutineRunsResult, RoutineDeleteResult,
  RoutineUpdatedEvent, RoutineDesktopTools, RoutineSessionPrepareEvent, RoutineSessionPrepareResponse,
} from "../vendor/agenc-sdk/routines.generated.js";

/** The pending Core contract adds the executing call identity to session authority. */
export type RoutinePermissionAuthority =
  | { readonly kind: "session"; readonly sessionId: string; readonly toolCallId: string }
  | { readonly kind: "operator" };
export type RoutineCreateParams = CoreRoutineCreateParams & {
  readonly permissionAuthority?: RoutinePermissionAuthority;
};
export type RoutineUpdateParams = CoreRoutineUpdateParams & {
  readonly permissionAuthority?: RoutinePermissionAuthority;
};

/**
 * Core's routine capabilities. An older Core runs routines read-only and
 * reports only default and plan; the Routines screen then offers nothing wider.
 */
export type RoutineCapabilities = Pick<CoreRoutineCapabilities,
  "version" | "available" | "scheduleKinds" | "timezone" | "executionMode" | "maxRoutines" | "maxRunsPerRoutine"> & {
  readonly permissionModes: CoreRoutineCapabilities["permissionModes"] | readonly ["default", "plan"];
};

export const ROUTINE_ACTIVE_STATUSES = ["starting", "running", "waiting_permission"] as const;
export interface RoutineOpenSessionParams {
  readonly id: string;
  readonly runId: string;
  /** Saved canonical session identity for read-only history after routine deletion. */
  readonly sessionId?: string;
}
export function routineRunIsActive(status: string): boolean {
  return (ROUTINE_ACTIVE_STATUSES as readonly string[]).includes(status);
}
