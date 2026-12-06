import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { readStoreMode, type StoreMode } from "./codexConfig.mjs";
import { LoginRefused, RenewalNotRun, type HostLogin, type HostLoginCredential } from "./types.js";
import { loginEnv, refuseRealHomeInTests, sellerCodexHome } from "./home.js";

const TOKEN = /^[A-Za-z0-9._~-]{16,8192}$/;

function claims(jwt: unknown): Record<string, unknown> | null {
  if (typeof jwt !== "string" || jwt.length > 16384) return null;
  const part = jwt.split(".")[1];
  if (!part) return null;
  try {
    const v: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch { return null; }
}
/** The ChatGPT account id Codex itself sends as chatgpt-account-id, from the access token's own claim. */
export function chatgptAccountId(access: string): string | null {
  const auth = claims(access)?.["https://api.openai.com/auth"];
  const id = auth !== null && typeof auth === "object" ? (auth as Record<string, unknown>).chatgpt_account_id : undefined;
  return typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : null;
}

/**
 * Reads the seller's own CODEX_HOME/auth.json as the official Codex CLI wrote it. It never writes there.
 * Only the access token is returned. The refresh token is never read out.
 */
export function readCodexAuth(home: string): HostLoginCredential | null {
  try {
    const file: unknown = JSON.parse(readFileSync(join(home, "auth.json"), "utf8"));
    if (file === null || typeof file !== "object") return null;
    const f = file as { auth_mode?: unknown; tokens?: { access_token?: unknown; account_id?: unknown } };
    // An API key login is not a ChatGPT plan login.
    if (f.auth_mode !== undefined && f.auth_mode !== "chatgpt") return null;
    const access = f.tokens?.access_token;
    if (typeof access !== "string" || !TOKEN.test(access)) return null;
    const exp = claims(access)?.exp;
    const account = chatgptAccountId(access);
    if (typeof exp !== "number" || !Number.isSafeInteger(exp) || !account) return null;
    if (typeof f.tokens?.account_id === "string" && f.tokens.account_id !== account) return null;
    return { access, expires: exp * 1000, subject: account };
  } catch { return null; }
}

const CONFIG_READ_ERROR = "Codex could not read its credential store setting.";

function largeConfigStore(path: string): Promise<StoreMode | null> {
  const workerPath = process.env.VITEST
    ? fileURLToPath(new URL("./codexConfigWorker.mjs", import.meta.url))
    : join(__dirname, "codexConfigWorker.js");
  return new Promise(resolve => {
    const worker = new Worker(workerPath, {
      workerData: path, execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16 },
    });
    const timer = setTimeout(() => {
      resolve(null);
      void worker.terminate();
    }, 3_000);
    worker.once("message", resolve);
    worker.once("error", () => resolve(null));
    worker.once("exit", () => { clearTimeout(timer); resolve(null); });
  });
}

/** Read the selected store locally for small configs. A large config is read and parsed in a bounded worker. */
export async function codexStoreMode(home: string): Promise<StoreMode> {
  const path = join(home, "config.toml");
  let mode: StoreMode | null;
  try { mode = readStoreMode(path, 1024 * 1024); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "file";
    throw new RenewalNotRun(CONFIG_READ_ERROR);
  }
  if (mode !== null) return mode;
  mode = await largeConfigStore(path).catch(() => null);
  if (mode === null) throw new RenewalNotRun(CONFIG_READ_ERROR);
  return mode;
}
export const CODEX_KEYRING_LINE = "Codex keeps its login in the OS keyring, which Desktop does not read. Choose another agent for paid jobs.";

export interface CodexLoginDeps {
  /** Official Codex executables to try in order: the pinned one, then the seller's own. */
  binaries: (signal: AbortSignal) => Promise<string[]>;
  /** The seller's CODEX_HOME. Default: the CODEX_HOME variable, else ~/.codex. */
  home?: () => string;
  /**
   * The seller's own `codex` (not the pinned one: a keyring item trusts the program that wrote it). Its app server
   * hands over the access token of a keyring or auto store through getAuthStatus, measured with codex 0.172 against a
   * stand-in Secret Service: no prompt. Null when there is none.
   */
  ownBinary?: () => string | null;
  /** Extra environment for the binary. Tests point refresh at a stand-in here. */
  env?: Record<string, string>;
  /** How long one run of the program may take: 20 s for a refresh, 25 s for a read of the keyring. Tests shorten it. */
  renewTimeoutMs?: number;
  /** Total time for one renewal, including finding or downloading its program. */
  renewalDeadlineMs?: number;
}

/**
 * How a run of the official program ended: it answered the request (its refresh or read finished, success or error),
 * it could not be started, it did not finish in time, or it exited before it answered. Only one that answered says
 * anything about the login (reviews of 0.1.25: an exit before the answer marked the login refused).
 */
type ProgramRun = "ran" | "not-started" | "timed-out" | "exited";

/** Runs the official binary's own refresh: app-server account/read with refreshToken. */
function refreshWith(binary: string, environment: Record<string, string>, signal: AbortSignal, timeoutMs = 20_000) {
  return new Promise<ProgramRun>(resolve => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const stop = AbortSignal.any([signal, timeout]);
    const child = spawn(binary, ["app-server"], { env: environment, stdio: ["pipe", "pipe", "ignore"], signal: stop, killSignal: "SIGKILL" });
    let buffer = "", answered = false;
    const send = (o: object) => child.stdin.write(JSON.stringify(o) + "\n");
    // An aborted child is killed and reported as an error, but it has not exited yet: wait for its close.
    child.once("error", () => { if (child.pid === undefined) resolve("not-started"); });
    child.once("close", () => resolve(answered ? "ran" : timeout.aborted && !signal.aborted ? "timed-out" : "exited"));
    child.stdin.on("error", () => {});
    child.stdout.on("data", (d: Buffer) => {
      buffer += d.toString("utf8");
      if (buffer.length > 1 << 20) child.kill();
      let nl;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        let m: { id?: unknown };
        try { m = JSON.parse(line); } catch { continue; }
        if (m.id === 1) { send({ method: "initialized" }); send({ id: 2, method: "account/read", params: { refreshToken: true } }); }
        // Success or error, the binary has finished its refresh attempt.
        if (m.id === 2) { answered = true; child.kill(); }
      }
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "agenc_desktop", title: "AgenC Desktop", version: "0.1.17" } } });
  });
}

/** The access token of the seller's own store through the official program's app server (getAuthStatus), and how that run ended. */
function authStatusWith(binary: string, environment: Record<string, string>, refresh: boolean, signal: AbortSignal, timeoutMs = 25_000) {
  return new Promise<{ login: HostLoginCredential | null; ran: ProgramRun }>(resolve => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const stop = AbortSignal.any([signal, timeout]);
    const child = spawn(binary, ["app-server"], { env: environment, stdio: ["pipe", "pipe", "ignore"], signal: stop, killSignal: "SIGKILL" });
    let buffer = "", found: HostLoginCredential | null = null, answered = false;
    const send = (o: object) => child.stdin.write(JSON.stringify(o) + "\n");
    child.once("error", () => { if (child.pid === undefined) resolve({ login: null, ran: "not-started" }); });
    child.once("close", () => resolve({ login: found, ran: answered ? "ran" : timeout.aborted && !signal.aborted ? "timed-out" : "exited" }));
    child.stdin.on("error", () => {});
    child.stdout.on("data", (d: Buffer) => {
      buffer += d.toString("utf8");
      if (buffer.length > 1 << 20) child.kill();
      let nl;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        let m: { id?: unknown; result?: { authMethod?: unknown; authToken?: unknown } };
        try { m = JSON.parse(line); } catch { continue; }
        if (m.id === 1) { send({ method: "initialized" }); send({ id: 2, method: "getAuthStatus", params: { includeToken: true, refreshToken: refresh } }); }
        if (m.id === 2) {
          answered = true;
          const access = m.result?.authToken;
          if (m.result?.authMethod === "chatgpt" && typeof access === "string" && TOKEN.test(access)) {
            const exp = claims(access)?.exp, account = chatgptAccountId(access);
            if (typeof exp === "number" && Number.isSafeInteger(exp) && account) found = { access, expires: exp * 1000, subject: account };
          }
          child.kill();
        }
      }
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "agenc_desktop", title: "AgenC Desktop", version: "0.1.17" } } });
  });
}

export function codexLogin(deps: CodexLoginDeps): HostLogin {
  const home = () => { const h = (deps.home ?? (() => sellerCodexHome()))(); refuseRealHomeInTests(h); return h; };
  const readFileLogin = async (h: string) => await codexStoreMode(h) === "file" ? readCodexAuth(h) : null;
  // Ephemeral logins live in one Codex process. Only keyring and auto can use the seller's binary.
  const storeBinary = (mode: StoreMode) => mode === "keyring" || mode === "auto" ? deps.ownBinary?.() : null;
  const status = (binary: string, h: string, refresh: boolean, signal: AbortSignal) =>
    authStatusWith(binary, loginEnv({ CODEX_HOME: h, ...deps.env }), refresh, signal, deps.renewTimeoutMs);
  const usable = (c: HostLoginCredential | null, now = Date.now()) => !!c && c.expires > now + 30_000;
  // A renewal whose program could not start or did not finish says nothing about the login: the next check tries again
  // (`RenewalNotRun`), and the login is never marked refused for it (review of 0.1.25: a later valid login of the same
  // account stayed refused).
  const notRun = (ran: ProgramRun) => new RenewalNotRun(ran === "timed-out" ? "Codex did not finish renewing its login in time."
    : ran === "exited" ? "Codex stopped before it renewed its login." : "Codex could not be started to renew its login.");
  function boundedRenewal(renew: (signal: AbortSignal) => Promise<HostLoginCredential>): HostLogin["renew"] {
    return async (parent = new AbortController().signal) => {
      const stop = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          stop.abort();
          reject(notRun("timed-out"));
        }, deps.renewalDeadlineMs ?? 60_000);
      });
      try { return await Promise.race([renew(AbortSignal.any([parent, stop.signal])), deadline]); }
      finally { clearTimeout(timer); }
    };
  }
  return {
    id: "codex",
    async current() {
      const h = home();
      const mode = await codexStoreMode(h);
      if (mode === "file") return readCodexAuth(h);
      const binary = storeBinary(mode);
      return binary ? (await status(binary, h, false, AbortSignal.timeout(25_000))).login : null;
    },
    async hint() {
      const mode = await codexStoreMode(home());
      return mode !== "file" && !storeBinary(mode) ? CODEX_KEYRING_LINE : null;
    },
    renew: boundedRenewal(async signal => {
      const cancelled = () => new LoginRefused("The Codex renewal was cancelled.");
      if (signal.aborted) throw cancelled();
      const h = home();
      const mode = await codexStoreMode(h);
      if (signal.aborted) throw cancelled();
      const storeProgram = storeBinary(mode);
      if (storeProgram) {
        // Measured (codex 0.172, stand-in Secret Service and OAuth server): one refresh request, the rotated login is written
        // back to the item, and the call that refreshed answers with no token. A second read gets the new one.
        const refreshed = await status(storeProgram, h, true, signal);
        if (signal.aborted) throw cancelled();
        const { login, ran } = await status(storeProgram, h, false, signal);
        if (signal.aborted) throw cancelled();
        if (!login || !usable(login)) {
          const unfinished = [refreshed.ran, ran].find((run) => run !== "ran");
          if (unfinished !== undefined) throw notRun(unfinished);
          throw new LoginRefused("Sign in to Codex again.");
        }
        return login;
      }
      if (mode !== "file") throw new LoginRefused(CODEX_KEYRING_LINE, false);
      // Only the official binary writes the seller's auth.json. The seller's own settings decide where it keeps the login.
      const environment = loginEnv({ CODEX_HOME: h, ...deps.env });
      // Refused when a program answered its refresh and the login is still not usable (or there is no program at all,
      // as before); when every program there is could not start, did not finish or exited before it answered, tried
      // again later.
      let ran = false;
      let unfinished: ProgramRun | undefined;
      const binaries = await deps.binaries(signal);
      if (signal.aborted) throw cancelled();
      for (const binary of binaries) {
        const run = await refreshWith(binary, environment, signal, deps.renewTimeoutMs);
        if (signal.aborted) throw cancelled();
        if (run === "ran") ran = true;
        else unfinished = run;
        if (usable(await readFileLogin(h))) break;
      }
      const login = await readFileLogin(h);
      if (signal.aborted) throw cancelled();
      if (!login || !usable(login)) {
        if (!ran && unfinished !== undefined) throw notRun(unfinished);
        throw new LoginRefused("Sign in to Codex again.");
      }
      return login;
    }),
  };
}
