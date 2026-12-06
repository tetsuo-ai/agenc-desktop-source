/** Native-only bootstrap of a public verification record for private Desktop MCP. */
import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, realpath, rename, unlink, type FileHandle } from "node:fs/promises";
import { createHash, generateKeyPairSync, randomUUID, sign, type KeyObject } from "node:crypto";
import { dirname, basename, isAbsolute, join, resolve } from "node:path";
import type { SessionMcpServerConfig } from "../vendor/agenc-sdk/protocol.js";

const RENEW_MS = 60 * 60 * 1000;
const TTL_MS = 12 * RENEW_MS;
const MAX_RECORD_BYTES = 4096;
const SERVER_NAME = "agenc-desktop-control";
interface Identity { readonly dev: number; readonly ino: number }
interface Location {
  readonly configuredHome: string;
  readonly home: string;
  readonly directory: string;
  readonly record: string;
  readonly homeIdentity: Identity;
  readonly directoryIdentity: Identity;
}
function identity(stat: Stats): Identity { return { dev: stat.dev, ino: stat.ino }; }
function sameFile(left: Identity, right: Identity): boolean { return left.dev === right.dev && left.ino === right.ino; }
function missing(error: unknown): boolean { return (error as NodeJS.ErrnoException | null)?.code === "ENOENT"; }
function userId(): number {
  if (typeof process.getuid !== "function") throw new Error("Desktop authority requires owner-checked filesystem permissions.");
  return process.getuid();
}
function secureDirectory(stat: Stats, exactMode: boolean): void {
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== userId()
    || (stat.mode & 0o022) !== 0 || (exactMode && (stat.mode & 0o7777) !== 0o700)) {
    throw new Error("Desktop authority directory has unsafe ownership or permissions.");
  }
}
function secureRecord(stat: Stats): void {
  if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== userId() || stat.nlink !== 1
    || (stat.mode & 0o7777) !== 0o600 || stat.size > MAX_RECORD_BYTES) {
    throw new Error("Desktop authority record has unsafe ownership, permissions or size.");
  }
}
async function checkedDirectory(path: string, exactMode: boolean, expected?: Identity): Promise<FileHandle> {
  const before = await lstat(path); secureDirectory(before, exactMode);
  if (expected && !sameFile(before, expected)) throw new Error("Desktop authority directory changed.");
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const actual = await handle.stat(); secureDirectory(actual, exactMode);
    if (!sameFile(before, actual)) throw new Error("Desktop authority directory changed.");
    return handle;
  } catch (error) { await handle.close(); throw error; }
}

/** Copy and validate before an asynchronous boundary so caller mutation cannot rebind a signature. */
function privateConfig(config: SessionMcpServerConfig): { config: SessionMcpServerConfig; authorization: string } {
  const headers = config.headers === undefined ? {} : { ...config.headers };
  const copy: SessionMcpServerConfig = { ...config, headers };
  const entries = Object.entries(headers);
  const authorization = entries.length === 1 && entries[0]![0].toLowerCase() === "authorization" ? entries[0]![1] : undefined;
  let endpoint: URL;
  try { endpoint = new URL(copy.endpoint ?? ""); }
  catch { throw new Error("Invalid private Desktop MCP endpoint."); }
  if (copy.name !== SERVER_NAME || copy.transport !== "http" || copy.localOnly !== true
    || endpoint.protocol !== "http:" || endpoint.hostname !== "127.0.0.1" || !endpoint.port
    || endpoint.pathname !== "/mcp" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
    || (copy.endpoint?.length ?? 0) > 2048 || typeof authorization !== "string"
    || !/^Bearer [A-Za-z0-9._~-]{32,512}$/.test(authorization)) {
    throw new Error("Invalid private Desktop MCP configuration.");
  }
  return { config: copy, authorization };
}

/** Construct only in trusted native main. Never expose this signer to renderer or MCP inputs. */
export class DesktopControlAuthority {
  readonly #id = randomUUID();
  readonly #publicKey: string;
  #privateKey: KeyObject | null;
  #location: Location | null = null;
  #recordIdentity: Identity | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;
  #pending: Promise<void> = Promise.resolve();
  #disposed = false;
  #disposeRun: Promise<void> | null = null;

  constructor(private readonly home: () => string, private readonly socketPath: () => string | null) {
    const keys = generateKeyPairSync("ed25519");
    this.#privateKey = keys.privateKey;
    this.#publicKey = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
  }

  async authorize(config: SessionMcpServerConfig): Promise<SessionMcpServerConfig> {
    if (this.#disposed) throw new Error("Desktop control authority is closed.");
    const input = privateConfig(config);
    return this.#enqueue(async () => {
      await this.#publish();
      if (this.#disposed || this.#privateKey === null) throw new Error("Desktop control authority is closed.");
      const socketPath = this.#publishedSocketPath;
      if (socketPath === null || this.socketPath() !== socketPath) throw new Error("Desktop control socket changed during publication.");
      const binding = JSON.stringify([2, input.config.name, input.config.endpoint,
        createHash("sha256").update(input.authorization, "utf8").digest("hex"), 1, socketPath]);
      const signature = sign(null, Buffer.from(binding, "utf8"), this.#privateKey).toString("base64");
      return { ...input.config, desktopAuthority: { id: this.#id, signature } };
    });
  }

  /** Native transport challenge only; this neither publishes nor renews the public record. */
  signLive(config: SessionMcpServerConfig, nonce: string): { signature: string } {
    if (this.#disposed || this.#privateKey === null) throw new Error("Desktop control authority is closed.");
    const input = privateConfig(config);
    if (typeof nonce !== "string" || !/^[a-f0-9]{64}$/.test(nonce)) throw new Error("Invalid Desktop authority challenge.");
    if (this.#recordIdentity === null) throw new Error("Desktop control authority has not been published.");
    const socketPath = this.socketPath();
    if (socketPath === null || socketPath !== this.#publishedSocketPath) throw new Error("Desktop control socket is not published.");
    const binding = JSON.stringify([3, input.config.name, input.config.endpoint,
      createHash("sha256").update(input.authorization, "utf8").digest("hex"), nonce, socketPath]);
    return { signature: sign(null, Buffer.from(binding, "utf8"), this.#privateKey).toString("base64") };
  }

  #enqueue<T>(run: () => Promise<T>): Promise<T> {
    const result = this.#pending.then(run);
    this.#pending = result.then(() => {}, () => {});
    return result;
  }

  #publishedSocketPath: string | null = null;
  async #validatedSocketPath(): Promise<string> {
    const path = this.socketPath();
    if (typeof path !== "string" || !isAbsolute(path) || Buffer.byteLength(path, "utf8") > 103 || basename(path) !== "control.sock") {
      throw new Error("Desktop authority requires a private Unix socket.");
    }
    const parent = dirname(path), root = await realpath("/tmp");
    if (dirname(parent) !== root || !/^agenc-dc-[A-Za-z0-9]{6}$/.test(basename(parent)) || await realpath(parent) !== parent) {
      throw new Error("Desktop authority requires a canonical private Unix socket.");
    }
    const directory = await checkedDirectory(parent, true);
    try {
      const socket = await lstat(path);
      if (!socket.isSocket() || socket.isSymbolicLink() || socket.uid !== userId() || socket.nlink !== 1 || (socket.mode & 0o7777) !== 0o600) {
        throw new Error("Desktop authority socket has unsafe ownership or permissions.");
      }
    } finally { await directory.close(); }
    return path;
  }

  async #resolveLocation(): Promise<Location> {
    const configuredHome = this.home();
    if (!isAbsolute(configuredHome)) throw new Error("Desktop authority requires an absolute AgenC home.");
    const normalized = resolve(configuredHome);
    if (this.#location !== null) {
      if (normalized !== this.#location.configuredHome) throw new Error("AgenC home changed while Desktop authority was active.");
      return this.#location;
    }
    // Do not create or chmod the user's AgenC home. Core owns its provisioning.
    const before = await lstat(normalized); secureDirectory(before, false);
    // Canonicalize OS ancestor aliases (/var on macOS), but reject a symlink home itself.
    const canonical = await realpath(normalized);
    const homeHandle = await checkedDirectory(canonical, false, before);
    try {
      const directory = join(canonical, "desktop-control-authorities");
      try { await mkdir(directory, { mode: 0o700 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      const directoryHandle = await checkedDirectory(directory, true);
      try {
        const location: Location = { configuredHome: normalized, home: canonical, directory,
          record: join(directory, `${this.#id}.json`), homeIdentity: identity(await homeHandle.stat()),
          directoryIdentity: identity(await directoryHandle.stat()) };
        this.#location = location;
        return location;
      } finally { await directoryHandle.close(); }
    } finally { await homeHandle.close(); }
  }

  async #assertLocation(location: Location): Promise<void> {
    // Re-check the configured name too: it must not become an alias to a replacement.
    const configured = await lstat(location.configuredHome); secureDirectory(configured, false);
    if (!sameFile(configured, location.homeIdentity)) throw new Error("AgenC home changed while Desktop authority was active.");
    const homeHandle = await checkedDirectory(location.home, false, location.homeIdentity);
    try {
      const directoryHandle = await checkedDirectory(location.directory, true, location.directoryIdentity);
      await directoryHandle.close();
    } finally { await homeHandle.close(); }
  }

  async #checkOwnRecord(location: Location): Promise<void> {
    let record: Stats;
    try { record = await lstat(location.record); }
    catch (error) {
      if (missing(error) && this.#recordIdentity === null) return;
      throw error;
    }
    secureRecord(record);
    if (this.#recordIdentity === null || !sameFile(record, this.#recordIdentity)) {
      throw new Error("Desktop authority record was replaced.");
    }
  }

  async #publish(): Promise<void> {
    if (this.#disposed) throw new Error("Desktop control authority is closed.");
    const location = await this.#resolveLocation();
    await this.#assertLocation(location);
    await this.#checkOwnRecord(location);
    const socketPath = await this.#validatedSocketPath();
    const record = JSON.stringify({ version: 2, publicKey: this.#publicKey, expiresAt: Date.now() + TTL_MS, socketPath });
    if (Buffer.byteLength(record, "utf8") > MAX_RECORD_BYTES) throw new Error("Desktop authority record exceeds its size limit.");
    const temporary = join(location.directory, `.${this.#id}.${randomUUID()}.tmp`);
    let temporaryIdentity: Identity | null = null;
    let handle: FileHandle | null = null;
    try {
      handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      const initial = await handle.stat(); secureRecord(initial); temporaryIdentity = identity(initial);
      await handle.writeFile(record, { encoding: "utf8" });
      await handle.sync();
      const written = await handle.stat(); secureRecord(written);
      await handle.close(); handle = null;
      await this.#assertLocation(location);
      await this.#checkOwnRecord(location);
      if (this.#disposed) throw new Error("Desktop control authority is closed.");
      await rename(temporary, location.record);
      temporaryIdentity = null;
      this.#recordIdentity = identity(written);
      this.#publishedSocketPath = socketPath;
      await this.#assertLocation(location);
      await this.#checkOwnRecord(location);
      const directory = await checkedDirectory(location.directory, true, location.directoryIdentity);
      try { await directory.sync(); } finally { await directory.close(); }
      if (this.#timer === null && !this.#disposed) {
        this.#timer = setInterval(() => {
          // Fail closed on the next verifier check/authorize; never leak a secret or
          // turn a renewal failure into an unhandled process-level rejection.
          void this.#enqueue(() => this.#publish()).catch(() => {});
        }, RENEW_MS);
        this.#timer.unref();
      }
    } finally {
      await handle?.close();
      if (temporaryIdentity !== null) {
        // Only remove the exact temporary file we opened, in the unchanged directory.
        try {
          await this.#assertLocation(location);
          const actual = await lstat(temporary);
          if (sameFile(actual, temporaryIdentity) && actual.isFile() && !actual.isSymbolicLink()) await unlink(temporary);
        } catch { /* Unsafe/replaced paths are never cleanup targets. */ }
      }
    }
  }

  dispose(): Promise<void> {
    if (this.#disposeRun !== null) return this.#disposeRun;
    this.#disposed = true;
    this.#privateKey = null;
    if (this.#timer !== null) { clearInterval(this.#timer); this.#timer = null; }
    this.#disposeRun = (async () => {
      await this.#pending;
      const location = this.#location;
      if (location === null || this.#recordIdentity === null) return;
      await this.#assertLocation(location);
      let actual: Stats;
      try { actual = await lstat(location.record); }
      catch (error) { if (missing(error)) return; throw error; }
      secureRecord(actual);
      if (!sameFile(actual, this.#recordIdentity)) throw new Error("Desktop authority record was replaced; it was not removed.");
      await unlink(location.record);
      this.#recordIdentity = null;
      const directory = await checkedDirectory(location.directory, true, location.directoryIdentity);
      try { await directory.sync(); } finally { await directory.close(); }
    })();
    return this.#disposeRun;
  }
}
