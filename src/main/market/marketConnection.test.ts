/**
 * The person's own Solana connection: what a pasted key or address becomes,
 * how it is checked before it is kept, that it is never kept in the clear,
 * and that no log line can show it.
 */
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  agencConnectionUrl,
  agencLimitReached,
  checkSolanaConnection,
  CONNECTION_WORDS,
  connectionFile,
  connectionFromInput,
  connectionHost,
  connectionSecrets,
  HIDDEN_CONNECTION,
  hideConnection,
  loadSavedConnection,
  MarketConnectionError,
  readOrCreateInstallId,
  removeSavedConnection,
  saveConnection,
  savedConnectionHost,
  SOLANA_MAINNET_GENESIS_HASH,
  type ConnectionKeychain,
} from "./marketConnection.js";
import type { SecretSealer } from "./marketSecrets.js";

/** A made-up key of a Helius key's shape: never a real one. */
const KEY = "0c7f3a52-9d41-4e8b-a6f0-1b2c3d4e5f60";
const HELIUS = `https://mainnet.helius-rpc.com/?api-key=${KEY}`;
const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

describe("what the person pastes", () => {
  it("turns a bare Helius key into Helius's main-network address", () => {
    expect(connectionFromInput(KEY)).toEqual({ ok: true, url: HELIUS });
    expect(connectionFromInput(`  ${KEY}\n`)).toEqual({ ok: true, url: HELIUS });
    // Any provider's key of the same shape goes the same way: it is never a host or a path.
    expect(connectionFromInput("a".repeat(32))).toEqual({ ok: true, url: `https://mainnet.helius-rpc.com/?api-key=${"a".repeat(32)}` });
  });

  it("keeps an https address as it was written", () => {
    for (const url of [
      HELIUS,
      "https://solana-mainnet.g.alchemy.com/v2/abcdefghijklmnopqrstuvwxyz012345",
      "https://example.solana-mainnet.quiknode.pro/0123456789abcdef0123456789abcdef/",
      "HTTPS://RPC.Example.com:8443/path",
      "https://api.mainnet-beta.solana.com",
    ]) {
      expect(connectionFromInput(url), url).toEqual({ ok: true, url });
    }
  });

  it("takes https only, and says so", () => {
    expect(connectionFromInput("http://mainnet.helius-rpc.com/?api-key=x")).toEqual({ ok: false, message: CONNECTION_WORDS.notHttps });
    expect(connectionFromInput("http://127.0.0.1:8899")).toEqual({ ok: false, message: CONNECTION_WORDS.notHttps });
    for (const text of [
      "",
      "   ",
      "mainnet.helius-rpc.com/?api-key=0c7f3a52",
      "wss://mainnet.helius-rpc.com/?api-key=0c7f3a52",
      "ftp://example.com",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "https://",
      "https://name:password@rpc.example.com/",
      "https://rpc.example.com/ with space",
      "short-key",
      `https://rpc.example.com/${"a".repeat(2100)}`,
    ]) {
      expect(connectionFromInput(text), text).toEqual({ ok: false, message: CONNECTION_WORDS.notAnAddress });
    }
  });

  it("shows the host only, never the key", () => {
    expect(connectionHost(HELIUS)).toBe("mainnet.helius-rpc.com");
    expect(connectionHost("https://example.solana-mainnet.quiknode.pro/0123456789abcdef0123456789abcdef/")).toBe("example.solana-mainnet.quiknode.pro");
    expect(connectionHost("HTTPS://RPC.Example.com:8443/path")).toBe("rpc.example.com:8443");
    expect(connectionHost(HELIUS)).not.toContain(KEY);
  });
});

describe("the log", () => {
  it("never shows the address, nor the key in it, however it is written", () => {
    const secrets = connectionSecrets(HELIUS);
    const lines = [
      `market: could not reach ${HELIUS} (ECONNRESET)`,
      `fetch failed for ${new URL(HELIUS).href}`,
      `api-key=${KEY} was refused`,
      `the key ${encodeURIComponent(KEY)} again`,
    ];
    for (const line of lines) {
      const safe = hideConnection(line, secrets);
      expect(safe, line).not.toContain(KEY);
      expect(safe, line).toContain(HIDDEN_CONNECTION);
    }
    // The whole address goes as one, before its parts.
    expect(hideConnection(`at ${HELIUS} now`, secrets)).toBe(`at ${HIDDEN_CONNECTION} now`);
    // A key in the path is hidden too; short words and the host are not.
    const quick = "https://example.solana-mainnet.quiknode.pro/0123456789abcdef0123456789abcdef/";
    expect(hideConnection("token 0123456789abcdef0123456789abcdef seen at example.solana-mainnet.quiknode.pro", connectionSecrets(quick)))
      .toBe(`token ${HIDDEN_CONNECTION} seen at example.solana-mainnet.quiknode.pro`);
    expect(hideConnection("mainnet ready, v2 rpc", connectionSecrets("https://solana-mainnet.g.alchemy.com/v2/abcdefghijklmnopqrstuvwxyz012345")))
      .toBe("mainnet ready, v2 rpc");
  });
});

describe("checking a connection before it is kept", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
  });

  /** A JSON-RPC endpoint on this computer that answers as `answer` says, and notes what it was asked. */
  async function endpoint(answer: (request: { method?: string; body: string }, response: ServerResponse) => void) {
    const asked: Array<{ method?: string; body: string; contentType?: string }> = [];
    const server = createServer((request: IncomingMessage, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => { body += chunk.toString("utf8"); });
      request.on("end", () => {
        asked.push({ method: request.method, body, contentType: request.headers["content-type"] });
        answer({ method: request.method, body }, response);
      });
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/?api-key=${KEY}`, asked };
  }
  const json = (status: number, value: unknown) => (_: unknown, response: ServerResponse) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(value));
  };

  it("keeps one that answers as Solana's main network", async () => {
    const { url, asked } = await endpoint(json(200, { jsonrpc: "2.0", id: 1, result: SOLANA_MAINNET_GENESIS_HASH }));
    expect(await checkSolanaConnection(url)).toEqual({ ok: true });
    // It asked the one question every Solana provider answers, and nothing else.
    expect(asked).toHaveLength(1);
    expect(asked[0]!.method).toBe("POST");
    expect(asked[0]!.contentType).toBe("application/json");
    expect(JSON.parse(asked[0]!.body)).toEqual({ jsonrpc: "2.0", id: 1, method: "getGenesisHash" });
  });

  it("refuses another network, in a plain sentence", async () => {
    const { url } = await endpoint(json(200, { jsonrpc: "2.0", id: 1, result: DEVNET_GENESIS_HASH }));
    expect(await checkSolanaConnection(url)).toEqual({ ok: false, reason: "not-mainnet", message: "This connection is not Solana's main network." });
  });

  it("says when it did not answer: nothing listening, no answer in time, or no answer it could read", async () => {
    // Nothing listens on this port any more.
    const closed = createTcpServer();
    await new Promise<void>((done) => closed.listen(0, "127.0.0.1", done));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((done) => closed.close(done));
    const nobody = await checkSolanaConnection(`http://127.0.0.1:${port}/`);
    expect(nobody).toEqual({ ok: false, reason: "no-answer", message: "This connection did not answer." });

    const silent = await endpoint(() => undefined);
    const started = Date.now();
    expect(await checkSolanaConnection(silent.url, { timeoutMs: 300 })).toMatchObject({ reason: "no-answer" });
    expect(Date.now() - started).toBeLessThan(5_000);

    const page = await endpoint((_, response) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<html>Welcome</html>");
    });
    expect(await checkSolanaConnection(page.url)).toMatchObject({ reason: "no-answer" });
    const failing = await endpoint(json(500, { error: "internal" }));
    expect(await checkSolanaConnection(failing.url)).toMatchObject({ reason: "no-answer" });
    const huge = await endpoint((_, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(`{"jsonrpc":"2.0","id":1,"result":"${"x".repeat(200 * 1024)}"}`);
    });
    expect(await checkSolanaConnection(huge.url)).toMatchObject({ reason: "no-answer" });
    expect(await checkSolanaConnection("https://")).toMatchObject({ reason: "no-answer" });
  });

  it("says when the key was refused or the provider is busy", async () => {
    const wrongKey = await endpoint(json(401, { jsonrpc: "2.0", id: 1, error: { code: -32401, message: "invalid api key provided" } }));
    expect(await checkSolanaConnection(wrongKey.url)).toEqual({ ok: false, reason: "refused", message: "This connection refused the request. Check the key." });
    const forbidden = await endpoint(json(403, { message: "forbidden" }));
    expect(await checkSolanaConnection(forbidden.url)).toMatchObject({ reason: "refused" });
    const inBody = await endpoint(json(200, { jsonrpc: "2.0", id: 1, error: { code: -32603, message: "Unauthorized: API key missing" } }));
    expect(await checkSolanaConnection(inBody.url)).toMatchObject({ reason: "refused" });
    const busy = await endpoint(json(429, { jsonrpc: "2.0", id: 1, error: { code: 429, message: "Too many requests" } }));
    expect(await checkSolanaConnection(busy.url)).toEqual({ ok: false, reason: "busy", message: "This connection is busy. Try again in a moment." });
  });

  it("asks once more when the request itself fails, never after an answer or past its time", async () => {
    const genesis = (): Response => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: SOLANA_MAINNET_GENESIS_HASH }), { status: 200 });
    // A first connection that fails on its own (a slow or busy network), then answers.
    let calls = 0;
    const flaky = (async () => {
      calls += 1;
      if (calls === 1) throw new TypeError("fetch failed");
      return genesis();
    }) as typeof fetch;
    expect(await checkSolanaConnection("https://rpc.example.com/", { fetch: flaky })).toEqual({ ok: true });
    expect(calls).toBe(2);
    // One that never connects is asked twice, then said not to answer.
    let down = 0;
    const unreachable = (async () => {
      down += 1;
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    expect(await checkSolanaConnection("https://rpc.example.com/", { fetch: unreachable })).toMatchObject({ reason: "no-answer" });
    expect(down).toBe(2);
    // An answer is never asked for again, whatever it says.
    let answered = 0;
    const refusing = (async () => {
      answered += 1;
      return new Response("{}", { status: 503 });
    }) as typeof fetch;
    expect(await checkSolanaConnection("https://rpc.example.com/", { fetch: refusing })).toMatchObject({ reason: "no-answer" });
    expect(answered).toBe(1);
    // Nor is one that ran out of time.
    let slow = 0;
    const silent = ((_url: unknown, init?: RequestInit) => {
      slow += 1;
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    }) as typeof fetch;
    expect(await checkSolanaConnection("https://rpc.example.com/", { fetch: silent, timeoutMs: 100 })).toMatchObject({ reason: "no-answer" });
    expect(slow).toBe(1);
  });

  it("never puts the address in what it says", async () => {
    const refused = await endpoint(json(200, { jsonrpc: "2.0", id: 1, error: { code: -32000, message: `bad ${KEY}` } }));
    const answer = await checkSolanaConnection(refused.url);
    expect(JSON.stringify(answer)).not.toContain(KEY);
  });
});

describe("AgenC's connection, the default", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
  });
  async function proxy(answer: (response: ServerResponse) => void) {
    const asked: string[] = [];
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => { body += chunk.toString("utf8"); });
      request.on("end", () => {
        asked.push(`${request.url} ${body}`);
        answer(response);
      });
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rpc?client=desktop-0123456789abcdef`, asked };
  }
  const refusal = (status: number, body: unknown, headers: Record<string, string> = {}) => (response: ServerResponse) => {
    response.writeHead(status, { "content-type": "application/json", ...headers });
    response.end(JSON.stringify(body));
  };

  it("carries this install's anonymous id, the way the kit does, and nothing else", () => {
    expect(agencConnectionUrl("desktop-0123456789abcdef0123456789abcdef")).toBe("https://marketplace.agenc.tech/api/rpc?client=desktop-0123456789abcdef0123456789abcdef");
    // An id the proxy would not take is left out: the address alone still works, counted by the caller's address.
    expect(agencConnectionUrl("Not An Id!")).toBe("https://marketplace.agenc.tech/api/rpc");
  });

  it("makes the install id once, keeps it beside the wallet, and keeps nothing else in it", () => {
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-market-install-"));
    const first = readOrCreateInstallId(userDataPath);
    expect(first).toMatch(/^desktop-[0-9a-f]{32}$/);
    expect(readOrCreateInstallId(userDataPath)).toBe(first);
    const file = join(userDataPath, "wallet", "install-id");
    expect(readFileSync(file, "utf8")).toBe(`${first}\n`);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    // A damaged file is made again rather than sent.
    writeFileSync(file, "NOT AN ID\n");
    const second = readOrCreateInstallId(userDataPath);
    expect(second).toMatch(/^desktop-[0-9a-f]{32}$/);
    expect(second).not.toBe(first);
    // Another profile is another install.
    expect(readOrCreateInstallId(mkdtempSync(join(tmpdir(), "agenc-market-install-")))).not.toBe(second);
  });

  it("learns from one cheap call whether this install reached today's limit, and until when", async () => {
    const resetAt = "2026-11-23T00:00:00.000Z";
    const limited = await proxy(refusal(429, { error: { code: "MARKETPLACE_RPC_DAILY_LIMIT_REACHED", message: "Daily marketplace RPC limit reached for this client.", scope: "client", resetAt } }, { "retry-after": "30000" }));
    expect(await agencLimitReached(limited.url, { now: () => Date.parse("2026-11-22T15:00:00Z") })).toEqual({ until: Date.parse(resetAt) });
    // It asks with the install id, for the cheapest thing the proxy answers.
    expect(limited.asked).toEqual([`/api/rpc?client=desktop-0123456789abcdef ${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" })}`]);
    // Without a reset time, the wait the proxy names; without that, the next 00:00 UTC.
    const waitOnly = await proxy(refusal(429, { error: { code: "MARKETPLACE_RPC_DAILY_LIMIT_REACHED" } }, { "retry-after": "120" }));
    expect(await agencLimitReached(waitOnly.url, { now: () => 1_000_000 })).toEqual({ until: 1_000_000 + 120_000 });
    const bare = await proxy(refusal(429, { error: { code: "MARKETPLACE_RPC_DAILY_LIMIT_REACHED" } }));
    expect(await agencLimitReached(bare.url, { now: () => Date.parse("2026-11-22T15:00:00Z") })).toEqual({ until: Date.parse("2026-11-23T00:00:00Z") });
  });

  it("tells nothing from a per-minute refusal, an error or no answer, and says when it answers", async () => {
    const answering = await proxy(refusal(200, { jsonrpc: "2.0", id: 1, result: "ok" }));
    expect(await agencLimitReached(answering.url)).toBe(false);
    const minute = await proxy(refusal(429, { error: { code: "MARKETPLACE_RPC_RATE_LIMITED" } }, { "retry-after": "5" }));
    expect(await agencLimitReached(minute.url)).toBeNull();
    const failing = await proxy(refusal(502, { error: { code: "MARKETPLACE_RPC_UPSTREAM_ERROR" } }));
    expect(await agencLimitReached(failing.url)).toBeNull();
    const closed = createTcpServer();
    await new Promise<void>((done) => closed.listen(0, "127.0.0.1", done));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((done) => closed.close(done));
    expect(await agencLimitReached(`http://127.0.0.1:${port}/api/rpc`)).toBeNull();
  });
});

describe("keeping it on this computer", () => {
  const profile = (): string => mkdtempSync(join(tmpdir(), "agenc-market-connection-"));
  /** A stand-in for safeStorage: reversible only by this object. */
  const sealer = (available = true, onDecrypt?: () => void): SecretSealer => ({
    isEncryptionAvailable: () => available,
    encryptString: (value) => Buffer.from(Buffer.from(value, "utf8").map((byte) => byte ^ 0x5a)),
    decryptString: (value) => {
      onDecrypt?.();
      return Buffer.from(Buffer.from(value).map((byte) => byte ^ 0x5a)).toString("utf8");
    },
  });
  const keychain = (options: { failDelete?: boolean } = {}) => {
    const items = new Map<string, string>();
    const store: ConnectionKeychain = {
      get: (service, account) => items.get(`${service}/${account}`),
      set: (service, account, secret) => { items.set(`${service}/${account}`, secret); },
      delete: (service, account) => {
        if (options.failDelete) throw new Error("locked");
        items.delete(`${service}/${account}`);
      },
    };
    return { items, store };
  };
  const onDisk = (userDataPath: string): Buffer => readFileSync(connectionFile(userDataPath));

  it("seals it, keeps the host beside it, and reads it back", () => {
    const userDataPath = profile();
    expect(savedConnectionHost(userDataPath)).toBeNull();
    expect(loadSavedConnection({ userDataPath, sealer: sealer() })).toBeNull();
    saveConnection({ userDataPath, sealer: sealer() }, HELIUS);
    // Nothing of the address is on disk in the clear: not the key, not the address.
    const raw = onDisk(userDataPath);
    for (const text of [KEY, HELIUS, Buffer.from(KEY).toString("base64"), Buffer.from(HELIUS).toString("base64")]) {
      expect(raw.includes(Buffer.from(text)), text).toBe(false);
    }
    expect(JSON.parse(raw.toString("utf8"))).toMatchObject({ version: 1, host: "mainnet.helius-rpc.com" });
    if (process.platform !== "win32") {
      expect(statSync(connectionFile(userDataPath)).mode & 0o777).toBe(0o600);
      expect(statSync(dirname(connectionFile(userDataPath))).mode & 0o777).toBe(0o700);
    }
    // The row reads the host without unsealing anything.
    let unsealed = 0;
    expect(savedConnectionHost(userDataPath)).toBe("mainnet.helius-rpc.com");
    expect(loadSavedConnection({ userDataPath, sealer: sealer(true, () => { unsealed += 1; }) })).toBe(HELIUS);
    expect(unsealed).toBe(1);
  });

  it("uses the OS keychain where safeStorage cannot protect it, and never the file", () => {
    const userDataPath = profile();
    const { items, store } = keychain();
    saveConnection({ userDataPath, sealer: sealer(false), keychain: store, keychainKind: "linux-keyring" }, HELIUS);
    expect([...items.values()]).toEqual([HELIUS]);
    expect([...items.keys()][0]).toMatch(/^ai\.tetsuo\.agenc\.desktop\.wallet-connection\.[0-9a-f]{32}\/rpc$/);
    expect(JSON.parse(onDisk(userDataPath).toString("utf8"))).toEqual({ version: 1, host: "mainnet.helius-rpc.com", sealed: "linux-keyring:v1" });
    expect(onDisk(userDataPath).includes(Buffer.from(KEY))).toBe(false);
    expect(loadSavedConnection({ userDataPath, sealer: sealer(false), keychain: store })).toBe(HELIUS);
    // Once safeStorage works, a new one is sealed and the keychain item is not left behind.
    const other = "https://rpc.example.com/0123456789abcdef0123456789abcdef";
    saveConnection({ userDataPath, sealer: sealer(), keychain: store }, other);
    expect(items.size).toBe(0);
    expect(loadSavedConnection({ userDataPath, sealer: sealer(), keychain: store })).toBe(other);
  });

  it("refuses to keep it where nothing can keep a secret, and writes nothing", () => {
    const userDataPath = profile();
    expect(() => saveConnection({ userDataPath, sealer: sealer(false) }, HELIUS)).toThrowError(new MarketConnectionError(CONNECTION_WORDS.noStorage));
    expect(savedConnectionHost(userDataPath)).toBeNull();
    const { store } = keychain();
    const failing: ConnectionKeychain = { ...store, set: () => { throw new Error("The keyring could not store the secret safely"); } };
    expect(() => saveConnection({ userDataPath, sealer: sealer(false), keychain: failing }, HELIUS)).toThrowError(CONNECTION_WORDS.notKept);
    expect(savedConnectionHost(userDataPath)).toBeNull();
    expect(() => saveConnection({ userDataPath, sealer: sealer() }, "http://rpc.example.com/")).toThrowError(MarketConnectionError);
  });

  it("says so when one is kept but cannot be read back", () => {
    const userDataPath = profile();
    saveConnection({ userDataPath, sealer: sealer() }, HELIUS);
    expect(() => loadSavedConnection({ userDataPath, sealer: sealer(false) })).toThrowError(MarketConnectionError);
    const keyed = profile();
    const { items, store } = keychain();
    saveConnection({ userDataPath: keyed, sealer: sealer(false), keychain: store }, HELIUS);
    items.clear();
    expect(() => loadSavedConnection({ userDataPath: keyed, sealer: sealer(false), keychain: store })).toThrowError(/could not be read/);
    // A file someone edited into nonsense is no connection at all.
    writeFileSync(connectionFile(userDataPath), '{"version":1,"host":"","sealed":7}');
    expect(savedConnectionHost(userDataPath)).toBeNull();
    expect(loadSavedConnection({ userDataPath, sealer: sealer() })).toBeNull();
  });

  it("forgets it on Remove, keychain item and all", () => {
    const sealed = profile();
    saveConnection({ userDataPath: sealed, sealer: sealer() }, HELIUS);
    removeSavedConnection({ userDataPath: sealed, sealer: sealer() });
    expect(savedConnectionHost(sealed)).toBeNull();
    expect(loadSavedConnection({ userDataPath: sealed, sealer: sealer() })).toBeNull();
    // Removing what is not there is fine.
    removeSavedConnection({ userDataPath: sealed, sealer: sealer() });

    const keyed = profile();
    const { items, store } = keychain();
    saveConnection({ userDataPath: keyed, sealer: sealer(false), keychain: store }, HELIUS);
    removeSavedConnection({ userDataPath: keyed, sealer: sealer(false), keychain: store });
    expect(items.size).toBe(0);
    expect(savedConnectionHost(keyed)).toBeNull();

    // A keychain that will not let go keeps everything as it was, and says so.
    const locked = profile();
    const stubborn = keychain({ failDelete: true });
    saveConnection({ userDataPath: locked, sealer: sealer(false), keychain: stubborn.store }, HELIUS);
    expect(() => removeSavedConnection({ userDataPath: locked, sealer: sealer(false), keychain: stubborn.store })).toThrowError(CONNECTION_WORDS.notRemoved);
    expect(savedConnectionHost(locked)).toBe("mainnet.helius-rpc.com");
  });
});
