/**
 * The host's side of the person's own Solana connection (Settings > Market):
 * what may be kept, that the wallet service gets it on stdin and in nothing it
 * was started with, that no log line shows it, and that real money starts
 * again with a new one at once, in the background too.
 *
 * The last two run the real wallet service on real money against Solana
 * connections on this computer that note every request and answer none, and
 * are skipped without an agenc-protocol checkout with a built wallet beside
 * this repo (or at AGENC_PROTOCOL_DIR).
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findOnPath } from "../../shared/commandLaunch.js";
import type { MarketHostState, MarketNetwork } from "../../shared/market.js";
import { ownRpcUrl } from "./marketBoot.js";
import { backgroundName, processManager, type BackgroundServiceManager } from "./marketBackground.js";
import { agencConnectionUrl, agencLimitReached, CONNECTION_WORDS, MarketConnectionError, type ConnectionCheck } from "./marketConnection.js";
import { connectionMark, MarketHost, type OwnConnectionStore } from "./marketHost.js";

/** A made-up key of a Helius key's shape: never a real one. */
const KEY = "0c7f3a52-9d41-4e8b-a6f0-1b2c3d4e5f60";
const HELIUS = `https://mainnet.helius-rpc.com/?api-key=${KEY}`;

const checkout = resolve(
  process.env.AGENC_PROTOCOL_DIR ?? join(__dirname, "..", "..", "..", "..", "agenc-protocol"),
  "packages",
  "agenc-wallet",
  "dist",
  "cli.js",
);
const node = findOnPath("node", process.env);
const live = existsSync(checkout) && node !== null && process.platform !== "win32";

const hosts: MarketHost[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.stop()));
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

/** Settings' store in memory, with a check that answers as told. */
function settingsStore(options: { answer?: ConnectionCheck; environment?: string | null } = {}) {
  const calls = { checked: [] as string[], saved: [] as string[], removed: 0 };
  let kept: string | null = null;
  let failure: Error | null = null;
  const store: OwnConnectionStore = {
    savedHost: () => (kept === null ? null : new URL(kept).host),
    environmentHost: () => options.environment ?? null,
    save: (url) => {
      if (failure !== null) throw failure;
      calls.saved.push(url);
      kept = url;
    },
    remove: () => {
      if (failure !== null) throw failure;
      calls.removed += 1;
      kept = null;
    },
    check: async (url) => {
      calls.checked.push(url);
      return options.answer ?? { ok: true };
    },
  };
  return { store, calls, kept: () => kept, fail: (error: Error | null) => { failure = error; } };
}

function start(options: {
  rpcUrl?: () => string | null;
  ownConnection?: OwnConnectionStore;
  entry?: { file: string; kind: "bundle" | "checkout" } | null;
  resolveNode?: () => string;
  secret?: Buffer;
  background?: BackgroundServiceManager;
  backgroundAllowed?: (network: MarketNetwork) => boolean;
  serviceEnv?: NodeJS.ProcessEnv;
} = {}) {
  const userDataPath = mkdtempSync(join(tmpdir(), "agenc-market-connection-host-"));
  const lines: string[] = [];
  const states: MarketHostState[] = [];
  const host = new MarketHost({
    userDataPath,
    resolveService: () => (options.entry === undefined ? { file: checkout, kind: "checkout" } : options.entry),
    resolveNode: options.resolveNode ?? (() => node!),
    serviceEnv: () => options.serviceEnv ?? { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
    unlockSecret: () => (options.secret !== undefined ? Buffer.from(options.secret) : randomBytes(32)),
    earnExecutor: () => null,
    ...(options.rpcUrl !== undefined ? { rpcUrl: options.rpcUrl } : {}),
    ...(options.ownConnection !== undefined ? { ownConnection: options.ownConnection } : {}),
    ...(options.background !== undefined ? { background: () => options.background! } : {}),
    ...(options.backgroundAllowed !== undefined ? { backgroundAllowed: options.backgroundAllowed } : {}),
    onState: (state) => states.push(state),
    onEvent: () => undefined,
    log: (line) => lines.push(line),
  });
  hosts.push(host);
  return { host, userDataPath, lines, states };
}

const waitFor = async (done: () => boolean, ms = 20_000): Promise<boolean> => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (done()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return done();
};

describe("Settings > Market's own Solana connection, in the host", () => {
  it("keeps only what answers as Solana's main network, and hands back its host", async () => {
    const settings = settingsStore();
    const { host } = start({ entry: null, ownConnection: settings.store });
    expect(host.connectionState()).toEqual({ saved: null, environment: null });

    // What is not a key or an https address is refused before anything is asked.
    expect(await host.saveConnection("mainnet.helius-rpc.com/?api-key=abc")).toEqual({ ok: false, message: CONNECTION_WORDS.notAnAddress });
    expect(await host.saveConnection("http://rpc.example.com/")).toEqual({ ok: false, message: CONNECTION_WORDS.notHttps });
    expect(settings.calls.checked).toEqual([]);

    // A bare key is Helius's address, checked before it is kept.
    expect(await host.saveConnection(` ${KEY} `)).toEqual({ ok: true, state: { saved: "mainnet.helius-rpc.com", environment: null } });
    expect(settings.calls.checked).toEqual([HELIUS]);
    expect(settings.kept()).toBe(HELIUS);
    // Nothing the renderer gets back holds the key.
    expect(JSON.stringify(host.connectionState())).not.toContain(KEY);

    expect(await host.removeConnection()).toEqual({ ok: true, state: { saved: null, environment: null } });
    expect(settings.kept()).toBeNull();
  });

  it("keeps nothing the check refused, and says why in its words", async () => {
    for (const answer of [
      { ok: false, reason: "not-mainnet", message: CONNECTION_WORDS.notMainnet },
      { ok: false, reason: "no-answer", message: CONNECTION_WORDS.noAnswer },
    ] as const) {
      const settings = settingsStore({ answer });
      const { host } = start({ entry: null, ownConnection: settings.store });
      expect(await host.saveConnection("https://api.devnet.solana.com")).toEqual({ ok: false, message: answer.message });
      expect(settings.calls.saved).toEqual([]);
      expect(host.connectionState().saved).toBeNull();
    }
  });

  it("says a storage failure in a sentence of its own, never the keychain's", async () => {
    const settings = settingsStore();
    const { host } = start({ entry: null, ownConnection: settings.store });
    settings.fail(new MarketConnectionError(CONNECTION_WORDS.noStorage));
    expect(await host.saveConnection(KEY)).toEqual({ ok: false, message: CONNECTION_WORDS.noStorage });
    settings.fail(new Error("macOS Keychain could not store the provider key safely"));
    expect(await host.saveConnection(KEY)).toEqual({ ok: false, message: CONNECTION_WORDS.notKept });
    expect(await host.removeConnection()).toEqual({ ok: false, message: CONNECTION_WORDS.notRemoved });
    settings.fail(new MarketConnectionError(CONNECTION_WORDS.notRemoved));
    expect(await host.removeConnection()).toEqual({ ok: false, message: CONNECTION_WORDS.notRemoved });
  });

  it("says where the connection comes from, the environment's first, and nothing when it cannot tell", async () => {
    const settings = settingsStore({ environment: "rpc.example.com" });
    const { host } = start({ entry: null, ownConnection: settings.store });
    await host.saveConnection(KEY);
    expect(host.connectionState()).toEqual({ saved: "mainnet.helius-rpc.com", environment: "rpc.example.com" });
    const broken: OwnConnectionStore = {
      ...settings.store,
      savedHost: () => { throw new Error("unreadable"); },
      environmentHost: () => { throw new Error("unreadable"); },
    };
    expect(start({ entry: null, ownConnection: broken }).host.connectionState()).toEqual({ saved: null, environment: null });
    // A build without the store keeps nothing and shows nothing.
    const bare = start({ entry: null }).host;
    expect(bare.connectionState()).toEqual({ saved: null, environment: null });
    expect(await bare.saveConnection(KEY)).toEqual({ ok: false, message: CONNECTION_WORDS.notKept });
  });

  it("takes AGENC_MARKET_RPC_URL first, then the person's own key, then AgenC's connection", () => {
    const lines: string[] = [];
    const log = (line: string): void => { lines.push(line); };
    const agenc = (): string => agencConnectionUrl("desktop-0123456789abcdef0123456789abcdef");
    expect(ownRpcUrl({ AGENC_MARKET_RPC_URL: " https://rpc.example.com/0123456789abcdef " }, () => HELIUS, log, agenc)).toBe("https://rpc.example.com/0123456789abcdef");
    expect(ownRpcUrl({}, () => HELIUS, log, agenc)).toBe(HELIUS);
    // An environment value that is not https is not used, as before.
    expect(ownRpcUrl({ AGENC_MARKET_RPC_URL: "http://rpc.example.com/" }, () => HELIUS, log, agenc)).toBe(HELIUS);
    // Nothing of the person's own: AgenC's connection, the default, with this install's id.
    expect(ownRpcUrl({}, () => null, log, agenc)).toBe("https://marketplace.agenc.tech/api/rpc?client=desktop-0123456789abcdef0123456789abcdef");
    expect(lines).toEqual([]);
    // A key that cannot be read back (a locked keychain) is said in the log, and Market goes on with AgenC's connection.
    expect(ownRpcUrl({}, () => { throw new MarketConnectionError("Your own Solana connection could not be read from this computer's secure storage."); }, log, agenc))
      .toBe(agenc());
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/could not be read, so AgenC's is used/);
  });

  it("never logs a connection the person pasted, kept or refused", async () => {
    const settings = settingsStore({ answer: { ok: false, reason: "no-answer", message: CONNECTION_WORDS.noAnswer } });
    // A start that fails with the address in its own error, as any failure could.
    const { host, lines } = start({
      entry: { file: "/nowhere/service.mjs", kind: "bundle" },
      ownConnection: settings.store,
      resolveNode: () => { throw new Error(`could not run near ${HELIUS} (key ${KEY})`); },
    });
    await host.saveConnection(KEY);
    await host.ensureStarted();
    expect(host.state.status).toBe("unavailable");
    expect(lines.some((line) => line.includes("[solana connection]"))).toBe(true);
    expect(lines.join("\n")).not.toContain(KEY);
  });

  it.skipIf(node === null || process.platform === "win32")(
    "hands the wallet service its connection on stdin, never in its arguments or environment, and hides it in what the service says",
    async () => {
      // A stand-in for the service: it notes how it was started and the start-up
      // line it read, says the address on stderr as a careless service might,
      // and answers ready. Then the host finds no wallet socket and gives up.
      const folder = mkdtempSync(join(tmpdir(), "agenc-market-fake-service-"));
      const service = join(folder, "service.mjs");
      writeFileSync(service, [
        'import { mkdirSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        'const dataDir = process.argv[process.argv.indexOf("--data-dir") + 1];',
        "mkdirSync(dataDir, { recursive: true });",
        'let buffered = "";',
        'process.stdin.setEncoding("utf8");',
        'process.stdin.on("data", (chunk) => {',
        "  buffered += chunk;",
        '  const newline = buffered.indexOf("\\n");',
        "  if (newline === -1) return;",
        "  const startup = JSON.parse(buffered.slice(0, newline));",
        '  writeFileSync(join(dataDir, "started.json"), JSON.stringify({ argv: process.argv, env: process.env, rpcUrl: startup.rpcUrl ?? null }));',
        '  process.stderr.write("reading the chain at " + startup.rpcUrl + "\\n");',
        '  process.stdout.write(JSON.stringify({ ready: true }) + "\\n");',
        "});",
        "setInterval(() => {}, 1000);",
      ].join("\n"));
      const { host, userDataPath, lines } = start({
        entry: { file: service, kind: "bundle" },
        rpcUrl: () => HELIUS,
        serviceEnv: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
      });
      await host.ensureStarted();
      expect(host.state.status).toBe("error");
      const started = JSON.parse(readFileSync(join(userDataPath, "wallet", "started.json"), "utf8")) as {
        argv: string[];
        env: Record<string, string>;
        rpcUrl: string | null;
      };
      // It came in the start-up line, whole...
      expect(started.rpcUrl).toBe(HELIUS);
      // ...and in nothing else the service was started with.
      expect(JSON.stringify(started.argv)).not.toContain(KEY);
      expect(JSON.stringify(started.env)).not.toContain(KEY);
      expect(Object.keys(started.env).some((name) => /RPC/i.test(name))).toBe(false);
      // What the service said reached the log without it.
      expect(await waitFor(() => lines.some((line) => line.includes("reading the chain at [solana connection]")), 5_000)).toBe(true);
      expect(lines.join("\n")).not.toContain(KEY);
    },
    30_000,
  );

  it("says AgenC's daily limit in its state, only while real money is on AgenC's connection, asking at most once a minute", async () => {
    let asked = 0;
    const until = Date.now() + 60 * 60_000;
    const settings = settingsStore();
    const store: OwnConnectionStore = {
      ...settings.store,
      agencLimitReached: async () => {
        asked += 1;
        return { until };
      },
    };
    // A start that gets as far as starting, then cannot run the service here.
    const { host, states } = start({
      entry: { file: "/nowhere/service.mjs", kind: "bundle" },
      ownConnection: store,
      resolveNode: () => { throw new Error("no runtime here"); },
    });
    await host.ensureStarted();
    expect(await waitFor(() => host.state.agencLimitReached === true)).toBe(true);
    expect(states.at(-1)?.agencLimitReached).toBe(true);
    expect(asked).toBe(1);
    // Starting again within the minute does not ask again.
    await host.retry();
    expect(asked).toBe(1);
    expect(host.state.agencLimitReached).toBe(true);
    // With the person's own key, the line is not about the connection in use.
    expect(await host.saveConnection(KEY)).toMatchObject({ ok: true });
    expect(host.state.agencLimitReached).toBeUndefined();
    // Back to AgenC's connection: the change forgets the old answer, and the next start asks again.
    await host.removeConnection();
    await host.connectionChanged();
    expect(host.state.agencLimitReached).toBeUndefined();
    await host.ensureStarted();
    expect(await waitFor(() => asked === 2)).toBe(true);
    expect(await waitFor(() => host.state.agencLimitReached === true)).toBe(true);
  });

  it("never asks AgenC's connection while practice money, the environment or the person's own key is in use", async () => {
    let asked = 0;
    const ask = async () => {
      asked += 1;
      return { until: Date.now() + 60_000 };
    };
    const failing = { entry: { file: "/nowhere/service.mjs", kind: "bundle" as const }, resolveNode: () => { throw new Error("no runtime here"); } };
    const fromEnvironment = start({ ...failing, ownConnection: { ...settingsStore({ environment: "rpc.example.com" }).store, agencLimitReached: ask } });
    await fromEnvironment.host.ensureStarted();
    const own = settingsStore();
    const withKey = start({ ...failing, ownConnection: { ...own.store, agencLimitReached: ask } });
    await withKey.host.saveConnection(KEY);
    await withKey.host.ensureStarted();
    const practice = start({ ...failing, entry: { file: "/nowhere/service.mjs", kind: "checkout" }, ownConnection: { ...settingsStore().store, agencLimitReached: ask } });
    await practice.host.setNetwork("sandbox");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked).toBe(0);
    for (const { host } of [fromEnvironment, withKey, practice]) expect(host.state.agencLimitReached).toBeUndefined();
  });

  it("starts nothing when no real-money wallet runs: the next start takes the new connection", async () => {
    const { host, states } = start({ entry: null });
    await host.connectionChanged();
    expect(states).toEqual([]);
    expect(host.state.status).toBe("off");
  });
});

/**
 * A Solana connection on this computer that notes every request and answers
 * none, like one that is down. Its address carries a key, as a provider's does.
 */
async function recordingConnection(): Promise<{ url: string; hits: () => number }> {
  let hits = 0;
  const server = createServer((request) => {
    hits += 1;
    request.resume();
    request.on("end", () => request.socket.destroy());
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/?api-key=${KEY}`, hits: () => hits };
}

describe.skipIf(!live)("a new connection with the real wallet service (real money)", () => {
  it("says at once that AgenC's connection refuses this install for the day, while the wallet would still be waiting", async () => {
    // A stand-in for AgenC's proxy once this install used today's share: every call refused, as the proxy does.
    let refused = 0;
    const resetAt = new Date(Date.now() + 8 * 60 * 60_000).toISOString();
    const server = createServer((request, response) => {
      refused += 1;
      request.resume();
      request.on("end", () => {
        response.writeHead(429, { "content-type": "application/json", "retry-after": "1" });
        response.end(JSON.stringify({ error: { code: "MARKETPLACE_RPC_DAILY_LIMIT_REACHED", message: "Daily marketplace RPC limit reached for this client.", scope: "client", resetAt } }));
      });
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rpc?client=desktop-0123456789abcdef0123456789abcdef`;
    const { host, states } = start({
      rpcUrl: () => url,
      secret: randomBytes(32),
      ownConnection: { ...settingsStore().store, agencLimitReached: () => agencLimitReached(url) },
    });
    const starting = host.ensureStarted();
    // Said while Market is still opening: the wallet's own reads wait out each refusal first.
    expect(await waitFor(() => states.some((state) => state.agencLimitReached === true), 15_000)).toBe(true);
    expect(states.find((state) => state.agencLimitReached === true)?.status).toBe("starting");
    await starting;
    expect(refused).toBeGreaterThan(1);
    expect(host.state.agencLimitReached).toBe(true);
  }, 180_000);

  it("starts the wallet this app runs again with it, at once", async () => {
    const first = await recordingConnection();
    const second = await recordingConnection();
    let current = first.url;
    // The same key on every start, as this app keeps it: the wallet must open again.
    const { host, lines } = start({ rpcUrl: () => current, secret: randomBytes(32) });
    await host.ensureStarted();
    expect(host.state, host.state.message ?? "").toMatchObject({ status: "ready", network: "mainnet" });
    expect(await waitFor(() => first.hits() > 0)).toBe(true);

    current = second.url;
    await host.connectionChanged();
    expect(host.state, host.state.message ?? "").toMatchObject({ status: "ready", network: "mainnet" });
    expect(await waitFor(() => second.hits() > 0)).toBe(true);
    // The wallet that had the old one is gone: nothing asks it any more.
    const before = first.hits();
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(first.hits()).toBe(before);
    expect(lines.join("\n")).not.toContain(KEY);
  }, 120_000);

  it("starts a wallet in the background again with it, and notes which one it holds without the address", async () => {
    const first = await recordingConnection();
    const second = await recordingConnection();
    let current = first.url;
    const secret = randomBytes(32);
    const manager = processManager();
    const { host, userDataPath, lines } = start({
      rpcUrl: () => current,
      secret,
      background: manager,
      backgroundAllowed: (network) => network === "mainnet",
    });
    const folder = join(userDataPath, "wallet", "background");
    const name = backgroundName(userDataPath, "mainnet");
    const pidOf = (): number => Number(readFileSync(join(folder, `${name}.pid`), "utf8"));
    const markOf = (): string => readFileSync(join(folder, `${name}.connection`), "utf8").trim();
    const alive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const pids: number[] = [];
    try {
      await host.ensureStarted();
      expect(host.state, host.state.message ?? "").toMatchObject({ status: "ready", network: "mainnet" });
      pids.push(pidOf());
      expect(lines.some((line) => /background \(process, unlocked\)/.test(line))).toBe(true);
      // The mark names the connection without the address in it.
      expect(markOf()).toBe(connectionMark(secret, first.url));
      expect(readFileSync(join(folder, `${name}.connection`), "utf8")).not.toContain(KEY);
      expect(await waitFor(() => first.hits() > 0)).toBe(true);

      current = second.url;
      await host.connectionChanged();
      // Connected to again as it is first, then started again with the new
      // connection once no agent has a paid job (none here).
      const restarted = (): boolean => {
        try {
          return pidOf() !== pids[0] && markOf() === connectionMark(secret, second.url);
        } catch {
          return false;
        }
      };
      expect(await waitFor(restarted)).toBe(true);
      expect(await waitFor(() => host.state.status === "ready")).toBe(true);
      expect(host.state, host.state.message ?? "").toMatchObject({ status: "ready", network: "mainnet" });
      pids.push(pidOf());
      // A new service, unlocked with the new connection; the old one is gone.
      expect(pids[1]).not.toBe(pids[0]);
      expect(alive(pids[0]!)).toBe(false);
      expect(markOf()).toBe(connectionMark(secret, second.url));
      expect(await waitFor(() => second.hits() > 0)).toBe(true);
      expect(lines.some((line) => /again with the Solana connection now in use/.test(line))).toBe(true);

      // Asked again with nothing changed, it reconnects to the same one.
      await host.retry();
      expect(host.state.status).toBe("ready");
      expect(pidOf()).toBe(pids[1]);
      expect(lines.join("\n")).not.toContain(KEY);
    } finally {
      await host.stop();
      for (const pid of pids) if (pid > 0 && alive(pid)) process.kill(pid, "SIGKILL");
    }
  }, 180_000);
});
