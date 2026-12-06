import { request, Server, type ClientRequest, type IncomingMessage } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BrowserMcpServer } from "./browserMcp.js";

import type { BrowserPane } from "./browserPane.js";
import type { TerminalHost } from "./terminal.js";

describe("BrowserMcpServer daemon registration", () => {
  const browserToolsWithNoFilesystemWrites = [
    "browser_navigate",
    "browser_snapshot",
    "browser_read_text",
    "browser_click",
    "browser_type",
    "browser_press_key",
    "browser_scroll",
    "browser_back",
    "browser_forward",
    "browser_screenshot",
    "browser_evaluate",
    "browser_wait_for",
    "browser_downloads",
    "browser_console",
  ];
  let server: BrowserMcpServer | null = null;

  afterEach(async () => {
    await server?.stop();
  });

  it("coalesces concurrent startup and reconnect registrations", async () => {
    const calls: string[][] = [];
    server = new BrowserMcpServer(
      {} as BrowserPane,
      {} as TerminalHost,
      async (args) => {
        calls.push([...args]);
        return "";
      },
    );
    await server.start();

    await Promise.all([
      server.registerWithDaemon(),
      server.registerWithDaemon(),
      server.registerWithDaemon(),
    ]);

    const registrations = calls.filter((args) => args[1] === "add-json");
    expect(registrations).toHaveLength(1);
    expect(calls.filter((args) => args[1] === "remove")).toHaveLength(2);

    const registration = registrations[0];
    expect(registration?.slice(0, 3)).toEqual(["mcp", "add-json", "agenc-desktop"]);
    const config = JSON.parse(registration?.[3] ?? "{}") as {
      readonly type?: unknown;
      readonly url?: unknown;
      readonly headers?: Readonly<Record<string, unknown>>;
      readonly virtual_no_fs_write_tools?: unknown;
    };
    expect(config.type).toBe("http");
    expect(config.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    expect(config.headers?.Authorization).toMatch(/^Bearer [0-9a-f]{48}$/);
    expect(config.virtual_no_fs_write_tools).toEqual(browserToolsWithNoFilesystemWrites);
    expect(config.virtual_no_fs_write_tools).not.toEqual(
      expect.arrayContaining(["terminal_run", "terminal_read", "terminal_type"]),
    );
  });
});

describe("BrowserMcpServer explicit shutdown", () => {
  let server: BrowserMcpServer | null = null;
  const requests: ClientRequest[] = [];
  const transportsToClean = new Set<StreamableHTTPServerTransport>();
  const originalTransportClose = StreamableHTTPServerTransport.prototype.close;

  afterEach(async () => {
    for (const pending of requests.splice(0)) pending.destroy();
    vi.restoreAllMocks();
    for (const transport of transportsToClean) await originalTransportClose.call(transport);
    transportsToClean.clear();
    await server?.stop();
  });

  async function fixture() {
    let registration = "";
    server = new BrowserMcpServer({} as BrowserPane, {} as TerminalHost, async args => {
      if (args[1] === "add-json") registration = args[3] ?? "";
      if (args[1] === "get") return registration;
      return "";
    });
    await server.start();
    await server.registerWithDaemon();
    const config = () => JSON.parse(registration) as { url: string; headers: Record<string, string> };
    const initialize = async () => {
      const current = config();
      const response = await fetch(current.url, {
        method: "POST", headers: { ...current.headers, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
          protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "shutdown-test", version: "1.0.0" },
        } }),
      });
      expect(response.status).toBe(200);
      await response.text();
      const sessionId = response.headers.get("mcp-session-id");
      expect(sessionId).not.toBeNull();
      return sessionId!;
    };
    const openSse = async (sessionId: string) => {
      let getSeen = false;
      const handle = StreamableHTTPServerTransport.prototype.handleRequest;
      const spy = vi.spyOn(StreamableHTTPServerTransport.prototype, "handleRequest").mockImplementation(function (this: StreamableHTTPServerTransport, ...args) {
        if (args[0].method === "GET") getSeen = true;
        return handle.apply(this, args);
      });
      const current = config();
      const pending = request(current.url, { method: "GET", headers: { ...current.headers,
        Accept: "text/event-stream", "mcp-session-id": sessionId, "mcp-protocol-version": "2024-11-05" } });
      pending.on("error", () => {});
      pending.on("response", response => response.resume());
      const closed = new Promise<void>(resolve => pending.once("close", () => resolve()));
      requests.push(pending);
      pending.end();
      await vi.waitFor(() => expect(getSeen).toBe(true), { timeout: 1000, interval: 10 });
      spy.mockRestore();
      expect(pending.destroyed).toBe(false);
      return { pending, closed };
    };
    return { config, initialize, openSse };
  }

  it("closes idle SSE transports, coalesces stop, and cannot reuse old session records after restart", async () => {
    const f = await fixture();
    const sessionId = await f.initialize();
    const stream = await f.openSse(sessionId);
    const close = vi.spyOn(StreamableHTTPServerTransport.prototype, "close");
    const started = Date.now();
    const first = server!.stop();
    const second = server!.stop();
    expect(first).toBe(second);
    await first;
    await stream.closed;
    expect(Date.now() - started).toBeLessThan(2000);
    expect(close).toHaveBeenCalledTimes(1);
    expect(server!.url).toBeNull();
    await server!.start();
    await server!.registerWithDaemon();
    const current = f.config();
    const stale = await fetch(current.url, { method: "GET", headers: {
      ...current.headers, Accept: "text/event-stream", "mcp-session-id": sessionId,
    } });
    expect(stale.status).toBe(400);
    expect(await stale.text()).toContain("unknown mcp-session-id");
  });

  it("bounds a stuck transport close and forcibly closes its HTTP connection", async () => {
    const f = await fixture();
    const sessionId = await f.initialize();
    const stream = await f.openSse(sessionId);
    vi.spyOn(StreamableHTTPServerTransport.prototype, "close").mockImplementation(function (this: StreamableHTTPServerTransport) {
      transportsToClean.add(this);
      return new Promise<void>(() => {});
    });
    const started = Date.now();
    await server!.stop();
    await stream.closed;
    expect(Date.now() - started).toBeLessThan(2500);
    expect(server!.url).toBeNull();
    expect(transportsToClean.size).toBe(1);
  });

  it("closes unfinished request bodies even without an effective closeAllConnections helper", async () => {
    const f = await fixture();
    const current = f.config();
    const forceClose = vi.spyOn(Server.prototype, "closeAllConnections").mockImplementation(() => {});
    let requestSeen = false;
    const emit = Server.prototype.emit as (this: Server, event: string | symbol, ...args: unknown[]) => boolean;
    vi.spyOn(Server.prototype, "emit").mockImplementation(function (this: Server, event: string | symbol, ...args: unknown[]) {
      if (event === "request" && (args[0] as IncomingMessage).headers.authorization === current.headers.Authorization) requestSeen = true;
      return emit.call(this, event, ...args);
    });
    const pending = request(current.url, { method: "POST", headers: {
      ...current.headers, "Content-Type": "application/json", "Content-Length": "100000",
    } });
    pending.on("error", () => {});
    const connected = new Promise<void>(resolve => pending.on("socket", socket => socket.once("connect", resolve)));
    const closed = new Promise<void>(resolve => pending.once("close", () => resolve()));
    requests.push(pending);
    pending.write('{"jsonrpc":"2.0",');
    await connected;
    await vi.waitFor(() => expect(requestSeen).toBe(true), { timeout: 1000, interval: 10 });
    const started = Date.now();
    await server!.stop();
    await closed;
    expect(Date.now() - started).toBeLessThan(2000);
    expect(pending.destroyed).toBe(true);
    expect(server!.url).toBeNull();
    expect(forceClose).toHaveBeenCalledTimes(1);
  });
});
