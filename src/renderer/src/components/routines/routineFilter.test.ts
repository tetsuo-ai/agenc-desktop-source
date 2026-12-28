import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Routine } from "../../../../shared/routines.js";
import { RoutineListSection } from "./RoutinesPane.js";
import {
  filterRoutines,
  hasActiveRoutineFilter,
  matchesRoutineFilter,
  nextRoutineFilterKey,
  resolveRowMenuRoutine,
  routineCountLabel,
} from "./routineFilter.js";

function makeRoutine(overrides: Partial<Routine> & { id: string; name: string }): Routine {
  return {
    id: overrides.id,
    name: overrides.name,
    description: overrides.description ?? "",
    instructions: overrides.instructions ?? "Run checks",
    cwd: overrides.cwd ?? "/tmp/project",
    provider: overrides.provider ?? "openai",
    model: overrides.model ?? "gpt-5",
    permissionMode: overrides.permissionMode ?? "default",
    schedule: overrides.schedule ?? { kind: "manual" },
    enabled: overrides.enabled ?? true,
    notifyOnCompletion: overrides.notifyOnCompletion ?? false,
    nextRunAt: overrides.nextRunAt ?? null,
    lastRun: overrides.lastRun ?? null,
    createdAt: overrides.createdAt ?? "2026-12-01T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-01T00:00:00.000Z",
  };
}

describe("routineFilter", () => {
  const sample: readonly Routine[] = [
    makeRoutine({ id: "r-1", name: "Daily PR Review", description: "Check open pull requests", enabled: true }),
    makeRoutine({ id: "r-2", name: "Nightly Backup", description: "Archive [prod] logs (v2.*)", enabled: false }),
    makeRoutine({ id: "r-3", name: "Dependency Audit", description: "Scan C++ & Node packages for $0 cost", enabled: true }),
    makeRoutine({ id: "r-4", name: "Daily PR Review", description: "Second repo paused check", enabled: false }),
  ];

  it("combines case-insensitive literal search over name and description with enabled state filters", () => {
    expect(filterRoutines(sample, "daily pr", "all").map(r => r.id)).toEqual(["r-1", "r-4"]);
    expect(filterRoutines(sample, "daily pr", "enabled").map(r => r.id)).toEqual(["r-1"]);
    expect(filterRoutines(sample, "daily pr", "paused").map(r => r.id)).toEqual(["r-4"]);
    expect(filterRoutines(sample, "OPEN PULL", "enabled").map(r => r.id)).toEqual(["r-1"]);
    expect(filterRoutines(sample, "second repo", "paused").map(r => r.id)).toEqual(["r-4"]);
    expect(filterRoutines(sample, "", "enabled").map(r => r.id)).toEqual(["r-1", "r-3"]);
    expect(filterRoutines(sample, "", "paused").map(r => r.id)).toEqual(["r-2", "r-4"]);
  });

  it("matches regex metacharacters and special characters literally", () => {
    expect(filterRoutines(sample, "[prod]", "all").map(r => r.id)).toEqual(["r-2"]);
    expect(filterRoutines(sample, "(v2.*)", "paused").map(r => r.id)).toEqual(["r-2"]);
    expect(filterRoutines(sample, "c++ & node", "enabled").map(r => r.id)).toEqual(["r-3"]);
    expect(filterRoutines(sample, "$0", "all").map(r => r.id)).toEqual(["r-3"]);
    expect(filterRoutines(sample, ".*", "all").map(r => r.id)).toEqual(["r-2"]);
    expect(filterRoutines(sample, ".+", "all")).toEqual([]);
    expect(matchesRoutineFilter(sample[0]!, "^Daily", "all")).toBe(false);
  });

  it("preserves original order and never mutates the source list", () => {
    const frozen = Object.freeze([...sample]);
    const result = filterRoutines(frozen, "  ", "all");
    expect(result.map(r => r.id)).toEqual(["r-1", "r-2", "r-3", "r-4"]);
    expect(hasActiveRoutineFilter("   ", "all")).toBe(false);
    expect(hasActiveRoutineFilter("a", "all")).toBe(true);
    expect(hasActiveRoutineFilter("", "paused")).toBe(true);
  });

  it("keeps row actions tied to the exact routine ID across refreshes with duplicate names", () => {
    const refreshed: readonly Routine[] = [
      makeRoutine({ id: "r-1", name: "Daily PR Review", description: "Check open pull requests", enabled: true, updatedAt: "2026-12-21T10:00:00.000Z" }),
      makeRoutine({ id: "r-4", name: "Daily PR Review", description: "Second repo paused check", enabled: true, updatedAt: "2026-12-21T10:05:00.000Z" }),
    ];
    const resolvedFirst = resolveRowMenuRoutine(refreshed, "r-1");
    const resolvedSecond = resolveRowMenuRoutine(refreshed, "r-4");
    expect(resolvedFirst?.id).toBe("r-1");
    expect(resolvedFirst?.updatedAt).toBe("2026-12-21T10:00:00.000Z");
    expect(resolvedSecond?.id).toBe("r-4");
    expect(resolvedSecond?.enabled).toBe(true);
    expect(resolvedSecond?.updatedAt).toBe("2026-12-21T10:05:00.000Z");
    expect(resolveRowMenuRoutine(refreshed, "deleted-id")).toBeNull();
  });

  it("supports keyboard navigation across All, Enabled, and Paused filter buttons", () => {
    expect(nextRoutineFilterKey("all", "ArrowRight")).toBe("enabled");
    expect(nextRoutineFilterKey("enabled", "ArrowRight")).toBe("paused");
    expect(nextRoutineFilterKey("paused", "ArrowRight")).toBe("all");
    expect(nextRoutineFilterKey("all", "ArrowLeft")).toBe("paused");
    expect(nextRoutineFilterKey("paused", "Home")).toBe("all");
    expect(nextRoutineFilterKey("all", "End")).toBe("paused");
    expect(nextRoutineFilterKey("all", "Enter")).toBeNull();
  });

  it("formats matching counts and renders accessible controls, empty state, reset, and duplicate-name IDs", () => {
    expect(routineCountLabel(4, 4, false)).toBe("4 routines");
    expect(routineCountLabel(1, 1, false)).toBe("1 routine");
    expect(routineCountLabel(1, 4, true)).toBe("Showing 1 of 4 routines");
    expect(routineCountLabel(0, 4, true)).toBe("Showing 0 of 4 routines");

    const matched = filterRoutines(sample, "daily pr", "all");
    const filteredMarkup = renderToStaticMarkup(createElement(RoutineListSection, {
      routines: sample,
      filteredRoutines: matched,
      searchQuery: "daily pr",
      statusFilter: "all",
      isFiltered: true,
      busy: false,
      onSearchChange: () => {},
      onStatusFilterChange: () => {},
      onClearFilters: () => {},
      onOpenHistory: () => {},
      onOpenRowMenu: () => {},
    }));
    expect(filteredMarkup).toContain('aria-label="Search routines"');
    expect(filteredMarkup).toContain('aria-label="Filter routines by status"');
    expect(filteredMarkup).toContain('aria-pressed="true"');
    expect(filteredMarkup).toContain("Showing 2 of 4 routines");
    expect(filteredMarkup).toContain("Clear filters");
    expect(filteredMarkup).toContain('data-routine-id="r-1"');
    expect(filteredMarkup).toContain('data-routine-id="r-4"');

    const emptyMarkup = renderToStaticMarkup(createElement(RoutineListSection, {
      routines: sample,
      filteredRoutines: [],
      searchQuery: "nonexistent",
      statusFilter: "paused",
      isFiltered: true,
      busy: false,
      onSearchChange: () => {},
      onStatusFilterChange: () => {},
      onClearFilters: () => {},
      onOpenHistory: () => {},
      onOpenRowMenu: () => {},
    }));
    expect(emptyMarkup).toContain("Showing 0 of 4 routines");
    expect(emptyMarkup).toContain("No routines match your current search or filter.");
    expect(emptyMarkup).toContain("Clear filters");
  });
});
