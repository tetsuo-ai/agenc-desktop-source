import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readRoomReviewInputs } from "./reviewInputs.js";

import { inboxImage } from "./room.js";

let scratch: string;
let dir: string;
beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "review-inputs-"));
  dir = join(scratch, "inputs");
  await mkdir(dir);
});
afterEach(async () => { await rm(scratch, { recursive: true, force: true }); });

it("hands the room the exact bytes from the current job", async () => {
  await writeFile(join(dir, "brief.txt"), "Revised inputs");
  const files = await readRoomReviewInputs(scratch);
  expect(files).toEqual([{ name: "brief.txt", bytes: Buffer.from("Revised inputs") }]);
  const guestDisk = inboxImage(files);
  expect(guestDisk.subarray(512, 525).toString()).toBe("brief.txt 14\n");
  expect(guestDisk.subarray(1024, 1038).toString()).toBe("Revised inputs");
});
it("refuses linked input files and linked input directories", async () => {
  await symlink(join(scratch, "elsewhere"), join(dir, "brief.txt"));
  await expect(readRoomReviewInputs(scratch)).rejects.toThrow();
  await rm(dir, { recursive: true });
  await symlink(scratch, dir);
  await expect(readRoomReviewInputs(scratch)).rejects.toThrow();
});
it("refuses mislabeled and oversized inputs", async () => {
  await writeFile(join(dir, "picture.png"), "text");
  await expect(readRoomReviewInputs(scratch)).rejects.toThrow();
  await rm(join(dir, "picture.png"));
  await writeFile(join(dir, "brief.txt"), Buffer.alloc(256 * 1024 + 1));
  await expect(readRoomReviewInputs(scratch)).rejects.toThrow();
});
