import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { readUpdatePreferences, writeUpdatePreferences } from "../src/main/updatePreferences.js";

const directories: string[] = [];
async function file(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "agenc-update-preferences-"));
  directories.push(directory);
  return join(directory, "nested", "update-preferences.json");
}

afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

describe("update preferences", () => {
  it("checks automatically unless the person turned it off", async () => {
    const path = await file();
    expect(await readUpdatePreferences(path)).toEqual({ automaticChecks: true });
    await writeUpdatePreferences(path, { automaticChecks: false });
    expect(await readUpdatePreferences(path)).toEqual({ automaticChecks: false });
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ automaticChecks: false });
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
    await writeUpdatePreferences(path, { automaticChecks: true });
    expect(await readUpdatePreferences(path)).toEqual({ automaticChecks: true });
  });

  it.each([["not JSON", "{"], ["a list", "[false]"], ["a string flag", "{\"automaticChecks\":\"false\"}"], ["null", "null"]])(
    "falls back to automatic checks for %s", async (_label, content) => {
      const path = await file();
      await writeUpdatePreferences(path, { automaticChecks: false });
      await writeFile(path, content);
      expect(await readUpdatePreferences(path)).toEqual({ automaticChecks: true });
    },
  );
});
