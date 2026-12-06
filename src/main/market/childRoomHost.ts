// The one path a job room's supplier hire (track G's request_supplier) reaches.
// The grant always comes from the authenticated live room, never from what the
// room sent. Policy, refresh, consent and decisions stay with the owner in Market.
import type { ReadRoomLaunch } from "./roomLaunch.js";
import { monotonicMs } from "./jobRoom/bootClock.js";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { dirname } from "node:path";
import type { ChildHireMethods, ChildRoomGrant } from "../../vendor/agenc-wallet/child-hire.js";

export const ROOM_CHILD_METHODS = ["child.request", "child.timeline", "child.delivery", "child.part", "child.imported"] as const;
export type RoomChildMethod = (typeof ROOM_CHILD_METHODS)[number];
type Params<M extends keyof ChildHireMethods> = ChildHireMethods[M]["params"];
type Result<M extends keyof ChildHireMethods> = ChildHireMethods[M]["result"];

/** An owner-channel call that throws the wallet's refusal. */
export type ChildOwnerCall = <M extends keyof ChildHireMethods>(method: M, params: Params<M>) => Promise<Result<M>>;

const sameGrant = (a: unknown, b: ChildRoomGrant) =>
  !!a && typeof a === "object" &&
  (["parentTask", "sellerAgentId", "claimedAt", "roomId"] as const).every((key) => (a as Record<string, unknown>)[key] === b[key]);

/**
 * A room-scoped child call. `liveGrant` resolves the grant from the
 * authenticated live room on every call, including after a reconnect.
 */
export function scopedChildCall(owner: ChildOwnerCall, liveGrant: () => Promise<ChildRoomGrant>) {
  return async <M extends RoomChildMethod>(method: M, params: Params<M>): Promise<Result<M>> => {
    if (!(ROOM_CHILD_METHODS as readonly string[]).includes(method)) {
      throw new Error("Only the owner can change supplier settings or decisions in Market.");
    }
    const grant = await liveGrant();
    if (method === "child.timeline") {
      if ((params as Params<"child.timeline">).parentTask !== grant.parentTask) throw new Error("The supplier request belongs to another room.");
      return owner(method, params);
    }
    if (!sameGrant((params as { grant?: unknown }).grant, grant)) throw new Error("The supplier request belongs to another room.");
    return owner(method, { ...params, grant } as Params<M>);
  };
}

// ---------------------------------------------------------------------------
// The bound room host: the socket a running job room program reaches Market on.
//
// Authenticate the socket peer before reserving the claim. Bind its wallet-issued
// agent and task to the live registration and claim time. Recheck both the claim
// and the launch deadline on every supplier call.

/** Beside the per-agent rooms (`<market-jobs>/<agent>`), where the room program finds it. */
export const ROOM_HOST_SOCKET = ".room-host.sock";

/** The wallet's verified facts about a live parent claim. */
export interface RoomClaim {
  task: string;
  agentId: string;
  /** Unix seconds, as the claim account holds it. */
  claimedAt: string;
  workerRegistration: string;
}

/** One stable room per claim: a new claim of the same task needs a new room. */
export function liveRoomGrant(claim: RoomClaim): ChildRoomGrant {
  const roomId = createHash("sha256")
    .update(JSON.stringify(["agenc.child-room.v1", claim.task, claim.workerRegistration, claim.claimedAt, claim.agentId]))
    .digest("hex");
  return { parentTask: claim.task, sellerAgentId: claim.agentId, claimedAt: claim.claimedAt, roomId };
}

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const AGENT = /^[A-Za-z0-9_-]{1,64}$/;

type JobsCall = (method: "jobs.list" | "jobs.get", params: unknown) => Promise<unknown>;

/** The seller's working job for this task, with the claim the wallet read from the chain. */
export async function readRoomClaim(call: JobsCall, agentId: string, task: string): Promise<RoomClaim | null> {
  const { jobs } = (await call("jobs.list", { role: "working", agentId, limit: 50 })) as { jobs: import("../../vendor/agenc-wallet/types.js").JobView[] };
  const listed = jobs.find((job) => job.task === task && job.agentId === agentId && job.role === "working");
  if (!listed) return null;
  const { job } = (await call("jobs.get", { jobId: listed.id })) as { job: import("../../vendor/agenc-wallet/types.js").JobView };
  const parties = job.parties;
  if (job.task !== task || job.agentId !== agentId || job.role !== "working" || job.status !== "working" ||
      !parties?.workerRegistration || !parties.claimedAt || !Number.isSafeInteger(parties.claimedAt / 1000)) return null;
  return { task, agentId, claimedAt: String(parties.claimedAt / 1000), workerRegistration: parties.workerRegistration };
}

export interface ChildRoomServer {
  readonly path: string;
  close(): Promise<void>;
}

/**
 * Serve job rooms. `scoped(liveGrant)` is MarketHost.childRoomCall: request,
 * timeline, delivery, part and imported only; policy, refresh, consent and
 * decisions stay on the owner channel in Market.
 */
export async function serveChildRooms(options: {
  path: string;
  readLaunch?: ReadRoomLaunch;
  readClaim(agentId: string, task: string): Promise<RoomClaim | null>;
  scoped(liveGrant: () => Promise<ChildRoomGrant>): <M extends RoomChildMethod>(method: M, params: Params<M>) => Promise<Result<M>>;
  log?(line: string): void;
}): Promise<ChildRoomServer> {
  mkdirSync(dirname(options.path), { recursive: true, mode: 0o700 });
  // Also when the folder was already there with wider permissions.
  chmodSync(dirname(options.path), 0o700);
  rmSync(options.path, { force: true });
  const bound = new Map<string, Socket>();
  const server: Server = createServer((socket) => {
    let key: string | null = null;
    let call: ReturnType<typeof options.scoped> | null = null;
    let grant: () => Promise<ChildRoomGrant> = async () => { throw new Error("Bind the room first."); };
    let buffered = "";
    let queue = Promise.resolve();
    const send = (value: unknown) => { if (!socket.destroyed) socket.write(JSON.stringify(value) + "\n"); };
    const handle = async (line: string) => {
      let message: { id?: unknown; bind?: { agent?: unknown; task?: unknown }; method?: unknown; params?: unknown };
      try { message = JSON.parse(line); } catch { socket.destroy(); return; }
      const id = message.id;
      try {
        if (message.bind) {
          const { agent, task } = message.bind;
          if (key !== null || typeof agent !== "string" || !AGENT.test(agent) || typeof task !== "string" || !BASE58.test(task))
            throw new Error("This room is already bound or names no claim.");
          const launch = await options.readLaunch?.(socket);
          if (!launch || "check" in launch || launch.agent !== agent || launch.task !== task || launch.deadline <= monotonicMs())
            throw new Error("This connection does not own the claim.");
          const claimKey = agent + "\n" + task;
          if (bound.has(claimKey)) throw new Error("Another room is already bound to this job.");
          const claim = await options.readClaim(agent, task);
          if (!claim || socket.destroyed || launch.deadline <= monotonicMs()) throw new Error("This job has no live claim for the room.");
          if (bound.has(claimKey)) throw new Error("Another room is already bound to this job.");
          key = claimKey;
          bound.set(claimKey, socket);
          const first = liveRoomGrant(claim);
          // The live room's grant, read again on every call: a changed claim is another room.
          grant = async () => {
            const now = await options.readClaim(agent, task);
            const live = now && liveRoomGrant(now);
            if (launch.deadline <= monotonicMs() || !live || live.roomId !== first.roomId) throw new Error("The supplier request belongs to another room.");
            return live;
          };
          call = options.scoped(grant);
          send({ id, ok: true, result: first });
          return;
        }
        if (!call) throw new Error("Bind the room first.");
        if (message.method === "grant") { send({ id, ok: true, result: await grant() }); return; }
        if (typeof message.method !== "string" || !(ROOM_CHILD_METHODS as readonly string[]).includes(message.method))
          throw new Error("Only the owner can change supplier settings or decisions in Market.");
        send({ id, ok: true, result: await call(message.method as RoomChildMethod, message.params as never) });
      } catch (error) {
        const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code: unknown }).code) : undefined;
        send({ id, ok: false, error: { message: error instanceof Error ? error.message.slice(0, 300) : "The room call failed.", ...(code && { code }) } });
      }
    };
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffered += chunk;
      if (buffered.length > 1024 * 1024) { socket.destroy(); return; }
      let newline;
      while ((newline = buffered.indexOf("\n")) !== -1) {
        const line = buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        // One call at a time per room, in order.
        queue = queue.then(() => handle(line)).catch(() => {});
      }
    });
    const release = () => { if (key !== null && bound.get(key) === socket) bound.delete(key); };
    socket.on("close", release);
    socket.on("error", () => socket.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    // The socket file is made inside this call: owner-only from its first moment, not only after the chmod below.
    const before = process.umask(0o177);
    try { server.listen(options.path, () => { server.off("error", reject); resolve(); }); }
    finally { process.umask(before); }
  });
  chmodSync(options.path, 0o600);
  options.log?.("job rooms can reach Market for supplier hires");
  return {
    path: options.path,
    close: () => new Promise<void>((resolve) => {
      for (const socket of bound.values()) socket.destroy();
      server.close(() => resolve());
      rmSync(options.path, { force: true });
    }),
  };
}
