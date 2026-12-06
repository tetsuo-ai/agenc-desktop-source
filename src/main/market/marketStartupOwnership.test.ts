import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { MarketHost, type MarketServiceEntry } from "./marketHost.js";
import { backgroundName, processManager, type BackgroundServiceManager, type BackgroundSpec } from "./marketBackground.js";
import { packagedWallet, walletArguments } from "./pinnedWallet.js";
import { acquireServiceLock as shippedLock } from "../../../tests/fixtures/shipped-025/service-lock.js";

const service = packagedWallet(resolve("vendor/agenc-wallet-service.mjs"));
function fixture(manager: BackgroundServiceManager | null = null) {
  const profile = mkdtempSync(join(tmpdir(), "wallet-start-"));
  const secret = randomBytes(32);
  const unlockSecret = vi.fn(() => Buffer.from(secret));
  const hosts: MarketHost[] = [];
  const authenticated = new Set<MarketHost>();
  const open = (log: (line: string) => void = () => {}, entry: MarketServiceEntry | null = service) => {
    const host = new MarketHost({
      userDataPath: profile, resolveService: () => entry, resolveNode: () => process.execPath,
      serviceEnv: () => ({ PATH: process.env.PATH, HOME: profile, TMPDIR: tmpdir() }),
      rpcUrl: () => "http://127.0.0.1:9", unlockSecret, earnExecutor: () => null,
      background: () => manager, onState(state) { if (state.status === "ready") authenticated.add(host); }, onEvent() {}, log,
    });
    hosts.push(host);
    return host;
  };
  const provision = () => execFileSync(process.execPath, [...walletArguments(service!), "provision",
    "--data-dir", join(profile, "wallet"), "--network", "mainnet"], {
    env: { PATH: process.env.PATH, HOME: profile, TMPDIR: tmpdir() },
    input: JSON.stringify({ unlockSecret: secret.toString("base64") }) + "\n",
  });
  return { authenticated, profile, data: join(profile, "wallet", "mainnet"), open, provision, unlockSecret, async close() {
    try { for (const host of hosts) await host.stop(); }
    finally { secret.fill(0); rmSync(profile, { recursive: true, force: true }); }
  } };
}

it("recovers a closed empty PID file with the shipped 0.1.25 lock", async () => {
  const test = fixture();
  const lock = join(test.data, "service.lock");
  try {
    mkdirSync(test.data, { recursive: true });
    closeSync(openSync(lock, "wx", 0o600));
    const release = shippedLock(test.data);
    try { expect(readFileSync(lock, "ascii")).toBe(String(process.pid)); }
    finally { release(); }
    expect(existsSync(lock)).toBe(false);
  } finally { await test.close(); }
});

function legacyStartupFixture(mode: string) {
  const manager = mode === "idle registration" ? processManager() : null;
  const test = fixture(manager);
  let started: BackgroundSpec | undefined;
  if (manager) {
    test.provision();
    const old = backgroundName(test.profile, "mainnet");
    manager.unitState = async spec => spec.name === old ? "idle" : await manager.running(spec) ? "running" : "inactive";
    const start = manager.start;
    manager.start = async spec => { started = spec; await start(spec); };
  }
  mkdirSync(test.data, { recursive: true });
  return { ...test, lock: join(test.data, "service.lock"), started: () => started, async close() {
    try { if (started && manager) await manager.stop(started); }
    finally { await test.close(); }
  } };
}

it.skipIf(!service).each(["no manager", "idle registration"])(
  "opens Market after a legacy starter exited before writing its PID (%s)", async mode => {
    const test = legacyStartupFixture(mode);
    const { lock } = test;
    try {
      closeSync(openSync(lock, "wx", 0o600));
      const host = test.open();
      await host.ensureStarted();
      expect(host.state.status).toBe("ready");
      expect(Number(readFileSync(join(lock, "pid"), "ascii"))).toBe(await host.roomWalletPid());
      expect((await host.call("overview", {})).ok).toBe(true);
    } finally { await test.close(); }
  });

it.skipIf(!service).each(["no manager", "idle registration"])(
  "defers to a live legacy PID, then opens after that process exits (%s)", async mode => {
    const test = legacyStartupFixture(mode);
    const { lock } = test;
    const other = spawn(process.execPath, ["-e", 'process.stdout.write("up"); process.stdin.resume()'],
      { stdio: ["pipe", "pipe", "ignore"] });
    const exited = once(other, "exit");
    try {
      await once(other.stdout, "data");
      writeFileSync(lock, String(other.pid));
      utimesSync(lock, 1, 1);
      const host = test.open();
      await host.ensureStarted();
      expect(host.state.status).toBe("error");
      expect(test.unlockSecret).not.toHaveBeenCalled();
      expect(readFileSync(lock, "utf8")).toBe(String(other.pid));
      expect(test.started()).toBeUndefined();
      await host.stop();
      other.stdin.end();
      expect(await exited).toEqual([0, null]);

      const next = test.open();
      await next.ensureStarted();
      expect(next.state.status).toBe("ready");
      expect((await next.call("overview", {})).ok).toBe(true);
    } finally {
      other.stdin.end();
      await exited;
      await test.close();
    }
  }, 15_000);

it.skipIf(!service).each([
  ["reader", "r"], ["writer", "r+"],
])("opens Market on the first attempt while a %s holds the empty legacy PID file", async (_holder, flags) => {
  const test = fixture();
  try {
    test.provision();
    const lock = join(test.data, "service.lock");
    writeFileSync(lock, "", { flag: "wx", mode: 0o600 });
    const holder = spawn(process.execPath, ["-e",
      'require("node:fs").openSync(process.argv[1], process.argv[2]); process.stdout.write("open"); process.stdin.resume();', lock, flags],
      { stdio: ["pipe", "pipe", "ignore"] });
    const exited = once(holder, "exit");
    try {
      await once(holder.stdout, "data");
      const host = test.open();
      await host.ensureStarted();
      expect(host.state.status).toBe("ready");
      expect(test.unlockSecret).toHaveBeenCalledTimes(1);
      expect((await host.call("overview", {})).ok).toBe(true);
      expect(holder.exitCode).toBeNull();
    } finally { holder.stdin.end(); await exited; }
  } finally { await test.close(); }
});

it.skipIf(!service)("serializes two starters recovering an empty legacy PID behind the SQLite owner", async () => {
  const test = fixture();
  try {
    mkdirSync(test.data, { recursive: true });
    const lock = join(test.data, "service.lock");
    closeSync(openSync(lock, "wx", 0o600));
    const db = new DatabaseSync(join(test.data, "service-lock.sqlite"));
    try {
      db.exec("BEGIN EXCLUSIVE");
      const waiting = test.open();
      await waiting.ensureStarted();
      expect(waiting.state.status).toBe("error");
      expect(statSync(lock).size).toBe(0);
      await waiting.stop();
    } finally { db.close(); }
    const hosts = [test.open(), test.open()];
    await Promise.all(hosts.map(host => host.ensureStarted()));
    const ready = hosts.filter(host => host.state.status === "ready");
    expect(ready).toHaveLength(1);
    await hosts.find(host => host !== ready[0])!.stop();
    expect((await ready[0]!.call("overview", {})).ok).toBe(true);
  } finally { await test.close(); }
}, 15_000);

it.skipIf(!service)("keeps an idle registration while its legacy PID could still own the wallet", async () => {
  const manager = { kind: "launchd", unitState: async () => "idle", running: async () => false,
    start: vi.fn(async () => {}), stop: vi.fn(async () => {}) } satisfies BackgroundServiceManager;
  const test = fixture(manager);
  try {
    mkdirSync(test.data, { recursive: true });
    const lock = join(test.data, "service.lock");
    writeFileSync(lock, String(process.pid));
    const host = test.open();
    await host.ensureStarted();
    expect(host.state.status).toBe("error");
    expect(readFileSync(lock, "ascii")).toBe(String(process.pid));
    expect(existsSync(join(test.data, "update-handover", "registration.json"))).toBe(false);
    expect(manager.start).not.toHaveBeenCalled();
    expect(manager.stop).not.toHaveBeenCalled();
  } finally { await test.close(); }
});

it.skipIf(!service)("unlocks a registered wallet after an interrupted legacy PID publication", async () => {
  const manager = processManager();
  const test = fixture(manager);
  let registered: BackgroundSpec | undefined;
  try {
    test.provision();
    const lock = join(test.data, "service.lock");
    closeSync(openSync(lock, "wx", 0o600));
    // The manager already launched the locked wallet before Desktop connects.
    manager.unitState = async spec => {
      if (!registered) { registered = spec; await manager.start(spec); }
      return "running";
    };
    const host = test.open();
    await host.ensureStarted();
    expect(host.state.status).toBe("ready");
    expect(Number(readFileSync(join(lock, "pid"), "ascii"))).toBe(await manager.pid!(registered!));
    expect((await host.call("overview", {})).ok).toBe(true);
    await host.stop();
  } finally {
    if (registered) await manager.stop(registered);
    await test.close();
  }
}, 15_000);

it.skipIf(!service).each([
  ["missing", undefined], ["reused", process.pid], ["dead", 2_147_483_647],
] as const)("lets the exclusive wallet owner recover a directory with a %s PID", async (_label, pid) => {
  const test = fixture();
  const lock = join(test.data, "service.lock");
  mkdirSync(lock, { recursive: true });
  const pidFile = join(lock, "pid");
  if (pid !== undefined) writeFileSync(pidFile, String(pid));
  const inode = statSync(lock).ino;
  try {
    const db = new DatabaseSync(join(test.data, "service-lock.sqlite"));
    try {
      db.exec("BEGIN EXCLUSIVE");
      const waiting = test.open();
      await waiting.ensureStarted();
      expect(waiting.state.status).toBe("error");
      expect(test.unlockSecret).not.toHaveBeenCalled();
      if (pid !== undefined) expect(readFileSync(pidFile, "ascii")).toBe(String(pid));
      await waiting.stop();
    } finally { db.close(); }
    const next = test.open();
    await next.ensureStarted();
    expect(next.state.status).toBe("ready");
    expect(statSync(lock).ino).toBe(inode);
    expect(Number(readFileSync(pidFile, "ascii"))).toBe(await next.roomWalletPid());
    expect((await next.call("overview", {})).ok).toBe(true);
  } finally { await test.close(); }
}, 30_000);

it.skipIf(!service)("opens exactly one wallet on concurrent first starts without a user manager", async () => {
  for (let trial = 0; trial < 18; trial++) {
    const test = fixture();
    let blocker: DatabaseSync | undefined;
    try {
      // Hold the first exclusive transaction until both starters report contention.
      // Subsequent trials use fresh profiles with no control over scheduling.
      if (trial === 0) {
        mkdirSync(test.data, {recursive:true});
        blocker = new DatabaseSync(join(test.data, "service-lock.sqlite"));
        blocker.exec("BEGIN EXCLUSIVE");
      }
      const conflicts = new Set<number>();
      const hosts = [0, 1].map(id => test.open(line => {
        if (line === "market: The wallet is already open in another program on this computer.") conflicts.add(id);
        if (conflicts.size === 2 && blocker) { blocker.close(); blocker = undefined; }
      }));
      await Promise.all(hosts.map(host => host.ensureStarted()));
      if (trial === 0) expect(conflicts.size).toBe(2);
      const ready = hosts.filter(host => host.state.status === "ready");
      expect(ready, `trial ${trial + 1}`).toHaveLength(1);
      expect(test.authenticated.size).toBe(1);
      await hosts.find(host => host !== ready[0])!.stop();
      expect((await ready[0]!.call("overview", {})).ok).toBe(true);
    } finally { blocker?.close(); await test.close(); }
  }
}, 90_000);

it.each([
  ["The wallet is already open in another program on this computer.", 5],
  ["Could not read the wallet settings.", 1],
] as const)("bounds startup attempts for %s", async (message, attempts) => {
  const test = fixture();
  try {
    mkdirSync(test.data, {recursive:true});
    const file = join(test.data, "startup-fixture.mjs");
    writeFileSync(file, `process.stdin.once("data", () => {
      process.stderr.write(${JSON.stringify(message.slice(0, 10))});
      setImmediate(() => { process.stderr.write(${JSON.stringify(message.slice(10) + "\n")}); process.exitCode = 1; process.stdin.destroy(); });
    });`);
    const host = test.open(undefined, {file, kind:"checkout"});
    await host.ensureStarted();
    expect(host.state.status).toBe("error");
    expect(test.unlockSecret).toHaveBeenCalledTimes(attempts);
  } finally { await test.close(); }
}, 15_000);
