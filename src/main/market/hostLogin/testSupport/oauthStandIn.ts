// A stand-in OAuth token server for tests. It rotates refresh tokens and refuses a reused one,
// like the real servers do. It holds only fake values and listens on 127.0.0.1.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { Socket } from "node:net";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface StandIn {
  readonly url: string;
  /** Every request the server saw: method, path and the refresh token sent (fake). */
  readonly seen: { method: string; path: string; host?: string; refresh?: string }[];
  /** The refresh token that is valid now. */
  current(): string;
  /** Number of accepted refreshes. */
  refreshes(): number;
  /** Refresh tokens refused because they were used before. */
  reused(): number;
  /** Set for the TLS variant: a CA file for NODE_EXTRA_CA_CERTS and a CONNECT proxy for HTTPS_PROXY. */
  readonly tls?: { caFile: string; proxy: string };
  close(): Promise<void>;
}

export interface StandInOptions {
  /** Refresh token valid at the start. */
  refresh: string;
  /** Seconds an access token lives. */
  lifetime?: number;
  /** Builds the access token for the nth refresh. Claude and Codex tests choose their own shapes. */
  access?: (n: number) => string;
  /** JSON field used by the client for the body: "json" (Claude) or "form" (Codex). */
  body?: "json" | "form";
  /** Extra fields for a successful answer. */
  extra?: Record<string, unknown>;
  /** Serve TLS for this host name and a CONNECT proxy that sends every tunnel to the stand-in. */
  tlsHost?: string;
  /** Matches the token endpoint path. Default: /oauth/token (Anthropic); Google uses /token. */
  tokenPath?: RegExp;
}

export async function startOauthStandIn(options: StandInOptions): Promise<StandIn> {
  let current = options.refresh;
  const used = new Set<string>();
  let n = 0;
  let reused = 0;
  const seen: StandIn["seen"] = [];
  const handler: Parameters<typeof createServer>[1] = (req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", c => chunks.push(c as Buffer));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body: Record<string, string> = {};
      try {
        body = (req.headers["content-type"] ?? "").includes("json") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
      } catch { /* an unreadable body is refused below */ }
      const path = (req.url ?? "").split("?")[0]!;
      seen.push({ method: req.method ?? "", path, host: req.headers.host, refresh: body.refresh_token });
      if (!(options.tokenPath ?? /\/oauth\/token$/).test(path) || req.method !== "POST") { res.writeHead(404).end("{}"); return; }
      const sent = body.refresh_token;
      if (body.grant_type !== "refresh_token" || typeof sent !== "string" || sent !== current) {
        if (typeof sent === "string" && used.has(sent)) reused++;
        res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid_grant", error_description: "refresh token reused or unknown" }));
        return;
      }
      used.add(current);
      n++;
      current = options.refresh + ".r" + n;
      const access = options.access ? options.access(n) : "standin-access-" + n + "-" + "x".repeat(24);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        access_token: access, refresh_token: current, token_type: "Bearer", expires_in: options.lifetime ?? 3600,
        scope: "user:inference user:profile", ...options.extra,
      }));
    });
  };
  let dir: string | undefined;
  let tls: StandIn["tls"];
  let proxy: Server | undefined;
  const sockets = new Set<Socket>();
  let server: Server;
  if (options.tlsHost) {
    dir = mkdtempSync(join(tmpdir(), "standin-tls-"));
    const key = join(dir, "key.pem"), cert = join(dir, "cert.pem");
    const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2",
      "-subj", "/CN=" + options.tlsHost.split(",")[0], "-addext", "subjectAltName=" + options.tlsHost.split(",").map(h => "DNS:" + h).join(","), "-addext", "basicConstraints=critical,CA:TRUE"], { stdio: "ignore" });
    if (made.status !== 0) throw new Error("openssl could not make the stand-in certificate");
    server = createTlsServer({ key: readFileSync(key), cert: readFileSync(cert) }, handler) as unknown as Server;
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const target = (server.address() as { port: number }).port;
    proxy = createServer();
    proxy.on("connect", (_req, client: Socket, head) => {
      const upstream = connect(target, "127.0.0.1", () => { client.write("HTTP/1.1 200 Connection Established\r\n\r\n"); upstream.write(head); upstream.pipe(client); client.pipe(upstream); });
      for (const s of [client, upstream]) { sockets.add(s); s.on("close", () => sockets.delete(s)); s.on("error", () => s.destroy()); }
    });
    await new Promise<void>(resolve => proxy!.listen(0, "127.0.0.1", resolve));
    tls = { caFile: cert, proxy: "http://127.0.0.1:" + (proxy.address() as { port: number }).port };
  } else {
    server = createServer(handler);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  }
  const port = (server.address() as { port: number }).port;
  return {
    url: (options.tlsHost ? "https://127.0.0.1:" : "http://127.0.0.1:") + port, seen, current: () => current, refreshes: () => n, reused: () => reused,
    ...(tls && { tls }),
    close: async () => {
      for (const s of sockets) s.destroy();
      proxy?.close();
      await new Promise<void>(resolve => { (server as unknown as { closeAllConnections(): void }).closeAllConnections(); server.close(() => resolve()); });
      if (dir) rmSync(dir, { recursive: true, force: true });
    },
  };
}
