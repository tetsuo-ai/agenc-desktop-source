import { describe, expect, test } from "vitest";
import { join } from "node:path";
import {
  isUnsupportedDaemonMethod,
  readProjectTrust,
  recordProjectTrust,
  trustedProjectsFile,
} from "./projectTrust.js";

describe("trustedProjectsFile", () => {
  test("lives beside the daemon state when AGENC_HOME is set", () => {
    // The packaged app and hermetic dev runs point AGENC_HOME away from
    // ~/.agenc. Trust written anywhere else is trust the daemon never sees.
    expect(
      trustedProjectsFile({ AGENC_HOME: "/private/core-home" }, "/Users/someone"),
    ).toBe("/private/core-home/trusted-projects.json");
  });

  test("falls back to ~/.agenc when AGENC_HOME is unset or blank", () => {
    expect(trustedProjectsFile({}, "/Users/someone")).toBe(
      join("/Users/someone", ".agenc", "trusted-projects.json"),
    );
    expect(trustedProjectsFile({ AGENC_HOME: "   " }, "/Users/someone")).toBe(
      join("/Users/someone", ".agenc", "trusted-projects.json"),
    );
  });
});

describe("asking Core", () => {
  test("recognizes only a missing method as an older Core", () => {
    for (const error of [
      Object.assign(new Error("anything"), { code: -32601 }),
      new Error("unknown daemon method: project.trust"),
      new Error("daemon method is not implemented yet: project.trustStatus"),
      new Error("Method not found"),
    ]) {
      expect(isUnsupportedDaemonMethod(error)).toBe(true);
    }
    for (const error of [
      new Error("AgenC daemon is not connected"),
      new Error("request timed out"),
      Object.assign(new Error("project.trust cwd is not an existing directory"), { code: -32602 }),
    ]) {
      expect(isUnsupportedDaemonMethod(error)).toBe(false);
    }
  });

  test("refuses an answer it cannot read instead of reporting trust", async () => {
    const env = { AGENC_HOME: "/private/unused-core-home" };
    for (const answer of [null, {}, { cwd: "/r/a", projectRoot: "/r", trusted: "yes" }]) {
      const core = { projectTrustStatus: async () => answer, trustProject: async () => answer };
      await expect(readProjectTrust(core, "/r/a", env)).rejects.toThrow("unreadable");
      await expect(recordProjectTrust(core, "/r/a", env)).rejects.toThrow("unreadable");
    }
    const refused = { projectTrustStatus: async () => ({}), trustProject: async () => ({ cwd: "/r/a", projectRoot: "/r", trusted: false }) };
    await expect(recordProjectTrust(refused, "/r/a", env)).rejects.toThrow("did not record");
  });
});
