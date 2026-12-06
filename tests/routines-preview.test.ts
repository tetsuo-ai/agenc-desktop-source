import { afterEach, expect, it, vi } from "vitest";
import { createRoutinePreviewApi } from "../src/renderer/src/routinesMock.js";

afterEach(() => vi.useRealTimers());
it("preview supports guarded CRUD, run completion, cancellation, history and invalidation", async () => {
  vi.useFakeTimers();
  const emit = vi.fn(), register = vi.fn();
  const api = createRoutinePreviewApi(emit, register);
  const { routine } = await api.routineCreate({ name: "Review", instructions: "Review local changes", cwd: "/tmp", schedule: { kind: "manual" } });
  // Like Core without a chat behind the request: read-only default.
  expect(routine.permissionMode).toBe("default");
  const { routine: paused } = await api.routineUpdate({ id: routine.id, expectedUpdatedAt: routine.updatedAt, patch: { enabled: false } });
  expect(paused.enabled).toBe(false);
  await expect(api.routineUpdate({ id: routine.id, expectedUpdatedAt: routine.updatedAt, patch: { enabled: true } })).rejects.toThrow("changed");
  const { run } = await api.routineRun({ id: routine.id });
  expect(register).toHaveBeenCalledWith(run.sessionId, "/tmp");
  await expect(api.routineRun({ id: routine.id })).rejects.toThrow("active run");
  await vi.advanceTimersByTimeAsync(1_300);
  expect((await api.routineRuns({ id: routine.id })).runs[0]?.status).toBe("completed");
  const { run: second } = await api.routineRun({ id: routine.id });
  expect((await api.routineCancel({ id: routine.id, runId: second.id })).run.status).toBe("cancelled");
  await vi.advanceTimersByTimeAsync(1_300);
  expect((await api.routineRuns({ id: routine.id })).runs.map(value => value.status)).toEqual(["cancelled", "completed"]);
  expect(emit).toHaveBeenCalledWith({ kind: "routine-updated", id: routine.id, reason: "run" });
  await api.routineDelete({ id: routine.id, expectedUpdatedAt: paused.updatedAt });
  expect(await api.routineList()).toEqual({ routines: [] });
  expect(await api.routineOpenSession({ id: routine.id, runId: run.id, sessionId: run.sessionId! })).toMatchObject({ sessionId: run.sessionId, status: "closed" });
});
