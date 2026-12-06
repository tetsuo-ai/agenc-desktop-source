import { createHash, createPublicKey, verify } from "node:crypto";
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionMcpServerConfig } from "../vendor/agenc-sdk/protocol.js";

const fault = vi.hoisted(() => ({ wrongOwner: "" }));
vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, lstat: async (...args: Parameters<typeof fs.lstat>) => {
    const stat = await fs.lstat(...args);
    if (String(args[0]) !== fault.wrongOwner) return stat;
    return Object.assign(Object.create(stat), { uid: (process.getuid?.() ?? 0) + 1 });
  } };
});
import { DesktopControlAuthority } from "./desktopControlAuthority.js";

const HOUR = 60 * 60 * 1000;
const token = "fixture-sensitive-bearer-" + "a".repeat(40);
const config: SessionMcpServerConfig = { name: "agenc-desktop-control", transport: "http", endpoint: "http://127.0.0.1:43119/mcp",
  localOnly: true, required: true, headers: { Authorization: `Bearer ${token}` } };
const authorities: DesktopControlAuthority[] = [];
const roots: string[] = [];
const sockets: Server[] = [];
afterEach(async () => {
  fault.wrongOwner = "";
  await Promise.allSettled(authorities.splice(0).map(authority => authority.dispose()));
  await Promise.all(sockets.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "agenc-desktop-authority-")); roots.push(home);
  await chmod(home, 0o700);
  const socketDirectory = await mkdtemp(join(await realpath("/tmp"), "agenc-dc-")); roots.push(socketDirectory);
  const socketPath = join(socketDirectory, "control.sock");
  const socketServer = createServer(); sockets.push(socketServer);
  await new Promise<void>((resolve, reject) => { socketServer.once("error", reject); socketServer.listen(socketPath, resolve); });
  await chmod(socketPath, 0o600);
  const authority = new DesktopControlAuthority(() => home, () => socketPath); authorities.push(authority);
  return { home, authority, directory: join(home, "desktop-control-authorities"), socketPath, socketDirectory };
}
function attachment(value: SessionMcpServerConfig): { id: string; signature: string } {
  return value.desktopAuthority as { id: string; signature: string };
}
function payload(value: SessionMcpServerConfig, socketPath: string): Buffer {
  const authorization = Object.entries(value.headers ?? {}).find(([name]) => name.toLowerCase() === "authorization")![1];
  return Buffer.from(JSON.stringify([2, value.name, value.endpoint, createHash("sha256").update(authorization).digest("hex"), value.localOnly ? 1 : 0, socketPath]));
}
function livePayload(value: SessionMcpServerConfig, nonce: string, socketPath: string): Buffer {
  const authorization = Object.entries(value.headers ?? {}).find(([name]) => name.toLowerCase() === "authorization")![1];
  return Buffer.from(JSON.stringify([3, value.name, value.endpoint, createHash("sha256").update(authorization, "utf8").digest("hex"), nonce, socketPath]), "utf8");
}
async function record(directory: string, signed: SessionMcpServerConfig) {
  const path = join(directory, `${attachment(signed).id}.json`);
  const text = await readFile(path, "utf8");
  return { path, text, value: JSON.parse(text) as { version: number; publicKey: string; expiresAt: number; socketPath: string } };
}

describe("native Desktop control authority", () => {
  it("writes only a bounded public record with strict modes and a 12-hour expiry", async () => {
    const f = await fixture();
    expect(await readdir(f.home)).toEqual([]);
    const before = Date.now(); const signed = await f.authority.authorize(config); const after = Date.now();
    const r = await record(f.directory, signed);
    expect(attachment(signed).id).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    expect(Object.keys(r.value).sort()).toEqual(["expiresAt", "publicKey", "socketPath", "version"]);
    expect(r.value.version).toBe(2); expect(r.value.publicKey).toContain("BEGIN PUBLIC KEY");
    expect(r.value.socketPath).toBe(f.socketPath);
    expect(r.value.expiresAt).toBeGreaterThanOrEqual(before + 12 * HOUR);
    expect(r.value.expiresAt).toBeLessThanOrEqual(after + 12 * HOUR);
    expect((await lstat(f.directory)).mode & 0o777).toBe(0o700);
    expect((await lstat(r.path)).mode & 0o777).toBe(0o600);
    expect((await lstat(r.path)).uid).toBe(process.getuid?.());
    expect(Buffer.byteLength(r.text)).toBeLessThanOrEqual(4096);
    for (const secret of [token, "Authorization", config.endpoint!, "PRIVATE KEY", attachment(signed).signature]) expect(r.text).not.toContain(secret);
    expect(await readdir(f.directory)).toEqual([`${attachment(signed).id}.json`]);
    expect(config).not.toHaveProperty("desktopAuthority");
  });

  it("binds Ed25519 signatures to the exact endpoint, server, full header and local-only flag", async () => {
    const f = await fixture(); const signed = await f.authority.authorize(config); const r = await record(f.directory, signed);
    const key = createPublicKey(r.value.publicKey), signature = Buffer.from(attachment(signed).signature, "base64");
    expect(signature).toHaveLength(64); expect(key.asymmetricKeyType).toBe("ed25519");
    expect(verify(null, payload(signed, f.socketPath), key, signature)).toBe(true);
    expect(verify(null, payload(signed, `${f.socketPath}-changed`), key, signature)).toBe(false);
    for (const changed of [
      { ...signed, name: "other-server" }, { ...signed, endpoint: "http://127.0.0.1:43120/mcp" },
      { ...signed, headers: { Authorization: `Bearer ${token}changed` } }, { ...signed, localOnly: false },
    ]) expect(verify(null, payload(changed, f.socketPath), key, signature)).toBe(false);
    const second = new DesktopControlAuthority(() => f.home, () => f.socketPath); authorities.push(second);
    const secondSigned = await second.authorize(config), secondRecord = await record(f.directory, secondSigned);
    expect(attachment(secondSigned).id).not.toBe(attachment(signed).id);
    expect(verify(null, payload(signed, f.socketPath), createPublicKey(secondRecord.value.publicKey), signature)).toBe(false);
  });

  it("snapshots config before waiting and serializes publication without temporary-file leftovers", async () => {
    const f = await fixture();
    const mutable = { ...config, headers: { ...config.headers } };
    const pending = f.authority.authorize(mutable);
    mutable.endpoint = "http://127.0.0.1:43120/mcp"; mutable.headers.Authorization = "Bearer " + "b".repeat(48);
    const first = await pending;
    expect(first.endpoint).toBe(config.endpoint); expect(first.headers).toEqual(config.headers);
    const signed = await Promise.all(Array.from({ length: 8 }, () => f.authority.authorize(config)));
    const r = await record(f.directory, signed[0]!);
    expect(new Set(signed.map(value => attachment(value).id)).size).toBe(1);
    for (const value of signed) expect(verify(null, payload(value, f.socketPath), createPublicKey(r.value.publicKey), Buffer.from(attachment(value).signature, "base64"))).toBe(true);
    expect(await readdir(f.directory)).toEqual([`${attachment(first).id}.json`]);
  });

  it("binds live proof to the exact nonce, server, endpoint and full authorization hash", async () => {
    const f = await fixture(); const signed = await f.authority.authorize(config); const r = await record(f.directory, signed);
    const nonce = "ab".repeat(32), proof = f.authority.signLive(signed, nonce);
    const key = createPublicKey(r.value.publicKey), signature = Buffer.from(proof.signature, "base64");
    expect(Object.keys(proof)).toEqual(["signature"]); expect(signature).toHaveLength(64);
    expect(verify(null, livePayload(signed, nonce, f.socketPath), key, signature)).toBe(true);
    expect(verify(null, livePayload(signed, nonce, `${f.socketPath}-changed`), key, signature)).toBe(false);
    expect(verify(null, livePayload(signed, "ac".repeat(32), f.socketPath), key, signature)).toBe(false);
    for (const changed of [
      { ...signed, name: "other-server" }, { ...signed, endpoint: "http://127.0.0.1:43120/mcp" },
      { ...signed, headers: { Authorization: `Bearer ${token}changed` } },
      { ...signed, headers: { Authorization: token } },
    ]) expect(verify(null, livePayload(changed, nonce, f.socketPath), key, signature)).toBe(false);
    expect(verify(null, payload(signed, f.socketPath), key, signature)).toBe(false);
    expect(verify(null, livePayload(signed, nonce, f.socketPath), key, Buffer.from(attachment(signed).signature, "base64"))).toBe(false);
    const lowercaseHeaders = { ...signed, headers: { authorization: config.headers!.Authorization! } };
    expect(f.authority.signLive(lowercaseHeaders, nonce)).toEqual(proof);
  });

  it("requires live proof publication and immediately stops signing on dispose", async () => {
    const f = await fixture(), nonce = "ab".repeat(32);
    expect(() => f.authority.signLive(config, nonce)).toThrow("not been published");
    expect(await readdir(f.home)).toEqual([]);
    const pending = f.authority.authorize(config);
    expect(() => f.authority.signLive(config, nonce)).toThrow("not been published");
    await pending;
    expect(f.authority.signLive(config, nonce).signature).toBeTruthy();
    const disposing = f.authority.dispose();
    expect(() => f.authority.signLive(config, nonce)).toThrow("closed");
    await disposing;
    expect(() => f.authority.signLive(config, nonce)).toThrow("closed");
  });

  it("does not publish or renew for live challenges and rejects arbitrary inputs with redacted errors", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const f = await fixture(); const signed = await f.authority.authorize(config); const r = await record(f.directory, signed);
    const before = await lstat(r.path), directoryBefore = await lstat(f.directory);
    vi.setSystemTime(Date.now() + 30_000);
    const nonce = "ab".repeat(32);
    for (let index = 0; index < 8; index++) f.authority.signLive(signed, index.toString(16).padStart(64, "0"));
    for (const invalid of ["", "a".repeat(63), "a".repeat(65), "AB".repeat(32), "g".repeat(64), nonce + "\n", " " + nonce, token, null, 123]) {
      expect(() => f.authority.signLive(signed, invalid as string)).toThrow("Invalid Desktop authority challenge.");
    }
    for (const override of [
      { name: "other" }, { localOnly: false }, { transport: "stdio" }, { endpoint: `http://${token}@127.0.0.1:43119/mcp` },
      { endpoint: "http://localhost:43119/mcp" }, { headers: { Authorization: `Bearer ${token}\r\nsecret` } },
      { headers: { Authorization: config.headers!.Authorization, Host: "elsewhere" } },
    ]) {
      let failure: unknown;
      try { f.authority.signLive({ ...signed, ...override } as SessionMcpServerConfig, nonce); } catch (error) { failure = error; }
      expect(failure).toBeInstanceOf(Error); expect(String(failure)).not.toContain(token);
    }
    expect(await readFile(r.path, "utf8")).toBe(r.text);
    const after = await lstat(r.path), directoryAfter = await lstat(f.directory);
    expect([after.ino, after.mtimeMs, after.ctimeMs]).toEqual([before.ino, before.mtimeMs, before.ctimeMs]);
    expect([directoryAfter.mtimeMs, directoryAfter.ctimeMs]).toEqual([directoryBefore.mtimeMs, directoryBefore.ctimeMs]);
    expect(await readdir(f.directory)).toEqual([`${attachment(signed).id}.json`]);
  });

  it("rejects missing, unsafe or redirected Unix endpoints before publishing authority", async () => {
    const f = await fixture();
    let path: string | null = null;
    const authority = new DesktopControlAuthority(() => f.home, () => path); authorities.push(authority);
    for (path of [null, "relative/control.sock", "/tmp/" + "x".repeat(104) + "/control.sock", join(f.home, "control.sock")]) {
      await expect(authority.authorize(config)).rejects.toThrow("Unix socket");
    }
    const alias = join(f.socketDirectory, "alias.sock"); await symlink(f.socketPath, alias);
    path = alias;
    await expect(authority.authorize(config)).rejects.toThrow("Unix socket");
    path = f.socketPath;
    await chmod(f.socketDirectory, 0o755);
    await expect(authority.authorize(config)).rejects.toThrow("unsafe"); await chmod(f.socketDirectory, 0o700);
    await chmod(f.socketPath, 0o666);
    await expect(authority.authorize(config)).rejects.toThrow("unsafe"); await chmod(f.socketPath, 0o600);
    fault.wrongOwner = f.socketPath;
    await expect(authority.authorize(config)).rejects.toThrow("unsafe"); fault.wrongOwner = "";
    expect(await readdir(f.directory)).toEqual([]);
    const signed = await authority.authorize(config);
    expect((await record(f.directory, signed)).value.socketPath).toBe(f.socketPath);
    path = null;
    expect(() => authority.signLive(config, "ab".repeat(32))).toThrow("socket is not published");
    expect((await lstat(f.socketPath)).isSocket()).toBe(true);
  });

  it("never signs a changed or symlink socket path against an old published record", async () => {
    const f = await fixture(); let path = f.socketPath;
    const authority = new DesktopControlAuthority(() => f.home, () => path); authorities.push(authority);
    const signed = await authority.authorize(config);
    const other = await fixture(); path = other.socketPath;
    expect(() => authority.signLive(config, "ab".repeat(32))).toThrow("socket is not published");
    const changed = await authority.authorize(config);
    expect((await record(f.directory, changed)).value.socketPath).toBe(other.socketPath);
    expect(attachment(changed).signature).not.toBe(attachment(signed).signature);
    const renamed = join(f.socketDirectory, "original.sock"); await rename(f.socketPath, renamed); await symlink(renamed, f.socketPath);
    path = f.socketPath;
    await expect(authority.authorize(config)).rejects.toThrow("unsafe");
    expect((await lstat(renamed)).isSocket()).toBe(true);
  });

  it("renews hourly and on authorize through atomic replacement", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const f = await fixture(); const signed = await f.authority.authorize(config); const initial = await record(f.directory, signed);
    const firstInode = (await lstat(initial.path)).ino;
    await vi.advanceTimersByTimeAsync(HOUR);
    await vi.waitFor(async () => expect((await record(f.directory, signed)).value.expiresAt).toBeGreaterThan(initial.value.expiresAt), { timeout: 2000, interval: 10 });
    const renewed = await record(f.directory, signed);
    expect((await lstat(initial.path)).ino).not.toBe(firstInode);
    vi.setSystemTime(Date.now() + 30_000);
    const again = await f.authority.authorize(config);
    expect((await record(f.directory, again)).value.expiresAt).toBeGreaterThan(renewed.value.expiresAt);
    expect(attachment(again).id).toBe(attachment(signed).id);
  });

  it("revokes only its own record and stops timers permanently on dispose", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const f = await fixture(); const signed = await f.authority.authorize(config); const r = await record(f.directory, signed);
    const unrelated = join(f.directory, "another-authority.json"); await writeFile(unrelated, "leave this alone", { mode: 0o600 });
    const first = f.authority.dispose(); expect(f.authority.dispose()).toBe(first); await first;
    await expect(lstat(r.path)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(unrelated, "utf8")).toBe("leave this alone");
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(await readdir(f.directory)).toEqual(["another-authority.json"]);
    await expect(f.authority.authorize(config)).rejects.toThrow("closed");
  });

  it("cannot publish or sign after dispose races the first authorization", async () => {
    const f = await fixture();
    const authorization = f.authority.authorize(config);
    const rejected = expect(authorization).rejects.toThrow("closed");
    await f.authority.dispose(); await rejected;
    expect(await readdir(f.home)).toEqual([]);
  });

  it("rejects symlink homes and authority directories without touching their targets", async () => {
    const f = await fixture(); const target = join(f.home, "actual"); await mkdir(target, { mode: 0o700 });
    await symlink(target, f.directory);
    await expect(f.authority.authorize(config)).rejects.toThrow("unsafe");
    expect(await readdir(target)).toEqual([]);
    const alias = join(f.home, "home-alias"); await symlink(target, alias);
    const other = new DesktopControlAuthority(() => alias, () => f.socketPath); authorities.push(other);
    await expect(other.authorize(config)).rejects.toThrow("unsafe");
  });

  it("refuses a symlink record on renewal and never deletes the target on dispose", async () => {
    const f = await fixture(); const signed = await f.authority.authorize(config); const r = await record(f.directory, signed);
    const target = join(f.home, "keep.txt"); await writeFile(target, "untouched", { mode: 0o600 });
    await unlink(r.path); await symlink(target, r.path);
    await expect(f.authority.authorize(config)).rejects.toThrow("unsafe");
    await expect(f.authority.dispose()).rejects.toThrow("unsafe");
    expect(await readFile(target, "utf8")).toBe("untouched"); expect((await lstat(r.path)).isSymbolicLink()).toBe(true);
  });

  it.each(["home", "directory", "record"] as const)("rejects unsafe %s permissions without relaxing them", async scope => {
    const f = await fixture(); const signed = await f.authority.authorize(config); const r = await record(f.directory, signed);
    const path = scope === "home" ? f.home : scope === "directory" ? f.directory : r.path;
    const mode = scope === "record" ? 0o644 : 0o777; await chmod(path, mode);
    await expect(f.authority.authorize(config)).rejects.toThrow("unsafe");
    expect((await lstat(path)).mode & 0o777).toBe(mode);
    await chmod(path, scope === "record" ? 0o600 : 0o700);
  });

  it("rejects wrong ownership, hard links, and oversized authority records", async () => {
    const f = await fixture(); const signed = await f.authority.authorize(config); const r = await record(f.directory, signed);
    // The signer resolves OS aliases; compare the canonical record name in the stat hook.
    const { realpath } = await import("node:fs/promises");
    for (const path of [f.home, f.directory, r.path]) {
      fault.wrongOwner = await realpath(path);
      await expect(f.authority.authorize(config)).rejects.toThrow("unsafe"); fault.wrongOwner = "";
    }
    const alias = join(f.home, "record-hardlink"); await link(r.path, alias);
    await expect(f.authority.authorize(config)).rejects.toThrow("unsafe"); await unlink(alias);
    await writeFile(r.path, "x".repeat(5000));
    await expect(f.authority.authorize(config)).rejects.toThrow("unsafe");
  });

  it("does not replace or delete an unrelated replacement record", async () => {
    const f = await fixture(); const signed = await f.authority.authorize(config); const r = await record(f.directory, signed);
    const replacement = join(f.directory, "replacement.tmp"); await writeFile(replacement, "replacement", { mode: 0o600 }); await rename(replacement, r.path);
    await expect(f.authority.authorize(config)).rejects.toThrow("replaced");
    await expect(f.authority.dispose()).rejects.toThrow("replaced");
    expect(await readFile(r.path, "utf8")).toBe("replacement");
  });

  it("does not recreate an operator-deleted record and rejects changed home providers", async () => {
    const f = await fixture(); const signed = await f.authority.authorize(config); const r = await record(f.directory, signed);
    await unlink(r.path);
    await expect(f.authority.authorize(config)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(f.directory)).toEqual([]);
    let home = f.home; const changing = new DesktopControlAuthority(() => home, () => f.socketPath); authorities.push(changing);
    await changing.authorize(config); home = join(f.home, "different");
    await expect(changing.authorize(config)).rejects.toThrow("home changed");
  });

  it("rejects malformed attachment inputs without echoing endpoint credentials or bearer secrets", async () => {
    const f = await fixture();
    for (const override of [
      { name: "other" }, { localOnly: false }, { transport: "stdio" }, { endpoint: `http://${token}@127.0.0.1:43119/mcp` },
      { endpoint: `http://127.0.0.1:43119/mcp?token=${token}` }, { endpoint: "http://localhost:43119/mcp" },
      { headers: { Authorization: `${config.headers!.Authorization}\r\nsecret` } }, { headers: { Authorization: config.headers!.Authorization, Host: "elsewhere" } },
    ]) {
      let failure: unknown;
      try { await f.authority.authorize({ ...config, ...override } as SessionMcpServerConfig); } catch (error) { failure = error; }
      expect(failure).toBeInstanceOf(Error); expect(String(failure)).not.toContain(token);
    }
    expect(await readdir(f.home)).toEqual([]);
  });
});
