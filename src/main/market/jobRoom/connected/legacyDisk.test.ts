import { openSync, closeSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { abandonedJobRoom } from "../jobOwner.js";
vi.mock("node:child_process", async original => ({
  ...await original<typeof import("node:child_process")>(),
  spawnSync: () => ({ error:Object.assign(new Error("missing"), {code:"ENOENT"}) }),
}));
it.skipIf(process.platform !== "linux")("keeps an open old disk and reclaims it after close without fuser", () => {
  const root = mkdtempSync(join(tmpdir(), "old-disk-"));
  const file = join(root, "model.raw");
  try {
    writeFileSync(file, "fixture");
    const fd = openSync(file, "r");
    const abandoned = () => abandonedJobRoom("seller-run-aBc123", 1, 2_000_000, root);
    try { expect(abandoned()).toBe(false); } finally {closeSync(fd);}
    expect(abandoned()).toBe(true);
  } finally {rmSync(root,{recursive:true,force:true});}
});
