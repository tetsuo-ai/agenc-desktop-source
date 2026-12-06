import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  decideDaemonOwnership,
  readDaemonInstanceId,
} from "../src/main/daemon/ownership";

describe("daemon ownership after an autostart", () => {
  it("owns a daemon that appeared where none was recorded", () => {
    expect(decideDaemonOwnership(null, "inst-a")).toBe(true);
  });
  it("does not own the daemon that was already recorded and answered", () => {
    expect(decideDaemonOwnership("inst-a", "inst-a")).toBe(false);
  });
  it("owns a daemon whose identity differs from the recorded one", () => {
    expect(decideDaemonOwnership("inst-a", "inst-b")).toBe(true);
  });
  it("owns the daemon when the connection reports no identity", () => {
    expect(decideDaemonOwnership("inst-a", undefined)).toBe(true);
  });
});

describe("readDaemonInstanceId", () => {
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes) rmSync(home, { recursive: true, force: true });
  });
  it("reads the instance id from daemon-runtime.json", () => {
    const home = mkdtempSync(join(tmpdir(), "agenc-ownership-"));
    homes.push(home);
    writeFileSync(join(home, "daemon-runtime.json"), JSON.stringify({ pid: 1, instanceId: "inst-x" }));
    expect(readDaemonInstanceId(home)).toBe("inst-x");
  });
  it("returns null for a missing or malformed file", () => {
    const home = mkdtempSync(join(tmpdir(), "agenc-ownership-"));
    homes.push(home);
    expect(readDaemonInstanceId(home)).toBeNull();
    writeFileSync(join(home, "daemon-runtime.json"), "{not json");
    expect(readDaemonInstanceId(home)).toBeNull();
    writeFileSync(join(home, "daemon-runtime.json"), JSON.stringify({ pid: 1 }));
    expect(readDaemonInstanceId(home)).toBeNull();
  });
});
