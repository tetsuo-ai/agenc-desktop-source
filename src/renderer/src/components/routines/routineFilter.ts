import type { Routine } from "../../../../shared/routines.js";

export type RoutineEnabledFilter = "all" | "enabled" | "paused";

export const ROUTINE_FILTER_OPTIONS: readonly { readonly value: RoutineEnabledFilter; readonly label: string }[] = [
  { value: "all", label: "All" },
  { value: "enabled", label: "Enabled" },
  { value: "paused", label: "Paused" },
];

export function normalizeRoutineQuery(query: string): string {
  return query.trim().toLowerCase();
}

export function matchesRoutineFilter(
  routine: Pick<Routine, "name" | "description" | "enabled">,
  query: string,
  status: RoutineEnabledFilter,
): boolean {
  if (status === "enabled" && !routine.enabled) return false;
  if (status === "paused" && routine.enabled) return false;
  const needle = normalizeRoutineQuery(query);
  if (!needle) return true;
  return (
    routine.name.toLowerCase().includes(needle)
    || routine.description.toLowerCase().includes(needle)
  );
}

export function filterRoutines<T extends Pick<Routine, "name" | "description" | "enabled">>(
  routines: readonly T[],
  query: string,
  status: RoutineEnabledFilter,
): T[] {
  return routines.filter(routine => matchesRoutineFilter(routine, query, status));
}

export function hasActiveRoutineFilter(query: string, status: RoutineEnabledFilter): boolean {
  return normalizeRoutineQuery(query).length > 0 || status !== "all";
}

export function routineCountLabel(matched: number, total: number, filtered: boolean): string {
  const noun = total === 1 ? "routine" : "routines";
  if (!filtered) return `${total} ${noun}`;
  return `Showing ${matched} of ${total} ${noun}`;
}

export function nextRoutineFilterKey(
  current: RoutineEnabledFilter,
  key: string,
): RoutineEnabledFilter | null {
  const index = ROUTINE_FILTER_OPTIONS.findIndex(option => option.value === current);
  if (index < 0) return null;
  if (key === "ArrowRight") return ROUTINE_FILTER_OPTIONS[(index + 1) % ROUTINE_FILTER_OPTIONS.length]!.value;
  if (key === "ArrowLeft") return ROUTINE_FILTER_OPTIONS[(index - 1 + ROUTINE_FILTER_OPTIONS.length) % ROUTINE_FILTER_OPTIONS.length]!.value;
  if (key === "Home") return ROUTINE_FILTER_OPTIONS[0]!.value;
  if (key === "End") return ROUTINE_FILTER_OPTIONS[ROUTINE_FILTER_OPTIONS.length - 1]!.value;
  return null;
}

export function resolveRowMenuRoutine(
  routines: readonly Routine[],
  routineId: string | null | undefined,
): Routine | null {
  if (!routineId) return null;
  return routines.find(item => item.id === routineId) ?? null;
}
