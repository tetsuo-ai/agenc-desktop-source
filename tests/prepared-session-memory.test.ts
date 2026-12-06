import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PreparedSessionSlot, retiredSessionFile } from "../src/main/preparedSession.js";

// The ids of sessions made ahead and retired, kept in the app's data for the next app run (Core lists a stopped
// session until its daemon restarts). The real file in a temporary folder; no Electron, daemon or model.
let dir: string;
let file: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "prepared-memory-")); file = join(dir, "prepared-sessions.json"); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

type Made = { agentId: string };
async function makeAndRetire(slot: PreparedSessionSlot<Made>, n: number): Promise<void> {
  slot.prepare(`key-${n}`, 1, async (named) => { named([`conv-${n}`, `session_live_${n}`]); return { agentId: `conv-${n}` }; });
  await Promise.resolve();
  await slot.discard();
}

describe("the retired ids of sessions made ahead", () => {
  it("are on disk before the stop is sent, so a quit cut short still keeps them", async () => {
    let onDisk: string[] | null = null;
    const slot = new PreparedSessionSlot<Made>(async () => { onDisk = JSON.parse(readFileSync(file, "utf8")).ids; }, retiredSessionFile(file));
    await makeAndRetire(slot, 1);
    expect(onDisk).toEqual(["conv-1", "session_live_1"]);
  });

  it("are all kept within a run: after 60 retirements the first is still hidden", async () => {
    const slot = new PreparedSessionSlot<Made>(async () => {}, retiredSessionFile(file));
    for (let n = 1; n <= 60; n += 1) await makeAndRetire(slot, n);
    expect(slot.hides("conv-1")).toBe(true);
    expect(slot.hides("session_live_60")).toBe(true);
    expect(new PreparedSessionSlot<Made>(async () => {}, retiredSessionFile(file)).hides("conv-1")).toBe(true);
  });

  it("stay hidden in the next run on the same daemon instance, and are dropped for another one", async () => {
    const first = new PreparedSessionSlot<Made>(async () => {}, retiredSessionFile(file));
    first.daemonInstance("instance-a");
    await makeAndRetire(first, 1);
    const same = new PreparedSessionSlot<Made>(async () => {}, retiredSessionFile(file));
    same.daemonInstance("instance-a");
    expect(same.hides("conv-1")).toBe(true);
    const restarted = new PreparedSessionSlot<Made>(async () => {}, retiredSessionFile(file));
    restarted.daemonInstance("instance-b");
    expect(restarted.hides("conv-1")).toBe(false);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ schemaVersion: 2, instanceId: "instance-b", ids: [] });
  });

  it("keep what this run retired when the daemon restarts during the run (a stop owed to it goes to the new one)", async () => {
    const slot = new PreparedSessionSlot<Made>(async () => {}, retiredSessionFile(file));
    slot.daemonInstance("instance-a");
    await makeAndRetire(slot, 1);
    slot.daemonInstance("instance-b");
    expect(slot.hides("conv-1")).toBe(true);
    const next = new PreparedSessionSlot<Made>(async () => {}, retiredSessionFile(file));
    next.daemonInstance("instance-b");
    expect(next.hides("conv-1")).toBe(true);
  });

  it("never throw from a save the file system refuses", async () => {
    mkdirSync(`${file}.${process.pid}.tmp`);
    const slot = new PreparedSessionSlot<Made>(async () => {}, retiredSessionFile(file));
    expect(() => slot.daemonInstance("instance-a")).not.toThrow();
    await expect(makeAndRetire(slot, 1)).resolves.toBeUndefined();
    expect(slot.hides("conv-1")).toBe(true);
  });

  it("merge with what another app instance kept for the same daemon instance", async () => {
    const one = new PreparedSessionSlot<Made>(async () => {}, retiredSessionFile(file));
    const two = new PreparedSessionSlot<Made>(async () => {}, retiredSessionFile(file));
    one.daemonInstance("instance-a"); two.daemonInstance("instance-a");
    await makeAndRetire(one, 1);
    await makeAndRetire(two, 2);
    const next = new PreparedSessionSlot<Made>(async () => {}, retiredSessionFile(file));
    expect(["conv-1", "conv-2"].map(id => next.hides(id))).toEqual([true, true]);
  });

  it("load as none from a missing or damaged file", () => {
    expect(new PreparedSessionSlot<Made>(async () => {}, retiredSessionFile(file)).hides("conv-1")).toBe(false);
    for (const text of ["", "null", "[]", "5", '{"ids":"conv-1"}', '{"ids":[5,null,""]}', "\u0000\u0001binary"]) {
      writeFileSync(file, text);
      expect(new PreparedSessionSlot<Made>(async () => {}, retiredSessionFile(file)).hides("conv-1")).toBe(false);
    }
  });

  it("are written only by this app, 0600, with no temporary file left", async () => {
    const slot = new PreparedSessionSlot<Made>(async () => {}, retiredSessionFile(file));
    await makeAndRetire(slot, 1);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["prepared-sessions.json"]);
  });
});
