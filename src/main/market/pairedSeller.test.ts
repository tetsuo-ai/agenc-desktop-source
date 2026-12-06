import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { readPairedSeller, verifyPairedSeller } from "./pairedSeller.js";

const pin = "cd".repeat(32);
const pair = { host: "peer.example", port: 7443, id: "4f1c2a8e-7b9d-4c3e-9a1f-2b3c4d5e6f70", secret: "s".repeat(43), pin, seller: "seller_paired" };
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it("waits on the peer only for the paired seller", async () => {
  const call = vi.fn(async () => { throw new Error("offline"); });
  await expect(verifyPairedSeller(pair, "seller_local", undefined, call)).resolves.toBeUndefined();
  await expect(verifyPairedSeller(pair, "seller_local", "ef".repeat(32), call)).resolves.toBeUndefined();
  expect(call).not.toHaveBeenCalled();
  await expect(verifyPairedSeller(pair, "seller_paired", pin, call)).rejects.toThrow("offline");
  await expect(verifyPairedSeller(pair, "seller_paired", "ef".repeat(32), call)).rejects.toThrow(/changed/);
  expect(call).toHaveBeenCalledTimes(1);
});

it("with no known agent, waits only for a step naming the paired version", async () => {
  const call = vi.fn(async () => undefined);
  await verifyPairedSeller(pair, undefined, undefined, call);
  await verifyPairedSeller(pair, undefined, "ef".repeat(32), call);
  expect(call).not.toHaveBeenCalled();
  await verifyPairedSeller(pair, undefined, pin, call);
  expect(call).toHaveBeenCalledTimes(1);
  await verifyPairedSeller(null, "seller_paired", pin, call);
  expect(call).toHaveBeenCalledTimes(1);
});

it("reads a paired seller and ignores a pair without one", () => {
  const dir = mkdtempSync(join(tmpdir(), "paired-seller-"));
  dirs.push(dir);
  const file = join(dir, "profile.json");
  writeFileSync(file, JSON.stringify(pair));
  expect(readPairedSeller(file)).toEqual(pair);
  const { seller, ...unbound } = pair;
  writeFileSync(file, JSON.stringify(unbound));
  expect(readPairedSeller(file)).toBeNull();
  writeFileSync(file, "{");
  expect(readPairedSeller(file)).toBeNull();
  expect(readPairedSeller(null)).toBeNull();
  expect(seller).toBe("seller_paired");
});
