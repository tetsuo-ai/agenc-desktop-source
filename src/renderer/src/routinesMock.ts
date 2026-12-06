/** Browser-preview routines only. No daemon, timers for schedules, or disk writes. */
import type { AgencPreloadApi } from "../../preload/index.js";
import type { IpcEvent, SessionInfo } from "../../shared/types.js";
import { routineRunIsActive, type Routine, type RoutineRun } from "../../shared/routines.js";

type RoutineApi = Pick<AgencPreloadApi,
  "routineCapabilities" | "routineList" | "routineGet" | "routineCreate" | "routineUpdate" |
  "routineDelete" | "routineRun" | "routineRuns" | "routineOwnerRuns" | "routineCancel" | "routineOpenSession">;

export function createRoutinePreviewApi(
  emit: (event: IpcEvent) => void,
  registerSession: (sessionId: string, cwd: string) => void,
): RoutineApi {
  const routines = new Map<string, Routine>();
  const history = new Map<string, RoutineRun[]>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const savedSessions = new Map<string, SessionInfo>();
  let revision = Date.now();
  const now = () => new Date(Math.max(Date.now(), ++revision)).toISOString();
  const get = (id: string): Routine => {
    const routine = routines.get(id);
    if (!routine) throw new Error("This routine no longer exists.");
    return routine;
  };
  const changed = (id: string, reason: "created" | "updated" | "deleted" | "run") => emit({ kind: "routine-updated", id, reason });
  const next = (routine: Pick<Routine, "schedule" | "enabled">) => routine.enabled && routine.schedule.kind === "cron"
    ? new Date(Date.now() + 60_000).toISOString() : null;
  const saveRun = (run: RoutineRun): void => {
    const routine = get(run.routineId);
    const runs = history.get(routine.id) ?? [];
    history.set(routine.id, [run, ...runs.filter(value => value.id !== run.id)].slice(0, 50));
    routines.set(routine.id, { ...routine, lastRun: run });
    if (run.sessionId && savedSessions.has(run.sessionId)) {
      savedSessions.set(run.sessionId, { ...savedSessions.get(run.sessionId)!, status: routineRunIsActive(run.status) ? "active" : "closed" });
    }
    changed(routine.id, "run");
  };
  return {
    routineCapabilities: async () => ({ version: 1, available: true,
      scheduleKinds: ["manual", "cron"], permissionModes: ["default", "plan", "acceptEdits", "bypassPermissions"],
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, executionMode: "local", maxRoutines: 100, maxRunsPerRoutine: 50 }),
    routineList: async () => ({ routines: [...routines.values()] }),
    routineGet: async ({ id }) => ({ routine: get(id) }),
    routineCreate: async input => {
      if (routines.size >= 100) throw new Error("The routine limit has been reached.");
      const time = now();
      // The preview has no chat behind it; Core would use the chat's mode.
      const { permissionAuthority: _authority, expectedWorkspace: _workspace, ...fields } = input;
      const routine: Routine = {
        ...fields, id: `routine_${crypto.randomUUID()}`, description: input.description ?? "",
        permissionMode: input.permissionMode ?? "default", enabled: input.enabled ?? true,
        notifyOnCompletion: input.notifyOnCompletion ?? true,
        createdAt: time, updatedAt: time, nextRunAt: null, lastRun: null,
      };
      const saved = { ...routine, nextRunAt: next(routine) };
      routines.set(saved.id, saved);
      changed(saved.id, "created");
      return { routine: saved };
    },
    routineUpdate: async ({ id, patch, expectedUpdatedAt }) => {
      const routine = get(id);
      if (expectedUpdatedAt && expectedUpdatedAt !== routine.updatedAt) throw new Error("This routine changed. Refresh it before saving again.");
      const saved = { ...routine, ...patch, updatedAt: now() };
      const updated = { ...saved, nextRunAt: next(saved) };
      routines.set(id, updated);
      changed(id, "updated");
      return { routine: updated };
    },
    routineDelete: async ({ id, expectedUpdatedAt }) => {
      const routine = get(id);
      if (expectedUpdatedAt && expectedUpdatedAt !== routine.updatedAt) throw new Error("This routine changed. Refresh it before deleting again.");
      if (routine.lastRun && routineRunIsActive(routine.lastRun.status)) throw new Error("Cancel the active run before deleting this routine.");
      routines.delete(id); history.delete(id);
      changed(id, "deleted");
      return { deleted: true };
    },
    routineRun: async ({ id }) => {
      const routine = get(id);
      if (routine.lastRun && routineRunIsActive(routine.lastRun.status)) throw new Error("This routine already has an active run.");
      const runId = `routine_run_${crypto.randomUUID()}`;
      const sessionId = `mock_routine_session_${crypto.randomUUID()}`;
      registerSession(sessionId, routine.cwd);
      const run: RoutineRun = { id: runId, routineId: id, status: "running", trigger: "manual", desktopTools: { status: "attached", reason: null },
        startedAt: now(), finishedAt: null, agentId: `agent_${crypto.randomUUID()}`,
        sessionId, coreRunId: `run_${crypto.randomUUID()}`, error: null };
      savedSessions.set(sessionId, { sessionId, agentId: run.agentId!, cwd: routine.cwd,
        status: "active", createdAt: run.startedAt, objective: routine.name, permissionMode: routine.permissionMode,
        ...(routine.provider ? { provider: routine.provider } : {}), ...(routine.model ? { model: routine.model } : {}) });
      saveRun(run);
      timers.set(runId, setTimeout(() => {
        timers.delete(runId);
        if (routines.has(id)) saveRun({ ...run, status: "completed", finishedAt: now() });
      }, 1_200));
      return { run };
    },
    routineRuns: async ({ id, limit = 50 }) => { get(id); return { runs: (history.get(id) ?? []).slice(0, limit) }; },
    routineOwnerRuns: async ({ id, limit = 50 }) => { get(id); return { runs: (history.get(id) ?? []).slice(0, limit) }; },
    routineCancel: async ({ id, runId }) => {
      const routine = get(id);
      const run = runId ? history.get(id)?.find(value => value.id === runId) : routine.lastRun;
      if (!run || !routineRunIsActive(run.status)) throw new Error("This routine has no active run to cancel.");
      clearTimeout(timers.get(run.id)); timers.delete(run.id);
      const cancelled: RoutineRun = { ...run, status: "cancelled", finishedAt: now() };
      saveRun(cancelled);
      return { run: cancelled };
    },
    routineOpenSession: async ({ id, runId, sessionId }) => {
      if (!routines.has(id) && sessionId && savedSessions.has(sessionId)) return { ...savedSessions.get(sessionId)!, status: "closed" };
      get(id);
      const run = history.get(id)?.find(value => value.id === runId);
      if (!run?.sessionId) throw new Error("This routine run has no session available yet.");
      return savedSessions.get(run.sessionId)!;
    },
  };
}
