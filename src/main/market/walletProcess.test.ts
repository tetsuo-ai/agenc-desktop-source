import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createConnection } from "node:net";
import { bindWalletProcess, pinWalletProcess, walletConnection } from "./walletProcess.js";

describe.skipIf(process.platform !== "linux" && process.platform !== "darwin").each(["native", "process group"])("generation-bound wallet stop (%s)", backend => {
  let dir: string;
  let program: string;
  let groupLeader: string;
  const children: ChildProcess[] = [];
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "process-"));
    program = join(dir, "guard");
    groupLeader = join(dir, "group-leader");
    // Match a launch agent: a group leader in the same login session.
    execFileSync("cc", ["-x", "c", "-", "-o", groupLeader], { input: `
      #include <unistd.h>
      int main(int argc, char **argv) {
        if (argc < 2 || setpgid(0, 0)) return 1;
        execv(argv[1], argv + 1);
        return 1;
      }
    ` });
    execFileSync("cc", [...(backend === "process group" ? ["-DWALLET_TEST_GROUP_PIN"] : []), ...(process.platform === "darwin" ? ["-lproc"] : []), "-std=c11", "-Wall", "-Wextra", "-Werror", "-o", program, "native/wallet-process.c"]);
  });
  afterEach(async () => {
    for (const child of children.splice(0)) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const exit = once(child, "exit");
      child.kill("SIGKILL");
      await exit;
    }
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  async function peer() {
    const socket = join(dir, "socket");
    const lock = join(dir, "lock");
    rmSync(socket, { force: true });
    rmSync(lock, { force: true });
    const child = spawn(groupLeader, [process.execPath, "-e", `
      process.on("SIGTERM", () => process.send("term"));
      process.on("message", message => {
        if (message === "stall") { process.send("stalled"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); }
        else process.send("work");
      });
      require("node:net").createServer(s => s.on("error", () => {})).listen(process.argv[1], 1, () => process.send("ready"));
    `, socket], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
    children.push(child);
    await once(child, "message");
    writeFileSync(lock, String(child.pid));
    const { dev, ino } = statSync(lock, { bigint: true });
    const target = { lock, socket, pid: child.pid!, generation: dev + "-" + ino, grace: 100, until: Date.now() + 2500 };
    return { child, target };
  }

  it.skipIf(backend !== "process group")("pins a wallet in another POSIX session through its session launcher", async () => {
    const socket = join(dir, "session.sock"), lock = join(dir, "session.lock");
    rmSync(socket, { force: true });
    const broker = spawn(process.execPath, ["-e", `
      const {spawn} = require("node:child_process");
      const wallet = spawn(process.argv[1], [process.execPath, "-e",
        'require("node:net").createServer().listen(process.argv[1], () => process.send("ready"))', process.argv[2]],
        {stdio:["ignore","ignore","ignore","ipc"]});
      wallet.once("message", () => process.send(wallet.pid));
      wallet.once("exit", () => process.exit(0));
      process.on("message", args => process.send(spawn(args[0], args.slice(1), {stdio:"ignore"}).pid));
      process.on("disconnect", () => wallet.kill("SIGKILL"));
    `, groupLeader, socket], { detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    children.push(broker);
    const [pid] = await once(broker, "message") as [number];
    writeFileSync(lock, String(pid));
    const { dev, ino } = statSync(lock, { bigint: true });
    const peer = { pid, generation: dev + "-" + ino, lock, socket };
    const connection = createConnection(socket);
    let launched = 0;
    try {
      await once(connection, "connect");
      const pin = await pinWalletProcess(program, { ...peer, connection }, async (file, args) => {
        launched++;
        const started = once(broker, "message");
        broker.send([file, ...args]);
        return { pid: (await started)[0] as number, remove: async () => {} };
      });
      const attempt = () => pin.bind({ ...peer, grace: 100, until: Date.now() + 2000 }, new AbortController().signal);
      const inspection = await attempt();
      await inspection.release();
      const retiring = await attempt();
      expect(await retiring.stop()).toBe(true);
      await retiring.release();
      expect(launched).toBe(1);
    } finally {
      connection.destroy();
      if (broker.connected) broker.disconnect();
    }
  });

  it("uses the retained handle when the stalled wallet's backlog is full", async () => {
    const { target, child } = await peer();
    const connection = walletConnection(() => createConnection(target.socket));
    expect(connection.socket).toBe(connection.result);
    await once(connection.result, "connect");
    const stalled = once(child, "message");
    child.send("stall");
    await stalled;
    const sockets = Array.from({ length: 10 }, () => createConnection(target.socket).on("error", () => {}));
    let pin: Awaited<ReturnType<typeof pinWalletProcess>> | undefined;
    try {
      await delay(50);
      if (process.platform === "linux") await expect(pinWalletProcess(program, target)).rejects.toThrow();
      pin = await pinWalletProcess(program, { ...target, connection: connection.socket });
      const cancel = new AbortController();
      const first = await pin.bind(target, cancel.signal);
      cancel.abort();
      await first.release();
      const acquired = await pin.bind(target, new AbortController().signal);
      expect(await acquired.stop()).toBe(true);
      await acquired.release();
    } finally { sockets.forEach(s => s.destroy()); connection.result.destroy(); await pin?.close(); }
  });

  it("sends graceful stop and fallback to the bound peer after the socket and lock are replaced", async () => {
    const old = await peer();
    const guard = await bindWalletProcess(program, old.target, new AbortController().signal);
    const next = await peer();
    const signal = once(old.child, "message");
    expect(await guard.stop()).toBe(true);
    expect(await signal).toEqual(["term", undefined]);
    await expect(bindWalletProcess(program, old.target, new AbortController().signal)).rejects.toThrow();
    const reply = once(next.child, "message");
    next.child.send("claim");
    expect((await reply)[0]).toBe("work");
    await guard.release();
  });
});
