import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const canonicalSources = [
  "scripts/generate-protocol-contract.mjs",
  "scripts/generate-remote-contract.mjs",
  "scripts/generate-routines-contract.mjs",
  "src/vendor/agenc-sdk/protocol.schema.json",
  "src/vendor/agenc-sdk/protocol.contract.generated.ts",
  "src/vendor/agenc-sdk/routines.generated.ts",
];

describe("portable source checkouts", () => {
  it("keeps module hashbangs and byte-hashed contracts in LF even with Windows autocrlf", () => {
    const attributes = execFileSync("git", ["-c", "core.autocrlf=true", "check-attr", "eol", "--", ...canonicalSources],
      { cwd: root, encoding: "utf8" }).trim().split(/\r?\n/u);
    expect(attributes).toEqual(canonicalSources.map(path => `${path}: eol: lf`));
  });

  it("does not commit a machine-local dependency installation", () => {
    expect(execFileSync("git", ["ls-files", "--", "node_modules"], { cwd: root, encoding: "utf8" }).trim()).toBe("");
  });
});
