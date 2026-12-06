import { roomLaunch } from "../../../tests/fixtures/roomLaunch.js";
// The bound room host: only the room bound to a live claim reaches the supplier hire.
import { mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { liveRoomGrant, readRoomClaim, ROOM_HOST_SOCKET, scopedChildCall, serveChildRooms, type RoomClaim } from "./childRoomHost.js";

const task = "T".repeat(43);
const claim: RoomClaim = { task, agentId: "agent_1", claimedAt: "1700000000", workerRegistration: "W".repeat(43) };
const request = { listing: "L".repeat(43), brief: "Make sample.txt", outputs: ["sample.txt"] };
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function client(path: string) {
  const socket = connect(path);
  let n = 0, buffered = "";
  const waiting = new Map<number, (v: { ok: boolean; result?: unknown; error?: { message: string } }) => void>();
  socket.setEncoding("utf8");
  socket.on("data", (c: string) => {
    buffered += c;
    let i;
    while ((i = buffered.indexOf("\n")) !== -1) { const m = JSON.parse(buffered.slice(0, i)); buffered = buffered.slice(i + 1); waiting.get(m.id)?.(m); }
  });
  const send = (body: object) => new Promise<{ ok: boolean; result?: unknown; error?: { message: string } }>((resolve) => {
    const id = ++n; waiting.set(id, resolve); socket.write(JSON.stringify({ id, ...body }) + "\n");
  });
  return { send, close: () => socket.destroy() };
}

async function setup(live: () => RoomClaim | null = () => claim, launch: () => ReturnType<typeof roomLaunch> | null = () => roomLaunch()) {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "rh-"));
  dirs.push(dir);
  // A funded child per purchase key, as the wallet keeps one per key.
  const children = new Map<string, string>();
  const owner = vi.fn(async (method: string, params: { request?: typeof request }) => {
    if (method !== "child.request") return { phase: "approval" } as never;
    const key = JSON.stringify(params.request);
    if (!children.has(key)) children.set(key, "child-" + children.size);
    return { phase: "funded", purchaseKey: key, child: { task: children.get(key) } } as never;
  });
  const server = await serveChildRooms({
    path: join(dir, ROOM_HOST_SOCKET),
    readLaunch: async () => launch(),
    readClaim: async (agent, t) => { const c = live(); return c && c.agentId === agent && c.task === t ? c : null; },
    scoped: (grant) => scopedChildCall(owner as never, grant),
  });
  return { server, owner, children };
}

it("derives the grant from the wallet's verified claim and binds one room per claim", async () => {
  const { server, owner } = await setup();
  const room = client(server.path);
  expect((await room.send({ method: "child.request", params: { grant: liveRoomGrant(claim), request } })).ok).toBe(false);
  expect((await room.send({ bind: { agent: "agent_2", task } })).ok).toBe(false);
  const bound = await room.send({ bind: { agent: "agent_1", task } });
  expect(bound.result).toEqual(liveRoomGrant(claim));
  // Another caller for the same claim is not the bound room.
  const other = client(server.path);
  expect((await other.send({ bind: { agent: "agent_1", task } })).error?.message).toMatch(/already bound/);
  expect((await other.send({ method: "child.request", params: { grant: liveRoomGrant(claim), request } })).ok).toBe(false);
  // A grant the room makes up is refused; owner methods never pass.
  expect((await room.send({ method: "child.request", params: { grant: { ...liveRoomGrant(claim), roomId: "f".repeat(64) }, request } })).ok).toBe(false);
  expect((await room.send({ method: "child.decide", params: {} })).error?.message).toMatch(/owner/);
  expect(owner).not.toHaveBeenCalled();
  room.close(); other.close();
  await server.close();
});

it("refuses the first caller without reserving the named claim", async () => {
  let launch: ReturnType<typeof roomLaunch> | null = null;
  const { server } = await setup(() => claim, () => launch);
  const first = client(server.path);
  const room = client(server.path);
  try {
    const bind = { bind: { agent: "agent_1", task } };
    expect((await first.send(bind)).ok).toBe(false);
    launch = { ...roomLaunch(), task: "X".repeat(43) };
    expect((await first.send(bind)).ok).toBe(false);
    launch = roomLaunch();
    expect((await room.send(bind)).result).toEqual(liveRoomGrant(claim));
  } finally { first.close(); room.close(); await server.close(); }
});

it("gives one funded child for repeated requests from the bound room", async () => {
  const { server, children } = await setup();
  const room = client(server.path);
  const grant = (await room.send({ bind: { agent: "agent_1", task } })).result;
  const a = await room.send({ method: "child.request", params: { grant, request } });
  const b = await room.send({ method: "child.request", params: { grant, request } });
  expect(a.ok && b.ok).toBe(true);
  expect((a.result as { child: { task: string } }).child.task).toBe((b.result as { child: { task: string } }).child.task);
  expect(children.size).toBe(1);
  room.close();
  await server.close();
});

it("refuses a room whose claim changed after it bound", async () => {
  let live: RoomClaim | null = claim;
  const { server, owner } = await setup(() => live);
  const room = client(server.path);
  const grant = (await room.send({ bind: { agent: "agent_1", task } })).result;
  live = { ...claim, claimedAt: "1700000999" };
  expect((await room.send({ method: "child.request", params: { grant, request } })).error?.message).toMatch(/another room/);
  expect(owner).not.toHaveBeenCalled();
  room.close();
  await server.close();
});

it("reads the claim from the seller's own working job", async () => {
  const call = vi.fn(async (method: string) => method === "jobs.list"
    ? { jobs: [{ id: "j1", task, agentId: "agent_1", role: "working" }] }
    : { job: { id: "j1", task, agentId: "agent_1", role: "working", status: "working", parties: { workerRegistration: claim.workerRegistration, claimedAt: 1700000000000 } } });
  expect(await readRoomClaim(call as never, "agent_1", task)).toEqual(claim);
  expect(await readRoomClaim(call as never, "agent_1", "X".repeat(43))).toBeNull();
});

it("keeps the room host socket and its folder owner-only, also in a folder that was open before", async () => {
  const { chmodSync, statSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "rh-"));
  dirs.push(dir);
  chmodSync(dir, 0o755);
  const before = process.umask(0);
  let server;
  try {
    server = await serveChildRooms({ path: join(dir, ROOM_HOST_SOCKET), readClaim: async () => null, scoped: () => (async () => ({})) as never });
    // The umask the app runs with is back.
    expect(process.umask()).toBe(0);
  } finally { process.umask(before); }
  try {
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(server.path).mode & 0o777).toBe(0o600);
  } finally { await server.close(); }
});
