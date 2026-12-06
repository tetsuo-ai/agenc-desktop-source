import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { ChildHireView } from "../../../vendor/agenc-wallet/child-hire.js";
import { liveRoomGrant } from "../childRoomHost.js";
import { RoomSupplier, type RoomHostLink } from "./childRoomClient.js";

const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
const grant = liveRoomGrant({ task: "T".repeat(43), agentId: "agent_1", claimedAt: "1700000000", workerRegistration: "W".repeat(43) });
const bytes = Buffer.from("fresh supplier sample\n");
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "supplier-")); dirs.push(d); return d; };

/** Market's bound room host as the room sees it: one funded child that delivers sample.txt. */
function market() {
  let phase = "approval";
  const view = () => ({
    parent: { task: grant.parentTask, status: "working" }, child: { task: "child", status: phase === "approval" ? "waiting" : "delivered" },
    phase, sellerAgentId: grant.sellerAgentId, purchaseKey: "key", cutoff: 0, importReceipt: phase === "imported" ? "receipt" : null,
  }) as unknown as ChildHireView;
  const calls: string[] = [];
  const link: RoomHostLink = {
    call: vi.fn(async (method: string, params?: unknown) => {
      calls.push(method);
      const p = params as { part?: string; offset?: number };
      if (method === "grant") return grant;
      if (method === "child.request") return view();
      if (method === "child.timeline") return view();
      if (method === "child.delivery") return { ...grant, childTask: "child", purchaseKey: "key", receipt: "receipt", round: 1, deliveryHash: "d".repeat(64),
        textBytes: 0, files: [{ name: "sample.txt", bytes: bytes.length, sha256: sha(bytes) }] };
      if (method === "child.part") return { base64: bytes.subarray(p.offset).toString("base64"), total: p.part === "text" ? 0 : bytes.length };
      if (method === "child.imported") { phase = "imported"; return { imported: true }; }
      throw new Error("unexpected " + method);
    }) as never,
    close() {},
  };
  return { link, calls, deliver: () => { phase = "funded"; } };
}

it("parks on request, mounts the verified bytes read-only, and resumes the job exactly once", async () => {
  const records = temp(), host = market();
  const supplier = new RoomSupplier(host.link, records, 10);
  const asked = await supplier.hooks.request({ listing: "L".repeat(43), brief: "Make sample.txt", outputs: ["sample.txt"] });
  expect(asked.phase).toBe("approval");
  expect(supplier.parked).toBe(true);
  // The room only ever names its listing, brief and outputs: the grant is Market's.
  expect(host.link.call).toHaveBeenCalledWith("child.request", { grant, request: { listing: "L".repeat(43), brief: "Make sample.txt", outputs: ["sample.txt"] } });
  setTimeout(host.deliver, 30);
  const next = await supplier.waitForContinuation(() => 600);
  expect(next?.prompt).toMatch(/read-only: sample.txt/);
  expect(host.calls).toContain("child.imported");
  // The disk is B's private format: the guest's own importer verifies it and makes the file read-only.
  const dir = temp();
  writeFileSync(join(dir, "disk"), next!.disk!.image);
  mkdirSync(join(dir, "inbox"));
  const line = execFileSync("python3", ["-I", resolve("src/main/market/jobRoom/guest/inbox.py"), join(dir, "disk"), join(dir, "inbox")], { encoding: "utf8" });
  await next!.disk!.acknowledge(line.trim());
  expect(readFileSync(join(dir, "inbox", "sample.txt"))).toEqual(bytes);
  expect(statSync(join(dir, "inbox", "sample.txt")).mode & 0o222).toBe(0);
  // Once continued, the same room never continues again.
  expect(supplier.continued).toBe(true);
  expect(await supplier.waitForContinuation(() => 600)).toBeNull();
  // A restarted room program for the same claim cannot spend the continuation a second time.
  const again = new RoomSupplier(host.link, records, 10);
  await expect(again.hooks.resume()).rejects.toThrow(/already resumed/);
});

it("goes on without the supplier when the hire does not go ahead, and gives up without time", async () => {
  const records = temp(), host = market();
  (host.link.call as ReturnType<typeof vi.fn>).mockImplementation(async (method: string) => {
    if (method === "grant") return grant;
    throw Object.assign(new Error("Absent"), { code: "NOT_FOUND" });
  });
  expect((await new RoomSupplier(host.link, records, 10).waitForContinuation(() => 600))?.prompt).toMatch(/did not go ahead/);
  expect(await new RoomSupplier(market().link, temp(), 10).waitForContinuation(() => 10)).toBeNull();
});
