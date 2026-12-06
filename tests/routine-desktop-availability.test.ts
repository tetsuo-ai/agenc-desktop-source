import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("shows the recorded Desktop preparation result for every run", () => {
  const source = readFileSync(new URL("../src/renderer/src/components/routines/RoutinesPane.tsx", import.meta.url), "utf8");
  expect(source).toContain("<RoutineDesktopToolsNote run={run} />");
  expect(source).toContain("A run can use Desktop browser, terminal and window tools when a Desktop window is available.");
});
