import { deadlineSignal, monotonicMs } from "./jobRoom/claimClock.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { connect, createServer, type TLSSocket } from "node:tls";
import { z } from "zod";
import { deliveryFileProblem } from "../../vendor/agenc-wallet/delivery-files.js";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const address = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
const secret = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
const endpoint = z.object({
  host: z.string().min(1).max(253),
  port: z.number().int().min(1).max(65535),
});
export const roomPair = endpoint
  .extend({
    id: z.string().uuid(),
    secret,
    pin: digest,
    seller: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,128}$/)
      .optional(),
  })
  .strict();
export type RoomPair = z.infer<typeof roomPair>;
const job = z
  .object({
    task: address,
    pin: digest,
    request: z
      .string()
      .min(1)
      .max(256 * 1024),
    remainingMs: z.number().int().min(1).max(15 * 60_000),
    budgetCents: z.number().int().nonnegative().max(1e9),
  })
  .strict();
export type PeerJob = z.infer<typeof job>;
const file = z
  .object({
    name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/),
    sha256: digest,
    body: z.string().max(2 * 1024 * 1024),
  })
  .strict();
const delivery = z
  .object({
    answer: z.string().max(256 * 1024),
    files: z.array(file).max(8),
    costCents: z.number().int().nonnegative(),
    costUsd: z.number().finite().nonnegative().optional(),
  })
  .strict()
  .refine(
    (d) =>
      d.costUsd === undefined || Math.ceil(d.costUsd * 100) === d.costCents,
  );
type Delivery = z.infer<typeof delivery>;
const receipt = z
  .object({
    digest,
    task: address,
    elapsedMs: z.number().int().nonnegative(),
    delivery,
  })
  .strict();
const sha = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");
const jobHash = (j: PeerJob) =>
  sha(JSON.stringify([j.task, j.pin, sha(j.request), j.budgetCents]));
const tls = {
  ciphers: "PSK-AES256-GCM-SHA384",
  minVersion: "TLSv1.2",
  maxVersion: "TLSv1.2",
} as const;
const MAX_MESSAGE = 6 * 1024 * 1024;

/** One bounded frame per authenticated socket. Enforce the deadline even when bytes keep arriving. */
function frame(socket: TLSSocket, timeout: number) {
  return new Promise<unknown>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let count = 0;
    const timeoutId = setTimeout(
      () => socket.destroy(new Error("The room timed out.")),
      timeout,
    );
    const end = () => {
      clearTimeout(timeoutId);
      reject(new Error("The peer disconnected."));
    };
    socket.once("error", end);
    socket.once("close", end);
    socket.on("data", (bytes: Buffer) => {
      count += bytes.length;
      if (count > MAX_MESSAGE) {
        socket.destroy();
        return;
      }
      chunks.push(bytes);
      if (bytes.at(-1) === 10) {
        clearTimeout(timeoutId);
        socket.pause();
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch {
          reject(new Error("The room sent an invalid response."));
        }
      }
    });
  });
}

export function newRoomPair(host: string, port: number, pin: string): RoomPair {
  return roomPair.parse({
    host,
    port,
    pin,
    id: randomUUID(),
    secret: randomBytes(32).toString("base64url"),
  });
}

/** What the paired room returned, checked as the room's own export is: every file one a delivery can carry. */
export function checkedDelivery(input: unknown, budget: number) {
  const data = delivery.parse(input);
  const names = new Set<string>();
  let bytes = 0;
  for (const f of data.files) {
    const body = Buffer.from(f.body, "base64");
    bytes += body.length;
    if (
      f.name.includes("..") ||
      names.has(f.name.toLowerCase()) ||
      body.toString("base64") !== f.body ||
      sha(body) !== f.sha256 ||
      bytes > 2 * 1024 * 1024
    )
      throw new Error("The room returned invalid files.");
    // The buyer's wallet refuses a file of another kind, over 256 KB, or not what its name says: stop it here.
    if (deliveryFileProblem(f.name, body) !== null) throw new Error("The room returned invalid files.");
    names.add(f.name.toLowerCase());
  }
  if (data.costCents > budget)
    throw new Error("The room exceeded the job budget.");
  return data;
}

export const rehearsalBundle = z
  .object({
    manifest: z.string().max(32768),
    proof: z.object({ passed: z.literal(true), digest }),
    files: z
      .array(
        z
          .object({ sha256: digest, body: z.string().max(6 * 1024 * 1024) })
          .strict(),
      )
      .max(14),
  })
  .strict();
export interface PeerService {
  bundle?(): Promise<z.infer<typeof rehearsalBundle>>;
  ready(): Promise<void>;
  run(job: PeerJob, signal: AbortSignal): Promise<Delivery>;
}

export async function servePairedRoom(
  pair: RoomPair,
  receipts: string,
  service: PeerService,
  bind = "127.0.0.1",
) {
  roomPair.parse(pair);
  await mkdir(receipts, { recursive: true, mode: 0o700 });
  const connections = new Set<TLSSocket>();
  let busy = false;
  const server = createServer(
    {
      ...tls,
      handshakeTimeout: 5000,
      pskCallback: (_socket, identity) =>
        identity === pair.id ? Buffer.from(pair.secret, "base64url") : null,
    },
    async (socket) => {
      const connectedAt = monotonicMs();
      connections.add(socket);
      socket.once("close", () => connections.delete(socket));
      try {
        // A PSK handshake authenticates both ends. The peer never receives a wallet or shell credential.
        const input = z
          .discriminatedUnion("action", [
            z.object({ action: z.literal("ready"), pin: digest, clock: z.literal("remaining-ms") }).strict(),
            z.object({ action: z.literal("bundle"), pin: digest }).strict(),
            z.object({ action: z.literal("run"), grant: job }).strict(),
          ])
          .parse(await frame(socket, 5000));
        if ((input.action === "run" ? input.grant.pin : input.pin) !== pair.pin)
          throw new Error();
        if (busy) throw new Error();
        busy = true;
        try {
          if (input.action === "bundle") {
            if (!service.bundle) throw new Error();
            await service.ready();
            const answer =
              JSON.stringify(rehearsalBundle.parse(await service.bundle())) +
              "\n";
            if (Buffer.byteLength(answer) > MAX_MESSAGE) throw new Error();
            socket.end(answer);
            return;
          }
          if (input.action === "ready") {
            await service.ready();
            socket.end(JSON.stringify({ ready: true, pin: pair.pin, clock: "remaining-ms" }) + "\n");
            return;
          }
          const grant = input.grant;
          const cutoff = connectedAt + grant.remainingMs;
          if (monotonicMs() >= cutoff) throw new Error();
          const hash = jobHash(grant);
          const record = join(receipts, sha(pair.id + grant.task) + ".json");
          let existing: string | null = null;
          try {
            existing = await readFile(record, "utf8");
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
          }
          if (existing !== null) {
            const saved = receipt.parse(JSON.parse(existing));
            if (saved.digest !== hash || monotonicMs() >= cutoff) throw new Error();
            socket.end(JSON.stringify(saved) + "\n");
            return;
          }
          await service.ready();
          const remaining = Math.floor(cutoff - monotonicMs());
          if (remaining < 1) throw new Error();
          // An interrupted computation leaves an explicit pending receipt; a retry cannot run it twice.
          const reserved = await open(record, "wx", 0o600);
          try {
            await reserved.writeFile(
              JSON.stringify({ pending: true, digest: hash }),
            );
            await reserved.sync();
          } finally {
            await reserved.close();
          }
          const started = monotonicMs();
          const disconnected = new AbortController();
          socket.once("close", () => disconnected.abort());
          if (socket.destroyed) disconnected.abort();
          const executionMs = Math.floor(cutoff - started);
          if (executionMs < 1) throw new Error();
          const signal = deadlineSignal(cutoff,disconnected.signal);
          signal.throwIfAborted();
          const result = checkedDelivery(
            await service.run(grant, signal),
            grant.budgetCents,
          );
          signal.throwIfAborted();
          if (monotonicMs() >= cutoff) throw new Error();
          const saved = receipt.parse({
            task: grant.task,
            digest: hash,
            elapsedMs: Math.floor(monotonicMs() - started),
            delivery: result,
          });
          const bytes = JSON.stringify(saved) + "\n";
          if (Buffer.byteLength(bytes) > MAX_MESSAGE) throw new Error();
          const temporary = record + "." + randomUUID();
          const out = await open(temporary, "wx", 0o600);
          try {
            await out.writeFile(bytes);
            await out.sync();
          } finally {
            await out.close();
          }
          await rename(temporary, record);
          socket.end(bytes);
        } finally {
          busy = false;
        }
      } catch {
        socket.end(
          '{"error":"The approved room is unavailable, busy, or has an unfinished receipt."}\n',
        );
      }
    },
  );
  server.maxConnections = 8;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(pair.port, bind, resolve);
  });
  return async () => {
    for (const socket of connections) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
}

type RoomRequest =
  | { action: "bundle"; pin: string }
  | { action: "ready"; pin: string; clock: "remaining-ms" }
  | { action: "run"; grant: PeerJob };

async function requestRoom(pair: RoomPair, input: RoomRequest, timeout: number, cutoff = monotonicMs() + timeout) {
  const socket = connect({
    ...tls,
    host: pair.host,
    port: pair.port,
    rejectUnauthorized: false,
    pskCallback: () => ({
      identity: pair.id,
      psk: Buffer.from(pair.secret, "base64url"),
    }),
  });
  const closed = new AbortController();
  const stop = deadlineSignal(cutoff,closed.signal);
  const expire = () => socket.destroy(new Error("The room timed out."));
  stop.addEventListener("abort",expire,{once:true});
  try {
    const answer = frame(socket, timeout);
    socket.once("secureConnect", () => {
      const remainingMs = Math.floor(cutoff - monotonicMs());
      if (remainingMs < 1) {
        socket.destroy(new Error("The room timed out."));
        return;
      }
      const message = input.action === "run"
        ? { action: "run", grant: { ...input.grant, remainingMs } }
        : input;
      socket.write(JSON.stringify(message) + "\n");
    });
    const response = await answer;
    if (monotonicMs() >= cutoff) throw new Error("The room timed out.");
    return response;
  } finally {
    stop.removeEventListener("abort",expire); closed.abort();
    socket.destroy();
  }
}
export async function pairedBundle(pair: RoomPair) {
  return rehearsalBundle.parse(
    await requestRoom(
      roomPair.parse(pair),
      { action: "bundle", pin: pair.pin },
      90_000,
    ),
  );
}
export async function callPairedRoom(pair: RoomPair, work?: PeerJob, cutoff?: number) {
  roomPair.parse(pair);
  if (work) job.parse(work);
  const value = await requestRoom(
    pair,
    work ? { action: "run", grant: work } : { action: "ready", pin: pair.pin, clock: "remaining-ms" },
    work?.remainingMs ?? 90_000, cutoff,
  );
  if (!work) {
    z.object({ ready: z.literal(true), pin: z.literal(pair.pin), clock: z.literal("remaining-ms") }).parse(value);
    return null;
  }
  const answer = receipt.parse(value);
  if (answer.task !== work.task || answer.digest !== jobHash(work))
    throw new Error("The receipt belongs to another job.");
  checkedDelivery(answer.delivery, work.budgetCents);
  return answer;
}
