import { createServer } from "node:net";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { callPairedRoom, newRoomPair, servePairedRoom } from "./pairedRoom.js";
import { peerCommand, peerProfile, savePeerProfile } from "./peerExecutor.js";
import { PortableOffers } from "./portableOffer.js";
import { monotonicMs } from "./jobRoom/claimClock.js";

async function port() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const n = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return n;
}

describe("paired rooms", () => {
  it("accounts once for a measured run across local reservations and sends just the verified customer request", async () => {
    const directory = await mkdtemp(join(tmpdir(), "peer-usage-"));
    const peers = join(directory, "peers"),
      task = "1".repeat(32);
    const pair = {
      ...newRoomPair("127.0.0.1", await port(), "a".repeat(64)),
      seller: "fixture",
    };
    const usage = join(directory, "earn", "fixture", "service-usage", task);
    const service = {
      ready: async () => {},
      run: vi.fn(async () => ({
        answer: "done",
        files: [],
        costUsd: 0.012,
        costCents: 2,
      })),
    };
    const stop = await servePairedRoom(
      pair,
      join(directory, "peer-receipts"),
      service,
    );
    try {
      await savePeerProfile(peers, pair);
      await mkdir(usage, { recursive: true });
      const path = peerProfile(peers),
        deadline = "boot:" + (monotonicMs() + 300_000);
      const invoke = (receipt: string, outputs?: {requiredFiles:string[];allowTextOnly:boolean}) =>
        peerCommand("peer-job", [
          path,
          task,
          pair.pin,
          deadline,
          "3",
          "",
          "",
          "external",
          JSON.stringify({
            task,
            pin: { digest: pair.pin },
            request: "Customer text",
            receipt, outputs,
          }),
          "worker prompt",
        ]);
      await expect(
        invoke(join(directory, "untrusted.receipt")),
      ).rejects.toThrow("reservation");
      expect(service.run).not.toHaveBeenCalled();
      for (const expected of [0.012, 0]) {
        const id = randomUUID(),
          file = join(usage, id + ".receipt");
        await writeFile(join(usage, id + ".reserve"), "3");
        expect(await invoke(file)).toBe(0);
        expect(JSON.parse(await readFile(file, "utf8")).costUsd).toBe(expected);
      }
      const miss = randomUUID();
      await writeFile(join(usage,miss+".reserve"),"3");
      await expect(invoke(join(usage,miss+".receipt"),{requiredFiles:["chart.csv"],allowTextOnly:false})).rejects.toThrow(/output|file/i);
      expect(service.run).toHaveBeenCalledTimes(1);
      expect(service.run).toHaveBeenCalledWith(
        expect.objectContaining({
          request: "Customer text",
          task,
          budgetCents: 3,
        }),
        expect.any(AbortSignal),
      );
    } finally {
      await stop();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("binds a verified service, refuses another peer and recovers the same authenticated delivery after restart", async () => {
    const directory = await mkdtemp(join(tmpdir(), "room-peer-"));
    const pair = newRoomPair("127.0.0.1", await port(), "a".repeat(64));
    const service = {
      ready: vi.fn(async () => {}),
      run: vi.fn(async () => ({ answer: "Ready", files: [], costCents: 0 })),
    };
    let stop = await servePairedRoom(pair, directory, service);
    try {
      const job = {
        task: "1".repeat(32),
        pin: pair.pin,
        request: "Plain text",
        budgetCents: 1,
        remainingMs: 60_000,
      };
      await expect(
        callPairedRoom({
          ...pair,
          secret: randomBytes(32).toString("base64url"),
        }),
      ).rejects.toThrow();
      await expect(
        callPairedRoom({ ...pair, pin: "b".repeat(64) }),
      ).rejects.toThrow();
      await expect(
        callPairedRoom(pair, { ...job, remainingMs: 0 }),
      ).rejects.toThrow();
      expect(service.run).not.toHaveBeenCalled();
      expect(await callPairedRoom(pair)).toBeNull();
      // Different computers can disagree about the date. A grant needs only its remaining time.
      const wall = vi.spyOn(Date, "now").mockImplementation(() => { throw new Error("Unexpected wall clock"); });
      const a = await callPairedRoom(pair, job).finally(() => wall.mockRestore());
      await stop();
      stop = await servePairedRoom(pair, directory, service);
      expect(await callPairedRoom(pair, job)).toEqual(a);
      await expect(
        callPairedRoom(pair, { ...job, request: "Different terms" }),
      ).rejects.toThrow();
      expect(service.run).toHaveBeenCalledTimes(1);
    } finally {
      await stop();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("closes an active paired job when its remaining claim time runs out", async () => {
    const directory = await mkdtemp(join(tmpdir(), "peer-cutoff-"));
    const pair = newRoomPair("127.0.0.1", await port(), "a".repeat(64));
    let observeStop!: () => void;
    const stopped = new Promise<void>((resolve) => { observeStop = resolve; });
    const run = vi.fn(async (_job: unknown, signal: AbortSignal) => {
      if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      observeStop();
      throw new Error("Stopped at the claim deadline.");
    });
    const close = await servePairedRoom(pair, directory, { ready: async () => {}, run });
    try {
      await expect(callPairedRoom(pair, {
        task: "1".repeat(32), pin: pair.pin, request: "Plain text", remainingMs: 350, budgetCents: 1,
      })).rejects.toThrow();
      await stopped;
      expect(run).toHaveBeenCalledOnce();
    } finally {
      await close();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("returns a portable path, imports after restart and scopes local IDs to the original payer", async () => {
    const directory = await mkdtemp(join(tmpdir(), "portable-offer-"));
    try {
      const book = new PortableOffers(directory);
      const terms = {
        name: "Revision",
        description: "Review the public text.",
        price_lamports: "300",
        outputs: ["Edited text"],
      };
      const result = book.save("sandbox", "a", terms);
      expect(result.draft_path).toContain(result.draft_id);
      expect(
        new PortableOffers(directory).read("sandbox", "a", result.draft_id),
      ).toEqual(terms);
      expect(() => book.read("sandbox", "b", result.draft_id)).toThrow();
      expect(() => book.read("sandbox", "a", "../private")).toThrow();
      expect(() =>
        book.import({ version: 1, terms: { ...terms, wallet: "x" } }),
      ).toThrow();
      expect(book.import(result.draft)).toEqual(terms);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

it("refuses a replacement peer at the same profile path before dispatch",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"paired-identity-"));
  try {
    const old=newRoomPair("127.0.0.1",await port(),"a".repeat(64));
    const next=newRoomPair("127.0.0.1",await port(),old.pin);
    await writeFile(peerProfile(dir), JSON.stringify({...next,seller:"seller"}), {mode:0o600});
    await expect(peerCommand("peer-ready",[peerProfile(dir),"pair:"+old.id])).rejects.toThrow("The paired executor changed.");
  } finally {await rm(dir,{recursive:true,force:true});}
});
