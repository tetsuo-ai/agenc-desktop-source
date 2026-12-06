import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const app = readFileSync(resolve(import.meta.dirname, "../src/renderer/src/App.tsx"), "utf8");
const metadata = readFileSync(resolve(import.meta.dirname, "../src/renderer/src/sessionMeta.ts"), "utf8");

describe("routine session inspection boundary in App", () => {
  it("opens via the bound routine bridge and saves ownership before activating the session", () => {
    const start = app.indexOf("const openRoutineSession = useCallback");
    expect(start).toBeGreaterThan(-1);
    const callback = app.slice(start, app.indexOf("useRoutineNotifications(settings.notifications", start));
    expect(callback).toContain("window.agenc.routineOpenSession({ id: routine.id, runId: run.id, sessionId: run.sessionId })");
    expect(callback).not.toContain("resumeSession(");
    expect(callback).toContain("routineId: routine.id, routineRunId: run.id");
    expect(callback.indexOf("modelReappliedRef.current.add(session.sessionId)")).toBeLessThan(callback.indexOf("visitSession(session)"));
    expect(callback.indexOf("routineSessionMetaRef.current =")).toBeLessThan(callback.indexOf("visitSession(session)"));
    expect(metadata).toContain("readonly routineId?: string");
    expect(metadata).toContain("readonly routineRunId?: string");
  });

  it("rehydrates through the retained routine binding and does not reapply an interactive model", () => {
    expect(app).toContain("if (routineSessionMetaRef.current[sessionId]?.routineId) return;");
    const start = app.indexOf("const routineMeta = routineSessionMetaRef.current[sessionId]");
    expect(start).toBeGreaterThan(-1);
    const hydration = app.slice(start, app.indexOf('type: "hydrateSucceeded"', start));
    expect(hydration).toContain("if (routineMeta?.routineId && routineMeta.routineRunId)");
    expect(hydration).toContain("window.agenc.routineOpenSession({ id: routineMeta.routineId, runId: routineMeta.routineRunId, sessionId })");
    const transcript = hydration.indexOf("window.agenc.transcript(sessionId, expectedSessionLightMode(sessionId))");
    expect(transcript).toBeGreaterThan(-1);
    expect(hydration.indexOf("routineOpenSession(")).toBeLessThan(transcript);
    expect(app).toContain("readOnly={!!sessionMeta[activeSession.sessionId]?.routineId}");
  });

  it("checks retained owners after a new Core connection and on run invalidations", () => {
    const start = app.indexOf("const routineOwnersRef = useRef");
    const listener = app.slice(start, app.indexOf("desktopControlHandler.current =", start));
    expect(listener).toContain("createRoutineOwnerReconciler(routineOwnersRef.current");
    expect(listener).toContain("window.agenc.routineOwnerRuns(input)");
    expect(listener).toContain("state.snapshot?.status !== \"connected\"");
    expect(listener).toContain("[state.connectionGeneration, state.snapshot?.status]");
    expect(listener).toContain("reconciler.enqueue(event.id)");
  });
});
