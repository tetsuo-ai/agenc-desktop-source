/**
 * Settings managed for the whole computer stop paid jobs: Core merges them
 * over a job's own, so nothing the job asks for could undo them.
 */

import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { managedSettingsProblem, managedSettingsRoot } from "./managedSettings.js";

const made: string[] = [];
function root(): string {
  const dir = mkdtempSync(join(tmpdir(), "agenc-managed-"));
  made.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of made.splice(0)) {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("settings managed for the whole computer", () => {
  it("are looked for where Core reads them", () => {
    expect(managedSettingsRoot("darwin")).toBe("/Library/Application Support/AgenC");
    expect(managedSettingsRoot("linux")).toBe("/etc/agenc");
    expect(managedSettingsRoot("win32", { ProgramData: "D:\\Data" })).toBe("D:\\Data\\AgenC");
  });

  it("stop nothing where there are none", () => {
    const dir = root();
    expect(managedSettingsProblem(join(dir, "missing"))).toBeNull();
    expect(managedSettingsProblem(dir)).toBeNull();
    // Core reads nothing from other files there, and nothing from an empty folder of drop-ins.
    writeFileSync(join(dir, "AGENC.md"), "managed instructions\n");
    mkdirSync(join(dir, "config.d"));
    expect(managedSettingsProblem(dir)).toBeNull();
    // A file where the folder should be has nothing under it.
    const file = join(dir, "AGENC.md");
    expect(managedSettingsProblem(file)).toBeNull();
  });

  it("stop jobs with one plain sentence when either is there, in any shape", () => {
    const sentence = (dir: string) => `AgenC settings for the whole computer are in ${dir}, so this computer takes no jobs from other agents.`;
    const withConfig = root();
    writeFileSync(join(withConfig, "config.toml"), "config_version = 2\n");
    expect(managedSettingsProblem(withConfig)).toBe(sentence(withConfig));

    const withDropIn = root();
    mkdirSync(join(withDropIn, "config.d"));
    writeFileSync(join(withDropIn, "config.d", "10-mcp.toml"), "config_version = 2\n");
    expect(managedSettingsProblem(withDropIn)).toBe(sentence(withDropIn));

    // A link counts, even one that leads nowhere, and so does a file named like the folder.
    const linked = root();
    symlinkSync(join(linked, "elsewhere.toml"), join(linked, "config.toml"));
    expect(managedSettingsProblem(linked)).toBe(sentence(linked));
    const odd = root();
    writeFileSync(join(odd, "config.d"), "");
    expect(managedSettingsProblem(odd)).toBe(sentence(odd));
  });

  it.skipIf(process.getuid?.() === 0)("count as there when the place cannot be looked at", () => {
    const closed = root();
    writeFileSync(join(closed, "config.toml"), "");
    chmodSync(closed, 0o000);
    expect(managedSettingsProblem(closed)).toMatch(/takes no jobs from other agents\.$/);
    // A drop-in folder that cannot be read may hold anything.
    chmodSync(closed, 0o700);
    rmSync(join(closed, "config.toml"));
    mkdirSync(join(closed, "config.d"));
    chmodSync(join(closed, "config.d"), 0o000);
    expect(managedSettingsProblem(closed)).toMatch(/takes no jobs from other agents\.$/);
    chmodSync(join(closed, "config.d"), 0o700);
  });
});
