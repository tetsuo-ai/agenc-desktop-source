import { hasShippedSource, shippedMarketHost } from "../../../tests/fixtures/shipped-025/marketHost.js";
import { walletHello } from "../../../tests/helpers/wallet-hello.mjs";
import type { WalletProcessTarget } from "./walletProcess.js";
import { unlockServerProof } from "../../vendor/agenc-wallet/unlock.js";
import * as unlock from "../../vendor/agenc-wallet/unlock.js";
import { fixtureClaims } from "./updateHandover.fixture.js";
import { clearPreviousHolds, HANDOVER_WORDS, holdNewClaims, inactiveClaims, liveService, paidClaims, serviceGeneration, retireWallet, retiringRegistration } from "./updateHandover.js";
import { randomBytes } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findOnPath } from "../../shared/commandLaunch.js";
import { backgroundName, launchdManager, systemdUserManager, unlockSocketPath, type BackgroundSpec, type BackgroundServiceManager } from "./marketBackground.js";
import { EARN_FINISHING, UPDATE_WAITS_FOR_PAID_JOB, MarketHost, marketSocketPath } from "./marketHost.js";

const node = findOnPath("node", process.env);
/** Everything this build's wallet names: it is this build's, so the host sends it everything. */
const CAPABILITIES = [EARN_FINISHING, "job-terms", "job-spend-quotes", "contests", "service-discovery-v1", "chosen-work",
  "delivery-review-v4", "room-acp-admission-v2"];

type Job = "busy" | "idle" | "unreadable" | "silent";

interface Wallet {
  readonly calls: Array<[string, unknown]>;
  close(): Promise<void>;
}

function lines(socket: Socket, onLine: (message: Record<string, unknown>) => void): void {
  let buffered = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buffered += chunk;
    for (let newline = buffered.indexOf("\n"); newline !== -1; newline = buffered.indexOf("\n")) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      if (line.length > 0) onLine(JSON.parse(line) as Record<string, unknown>);
    }
  });
}

async function listen(server: Server, path: string): Promise<void> {
  rmSync(path, { force: true });
  await new Promise<void>((done) => server.listen(path, done));
}

/**
 * This build's wallet in the background, with one agent that takes jobs. `job` says what that agent is doing.
 * Whether its Earns are on is kept in the profile (`earns`), as the wallet keeps it in its store across starts.
 */
async function wallet(socketPath: string, job: () => Job, earns: { enabled: boolean }, enableDelayMs = 0, unlockPath = unlockSocketPath(socketPath), stallHandshake = false, legacyKey?: Buffer, unlockError?: string, shipped = false): Promise<Wallet> {
  const calls: Array<[string, unknown]> = [];
  let reads = 0;
  let sellerQueue = Promise.resolve();
  const open = new Set<Socket>();
  const track = (socket: Socket): void => {
    open.add(socket);
    socket.on("close", () => open.delete(socket));
  };
  mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
  let credential = "kept-token";
  const unlock = createServer((socket) => {
    track(socket);
    lines(socket, (message) => {
      const reply = (value: unknown): void => void socket.write(`${JSON.stringify(value)}\n`);
      if (message.type === "hello") reply({ state: "locked", ...(legacyKey && {
        proof: unlockServerProof(legacyKey, "locked", String(message.nonce), null),
      }) });
      if (message.type === "unlock") {
        if (unlockError) return reply({ ok: false, error: unlockError });
        if (legacyKey) calls.push(["legacy unlock", {}]);
        credential = (message.startup as { ownerToken: string }).ownerToken;
        reply({ ok: true, socket: socketPath });
      }
    });
  });
  const agent = () => ({ id: "agent_1", name: "My assistant", scope: null, earn: { enabled: earns.enabled, state: job() === "busy" ? "working" : earns.enabled ? "watching" : "off" } });
  const server = createServer((socket) => {
    track(socket);
    const authenticate = walletHello();
    let hello = false;
    lines(socket, (message) => {
      const reply = (value: unknown): void => void socket.write(`${JSON.stringify(value)}\n`);
      if (!hello) {
        if (stallHandshake) { calls.push(["handshake", {}]); return; }
        if (shipped) {
          hello = true;
          reply({ hello: 1, ok: true, role: message.actAs ? "agent" : "owner", agentId: message.actAs ?? null });
        } else hello = authenticate(message, credential, reply) !== null;
        return;
      }
      const { id, method, params } = message as { id: number; method: string; params: Record<string, unknown> };
      calls.push([method, params]);
      if (method === "overview") {
        reads += 1;
        if (job() === "silent" || (reads > 1 && job() === "unreadable")) {
          // The socket stays open and never answers.
          return;
        }
        reply({ id, ok: true, result: { agents: [agent()], earning: shipped ? "own-jobs" : "open", capabilities: CAPABILITIES } });
        return;
      }
      if (method === "earn.set") {
        // An On is carried out, and answered, only once its funding quote and the agent's start are done.
        const on = params.enabled === true;
        const apply = (): void => {
          earns.enabled = on;
          if (!socket.destroyed) reply({ id, ok: true, result: agent() });
        };
        if (on && enableDelayMs > 0) sellerQueue = sellerQueue.then(() => new Promise(resolve => setTimeout(() => { apply(); resolve(); }, enableDelayMs)));
        else apply();
        return;
      }
      if (method === "work.pending") {
        reply({ id, ok: true, result: ["claim", "submit", "release"].map(action => ({ id: action, action, agentId: "agent_1" })) });
        return;
      }
      if (method === "jobs.list") {
        reply({ id, ok: true, result: { jobs: [] } });
        return;
      }
      reply({ id, ok: true, result: {} });
    });
  });
  await listen(unlock, unlockPath);
  await listen(server, socketPath);
  return {
    calls,
    close: async () => {
      for (const socket of open) socket.destroy();
      await new Promise<void>((done) => unlock.close(() => done()));
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close().catch(() => undefined);
});

async function until(check: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 200 && !check(); attempt += 1) await new Promise((done) => setTimeout(done, 25));
  if (!check()) throw new Error(`never: ${what}`);
}

/**
 * A profile with real money in the background under a stand-in service manager, and a way to open the app on
 * it (`open`): the app before the update, then the relaunched one. `stops` says whether the manager's stop works.
 */
async function profile(job: () => Job, options: {
  readonly service?: string;
  readonly bundleSha?: string;
  readonly resident?: boolean;
  readonly lockedPredecessor?: boolean;
  readonly emptyRegistration?: boolean;
  readonly shared?: { userDataPath: string; earns: { enabled: boolean } };
  readonly unlockError?: string;
  readonly managerKind?: "launchd" | "systemd";
  readonly stopRegistration?: (spec: BackgroundSpec) => Promise<void>;
  readonly legacy?: boolean;
  readonly stallHandshake?: boolean;
  readonly collecting?: () => Promise<void>;
  readonly retainedOnly?: boolean;
  readonly obsolete?: "loaded" | "locked";
  readonly unsupported?: boolean;
  readonly probeFailure?: boolean;
  readonly probeTimeoutMs?: number;
  readonly verifyPairedService?: () => Promise<void>;
  readonly pid?: () => Promise<number | null>;
  readonly stop?: () => Promise<void | false>;
  readonly waitMs?: number;
  readonly lookFailsAfterStop?: boolean;
  /** The wallet exits only this long after its stop, as one with Solana calls in flight does. */
  readonly exitsAfterMs?: number;
  /** How long the update waits for it to exit. */
  readonly stopWaitMs?: number;
  /** An Earns On is carried out and answered only this long after it came, as on mainnet. */
  readonly enableDelayMs?: number;
  /** How long a control request to the wallet may take. */
  readonly controlDeadlineMs?: number;
} = {}) {
  const userDataPath = options.shared?.userDataPath ?? mkdtempSync(join(tmpdir(), "agenc-update-handover-"));
  const socketPath = marketSocketPath(userDataPath, "mainnet");
  const claims = fixtureClaims(userDataPath);
  if (options.resident || options.obsolete || options.emptyRegistration) writeFileSync(join(dirname(claims.lock), "vault.json"), "existing fixture");
  if (job() === "busy") claims.job("working");
  let current: Wallet | null = null;
  const builds: Wallet[] = [];
  const earns = options.shared?.earns ?? { enabled: true };
  let stops = 0;
  if (options.legacy) rmSync(claims.owner);
  const unlockPaths: string[] = [];
  const statusPath = join(userDataPath, "saved-status");
  const saved = (word: string) => writeFileSync(statusPath, word);
  saved("idle");
  const reader = options.service ?? join(userDataPath, "this-build-service.mjs");
  if (!options.service) writeFileSync(reader, options.unsupported ? 'console.error("unknown command: update-status"); process.exitCode = 2;' :
    options.probeFailure ? 'process.exitCode = 1;' :
    `import { readFileSync } from "node:fs";
     if (process.argv[2] === "update-status") console.log(process.argv.at(-1) === ${JSON.stringify(join(userDataPath, "wallet"))}
       ? readFileSync(${JSON.stringify(statusPath)}, "utf8") : "idle");`);

  let empty = options.emptyRegistration === true;
  // The fake manager publishes a live PID in start(). Only a resident or a
  // predecessor about to retire can own the lock before then.
  if ((!options.resident && !options.obsolete) || empty || options.lockedPredecessor) rmSync(claims.lock);
  const manager: BackgroundServiceManager = {
    kind: options.managerKind ?? (options.emptyRegistration || options.obsolete || options.collecting ? "launchd" : "process"),
    pid: options.pid ?? (async () => empty ? null : !current && options.obsolete ? options.obsolete === "loaded" ? null : process.pid + 1 : process.pid),
    running: async spec => empty || current !== null || (!!options.obsolete && !spec.name.match(/-[a-f0-9-]{36}$/)),
    async start(spec) {
      unlockPaths.push(spec.command.at(-1)!);
      fixtureClaims(userDataPath);
      current = await wallet(socketPath, job, earns, options.enableDelayMs, spec.command.at(-1), options.stallHandshake, undefined, options.unlockError);
      builds.push(current);
    },
    async stop(spec) {
      if (options.stopRegistration) return options.stopRegistration(spec);
      if (empty) { empty = false; stops++; return; }
      if (options.legacy) { stops++; await current?.close(); current = null; rmSync(claims.lock, { force: true }); return; }
      if (options.obsolete && !current) return; throw new Error("An update must use the process handle."); },
  };
  const collecting = options.collecting;
  if (collecting) {
    manager.unitState = async spec => {
      if (await manager.running(spec)) return "running";
      if (spec.name === backgroundName(userDataPath, "mainnet")) await collecting();
      return "inactive";
    };
  }
  if (options.obsolete) {
    manager.unitState = async spec => {
      if (!await manager.running(spec)) return "inactive";
      return await manager.pid!(spec) === null ? "idle" : "running";
    };
  }
  if (options.resident) {
    const key = options.lockedPredecessor ? randomBytes(32) : undefined;
    if (key) writeFileSync(unlock.unlockServerKeyFile(join(userDataPath, "wallet")), key);
    const socket = key ? unlockSocketPath(socketPath, "9bc296b9314117c3d9d35359fbe36bd7f6db1eab6d8d6ad123966ffa5fcfd361") : undefined;
    current = await wallet(socketPath, job, earns, options.enableDelayMs, socket, false, key);
    builds.push(current);
  }
  const log: string[] = [];
  const hosts: MarketHost[] = [];
  const open = async (awaitStartup: boolean | "closed" = true): Promise<MarketHost> => {
    const bind = async (target: WalletProcessTarget) => {
      expect(target.pid).toBe(process.pid);
      const captured = current;
      expect(options.legacy).not.toBe(true);
      return {
        release() {},
        async stop() {
          stops++;
          if (await options.stop?.() === false) return false;
          if (options.exitsAfterMs) await new Promise(resolve => setTimeout(resolve, options.exitsAfterMs));
          await captured?.close();
          if (current === captured) { current = null; rmSync(claims.lock, { force: true }); }
          return true;
        },
      };
    };
    const host = new MarketHost({
      userDataPath,
      resolveService: () => ({ file: options.service ?? join(userDataPath, "this-build-service.mjs"), kind: "checkout", sha256: options.bundleSha }),
      bindUpdateProcess: options.retainedOnly ? async () => { throw new Error("backlog full"); } : bind,
      pinUpdateProcess: options.retainedOnly ? async () => ({ closed: false, close: async () => {}, bind }) : undefined,
      resolveNode: () => node!,
      serviceEnv: () => ({ PATH: process.env.PATH }),
      unlockSecret: () => randomBytes(32),
      earnExecutor: () => ({ argv: [node!, "-e", "0"], mode: "sandboxed", envAllowlist: [], timeoutMs: 60_000 }),
      realMoneyEarning: () => "open",
      earningChoice: { takeJobs: () => true, setTakeJobs: () => {}, environment: () => null, room: () => ({ available: true }) },
      verifyPairedService: options.verifyPairedService,
      background: () => manager,
      backgroundAllowed: () => true,
      earningLookMs: 50,
      walletUpdateLookMs: 50,
      quitWaitMaxMs: options.waitMs ?? 20_000,
      updateStopWaitMs: options.stopWaitMs ?? 3_000,
      updateProbeTimeoutMs: options.probeTimeoutMs,
      controlDeadlineMs: options.controlDeadlineMs ?? 250,
      onState: () => {},
      onEvent: () => {},
      log: (line) => log.push(line),
    });
    hosts.push(host);
    await host.prepareUpdateCapability();
    if (awaitStartup !== "closed") {
      const ready = host.ensureStarted();
      if (awaitStartup) await ready;
    }
    return host;
  };
  closers.push(async () => {
    for (const host of hosts) await host.stop().catch(() => undefined);
    await current?.close();
    rmSync(userDataPath, { recursive: true, force: true });
  });
  const paused = (): string[] => {
    const file = join(userDataPath, "wallet", "paused.json");
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { agents?: string[] }).agents ?? [] : [];
  };
  return { open, saved, manager, userDataPath, socketPath, unlockPaths, builds, claims, earns, stops: () => stops, running: () => current !== null, log, paused };
}

const wallets = node === null || process.platform === "win32" ? describe.skip : describe;

wallets("the background wallet at an update (0.1.20 D5)", () => {
  it("quitting for an update without the hand-over left the wallet running, as on 2026-11-30", async () => {
    const test = await profile(() => "idle");
    const host = await test.open();
    expect(host.state).toMatchObject({ status: "ready", network: "mainnet" });
    // The updater's quit: Market's stop keeps a wallet whose agent takes jobs.
    await host.stop();
    expect(test.stops()).toBe(0);
    expect(test.running()).toBe(true);
  }, 30_000);

  it("installs with a silent owner socket and leaves both Earns settings as chosen", async () => {
    for (const enabled of [false, true]) {
      const test = await profile(() => "unreadable");
      test.earns.enabled = enabled;
      const host = await test.open();
      const lines: string[] = [];
      expect(await host.handOverForUpdate(undefined, line => lines.push(line))).toEqual({ ok: true });
      expect(lines).toEqual([HANDOVER_WORDS.checking, HANDOVER_WORDS.stopping]);
      expect(test.earns.enabled).toBe(enabled);
      expect(test.paused()).toEqual([]);
      expect(test.builds[0]!.calls.map(([method]) => method)).not.toContain("earn.set");
      await host.ensureStarted();
      expect(test.builds).toHaveLength(1);
      await host.resumeAfterUpdate();
      expect(test.builds).toHaveLength(2);
      expect(new Set(test.unlockPaths).size).toBe(2);
      expect(test.earns.enabled).toBe(enabled);
    }
  });

  it("holds admissions in the click turn after checking the selected wallet", async () => {
    const test = await profile(() => "idle");
    const host = await test.open();
    const install = host.handOverForUpdate();
    expect(test.claims.held()).toBe(true);
    expect(await install).toEqual({ ok: true });
  });

  it("pins the connected peer before the first wallet handshake replies", async () => {
    const test = await profile(() => "idle", { retainedOnly: true, stallHandshake: true, waitMs: 1500 });
    const host = await test.open(false);
    await until(() => test.builds[0]?.calls.some(([method]) => method === "handshake") === true, "stalled hello");
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    expect(test.stops()).toBe(1);
  });

  it("uses the retained peer even while the first owner overview is unanswered", async () => {
    const test = await profile(() => "silent", { retainedOnly: true, waitMs: 1_000, controlDeadlineMs: 10_000 });
    const host = await test.open(false);
    await until(() => test.builds[0]?.calls.some(([method]) => method === "overview") === true, "unanswered overview");
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    expect(test.stops()).toBe(1);
    expect(test.running()).toBe(false);
  });

  it("withholds handover while ownership is uncertain or the offline journal has work", async () => {
    const test = await profile(() => "idle");
    const host = await test.open("closed");
    const data = dirname(test.claims.lock);
    mkdirSync(test.claims.lock);
    test.claims.job("working");
    test.saved("working");
    expect(inactiveClaims(data)).toBe("unknown");
    expect((await host.handOverForUpdate()).ok).toBe(false);
    test.claims.job(null);
    test.saved("idle");
    expect((await host.handOverForUpdate()).ok).toBe(false);

    rmSync(test.claims.lock, { recursive: true });
    test.saved("working");
    expect(await host.handOverForUpdate()).toEqual({ ok: false, message: HANDOVER_WORDS.offlineJob });
    test.saved("idle");
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    expect(test.stops()).toBe(0);
  });

  it("rechecks wallet ownership after reading an idle offline journal", async () => {
    const test = await profile(() => "idle");
    const host = await test.open("closed");
    writeFileSync(join(test.userDataPath, "this-build-service.mjs"),
      `import { mkdirSync } from "node:fs"; mkdirSync(${JSON.stringify(test.claims.lock)}); console.log("idle");`);
    expect((await host.handOverForUpdate()).ok).toBe(false);
    expect(existsSync(test.claims.lock)).toBe(true);
    expect(test.stops()).toBe(0);
  });

  it("checks a stopped or restored profile with the offline reader and starts no wallet", async () => {
    const dir = mkdtempSync(join(tmpdir(), "handover-offline-reader-"));
    const service = join(dir, "wallet.mjs");
    try {
      writeFileSync(service, 'if (process.argv[2] === "update-status") console.log(process.argv.at(-1).includes("agenc-probe-") ? "idle" : "decision");');
      const test = await profile(() => "idle", { service });
      const host = await test.open("closed");
      mkdirSync(join(test.userDataPath, "wallet", "mainnet", "earn", "agent_first"), { recursive: true });
      expect(await host.handOverForUpdate()).toEqual({ ok: false, message: HANDOVER_WORDS.decision });
      writeFileSync(service, 'if (process.argv[2] === "update-status") console.log("idle");');
      expect(await host.handOverForUpdate()).toEqual({ ok: true });
      expect(test.builds).toHaveLength(0);
      expect(test.stops()).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("waits for exit after the manager acknowledges a stop, including a failed status read", async () => {
    for (const options of [{ exitsAfterMs: 100 }, { lookFailsAfterStop: true }]) {
      const test = await profile(() => "idle", options);
      const host = await test.open();
      expect(await host.handOverForUpdate()).toEqual({ ok: true });
      expect(test.running()).toBe(false);
      expect(test.stops()).toBe(1);
    }
  });

  it("keeps a held result actionable through Submit or Give Back and its confirmation", async () => {
    const test = await profile(() => "busy");
    const host = await test.open();
    const lines: string[] = [];
    const result = host.handOverForUpdate(undefined, line => lines.push(line));
    await until(() => lines.includes(HANDOVER_WORDS.working), "worker");
    test.claims.job("decision");
    await until(() => lines.includes(HANDOVER_WORDS.decision), "decision");
    expect(test.stops()).toBe(0);
    expect(test.earns.enabled).toBe(true);
    test.claims.job("sending");
    await until(() => lines.includes(HANDOVER_WORDS.sending), "confirmation");
    expect(test.stops()).toBe(0);
    test.claims.job(null);
    expect(await result).toEqual({ ok: true });
    expect(test.stops()).toBe(1);
  });

  it.each(["submit", "release"])("lets the owner approve %s while an update waits for a decision", async action => {
    const test = await profile(() => "busy");
    const host = await test.open();
    test.claims.job("decision");
    const result = host.handOverForUpdate();
    await until(test.claims.held, "hold");
    expect(await host.call("work.decide", { id: action, approve: true })).toMatchObject({ ok: true });
    expect(test.stops()).toBe(0);
    test.claims.job(null);
    expect(await result).toEqual({ ok: true });
  });

  it.each(["work.decide", "earn.offer", "earn.approveFunding"] as const)(
    "rechecks the wallet after delayed paired approval of %s", async method => {
      let release!: () => void;
      let checking = false;
      const test = await profile(() => "idle", { verifyPairedService: () => {
        checking = true;
        return new Promise<void>(resolve => { release = resolve; });
      } });
      const host = await test.open();
      const request = host.call(method, method === "work.decide" ? { id: "claim", approve: true }
        : method === "earn.offer" ? { agentId: "agent_1", offer: { enableEarns: true } } : { quoteId: "funding" });
      await until(() => checking, "paired check");
      expect(await host.handOverForUpdate()).toEqual({ ok: true });
      release();
      expect(await request).toMatchObject({ ok: false });
      expect(test.builds[0]!.calls.some(([name]) => name === method)).toBe(false);
      expect(await host.call("work.startManual", { agentId: "agent_1" })).toMatchObject({ ok: false });
    }
  );

  it("keeps an unreadable job status private and leaves the wallet running", async () => {
    const test = await profile(() => "idle", { waitMs: 120 });
    const host = await test.open();
    const label = "private-job-title-with-an-identifier";
    test.claims.job(label);
    const lines: string[] = [];
    expect(await host.handOverForUpdate(undefined, line => lines.push(line))).toEqual({ ok: false, message: HANDOVER_WORDS.unknown });
    expect(lines).toEqual([HANDOVER_WORDS.checking, HANDOVER_WORDS.unknown]);
    expect(test.log.join(" ")).not.toContain(label);
    expect(test.stops()).toBe(0);
  });

  it("releases the hold after timeout, cancellation, or an already cancelled retry", async () => {
    const test = await profile(() => "busy", { waitMs: 180 });
    const host = await test.open();
    expect(await host.handOverForUpdate()).toEqual({ ok: false, message: HANDOVER_WORDS.working });
    const abort = new AbortController();
    const attempt = host.handOverForUpdate(abort.signal, line => {
      if (line === HANDOVER_WORDS.working) abort.abort();
    });
    expect(await attempt).toMatchObject({ ok: false });
    expect(await host.handOverForUpdate(abort.signal)).toMatchObject({ ok: false });
    expect(test.stops()).toBe(0);
    expect(test.claims.held()).toBe(false);
    test.claims.job(null);
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
  });

  it("uses the shipped drain for a resident without update-status", async () => {
    let busy = true;
    const test = await profile(() => busy ? "busy" : "idle", { resident: true, legacy: true, unsupported: true });
    const host = await test.open();
    const lines: string[] = [];
    const installing = host.handOverForUpdate(undefined, line => lines.push(line));
    await until(() => lines.includes(UPDATE_WAITS_FOR_PAID_JOB), "legacy paid job");
    expect(test.claims.held()).toBe(false);
    expect(test.earns.enabled).toBe(false);
    expect(test.stops()).toBe(0);
    busy = false;
    expect(await installing).toEqual({ ok: true });
    expect(test.stops()).toBe(1);
    expect(test.paused()).toEqual(["agent_1"]);
  });

  it("replaces a legacy resident on the current socket after its paid job finishes", async () => {
    let busy = true;
    const test = await profile(() => busy ? "busy" : "idle", { legacy: true, resident: true });
    await test.open();
    await until(() => test.builds[0]!.calls.filter(([method]) => method === "overview").length >= 3, "legacy drain");
    expect(test.stops()).toBe(0);
    expect(test.claims.held()).toBe(false);
    busy = false;
    await until(() => test.builds.length === 2, "replacement");
    expect(test.stops()).toBe(1);
  });

  it("waits for the previous wallet to answer even when the bundled reader works", async () => {
    const test = await profile(() => "unreadable", { legacy: true, resident: true, waitMs: 200, controlDeadlineMs: 50 });
    const host = await test.open();
    const lines: string[] = [];
    expect((await host.handOverForUpdate(undefined, line => lines.push(line))).ok).toBe(false);
    expect(lines).toContain("Waiting for the previous wallet to confirm whether a paid job is open.");
    expect(test.stops()).toBe(0);
    expect(test.claims.held()).toBe(false);
  });

  it("uses the current wallet's claim records when it finishes starting during a legacy wait", async () => {
    const test = await profile(() => "idle", { legacy: true, resident: true, waitMs: 2000 });
    const host = await test.open("closed");
    const lines: string[] = [];
    const install = host.handOverForUpdate(undefined, line => lines.push(line));
    await until(() => lines.some(line => line.includes("previous wallet")), "wallet still starting");
    test.claims.job("restoreConsent");
    linkSync(test.claims.lock, test.claims.owner);
    expect(await install).toEqual({ ok: false, message: HANDOVER_WORDS.restoreConsent });
    expect(test.stops()).toBe(0);
  });

  it("requires a capable bundled reader on an empty profile", async () => {
    const test = await profile(() => "idle", { unsupported: true });
    const host = await test.open("closed");
    expect(await host.handOverForUpdate()).toEqual({ ok: false, message: HANDOVER_WORDS.unsupported });
    expect(test.claims.held()).toBe(false);
  });

  it("reports restored work as an install blocker and lets Core exit for consent", async () => {
    const test = await profile(() => "idle");
    const host = await test.open();
    test.claims.job("restoreConsent");
    expect(await host.handOverForUpdate()).toEqual({ ok: false, message: HANDOVER_WORDS.restoreConsent });
    const quit = await host.beforeCoreShutdown();
    expect(quit.stopCore).toBe(true);
    quit.release();
    expect(test.stops()).toBe(0);
  });

  it("retries a failed capability probe in the background and allows more startup time", async () => {
    const test = await profile(() => "idle", { probeFailure: true, probeTimeoutMs: 120 });
    const host = await test.open("closed");
    expect(test.claims.held()).toBe(false);
    const succeeded = join(test.userDataPath, "probe-succeeded");
    writeFileSync(join(test.userDataPath, "this-build-service.mjs"), `
      import { writeFileSync } from "node:fs";
      if (process.argv.at(-1).includes("agenc-probe-")) {
        setTimeout(() => { writeFileSync(${JSON.stringify(succeeded)}, ""); console.log("idle"); }, 180);
      } else console.log("idle");
    `);
    const lines: string[] = [];
    expect(await host.handOverForUpdate(undefined, line => lines.push(line))).toEqual({ ok: true });
    expect(existsSync(succeeded)).toBe(true);
    expect(lines).toContain(HANDOVER_WORDS.checking);
    expect(test.stops()).toBe(0);
  });

  it("keeps Core available while another agent still works beside a saved owner decision", async () => {
    const test = await profile(() => "idle");
    const host = await test.open();
    test.claims.job("decision");
    const active = join(dirname(test.claims.owner), "jobs", "second");
    writeFileSync(active, "working");
    let ready = false;
    const shutdown = host.beforeCoreShutdown().then(result => { ready = true; return result; });
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(ready).toBe(false);
    expect(test.claims.held()).toBe(true);
    rmSync(active);
    const result = await shutdown;
    expect(result.stopCore).toBe(true);
    result.release();
    expect(test.claims.held()).toBe(false);
  });

  it("blocks a queued claim at dispatch while leaving Submit and Give Back open", async () => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let started = false;
    const test = await profile(() => "busy", { verifyPairedService: () => { started = true; return pending; } });
    const host = await test.open();
    const claim = host.call("work.decide", { id: "claim", approve: true });
    await until(() => started, "paired check");
    test.claims.job("decision");
    const installing = host.handOverForUpdate();
    release();
    expect(await claim).toMatchObject({ ok: false });
    expect(await host.call("work.decide", { id: "submit", approve: true })).toMatchObject({ ok: true });
    expect(await host.call("work.decide", { id: "release", approve: true })).toMatchObject({ ok: true });
    test.claims.job(null);
    expect(await installing).toEqual({ ok: true });
  });

  it("refreshes a missed startup PID lookup and repeats the idle check", async () => {
    let reads = 0;
    const test = await profile(() => "idle", { pid: async () => ++reads === 1 ? null : process.pid });
    const host = await test.open();
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    expect(reads).toBeGreaterThanOrEqual(4);
  });

  it.each([null, process.pid + 1])("requires the same known process at stop (%s)", async pid => {
    let calls = 0;
    const test = await profile(() => "idle", { pid: async () => ++calls === 1 ? process.pid : pid });
    const host = await test.open();
    expect(await host.handOverForUpdate()).toEqual({ ok: false, message: HANDOVER_WORDS.unknown });
    expect(test.stops()).toBe(0);
  });

  it("withdraws a stop if the service changes while Desktop reports progress", async () => {
    const test = await profile(() => "idle");
    const host = await test.open();
    const result = await host.handOverForUpdate(undefined, line => {
      if (line !== HANDOVER_WORDS.stopping) return;
      linkSync(test.claims.lock, test.claims.lock + ".prior");
      fixtureClaims(test.userDataPath);
    });
    expect(result).toEqual({ ok: false, message: HANDOVER_WORDS.unknown });
    expect(test.stops()).toBe(0);
    expect(test.claims.held()).toBe(false);
    expect(test.earns.enabled).toBe(true);
  });

  it.skipIf(!hasShippedSource())("drains the shipped 0.1.25 wallet and resumes its agent on the same profile", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "shipped-host-"));
    const userDataPath = mkdtempSync(join(tmpdir(), "mixed-profile-"));
    const earns = { enabled: true };
    let job: Job = "busy";
    let resident: Wallet | null = null;
    const OldHost = shippedMarketHost(scratch);
    const socket = marketSocketPath(userDataPath, "mainnet");
    const manager: BackgroundServiceManager = {
      kind: "process", running: async () => resident !== null,
      start: async () => { resident = await wallet(socket, () => job, earns, 0, unlockSocketPath(socket), false, undefined, undefined, true); },
      stop: async () => { await resident?.close(); resident = null; },
    };
    const host = new OldHost({ userDataPath, resolveService: () => ({ file: join(scratch, "service.mjs"), kind: "checkout" }),
      resolveNode: () => node!, serviceEnv: () => ({}), unlockSecret: () => randomBytes(32),
      background: () => manager, backgroundAllowed: () => true, realMoneyEarning: () => "own-jobs",
      earnExecutor: () => ({ argv: [node!, "-e", "0"], mode: "sandboxed", envAllowlist: [], timeoutMs: 60000 }),
      earningLookMs: 50, onEvent: () => {}, onState: () => {}, log: () => {} });
    closers.push(async () => {
      await host.stop();
      await resident?.close();
      rmSync(scratch, { recursive: true, force: true });
      rmSync(userDataPath, { recursive: true, force: true });
    });
    await host.ensureStarted();
    expect(host.state.status).toBe("ready");
    const drain = host.handOverForUpdate();
    await expect.poll(() => earns.enabled).toBe(false);
    expect(resident).not.toBeNull();
    job = "idle";
    expect(await drain).toEqual({ ok: true });
    await host.stop();
    expect(resident).toBeNull();
    const next = await profile(() => job, { shared: { userDataPath, earns } });
    expect((await next.open()).state.status).toBe("ready");
    await expect.poll(() => earns.enabled).toBe(true);
    await expect.poll(next.paused).toEqual([]);
    expect(next.builds).toHaveLength(1);
  });

  it("logs a fixed failure code for a wallet unlock refusal", async () => {
    const test = await profile(() => "idle", { unlockError: "Authorization: Bearer fixture-private-header" });
    await test.open();
    expect(test.log.join("\n")).not.toContain("fixture-private-header");
    expect(test.log).toContain("market: background wallet failed (WALLET_OPEN_FAILED)");
  });

  it.each(["systemd", "launchd"] as const)("leaves a successor under the same %s registration running", async kind => {
    const stopped: string[] = [];
    let registered = "predecessor";
    const run = async (_cmd: string, args: readonly string[]) => {
      if (args.includes("stop") || args.includes("bootout")) stopped.push(registered);
      return { status: 0, stdout: "", stderr: "" };
    };
    const manager = kind === "systemd" ? systemdUserManager(run) : launchdManager(run, 1234);
    const locked = kind === "systemd";
    const test = await profile(() => "idle", {
      managerKind: kind, resident: locked, lockedPredecessor: locked, legacy: locked, emptyRegistration: !locked,
      pid: async () => locked ? process.pid : null,
      // A restart is possible even after the last inspection, before the name-based stop is dispatched.
      stopRegistration: spec => { registered = "successor"; return manager.stop(spec); },
    });
    if (!locked) test.manager.unitState = manager.unitState; // Loaded label, exit unconfirmed.
    test.saved("idle");
    const host = await test.open();
    expect(stopped).toEqual([]);
    expect(test.unlockPaths).toHaveLength(0);
    expect(host.state.status).toBe("error");
  });

  it.each(["launchd", "systemd"] as const)("opens Market under a fresh %s name after a clean exit", async kind => {
    const test = await profile(() => "idle", { emptyRegistration: true, managerKind: kind });
    const old = backgroundName(test.userDataPath, "mainnet");
    const start = vi.spyOn(test.manager, "start");
    const stop = vi.spyOn(test.manager, "stop");
    const run = async (_command: string, args: readonly string[]) => {
      const target = (name: string) => kind === "launchd" ? "gui/501/" + name : name + ".service";
      const loaded = args.at(-1) === target(old);
      const running = start.mock.calls.some(([spec]) => args.at(-1) === target(spec.name));
      if (args.includes("print")) {
        const stdout = running ? `state = running\npid = ${process.pid}\n` : "state = not running\nlast exit code = 0\n";
        return { status: loaded || running ? 0 : 113, stdout, stderr: "" };
      }
      if (args.includes("is-active")) return { status: running ? 0 : loaded ? 3 : 4, stdout: "", stderr: "" };
      if (args.includes("--value")) return { status: 0, stdout: String(running ? process.pid : 0), stderr: "" };
      return { status: 0, stderr: "", stdout: [
        `LoadState=${loaded || running ? "loaded" : "not-found"}`, `ActiveState=${running ? "active" : "inactive"}`,
        `SubState=${running ? "running" : "dead"}`, `MainPID=${running ? process.pid : 0}`, "ControlPID=0", "Job=",
      ].join("\n") };
    };
    const native = kind === "launchd" ? launchdManager(run, 501) : systemdUserManager(run, []);
    Object.assign(test.manager, { running: native.running, pid: native.pid, unitState: native.unitState });
    const host = await test.open();
    expect(host.state.status).toBe("ready");
    expect(start).toHaveBeenCalledTimes(1);
    const spec = start.mock.calls[0]![0];
    const suffix = spec.name.slice(old.length);
    expect(spec.name.startsWith(old)).toBe(true);
    expect(suffix).toMatch(/^-[a-f0-9-]{36}$/);
    expect(test.unlockPaths).toEqual([unlockSocketPath(test.socketPath, suffix)]);
    await host.stop();
    const reopened = await test.open("closed");
    await reopened.stopLeftovers();
    await reopened.ensureStarted();
    expect(reopened.state.status).toBe("ready");
    expect(start).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
  });

  it.each(["working", "unknown", "PID missing", "PID unreadable", "live PID"])(
    "keeps the registration when the wallet check reports %s", async reason => {
      const test = await profile(() => "idle", { emptyRegistration: true });
      test.manager.unitState = async () => "idle";
      if (reason === "working" || reason === "unknown") test.saved(reason);
      else {
        mkdirSync(test.claims.lock);
        if (reason !== "PID missing") {
          writeFileSync(join(test.claims.lock, "pid"), reason === "live PID" ? String(process.pid) : "incomplete");
        }
      }
      const host = await test.open();
      expect(host.state.status).toBe("error");
      expect(existsSync(join(dirname(test.claims.owner), "registration.json"))).toBe(false);
      expect(test.unlockPaths).toEqual([]);
      expect(test.stops()).toBe(0);
    },
  );

  it("keeps the launchd label when a live successor appears during the saved-job check", async () => {
    const test = await profile(() => "idle", { emptyRegistration: true });
    const manager = launchdManager(async () => {
      const successor = existsSync(join(test.userDataPath, "checked"));
      return { status: 0, stderr: "", stdout: successor ? `state = running\npid = ${process.pid}\n` : "state = exited\nlast exit code = 0\n" };
    }, 501);
    Object.assign(test.manager, { running: manager.running, pid: manager.pid, unitState: manager.unitState });
    const reader = join(test.userDataPath, "this-build-service.mjs");
    writeFileSync(reader, `import { writeFileSync } from "node:fs";
      if (process.argv.at(-1) === ${JSON.stringify(join(test.userDataPath, "wallet"))})
        writeFileSync(${JSON.stringify(join(test.userDataPath, "checked"))}, "");
      console.log("idle");`);
    const host = await test.open();
    expect(existsSync(join(test.userDataPath, "checked"))).toBe(true);
    expect(host.state.status).toBe("error");
    expect(existsSync(join(dirname(test.claims.owner), "registration.json"))).toBe(false);
    expect(test.unlockPaths).toEqual([]);
    expect(test.stops()).toBe(0);
  });

  it("defers a fresh generation if the previous label gains a PID after rotation", async () => {
    const test = await profile(() => "idle", { emptyRegistration: true });
    const old = backgroundName(test.userDataPath, "mainnet");
    const file = join(dirname(test.claims.owner), "registration.json");
    test.manager.unitState = async spec => {
      if (spec.name !== old) return "inactive";
      return existsSync(file) ? "running" : "idle";
    };
    const host = await test.open();
    expect(host.state.status).toBe("error");
    expect(JSON.parse(readFileSync(file, "utf8")).abandoned).toBe("");
    await host.ensureStarted();
    expect(test.unlockPaths).toEqual([]);
    expect(test.stops()).toBe(0);
  });

  it("gives a recovery action when the wallet connection reaches its retry limit", async () => {
    const test = await profile(() => "idle", { emptyRegistration: true });
    const query = vi.spyOn(test.manager, "running").mockRejectedValue(new Error("No answer"));
    const host = await test.open("closed");
    const start = vi.spyOn(host, "ensureStarted");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await host.ensureStarted();
      for (const delay of [1500, 3000, 4500, 6000]) {
        await vi.advanceTimersByTimeAsync(delay);
        await start.mock.results.at(-1)!.value;
      }
      expect(query).toHaveBeenCalledTimes(5);
      expect(host.state).toMatchObject({ status: "error", message: "Restart your computer, then open Market." });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(query).toHaveBeenCalledTimes(5);
      expect(test.unlockPaths).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it("restarts the paid service after a cancelled update while practice stays selected", async () => {
    const test = await profile(() => "idle", { resident: true });
    writeFileSync(join(test.userDataPath, "wallet", "desktop.json"), JSON.stringify({ network: "sandbox" }));
    const host = await test.open("closed");
    test.claims.job("decision");
    expect(await host.handOverForUpdate()).toMatchObject({ ok: false, message: HANDOVER_WORDS.decision });
    expect(test.claims.held()).toBe(false);
    test.claims.job(null);
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    expect(test.claims.held()).toBe(true);
    expect(test.stops()).toBe(1);
    expect(test.running()).toBe(false);
    await host.resumeAfterUpdate();
    expect(test.running()).toBe(true);
    expect(host.state.network).toBe("sandbox");
    expect(test.claims.held()).toBe(false);
    expect(test.earns.enabled).toBe(true);
    expect(await host.roomWalletPid()).toBe(process.pid);
    linkSync(test.claims.lock, test.claims.lock + ".prior");
    fixtureClaims(test.userDataPath); // Same PID, different wallet generation.
    expect(await host.roomWalletPid()).toBeNull();
  });

  it("recovers a surviving retirement at launch with practice selected and no resume flag", async () => {
    const test = await profile(() => "idle", { resident: true });
    const data = join(test.userDataPath, "wallet", "mainnet");
    const flag = join(data, "update-handover", "resume-background");
    writeFileSync(join(test.userDataPath, "wallet", "desktop.json"), JSON.stringify({ network: "sandbox" }));
    retireWallet(data, paidClaims(data).generation!);
    expect(existsSync(flag)).toBe(false);
    const host = await test.open("closed");
    await host.stopLeftovers();
    expect(host.state.network).toBe("sandbox");
    expect(test.stops()).toBe(1);
    expect(test.builds).toHaveLength(2);
    expect(test.running()).toBe(true);
    expect(paidClaims(data).retiring).toBe(false);
    expect(existsSync(flag)).toBe(false);
  });

  it.each(["idle", "working", "unreadable"])("checks an exited launch agent with no retirement record (%s)", async status => {
    const test = await profile(() => "idle", { obsolete: "loaded",
      ...(status === "unreadable" && { pid: async () => { throw new Error("manager unavailable"); } }) });
    rmSync(test.claims.lock);
    test.saved(status);
    writeFileSync(join(test.userDataPath, "wallet", "desktop.json"), JSON.stringify({ network: "sandbox" }));
    const host = await test.open("closed");
    expect((await host.handOverForUpdate()).ok).toBe(status === "idle");
    expect(existsSync(join(dirname(test.claims.owner), "registration.json"))).toBe(status === "idle");
    expect(test.stops()).toBe(0);
  });

  it.each(["loaded", "locked"] as const)("checks the %s obsolete registration before reconnecting", async obsolete => {
    const test = await profile(() => "idle", { obsolete, waitMs: 2000 });
    const data = join(test.userDataPath, "wallet", "mainnet");
    const { generation, pid } = paidClaims(data);
    retiringRegistration(data, pid!, generation!);
    rmSync(test.claims.lock);
    writeFileSync(join(test.userDataPath, "wallet", "desktop.json"), JSON.stringify({ network: "sandbox" }));
    const host = await test.open("closed");
    await host.stopLeftovers();
    expect(test.stops()).toBe(0);
    if (obsolete === "loaded") {
      expect(test.running()).toBe(true);
      expect(test.unlockPaths).toHaveLength(1);
      expect(test.unlockPaths[0]).not.toBe(unlockSocketPath(test.socketPath));
    } else {
      expect(test.unlockPaths).toEqual([]);
      expect(host.state.message).toBe("Restart your computer, then open Market.");
    }
  });

  it("leaves a live successor under a name saved for cleanup by an older build", async () => {
    const test = await profile(() => "idle", { emptyRegistration: true });
    const data = dirname(test.claims.owner);
    const old = backgroundName(test.userDataPath, "mainnet");
    const row = { suffix: "-12345678-1234-1234-1234-123456789abc", abandoned: "" };
    const file = join(data, "registration.json");
    writeFileSync(file, JSON.stringify(row));
    test.manager.unitState = async spec => spec.name === old ? "running" : "inactive";
    const host = await test.open("closed");
    await host.stopLeftovers();
    await host.ensureStarted();
    expect(test.stops()).toBe(0);
    expect(test.unlockPaths).toEqual([]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(row);
    expect(host.state.status).toBe("error");
  });

  it("leaves an unlocked successor running when startup finds the previous retirement", async () => {
    const test = await profile(() => "busy", { resident: true });
    const data = join(test.userDataPath, "wallet", "mainnet");
    const { pid, generation } = paidClaims(data);
    retiringRegistration(data, pid!, generation!);
    linkSync(test.claims.lock, test.claims.lock + ".old");
    fixtureClaims(test.userDataPath).job("working");
    writeFileSync(join(test.userDataPath, "wallet", "desktop.json"), JSON.stringify({ network: "sandbox" }));
    const host = await test.open("closed");
    await host.stopLeftovers();
    expect(test.stops()).toBe(0);
    expect(test.running()).toBe(true);
    expect(paidClaims(data).status).toBe("working");
  });

  it("seals admissions when installation joins after replacement has started collecting the old registration", async () => {
    let finish!: () => void;
    let collecting = false;
    const collected = new Promise<void>(resolve => { finish = resolve; });
    const test = await profile(() => "idle", { resident: true, collecting: () => { collecting = true; return collected; } });
    const data = dirname(test.claims.lock);
    retireWallet(data, paidClaims(data).generation!);
    const host = await test.open();
    await until(() => collecting, "collecting obsolete registration");
    expect(test.claims.held()).toBe(false);
    const installing = host.handOverForUpdate();
    expect(test.claims.held()).toBe(true);
    finish();
    expect(await installing).toEqual({ ok: true });
    expect(test.unlockPaths).toEqual([]);
    expect(test.stops()).toBe(1);
    expect(test.claims.held()).toBe(true);
  });

  it("continues an install click that arrives during automatic replacement", async () => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const test = await profile(() => "idle", { resident: true, stop: () => pending });
    const data = join(test.userDataPath, "wallet", "mainnet");
    retireWallet(data, paidClaims(data).generation!);
    test.claims.job("working");
    const host = await test.open();
    await until(() => test.claims.held(), "automatic wait");
    const lines: string[] = [];
    const installing = host.handOverForUpdate(undefined, line => lines.push(line));
    test.claims.job("decision");
    await until(() => lines.includes(HANDOVER_WORDS.decision), "installer progress");
    test.claims.job(null);
    await until(() => test.stops() === 1, "automatic stop");
    finish();
    expect(await installing).toEqual({ ok: true });
    expect(test.stops()).toBe(1);
    expect(test.builds).toHaveLength(1);
    expect(test.claims.held()).toBe(true);
    expect(test.running()).toBe(false);
  });

  it("keeps the original install pending when the wallet exits after 31 seconds", async () => {
    const test = await profile(() => "idle", { stopWaitMs: 30_000, exitsAfterMs: 31_000, waitMs: 38_000 });
    const host = await test.open();
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    expect(test.stops()).toBe(1);
    expect(test.builds).toHaveLength(1);
  }, 42_000);

  it("bounds the profile hold when stop confirmation never arrives", async () => {
    const test = await profile(() => "idle", { waitMs: 250, stop: () => new Promise(() => {}) });
    const host = await test.open();
    expect(await host.handOverForUpdate()).toEqual({ ok: false, message: HANDOVER_WORDS.stopping });
    await until(() => !test.claims.held(), "profile hold released");
    expect(paidClaims(join(test.userDataPath, "wallet", "mainnet")).retiring).toBe(false);
    expect(test.stops()).toBe(1);
  });

  it("checks the clock after PID lookup even when the deadline timer has not run", async () => {
    let count = 0;
    const now = Date.now.bind(Date);
    const test = await profile(() => "idle", { waitMs: 200, pid: async () => {
      if (++count === 2) vi.spyOn(Date, "now").mockImplementation(() => now() + 1_000);
      return process.pid;
    } });
    try {
      const host = await test.open();
      expect(await host.handOverForUpdate()).toMatchObject({ ok: false });
      expect(test.stops()).toBe(0);
    } finally { vi.restoreAllMocks(); }
  });

  it("includes the PID lookup in the deadline and does not dispatch a late stop", async () => {
    let count = 0;
    let finish!: (pid: number) => void;
    const pending = new Promise<number>(resolve => { finish = resolve; });
    const test = await profile(() => "idle", { waitMs: 80, pid: async () => ++count === 1 ? process.pid : pending });
    const host = await test.open();
    expect(await host.handOverForUpdate()).toMatchObject({ ok: false });
    finish(process.pid);
    await Promise.resolve();
    expect(test.stops()).toBe(0);
  });
});

it("checks stopped profiles and interrupted startup without opening any worker journal", () => {
  const profile = mkdtempSync(join(tmpdir(), "handover-offline-"));
  const data = join(profile, "wallet", "mainnet");
  try {
    expect(inactiveClaims(data)).toBe("idle");
    const claims = fixtureClaims(profile);
    expect(inactiveClaims(data)).toBe("unknown");
    claims.job("decision");
    rmSync(claims.lock);
    expect(inactiveClaims(data)).toBe("decision");
    claims.job(null);
    expect(inactiveClaims(data)).toBe("idle");
    rmSync(claims.owner);
    mkdirSync(join(data, "earn", "agent_first"), { recursive: true });
    expect(inactiveClaims(data)).toBe("offline");
  } finally { rmSync(profile, { recursive: true, force: true }); }
});

it("refuses a stale generation even with the same PID and clears orphan holds without reopening a retired wallet", () => {
  const profile = mkdtempSync(join(tmpdir(), "handover-generation-"));
  const data = join(profile, "wallet", "mainnet");
  try {
    const claims = fixtureClaims(profile);
    const wallet = paidClaims(data);
    holdNewClaims(data);
    retireWallet(data, wallet.generation!);
    clearPreviousHolds(data);
    expect(claims.held()).toBe(false);
    expect(paidClaims(data)).toMatchObject({ status: "idle", retiring: true });
    rmSync(claims.lock);
    writeFileSync(claims.lock, String(process.pid));
    expect(paidClaims(data)).toEqual({ status: "older" });
  } finally { rmSync(profile, { recursive: true, force: true }); }
});

it("follows the shipped decimal PID through migration to a directory lock", () => {
  const profile = mkdtempSync(join(tmpdir(), "wallet-lock-upgrade-"));
  const data = join(profile, "wallet", "mainnet");
  const lock = join(data, "service.lock");
  const dir = join(data, "update-handover");
  mkdirSync(join(dir, "jobs"), { recursive: true });
  try {
    writeFileSync(lock, String(process.pid));
    expect(liveService(data)).toBe(process.pid);
    expect(paidClaims(data).status).toBe("older");
    rmSync(lock);
    mkdirSync(lock);
    const pid = join(lock, "pid");
    writeFileSync(pid, String(process.pid));
    linkSync(pid, join(dir, "owner"));
    expect(liveService(data)).toBe(process.pid);
    expect(paidClaims(data)).toMatchObject({ status: "idle", ...serviceGeneration(data) });
    const undo = retireWallet(data, serviceGeneration(data)!.generation);
    expect(paidClaims(data).retiring).toBe(true);
    undo();
  } finally { rmSync(profile, { recursive: true, force: true }); }
});
