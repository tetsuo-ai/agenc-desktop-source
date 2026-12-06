import { describe, expect, it } from "vitest";

import { readFileSync } from "node:fs";
import { goalCheckForFolder, goalVerification } from "../src/renderer/src/goalVerification.js";

describe("the required command a goal started from the app carries", () => {
  it("names the check by its own command", () => {
    // The label used to be `verify`. A daemon that showed its verifier only
    // the label got `verify` run as a command, which failed with "command
    // not found" on a project whose `npm test` passed (agenc-core #2731).
    expect(goalVerification("npm test")).toEqual([
      { label: "npm test", script: "npm test" },
    ]);
  });

  it("preserves a real check with an introductory message", () => {
    const check = "echo starting && npm test";
    expect(goalVerification(check)).toEqual([{ label: check, script: check }]);
  });

  it("sends no commands so Core plans them when none were supplied", () => {
    expect(goalVerification("")).toEqual([]);
    expect(goalVerification("  ")).toEqual([]);
  });
  it.each(["true", ":", "exit 0", "echo ok", "printf ok"])("rejects placeholder %s", check => {
    expect(() => goalVerification(check)).toThrow("real test");
  });
});

describe("the check of a Goal started in a folder inside a repository", () => {
  const root = "/work/monorepo";
  it("runs in the picked folder, since Core runs it at the repository root", () => {
    // Goal E2E 2026-09-25: `npm test` from packages/text-utils ran at the
    // root, failed, and the retry added a root package.json to the repository.
    expect(goalCheckForFolder("npm test", root, `${root}/packages/text-utils`))
      .toBe("cd packages/text-utils && npm test");
  });
  it("quotes a folder name the shell would split", () => {
    expect(goalCheckForFolder("npm test", root, `${root}/apps/it's mine`))
      .toBe("cd 'apps/it'\\''s mine' && npm test");
  });
  it("leaves the check alone at the root, outside a repository and for the fallback", () => {
    expect(goalCheckForFolder("npm test", root, root)).toBe("npm test");
    expect(goalCheckForFolder("npm test", root, `${root}/`)).toBe("npm test");
    expect(goalCheckForFolder("npm test", null, "/work/plain")).toBe("npm test");
    expect(goalCheckForFolder("", root, `${root}/packages/a`)).toBe("");
    expect(goalCheckForFolder("make", "C:\\work\\repo", "C:\\work\\repo\\tools")).toBe("cd tools && make");
  });
  it("is what the app sends", () => {
    const app = readFileSync(new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8");
    expect(app).toContain('goalCheckForFolder(context.checks[0] ?? "", context.root ?? cwd, cwd)');
  });
});
