import { useEffect, useRef } from "react";
import type { Routine, RoutineRun } from "../../../../shared/routines.js";

/** Core pushes invalidations; no recurring renderer polling or historical alerts. */
export function useRoutineNotifications(enabled: boolean, onOpenSession: (routine: Routine, run: RoutineRun) => Promise<void>): void {
  const callback = useRef(onOpenSession);
  callback.current = onOpenSession;
  const seen = useRef(new Set<string>());
  useEffect(() => {
    let alive = true;
    const pending = new Set<string>();
    const dirty = new Set<string>();
    const off = window.agenc.onEvent(event => {
      if (event.kind !== "routine-updated" || event.reason !== "run") return;
      if (pending.has(event.id)) { dirty.add(event.id); return; }
      pending.add(event.id);
      const check = async (): Promise<void> => {
      do {
        dirty.delete(event.id);
        await window.agenc.routineGet({ id: event.id }).then(({ routine }) => {
        const run = routine.lastRun;
        if (!alive || !run || !["completed", "failed", "interrupted"].includes(run.status) || seen.current.has(run.id)) return;
        seen.current.add(run.id);
        if (seen.current.size > 500) seen.current.delete(seen.current.values().next().value!);
        if (!enabled || !routine.notifyOnCompletion || document.hasFocus() || typeof Notification === "undefined") return;
        const body = run.status === "completed" ? "Routine finished." : run.status === "failed" ? "Routine failed." : "Routine interrupted.";
        const notification = new Notification("AgenC · Routines", { body });
        if (run.sessionId) notification.onclick = () => { window.focus(); void callback.current(routine, run).catch(() => {}); notification.close(); };
        }).catch(() => { /* Deletion or disconnect cannot become a false completion. */ });
      } while (alive && dirty.has(event.id));
      pending.delete(event.id);
      };
      void check();
    });
    return () => { alive = false; off(); };
  }, [enabled]);
}
