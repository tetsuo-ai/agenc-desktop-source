import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { mayAutoTrustSession } from "../src/renderer/src/components/routines/routineSessionPolicy.js";

describe("routine permission authority", () => {
  it("never borrows a global default before routine metadata arrives", () => {
    expect(mayAutoTrustSession(undefined, undefined)).toBe(false);
    expect(mayAutoTrustSession(undefined, { sessionId: "run", permissionMode: "plan" })).toBe(false);
    expect(mayAutoTrustSession(undefined, { sessionId: "run", permissionMode: "default" })).toBe(false);
  });
  it("requires explicit bypass from that session and honors live authority over stale metadata", () => {
    expect(mayAutoTrustSession({ permissionMode: "bypassPermissions" }, undefined)).toBe(true);
    expect(mayAutoTrustSession(undefined, { sessionId: "chat", permissionMode: "bypassPermissions" })).toBe(true);
    expect(mayAutoTrustSession({ permissionMode: "bypassPermissions" }, { sessionId: "run", permissionMode: "plan" })).toBe(false);
    expect(mayAutoTrustSession({ routineId: "routine", permissionMode: "bypassPermissions" }, undefined)).toBe(false);
  });
  it("guards alternate mutation and recovery entrypoints, not only the visible composer", () => {
    const app = readFileSync(new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8");
    for (const name of ["applyModelSwitch", "switchSessionPermission", "switchSessionModel", "submitOrQueue"]) {
      const block = app.slice(app.indexOf(`const ${name}`), app.indexOf(`const ${name}`) + 850);
      expect(block).toContain("routineSessionMetaRef.current[sessionId]?.routineId");
    }
    expect(app.slice(app.indexOf("continueDeadRef.current ="), app.indexOf("continueDeadRef.current =") + 250)).toContain("routineSessionMetaRef.current[deadSessionId]?.routineId");
    const trust = app.slice(app.indexOf("const untrustedPermission"), app.indexOf("/*", app.indexOf("const untrustedPermission")));
    expect(trust).not.toContain("settings.defaultPermissionMode");
    expect(trust).toContain("mayAutoTrustSession");
    expect(trust).not.toContain(".finally(");
    expect(app).toContain('activeSession?.status === "active" && !!sessionMeta[activeSession.sessionId]?.routineId');
  });
});
