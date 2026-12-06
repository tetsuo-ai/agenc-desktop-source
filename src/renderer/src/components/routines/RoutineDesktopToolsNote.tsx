import type { RoutineRun } from "../../../../shared/routines.js";

/** Older Core run records have no preparation outcome. */
export function RoutineDesktopToolsNote({ run }: { readonly run: RoutineRun }) {
  const outcome = run.desktopTools;
  if (!outcome) return null;
  const message = outcome.status === "attached" ? "Desktop tools attached." :
    `Desktop tools unavailable: ${outcome.reason ?? "No reason provided."}`;
  return <p className="routines-muted routine-note">{message}</p>;
}
