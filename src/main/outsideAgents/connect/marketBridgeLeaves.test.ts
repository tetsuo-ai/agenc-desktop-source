/**
 * An outside agent's Market bridge runs from the app's own binary, so it would hold an update's bundle swap. It leaves
 * when the Desktop that announced an update is gone, and stays in every other case.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { CONNECT_DIR } from "./marketConnections.js";
import { announceLeaving, clearLeaving, LEAVING_FILE } from "./leaving.js";

const BRIDGE = join(import.meta.dirname, "..", "market-bridge.mjs");
const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

function folder(): { data: string; dir: string } {
  const data = mkdtempSync(join(tmpdir(), "agenc-leaving-"));
  const dir = join(data, CONNECT_DIR);
  mkdirSync(dir, { mode: 0o700 });
  chmodSync(dir, 0o700);
  cleanups.push(() => rmSync(data, { recursive: true, force: true }));
  return { data, dir };
}

/** A pid that is gone: a child that has exited. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await new Promise(resolve => child.once("exit", resolve));
  return child.pid!;
}

function startBridge(data: string, args: string[] = ["--agent", "claude-code", "--desktop-data", data]): { child: ChildProcess; out: { stdout: string; stderr: string }; exited: Promise<number | null> } {
  const child = spawn(process.execPath, [BRIDGE, ...args], { stdio: ["pipe", "pipe", "pipe"] });
  cleanups.push(() => child.kill("SIGKILL"));
  const out = { stdout: "", stderr: "" };
  child.stdout!.on("data", chunk => { out.stdout += String(chunk); });
  child.stderr!.on("data", chunk => { out.stderr += String(chunk); });
  return { child, out, exited: new Promise<number | null>(resolve => child.once("exit", code => resolve(code))) };
}

const within = <T>(promise: Promise<T>, ms: number): Promise<T | "still running"> =>
  Promise.race([promise, new Promise<"still running">(resolve => setTimeout(() => resolve("still running"), ms))]);

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** The bridge ignores an announcement older than its own start, so tests announce after it runs. */
const started = async (data: string) => { const bridge = startBridge(data); await pause(500); return bridge; };
const write = (dir: string, record: Record<string, unknown>, mode = 0o600) =>
  writeFileSync(join(dir, LEAVING_FILE), JSON.stringify({ version: 1, ...record }), { mode });

describe("the Market bridge during an update", () => {
  it("names the same folder as the connection store", () => {
    expect(CONNECT_DIR).toBe("market-connect");
  });

  it("leaves once Desktop announced an update and is gone, and says why on stderr", async () => {
    const { data } = folder();
    const bridge = await started(data);
    announceLeaving(data, await deadPid());
    expect(await within(bridge.exited, 8000)).toBe(0);
    expect(bridge.out.stderr).toContain("AgenC is updating. Start the Market tools again when it is back.");
  }, 15_000);

  it("leaves in paired mode too: the paired file's grandparent is the folder the announcement goes to", async () => {
    const { data } = folder();
    mkdirSync(join(data, "market-installations"), { mode: 0o700 });
    const bridge = startBridge(data, ["--paired", join(data, "market-installations", "abc.pair.json")]);
    await pause(500);
    announceLeaving(data, await deadPid());
    expect(await within(bridge.exited, 8000)).toBe(0);
  }, 15_000);

  it("keeps a call in flight until its answer is written, then leaves", async () => {
    const { data, dir } = folder();
    // A Desktop that is gone but left its socket file: the call reaches it and waits for an answer.
    const socketDir = mkdtempSync(join(tmpdir(), "al-"));
    cleanups.push(() => rmSync(socketDir, { recursive: true, force: true }));
    const socket = join(socketDir, "d.sock");
    const dead = await deadPid();
    const server: Server = createServer((request, response) => {
      response.setHeader("Content-Type", "application/json");
      if (request.method === "GET") { response.end(JSON.stringify({ challenge: "c".repeat(43) })); return; }
      setTimeout(() => { response.statusCode = 403; response.end(JSON.stringify({ message: "held then refused" })); }, 3000);
    });
    await new Promise<void>(resolve => server.listen(socket, resolve));
    cleanups.push(() => server.close());
    writeFileSync(join(dir, "desktop.json"), JSON.stringify({ version: 1, socket, pid: dead }), { mode: 0o600 });
    const bridge = await started(data);
    bridge.child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "market_find", arguments: {} } }) + "\n");
    await pause(300);
    announceLeaving(data, dead);
    // Two checks pass while the call waits: the bridge stays and has written nothing.
    expect(await within(bridge.exited, 2000)).toBe("still running");
    expect(bridge.out.stdout).toBe("");
    expect(await within(bridge.exited, 8000)).toBe(0);
    expect(bridge.out.stdout).toContain('"id":7');
    expect(bridge.out.stdout).toContain("held then refused");
  }, 20_000);

  it.each([
    ["Desktop is still running", async () => ({ pid: process.pid, at: Date.now() })],
    ["the announcement is older than 150 s", async () => ({ pid: await deadPid(), at: Date.now() - 160_000 })],
    ["the announcement is from the future", async () => ({ pid: await deadPid(), at: Date.now() + 60_000 })],
    ["the pid is 0", async () => ({ pid: 0, at: Date.now() })],
    ["the pid is text", async () => ({ pid: "1234", at: Date.now() })],
    ["the time is text", async () => ({ pid: await deadPid(), at: "now" })],
  ] as const)("stays when %s", async (_name, record) => {
    const { data, dir } = folder();
    const bridge = await started(data);
    write(dir, await record());
    expect(await within(bridge.exited, 3500)).toBe("still running");
  }, 15_000);

  it("stays when a newer Desktop published its socket, but not for the announcing Desktop's own leftover", async () => {
    const { data, dir } = folder();
    const dead = await deadPid();
    const bridge = await started(data);
    writeFileSync(join(dir, "desktop.json"), JSON.stringify({ version: 1, socket: "/tmp/x.sock", pid: process.pid }), { mode: 0o600 });
    announceLeaving(data, dead);
    expect(await within(bridge.exited, 3500)).toBe("still running");
    // The announcing Desktop died without unpublishing: its desktop.json does not count.
    writeFileSync(join(dir, "desktop.json"), JSON.stringify({ version: 1, socket: "/tmp/x.sock", pid: dead }), { mode: 0o600 });
    expect(await within(bridge.exited, 5000)).toBe(0);
  }, 20_000);

  it("ignores an announcement older than the bridge itself", async () => {
    const { data, dir } = folder();
    write(dir, { pid: await deadPid(), at: Date.now() - 1000 });
    const bridge = await started(data);
    expect(await within(bridge.exited, 3500)).toBe("still running");
  }, 15_000);

  it("stays when Desktop only closed, with no update announced", async () => {
    const { data } = folder();
    const bridge = await started(data);
    expect(await within(bridge.exited, 3500)).toBe("still running");
  }, 15_000);

  it("ignores a symlinked announcement and one the user does not own exclusively", async () => {
    const { data, dir } = folder();
    const bridge = await started(data);
    const target = join(data, "elsewhere.json");
    writeFileSync(target, JSON.stringify({ version: 1, pid: await deadPid(), at: Date.now() }), { mode: 0o600 });
    symlinkSync(target, join(dir, LEAVING_FILE));
    expect(await within(bridge.exited, 2500)).toBe("still running");
    rmSync(join(dir, LEAVING_FILE));
    write(dir, { pid: await deadPid(), at: Date.now() }, 0o644);
    chmodSync(join(dir, LEAVING_FILE), 0o644);
    expect(await within(bridge.exited, 2500)).toBe("still running");
  }, 15_000);

  it("answers a call that arrives while it is leaving with the updating line, and says it on stderr", async () => {
    const { data, dir } = folder();
    const socketDir = mkdtempSync(join(tmpdir(), "al-"));
    cleanups.push(() => rmSync(socketDir, { recursive: true, force: true }));
    const socket = join(socketDir, "d.sock");
    const dead = await deadPid();
    // A Desktop that accepts the bridge, answers one call, and then sits on the bridge's goodbye (DELETE) for 2 s.
    const server: Server = createServer((request, response) => {
      let body = "";
      request.on("data", chunk => { body += String(chunk); });
      request.on("end", () => {
        response.setHeader("Content-Type", "application/json");
        if (request.method === "GET") { response.end(JSON.stringify({ challenge: "c".repeat(43) })); return; }
        if (request.method === "DELETE") { setTimeout(() => response.end("{}"), 2000); return; }
        if (request.url === "/market/connect") { response.end(JSON.stringify({ token: "a".repeat(64) })); return; }
        const message = body ? JSON.parse(body) : {};
        response.setHeader("mcp-session-id", "session-1");
        if (message.id === undefined) { response.statusCode = 202; response.end(); return; }
        response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-06-18", content: [] } }));
      });
    });
    await new Promise<void>(resolve => server.listen(socket, resolve));
    cleanups.push(() => server.close());
    writeFileSync(join(dir, "desktop.json"), JSON.stringify({ version: 1, socket, pid: dead }), { mode: 0o600 });
    const credential = join(data, "credential.json");
    writeFileSync(credential, JSON.stringify({ installation: "lab", key: generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }) }), { mode: 0o600 });
    const bridge = startBridge(data, ["--agent", "claude-code", "--desktop-data", data, "--credential", credential]);
    await pause(500);
    const call = (id: number) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "market_find", arguments: {} } }) + "\n";
    bridge.child.stdin!.write(call(1));
    for (let waited = 0; waited < 5000 && !bridge.out.stdout.includes('"id":1'); waited += 100) await pause(100);
    expect(bridge.out.stdout).toContain('"id":1');
    announceLeaving(data, dead);
    for (let waited = 0; waited < 6000 && !bridge.out.stderr.includes("AgenC is updating"); waited += 100) await pause(100);
    expect(bridge.out.stderr).toContain("AgenC is updating. Start the Market tools again when it is back.");
    // The goodbye is still pending: a new call now gets the fixed line, not a cut connection.
    bridge.child.stdin!.write(call(2));
    for (let waited = 0; waited < 3000 && !bridge.out.stdout.includes('"id":2'); waited += 100) await pause(100);
    expect(bridge.out.stdout).toMatch(/"id":2[^\n]*AgenC is updating\. Start the Market tools again when it is back\./);
    expect(await within(bridge.exited, 5000)).toBe(0);
  }, 30_000);

  it("leaves even when its stderr was closed by the agent", async () => {
    const { data } = folder();
    const bridge = await started(data);
    bridge.child.stderr!.destroy();
    announceLeaving(data, await deadPid());
    expect(await within(bridge.exited, 8000)).toBe(0);
  }, 15_000);

  it("is cleared by the next Desktop", () => {
    const { data, dir } = folder();
    announceLeaving(data);
    clearLeaving(dir);
    expect(() => clearLeaving(dir)).not.toThrow();
  });
});
