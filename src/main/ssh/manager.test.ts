import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { AgencTransport } from "../../vendor/agenc-sdk/client.js";
import type { JsonObject } from "../../vendor/agenc-sdk/protocol.js";
import { SshManager } from "./manager.js";

it("isolates host clients and stores only metadata; approvals require an observed permission request", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-ssh-manager-"));
  const calls = new Map<string, string[]>(), notify = new Map<string, (event: JsonObject) => void>();
  const closes = new Map<string, ReturnType<typeof vi.fn>>();
  const manager = new SshManager(join(directory, "hosts.json"), (host, notification) => {
    const methods: string[] = []; calls.set(host.target, methods); notify.set(host.target, notification);
    const close = vi.fn(async () => {}); closes.set(host.target, close);
    return { close, request: async (request) => {
      methods.push(request.method);
      let result: unknown = {};
      if (request.method === "initialize") result = { protocol: { version: "1.2" }, capabilities: {} };
      if (request.method === "session.list") result = { sessions: [{ sessionId: "task1", agentId: "agent1", metadata: { title: host.target }, cwd: "/workspace", status: "idle", createdAt: "2026-01-01T00:00:00Z" }] };
      return { jsonrpc: "2.0", id: request.id, result };
    } } as AgencTransport;
  });
  try {
    const a = await manager.add({ label: "A", target: "host-a" }), b = await manager.add({ label: "B", target: "host-b" });
    expect((await manager.connect(a.id)).status).toBe("connected");
    expect((await manager.connect(b.id)).status).toBe("connected");
    expect((await manager.sessions(b.id)).sessions[0]?.title).toBe("host-b");
    expect((await manager.sessions(b.id)).sessions[0]?.workspaceId).toBe("/workspace");
    expect(calls.get("host-a")).not.toContain("session.list");
    notify.get("host-a")!({ jsonrpc: "2.0", method: "event.tool_request", params: { sessionId: "task1", requestId: "r1", toolName: "Bash" } });
    expect(await manager.approvals(a.id)).toEqual([]);
    await expect(manager.approve({ hostId: b.id, sessionId: "task1", requestId: "r1", allow: true })).rejects.toThrow("SSH_APPROVAL_EXPIRED");
    notify.get("host-a")!({ jsonrpc: "2.0", method: "event.permission_request", params: { sessionId: "task1", requestId: "r1", toolName: "Bash", input: { command: "test" } } });
    expect(await manager.approvals(a.id)).toHaveLength(1);
    expect(await manager.approvals(b.id)).toHaveLength(0);
    await manager.approve({ hostId: a.id, sessionId: "task1", requestId: "r1", allow: true });
    expect(calls.get("host-a")).toContain("tool.approve");
    expect(await manager.approvals(a.id)).toHaveLength(0);
    await manager.disconnect(a.id); expect(closes.get("host-a")).toHaveBeenCalled(); expect(closes.get("host-b")).not.toHaveBeenCalled();
    const stored = JSON.parse(await readFile(join(directory, "hosts.json"), "utf8"));
    expect(Object.keys(stored[0]).sort()).toEqual(["id", "label", "target"]);
    await manager.delete(a.id); expect(await manager.list()).toHaveLength(1);
  } finally { await manager.close(); await rm(directory, { recursive: true, force: true }); }
});

it("disconnect cancels a host still initializing", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-ssh-opening-"));
  let reject: (error: Error) => void = () => {};
  const closed = vi.fn(async () => reject(new Error("SSH_DISCONNECTED")));
  const manager = new SshManager(join(directory, "hosts.json"), () => ({ request: () => new Promise((_resolve, rejectRequest) => { reject = rejectRequest; }), close: closed }));
  try {
    const host = await manager.add({ label: "Opening", target: "fixture" });
    const connection = manager.connect(host.id);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await manager.disconnect(host.id); await connection;
    expect(closed).toHaveBeenCalled(); expect((await manager.list())[0]?.status).toBe("disconnected");
  } finally { await manager.close(); await rm(directory, { recursive: true, force: true }); }
});

it("keeps control RPC available while a separate turn client is pending and closes all clients on control loss", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-ssh-turn-lane-"));
  const lanes: { methods: string[]; close: ReturnType<typeof vi.fn>; lost: (code: string) => void }[] = [];
  let rejectTurn: (error: Error) => void = () => {};
  const manager = new SshManager(join(directory, "hosts.json"), (_host, _notify, lost) => {
    const methods: string[] = [], lane = lanes.length;
    const close = vi.fn(async () => { if (lane === 1) rejectTurn(new Error("SSH_DISCONNECTED")); });
    lanes.push({ methods, close, lost });
    return { close, request: async (request) => {
      methods.push(request.method);
      if (request.method === "message.send") return new Promise((_resolve, reject) => { rejectTurn = reject; });
      const result = request.method === "initialize" ? { protocol: { version: "1.2" }, capabilities: {} }
        : request.method === "session.transcript.v2" ? { sessionId: "task1", messages: [], activeTurn: { turnId: "turn1" } } : {};
      return { jsonrpc: "2.0", id: request.id, result };
    } } as AgencTransport;
  });
  try {
    const host = await manager.add({ label: "Test", target: "fixture" }); await manager.connect(host.id);
    const turn = manager.send({ hostId: host.id, sessionId: "task1", text: "hello", clientMessageId: "00000000-0000-4000-8000-000000000000" });
    // The SDK settles pending requests before the SSH transport itself closes.
    const turnRejected = expect(turn).rejects.toThrow("AgenC SDK client is closed");
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(lanes).toHaveLength(2); expect(lanes[1]?.methods).toContain("message.send");
    expect((await manager.transcript({ hostId: host.id, sessionId: "task1" })).activeTurnId).toBe("turn1");
    await manager.cancel({ hostId: host.id, sessionId: "task1" });
    expect(lanes[0]?.methods).toContain("session.cancelTurn"); expect(lanes[0]?.methods).not.toContain("message.send");
    await expect(manager.send({ hostId: host.id, sessionId: "task1", text: "duplicate", clientMessageId: "00000000-0000-4000-8000-000000000001" })).rejects.toThrow("SSH_BUSY");
    lanes[0]!.lost("SSH_DISCONNECTED"); await turnRejected;
    expect(lanes[1]?.close).toHaveBeenCalled();
    expect((await manager.list())[0]).toMatchObject({ status: "error", error: "SSH_DISCONNECTED" });
  } finally { await manager.close(); await rm(directory, { recursive: true, force: true }); }
});
