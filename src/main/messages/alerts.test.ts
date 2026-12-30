import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parseAlerts, readAlerts, saveAlerts } from "./alerts.js";

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "messages-alerts-"));
  file = join(dir, "prefs.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("stores only the two device switches and restores them on restart", () => {
  expect(readAlerts(file)).toEqual({ notifications: true, badge: true });
  for (const badge of [true, false]) {
    const value = { notifications: false, badge };
    expect(saveAlerts(file, value)).toBe(true);
    expect(readAlerts(file)).toEqual(value);
    expect(readdirSync(dir)).toEqual(["prefs.json"]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(value);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o077).toBe(0);
  }
});

it("rejects extra fields and never re-enables alerts on malformed data", () => {
  for (const value of [null, [], { notifications: "false", badge: true },
    { notifications: false }, { notifications: true, badge: false, account: "test" }]) {
    expect(parseAlerts(value)).toBeUndefined();
  }
  for (const data of ["", "broken", "{}", " ".repeat(256) + '{"notifications":true,"badge":true}']) {
    writeFileSync(file, data);
    expect(readAlerts(file)).toBeUndefined();
  }
  expect(saveAlerts(dir, { notifications: true, badge: true })).toBe(false);
  expect(readdirSync(dir)).toEqual(["prefs.json"]);
});

it.skipIf(process.platform === "win32")("does not read through a link or overwrite its target", () => {
  const target = join(dir, "other");
  const original = '{"notifications":true,"badge":true}';
  writeFileSync(target, original);
  symlinkSync(target, file);
  expect(readAlerts(file)).toBeUndefined();
  expect(saveAlerts(file, { notifications: false, badge: false })).toBe(true);
  expect(readFileSync(target, "utf8")).toBe(original);
});
