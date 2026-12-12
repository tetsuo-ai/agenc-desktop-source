import { walletHello } from "../../../tests/helpers/wallet-hello.mjs";
import { fixtureClaims } from "./updateHandover.fixture.js";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findOnPath } from "../../shared/commandLaunch.js";
import { unlockOpenProof, unlockServerKeyFile, unlockServerProof } from "../../vendor/agenc-wallet/unlock.js";
import { unlockSocketPath, type BackgroundServiceManager, type BackgroundSpec } from "./marketBackground.js";
import {
  EARN_FINISHING,
  MarketHost,
  marketSocketPath,
  WALLET_UPGRADE_SWITCH_LINE,
} from "./marketHost.js";

const node = findOnPath("node", process.env) ?? process.execPath;
const CAPABILITIES = [
  EARN_FINISHING,
  "job-terms",
  "job-spend-quotes",
  "contests",
  "service-discovery-v1",
  "chosen-work",
  "delivery-review-v4",
  "update-status",
];
const LEGACY_CAPABILITIES = CAPABILITIES.filter((cap) => cap !== "update-status");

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
  if (!path.startsWith("\\\\.\\pipe\\")) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    rmSync(path, { force: true });
  }
  await new Promise<void>((done) => server.listen(path, done));
}

async function until(check: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 300 && !check(); attempt += 1) {
    await new Promise((done) => setTimeout(done, 25));
  }
  if (!check()) throw new Error(`never: ${what}`);
}

interface StandIn {
  readonly calls: Array<[string, unknown]>;
  close(): Promise<void>;
}

async function standIn(options: {
  readonly unlockSocket: string;
  readonly walletSocket: string;
  readonly serverKey: Buffer;
  readonly unlockSecret: Buffer;
  readonly running: boolean;
  readonly legacy?: boolean;
  readonly busy?: () => boolean;
}): Promise<StandIn> {
  const calls: Array<[string, unknown]> = [];
  const open = new Set<Socket>();
  const track = (socket: Socket): void => {
    open.add(socket);
    socket.on("close", () => open.delete(socket));
  };
  let credential = "kept-token";
  let earnEnabled = true;
  const unlock = createServer((socket) => {
    track(socket);
    let clientNonce = "";
    const serverNonce = "srv-nonce-1";
    lines(socket, (message) => {
      const reply = (value: unknown): void => void socket.write(`${JSON.stringify(value)}\n`);
      if (message.type === "hello") {
        clientNonce = typeof message.nonce === "string" ? message.nonce : "";
        const state = options.running ? "open" : "locked";
        const nonce = options.running ? serverNonce : null;
        reply({
          state,
          ...(nonce ? { nonce } : {}),
          proof: unlockServerProof(options.serverKey, state, clientNonce, nonce),
        });
        return;
      }
      if (message.type === "prove") {
        reply({
          ok: true,
          socket: options.walletSocket,
          ownerToken: credential,
          proof: unlockOpenProof(options.unlockSecret, clientNonce, serverNonce, options.walletSocket, credential),
        });
        return;
      }
      if (message.type === "unlock") {
        credential = (message.startup as { ownerToken: string }).ownerToken;
        reply({ ok: true, socket: options.walletSocket });
      }
    });
  });
  const wallet = createServer((socket) => {
    track(socket);
    const authenticate = walletHello();
    let hello = false;
    lines(socket, (message) => {
      const reply = (value: unknown): void => void socket.write(`${JSON.stringify(value)}\n`);
      if (!hello) {
        hello = authenticate(message, credential, reply) !== null;
        return;
      }
      const { id, method, params } = message as { id: number; method: string; params: unknown };
      calls.push([method, params]);
      if (method === "overview") {
        const state = options.busy?.() ? "working" : earnEnabled ? "watching" : "off";
        reply({
          id,
          ok: true,
          result: {
            agents: [{ id: "agent_1", name: "My assistant", scope: null, earn: { enabled: earnEnabled, state } }],
            earning: "own-jobs",
            capabilities: options.legacy ? LEGACY_CAPABILITIES : CAPABILITIES,
          },
        });
        return;
      }
      if (method === "earn.set") {
        const asked = params as { enabled?: unknown };
        earnEnabled = asked.enabled === true;
        const state = options.busy?.() ? "working" : earnEnabled ? "watching" : "off";
        reply({ id, ok: true, result: { id: "agent_1", earn: { enabled: earnEnabled, state } } });
        return;
      }
      if (method === "jobs.list") {
        reply({ id, ok: true, result: { jobs: [] } });
        return;
      }
      reply({ id, ok: true, result: { id: "agent_1", earn: { enabled: earnEnabled, state: earnEnabled ? "watching" : "off" } } });
    });
  });
  await listen(unlock, options.unlockSocket);
  await listen(wallet, options.walletSocket);
  return {
    calls,
    close: async () => {
      for (const socket of open) socket.destroy();
      await new Promise<void>((done) => unlock.close(() => done()));
      await new Promise<void>((done) => wallet.close(() => done()));
    },
  };
}

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) {
    await close().catch(() => undefined);
  }
});

async function setupUpgradeHarness(options: {
  readonly oldMatchesNew?: boolean;
  readonly oldUnlockListen?: boolean;
  readonly handOverMode: "modern" | "older" | "corrupt";
  readonly initialJob?: string | null;
  readonly busyWallet?: () => boolean;
  readonly commandThrows?: boolean;
}) {
  const userDataPath = mkdtempSync(join(tmpdir(), "agenc-linux-upgrade-"));
  const dataDir = join(userDataPath, "wallet");
  const mainnetDir = join(dataDir, "mainnet");
  mkdirSync(mainnetDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(mainnetDir, "vault.json"), "{}");
  const serverKey = randomBytes(32);
  writeFileSync(unlockServerKeyFile(dataDir), serverKey, { mode: 0o600 });
  const unlockSecret = Buffer.alloc(32, 7);

  const serviceFile = join(userDataPath, "new-service.mjs");
  writeFileSync(serviceFile, 'if (process.argv[2] === "update-status") console.log("idle");');
  const walletSocket = marketSocketPath(userDataPath, "mainnet");
  const newUnlockSocket = unlockSocketPath(walletSocket);
  const oldUnlockSocket = walletSocket.startsWith("\\\\.\\pipe\\")
    ? `${walletSocket}-old-deb`
    : join(dirname(walletSocket), "old-deb.open");

  let claims: ReturnType<typeof fixtureClaims> | null = null;
  if (options.handOverMode === "modern") {
    claims = fixtureClaims(userDataPath);
    if (options.initialJob) claims.job(options.initialJob);
  } else if (options.handOverMode === "older") {
    writeFileSync(join(mainnetDir, "service.lock"), String(process.pid));
  } else {
    // Unreadable PID in service.lock -> paidClaims returns "unknown"
    writeFileSync(join(mainnetDir, "service.lock"), "not-a-pid");
    mkdirSync(join(mainnetDir, "update-handover"), { recursive: true, mode: 0o700 });
    writeFileSync(join(mainnetDir, "update-handover", "owner"), "not-a-pid");
  }

  let runningCommand: readonly string[] | null = options.oldMatchesNew
    ? null
    : [node, "/opt/AgenC-0.1.29/service.mjs", "serve", "--data-dir", dataDir, "--socket", walletSocket, "--network", "mainnet", "--unlock-socket", oldUnlockSocket];
  let current: StandIn | null = options.oldUnlockListen === false
    ? null
    : await standIn({
        unlockSocket: options.oldMatchesNew ? newUnlockSocket : oldUnlockSocket,
        walletSocket,
        serverKey,
        unlockSecret,
        running: true,
        legacy: options.handOverMode === "older",
        busy: options.busyWallet,
      });
  let unitRunning = true;
  let stops = 0;
  let starts = 0;
  let throwCommand = options.commandThrows === true;

  const manager: BackgroundServiceManager = {
    kind: "systemd",
    async unitState() {
      return unitRunning ? "running" : "inactive";
    },
    async running() {
      return unitRunning;
    },
    async pid() {
      return unitRunning ? process.pid : null;
    },
    async command(spec: BackgroundSpec) {
      if (throwCommand) throw new Error("systemctl timed out");
      if (!unitRunning) return null;
      return runningCommand ?? spec.command;
    },
    async start(spec: BackgroundSpec) {
      starts += 1;
      unitRunning = true;
      runningCommand = spec.command;
      claims = fixtureClaims(userDataPath);
      current = await standIn({
        unlockSocket: spec.command.at(-1)!,
        walletSocket,
        serverKey,
        unlockSecret,
        running: false,
      });
    },
    async stop() {
      stops += 1;
      unitRunning = false;
      await current?.close();
      current = null;
      rmSync(join(mainnetDir, "service.lock"), { force: true });
      rmSync(join(mainnetDir, "update-handover", "owner"), { force: true });
    },
  };

  const log: string[] = [];
  const host = new MarketHost({
    userDataPath,
    resolveService: () => ({ file: serviceFile, kind: "checkout" }),
    resolveNode: () => node,
    serviceEnv: () => ({ PATH: process.env.PATH }),
    unlockSecret: () => Buffer.from(unlockSecret),
    earnExecutor: () => ({ argv: [node, "-e", "0"], mode: "sandboxed", envAllowlist: [], timeoutMs: 60_000 }),
    realMoneyEarning: () => "own-jobs",
    background: () => manager,
    backgroundAllowed: () => true,
    walletUpdateLookMs: 40,
    onState: () => {},
    onEvent: () => {},
    log: (line) => log.push(line),
  });

  closers.push(async () => {
    await host.stop().catch(() => undefined);
    await current?.close().catch(() => undefined);
    rmSync(userDataPath, { recursive: true, force: true });
  });

  return {
    host,
    log,
    stops: () => stops,
    starts: () => starts,
    setJob: (word: string | null) => {
      if (claims) claims.job(word);
      else if (word === null) {
        claims = fixtureClaims(userDataPath);
      }
    },
    clearCommandError: () => {
      throwCommand = false;
      claims = fixtureClaims(userDataPath);
    },
  };
}

describe("after a Linux .deb upgrade while a systemd background wallet runs", () => {
  it("stops an idle older unit and starts the new version immediately without WALLET_OPEN_FAILED", async () => {
    const test = await setupUpgradeHarness({
      handOverMode: "modern",
      initialJob: null,
      oldUnlockListen: false,
    });

    await test.host.ensureStarted();

    expect(test.stops()).toBe(1);
    expect(test.starts()).toBe(1);
    expect(test.host.state).toMatchObject({ status: "ready", network: "mainnet", message: null });
    expect(test.log.some((line) => line.includes("WALLET_OPEN_FAILED"))).toBe(false);
    expect(test.log.some((line) => line.includes("stopping it to start the new version"))).toBe(true);
  });

  it("leaves a unit with a running paid job alone, shows the plain switch message, and switches once the job ends", async () => {
    const test = await setupUpgradeHarness({
      handOverMode: "modern",
      initialJob: "working",
      oldUnlockListen: false,
    });

    await test.host.ensureStarted();

    expect(test.stops()).toBe(0);
    expect(test.starts()).toBe(0);
    expect(test.host.state).toMatchObject({
      status: "error",
      network: "mainnet",
      message: WALLET_UPGRADE_SWITCH_LINE,
    });
    expect(test.log.some((line) => line.includes("WALLET_OPEN_FAILED"))).toBe(false);

    test.setJob(null);
    await until(() => test.host.state.status === "ready" && test.starts() === 1, "switched to new wallet");

    expect(test.stops()).toBe(1);
    expect(test.host.state.message).toBeNull();
    expect(test.log.some((line) => line.includes("WALLET_OPEN_FAILED"))).toBe(false);
  });

  it("never stops the running unit when Desktop cannot tell whether a paid job runs", async () => {
    const test = await setupUpgradeHarness({
      handOverMode: "corrupt",
      oldUnlockListen: false,
    });

    await test.host.ensureStarted();

    expect(test.stops()).toBe(0);
    expect(test.starts()).toBe(0);
    expect(test.host.state).toMatchObject({
      status: "error",
      network: "mainnet",
      message: WALLET_UPGRADE_SWITCH_LINE,
    });
    expect(test.log.some((line) => line.includes("WALLET_OPEN_FAILED"))).toBe(false);

    test.clearCommandError();
    await until(() => test.host.state.status === "ready" && test.starts() === 1, "switched once readable");
    expect(test.stops()).toBe(1);
    expect(test.host.state.message).toBeNull();
  });

  it("reconnects to an older unit lacking update-handover via its unlock socket, checks paid jobs, and switches when idle", async () => {
    let busy = true;
    const test = await setupUpgradeHarness({
      handOverMode: "older",
      busyWallet: () => busy,
    });

    await test.host.ensureStarted();

    expect(test.host.state).toMatchObject({
      status: "ready",
      network: "mainnet",
      message: WALLET_UPGRADE_SWITCH_LINE,
    });
    expect(test.stops()).toBe(0);
    expect(test.starts()).toBe(0);
    expect(test.log.some((line) => line.includes("WALLET_OPEN_FAILED"))).toBe(false);

    busy = false;
    await until(() => test.starts() === 1 && test.host.state.status === "ready", "older unit replaced when idle");
    expect(test.stops()).toBe(1);
    expect(test.host.state.message).toBeNull();
  });

  it("reconnects normally without stopping when the running unit already uses the new command", async () => {
    const test = await setupUpgradeHarness({
      oldMatchesNew: true,
      handOverMode: "modern",
      initialJob: null,
    });

    await test.host.ensureStarted();

    expect(test.stops()).toBe(0);
    expect(test.starts()).toBe(0);
    expect(test.host.state).toMatchObject({ status: "ready", network: "mainnet", message: null });
    expect(test.log.some((line) => line.includes("WALLET_OPEN_FAILED"))).toBe(false);
  });
});
