import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { desktopToolInstructions } from "../src/main/desktopTools.js";

it("tells Windows agents that native Desktop controls are unavailable", () => {
  expect(desktopToolInstructions(undefined, "win32")).toContain("Desktop tools (browser, terminal, windows) are unavailable on Windows.");
});

it("tells Windows users in the routine editor and agent-facing panes", () => {
  const files = ["components/routines/RoutinesPane.tsx", "components/BrowserPane.tsx", "components/TerminalPane.tsx"];
  for (const file of files) {
    const source = readFileSync(new URL(`../src/renderer/src/${file}`, import.meta.url), "utf8");
    expect(source, file).toContain("Desktop controls for agents are unavailable on Windows.");
  }
});
