import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createUpdaterLog, trimUpdaterLog } from "../src/main/updateLog.js";

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

describe("updater log", () => {
  it("appends timestamped single-line entries in order", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agenc-update-log-")); dirs.push(dir);
    const file = join(dir, "updates.log");
    let tick = 0;
    const log = createUpdaterLog(file, () => new Date(1_700_000_000_000 + tick++ * 1000));
    log.info("armed");
    log.warn("offer refused:\n  bad\tsignature");
    log.error("x".repeat(5000));
    await log.flush();
    const lines = (await readFile(file, "utf8")).trimEnd().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe("2023-11-14T22:13:20.000Z info armed");
    expect(lines[1]).toBe("2023-11-14T22:13:21.000Z warn offer refused: bad signature");
    expect(lines[2].length).toBeLessThan(2100);
  });

  it("keeps only the tail of an oversized log and survives a missing file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agenc-update-log-")); dirs.push(dir);
    const file = join(dir, "updates.log");
    await writeFile(file, `${"old line\n".repeat(300_000)}last line\n`);
    await trimUpdaterLog(file);
    const content = await readFile(file, "utf8");
    expect(content.length).toBeLessThanOrEqual(512 * 1024);
    expect(content.startsWith("old line\n")).toBe(true);
    expect(content.endsWith("last line\n")).toBe(true);
    await expect(trimUpdaterLog(join(dir, "missing.log"))).resolves.toBeUndefined();
    const log = createUpdaterLog(join(dir, "nested-missing-dir", "updates.log"));
    log.info("dropped, not thrown");
    await expect(log.flush()).resolves.toBeUndefined();
  });
});
