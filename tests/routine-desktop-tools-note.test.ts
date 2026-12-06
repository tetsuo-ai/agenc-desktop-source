import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RoutineDesktopToolsNote } from "../src/renderer/src/components/routines/RoutineDesktopToolsNote.js";
import type { RoutineRun } from "../src/shared/routines.js";
import { readFileSync } from "node:fs";

const run = { id: "run", routineId: "routine", status: "completed", trigger: "schedule", startedAt: "2026-09-06T10:00:00Z", finishedAt: null, agentId: null, sessionId: null, coreRunId: null, error: null } as RoutineRun;
describe("routine run Desktop tool records", () => {
  it("renders attached, declined and unavailable outcomes from Core", () => {
    expect(renderToStaticMarkup(createElement(RoutineDesktopToolsNote, { run: { ...run, desktopTools: { status: "attached", reason: null } } }))).toContain("Desktop tools attached.");
    expect(renderToStaticMarkup(createElement(RoutineDesktopToolsNote, { run: { ...run, desktopTools: { status: "declined", reason: "Desktop window is not open." } } }))).toContain("Desktop tools unavailable: Desktop window is not open.");
    expect(renderToStaticMarkup(createElement(RoutineDesktopToolsNote, { run: { ...run, desktopTools: { status: "unavailable", reason: "No Desktop client is connected." } } }))).toContain("Desktop tools unavailable: No Desktop client is connected.");
    expect(renderToStaticMarkup(createElement(RoutineDesktopToolsNote, { run }))).toBe("");
  });
});

// The provider card is a separate entry point from the composer picker.
it("passes the provider identity from Settings Providers into its model picker", () => {
  const pane = readFileSync(new URL("../src/renderer/src/components/ProvidersPane.tsx", import.meta.url), "utf8");
  const picker = pane.slice(pane.indexOf("{open && pickerOpen && canPickModels && ("));
  expect(picker).toContain("<ModelPickerDialog\n          providerId={meta.id}");
});
