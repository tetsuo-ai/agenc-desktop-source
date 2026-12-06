import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { resolveMessagePaths } from "./generatedMedia.js";
import { ownValue } from "../shared/ownValue.js";

it("returns a null-prototype IPC record, preserving own special names through cloning", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-message-paths-"));
  try {
    const root = await realpath(directory);
    const names = ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "prototype", "note.txt", "image.png"];
    await Promise.all(names.map(name => writeFile(join(root, name), "fixture")));
    const result = await resolveMessagePaths(root, [...names, "missing.txt", "../outside.txt"]);
    expect(Object.getPrototypeOf(result)).toBeNull();
    expect(Object.keys(result)).toEqual(names);
    const cloned = structuredClone(result);
    const json = JSON.parse(JSON.stringify(result));
    for (const record of [result, cloned, json]) {
      for (const name of names) {
        expect(Object.hasOwn(record, name)).toBe(true);
        expect(ownValue(record, name)).toEqual({ path: join(root, name), media: name === "image.png" });
      }
      expect(ownValue(record, "isPrototypeOf")).toBeUndefined();
      expect(ownValue(record, "missing.txt")).toBeUndefined();
    }
    for (const empty of [await resolveMessagePaths(root, []), await resolveMessagePaths(null as unknown as string, names),
      await resolveMessagePaths(root, null as unknown as string[])]) {
      expect(Object.getPrototypeOf(empty)).toBeNull();
      expect(Object.keys(empty)).toEqual([]);
      expect(ownValue(structuredClone(empty), "constructor")).toBeUndefined();
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});
