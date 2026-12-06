import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { packagedWallet, walletArguments } from "./pinnedWallet.js";

const { source } = vi.hoisted(() => ({source:'process.stdout.write("pinned")'}));
vi.mock("../../../packaging/wallet-service.json", async () => {
  const {createHash} = await import("node:crypto");
  return {default:{bundle:{bytes:Buffer.byteLength(source),sha256:createHash("sha256").update(source).digest("hex")}}};
});

it("only executes the bytes covered by the wallet pin", () => {
  const dir = mkdtempSync(join(tmpdir(),"wallet-bytes-"));
  const file = join(dir,"wallet.mjs");
  try {
    const sha256 = createHash("sha256").update(source).digest("hex");
    writeFileSync(file,source);
    const entry = packagedWallet(file);
    expect(entry).toEqual({file,kind:"bundle",sha256});
    const args = walletArguments(entry!);
    const run = () => spawnSync(process.execPath,args,{input:"practice unlock",encoding:"utf8"});
    expect(run().stdout).toBe("pinned");
    writeFileSync(file,source.replace("pinned","second"));
    expect(packagedWallet(file)).toBeNull();
    const second = run();
    expect(second.status).not.toBe(0);
    expect(second.stderr).toContain("Wallet bundle verification failed");
    expect(second.stdout).toBe("");
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

it("keeps a previous background wallet away from the new unlock socket", async () => {
  const {unlockSocketPath} = await import("./marketBackground.js");
  const path = join(tmpdir(),"sandbox.sock");
  const current = unlockSocketPath(path,"a".repeat(64));
  expect(current).not.toBe(unlockSocketPath(path,"b".repeat(64)));
  expect(current).not.toBe(unlockSocketPath(path));
  expect(unlockSocketPath(path,"a".repeat(64))).toBe(current);
});
