import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Goal E2E 2026-09-25, scenario "workspace is a folder inside a git repository"
// (packages/text-utils, which holds its own package.json), "Bypass permissions",
// Desktop main 184fed8, Core main 4a37d6641: Linux run wf-4124b7f7 reported
// requestedPermissionMode bypassPermissions and effectivePermissionMode default.
// Core runs the Goal's session at the repository root (run.start resolves the
// folder to its git root), grants bypass only in a trusted project, and keys
// trust by project root: the picked folder is its own project, so the root was
// untrusted and the run asked before every tool although the user chose bypass.
const app = readFileSync(new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8");

function body(name: string): string {
  const start = app.indexOf(`const ${name} = (`);
  expect(start).toBeGreaterThan(-1);
  const next = app.indexOf("\n  const ", start + 10);
  return app.slice(start, next === -1 ? undefined : next);
}

describe("a Goal in bypass mode trusts the folder Core runs it in", () => {
  it("trusts the run's repository root before run.start", () => {
    const start = body("startGoalRun");
    const trust = start.indexOf("trustForBypass(root ?? cwd, sessionPermission)");
    const goalStart = start.indexOf(".goalStart(");
    expect(trust).toBeGreaterThan(-1);
    expect(goalStart).toBeGreaterThan(trust);
    // The trust is awaited: run.start goes out only after it settled.
    expect(start.slice(trust, goalStart)).toContain(".then(() => sendGoalStart(");
  });

  it("is handed the repository root the folder belongs to", () => {
    const divert = body("divertToGoal");
    // The trailing argument hands a home Goal's modes to its new chat.
    expect(divert).toMatch(/startGoalRun\([^;]*?inSession,\s*context\.root,\s*chatModes,?\s*\)/);
    // A newly initialized folder refreshes the same context before the
    // shared dispatch, so both admission paths use the repository root.
    expect(divert).toMatch(/await window\.agenc\.goalInitRepo\(cwd\)[\s\S]*context = await window\.agenc\.goalContext\(cwd\)/);
  });

  it("trusts nothing for the other modes", () => {
    const helper = app.slice(app.indexOf("async function trustForBypass("), app.indexOf("async function trustForBypass(") + 300);
    expect(helper).toContain('if (mode !== "bypassPermissions" || cwd.trim().length === 0) return;');
    expect(helper).toContain("window.agenc.trustWorkspace(cwd)");
  });
});
