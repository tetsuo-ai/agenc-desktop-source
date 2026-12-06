import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { AgencSocketTransport } from "../src/vendor/agenc-sdk/socket.js";

// A Whisper model download on a slow link runs past any fixed limit, so the
// transport must not time out audio.whisper.install itself: the Whisper
// bridge bounds it with progress-based deadlines and closes the connection.
// Other control RPCs keep the connection's request timeout.

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function silentServer(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "agenc-sock-"));
  const socketPath = join(dir, "daemon.sock");
  const sockets: Socket[] = [];
  const server: Server = createServer((socket) => {
    sockets.push(socket);
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  return socketPath;
}

describe("socket transport request timeouts", () => {
  it("never times out a Whisper install, but still times out other control RPCs", async () => {
    const socketPath = await silentServer();
    const transport = await AgencSocketTransport.connect({ socketPath, requestTimeoutMs: 50 });
    cleanups.push(() => transport.close());

    const status = transport.request({ jsonrpc: "2.0", id: 1, method: "audio.whisper.status", params: {} } as never);
    const install = transport.request({ jsonrpc: "2.0", id: 2, method: "audio.whisper.install", params: { model: "base" } } as never);
    let installSettled = false;
    install.then(() => { installSettled = true; }, () => { installSettled = true; });

    await expect(status).rejects.toThrow(/Timed out waiting for daemon response to audio\.whisper\.status/);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(installSettled).toBe(false);

    // Closing the connection is what ends it.
    await transport.close();
    await expect(install).rejects.toThrow();
  });

  it("never times out a compaction: Core summarizes the whole conversation first", async () => {
    const socketPath = await silentServer();
    const transport = await AgencSocketTransport.connect({ socketPath, requestTimeoutMs: 50 });
    cleanups.push(() => transport.close());

    const ping = transport.request({ jsonrpc: "2.0", id: 1, method: "health.ping", params: {} } as never);
    const compact = transport.request({ jsonrpc: "2.0", id: 2, method: "session.compact", params: { sessionId: "s" } } as never);
    let compactSettled = false;
    compact.then(() => { compactSettled = true; }, () => { compactSettled = true; });

    await expect(ping).rejects.toThrow(/Timed out waiting for daemon response to health\.ping/);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(compactSettled).toBe(false);
    await transport.close();
    await expect(compact).rejects.toThrow();
  });
});
