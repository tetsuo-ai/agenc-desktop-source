import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { LoginRefused, type HostLogin, type HostLoginCredential } from "./types.js";
import { loginEnv, refuseRealHomeInTests } from "./home.js";
import { AGY_BUSINESS_ROUTES, injectToken } from "./routes.js";

/**
 * Antigravity CLI keeps its login with github.com/zalando/go-keyring, as ONE item: service
 * "gemini", username "antigravity" (measured: agy 1.5.18 in a private D-Bus session with a
 * stand-in Secret Service, SearchItems {service: gemini, username: antigravity}, "plain"
 * session). The value is JSON holding an OAuth token (access token and expiry). On Linux the
 * host reads only that item with `secret-tool lookup service gemini username antigravity`,
 * without unlocking the keyring. On macOS go-keyring writes through /usr/bin/security, so
 * `security find-generic-password -s gemini -a antigravity -w` reads it with no Keychain prompt;
 * the value starts with "go-keyring-base64:" and is base64. No other keyring entry is read.
 */
export const AGY_SERVICE = "gemini";
export const AGY_USERNAME = "antigravity";
const BASE64_PREFIX = "go-keyring-base64:";

/** The stored value as text: go-keyring on macOS base64-encodes it behind a prefix. */
export function decodeKeyringValue(raw: string): string {
  const v = raw.replace(/\r?\n$/, "");
  return v.startsWith(BASE64_PREFIX) ? Buffer.from(v.slice(BASE64_PREFIX.length), "base64").toString("utf8") : v;
}

/** libsecret's tool is handed the login, so it is only taken from these fixed system places, never from PATH. */
const SECRET_TOOL_PATHS = ["/usr/bin/secret-tool", "/bin/secret-tool", "/run/current-system/sw/bin/secret-tool"] as const;

export type Exec = (command: string, args: string[], env: Record<string, string>, signal: AbortSignal, timeoutMs: number)
  => Promise<{ code: number | null; out: string }>;
export const execFile: Exec = (command, args, env, signal, timeoutMs) =>
  new Promise((resolve, reject) => {
    // The session runs in its own process group so that agy, dbus-daemon and the keyring daemon can all be stopped together.
    const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    const killGroup = () => {
      if (child.pid === undefined) return;
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* the group is already gone */ }
    };
    const stop = () => killGroup();
    const timer = setTimeout(stop, timeoutMs);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    let out = "";
    const take = (d: Buffer) => { if (out.length < 1 << 20) out += d.toString("utf8"); };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.once("error", error => { if (child.pid === undefined) { clearTimeout(timer); signal.removeEventListener("abort", stop); reject(error); } });
    // Helpers that outlive the main process (dbus-daemon) would hold the pipes open: stop them as soon as it exits.
    child.once("exit", killGroup);
    child.once("close", code => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      killGroup();
      resolve({ code: signal.aborted ? null : code, out });
    });
  });

/**
 * agy's saved login (measured, agy 1.5.18): JSON `{token: {access_token, token_type, refresh_token, expiry},
 * auth_method, project_id, region, user_tier, wif_provider}`. Only `token.access_token`, `token.expiry` and
 * `auth_method` are read. Its keyring loader accepts only `gcp` (the business, Google Cloud project login) and rejects
 * `business`, `aicode`, `gemini_api_key`, `oauth` and others with "unknown auth method" (agy 1.5.18), so any other
 * method is refused here before a network call.
 */
export const AGY_BUSINESS_METHODS: readonly string[] = ["gcp"];
export const AGY_NOT_BUSINESS = "Use a Google business account. Consumer Google plans are not accepted.";
export function parseAgyToken(value: string): { access: string; expires: number; project?: string } | null {
  let v: unknown;
  try { v = JSON.parse(value); } catch { return null; }
  if (v === null || typeof v !== "object") return null;
  const top = v as { token?: unknown; auth_method?: unknown; project_id?: unknown };
  if (top.token === null || typeof top.token !== "object") return null;
  if (typeof top.auth_method !== "string" || !AGY_BUSINESS_METHODS.includes(top.auth_method)) throw new LoginRefused(AGY_NOT_BUSINESS, false);
  const t = top.token as { access_token?: unknown; expiry?: unknown };
  const when = typeof t.expiry === "string" ? Date.parse(t.expiry) : NaN;
  if (typeof t.access_token !== "string" || !/^[\w.~-]{16,4096}$/.test(t.access_token) || !Number.isFinite(when)) return null;
  // The project is not a secret, and agy refuses a gcp login without one.
  const project = typeof top.project_id === "string" && /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(top.project_id) ? top.project_id : undefined;
  return { access: t.access_token, expires: when, ...(project && { project }) };
}
/** Where agy keeps the same JSON when the keyring is unusable (or AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set): measured with strace. */
export const AGY_NEEDS_SECRET_TOOL = "Install the libsecret-tools package so Desktop can read your Antigravity login.";
/** The project of the business grant: agy's own login wins; a typed one is used only when that login holds none. */
export function businessProject(typed: unknown, login: { project?: string } | null): string | null {
  if (login?.project) return login.project;
  return typeof typed === "string" && /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(typed) ? typed : null;
}
export const AGY_NEEDS_PROJECT = "Enter the Google Cloud project ID.";
/**
 * The sealed business grant for a choice of Antigravity business: one read of agy's login (its renewal joins the single
 * flight), the project from that login or the typed one. Every LoginRefused of the login passes through unchanged, so a
 * refused or consumer login never leaves a saved grant behind.
 */
export async function businessGrant(typed: unknown, login: Pick<HostLogin, "current">, renew: () => Promise<HostLoginCredential>): Promise<string> {
  const cred = (await login.current()) ?? (await renew());
  const project = businessProject(typed, cred);
  if (!project) throw new LoginRefused(AGY_NEEDS_PROJECT, false);
  return "vertex." + Buffer.from(JSON.stringify({ project, access: cred.access, expires: cred.expires, subject: cred.subject })).toString("base64url");
}
export const AGY_TOKEN_FILE = [".gemini", "antigravity-cli", "antigravity-oauth-token"] as const;

export interface BusinessIdentity { sub: string; hd: string }
/**
 * Google's UserInfo names a managed (business) account by its hosted domain.
 * A consumer account has none and is refused before any job.
 */
export async function businessIdentity(access: string, signal: AbortSignal, send: typeof fetch = fetch): Promise<BusinessIdentity> {
  const url = "https://openidconnect.googleapis.com/v1/userinfo";
  const headers = injectToken(AGY_BUSINESS_ROUTES, url, "GET", () => access);
  const res = await send(url, { method: "GET", redirect: "error", credentials: "omit", signal, headers });
  if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new LoginRefused("Google could not verify this sign-in."); }
  let id: Record<string, unknown>;
  try { id = JSON.parse((await res.text()).slice(0, 65536)); } catch { throw new LoginRefused("Google could not verify this sign-in."); }
  if (typeof id.sub !== "string" || !id.sub || id.email_verified !== true || typeof id.hd !== "string" ||
      !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(id.hd))
    throw new LoginRefused("Use a Google business account. Consumer Google plans are not accepted.");
  return { sub: id.sub, hd: id.hd };
}

export interface AgyLoginDeps {
  binary: () => Promise<string | null>;
  platform?: NodeJS.Platform;
  /** A keychain file for /usr/bin/security to search instead of the login keychain. Tests only. */
  keychain?: string;
  /** The seller's home folder, for agy's token file. Default: the account's home. */
  home?: string;
  exec?: Exec;
  /** The libsecret tool. Default: the first of the fixed system places that exists. Tests name a stand-in. */
  secretTool?: string | null;
  send?: typeof fetch;
  now?: () => number;
  /** Environment added for the official program and the keyring tool (tests). */
  env?: Record<string, string>;
}

export function agyLogin(deps: AgyLoginDeps): HostLogin {
  const platform = deps.platform ?? process.platform;
  const exec = deps.exec ?? execFile;
  const send = deps.send ?? fetch;
  const now = deps.now ?? Date.now;
  const supported = () => { if (platform !== "linux" && platform !== "darwin") throw new LoginRefused("Antigravity is not supported on this computer."); };
  // The seller's own session: their HOME, their keyring session bus.
  const env = () => loginEnv({ ...deps.env });
  const noKeyringTool = () => platform === "linux" && !(deps.secretTool === undefined ? SECRET_TOOL_PATHS.find(p => existsSync(p)) : deps.secretTool);
  let known: { subject: string } | undefined;
  async function read(signal: AbortSignal): Promise<HostLoginCredential | null> {
    if (platform === "darwin" && process.env.VITEST && !deps.keychain && !deps.exec) throw new Error("A test must not read the real Keychain.");
    const lookup = platform === "darwin"
      ? await exec("/usr/bin/security", ["find-generic-password", "-s", AGY_SERVICE, "-a", AGY_USERNAME, "-w", ...(deps.keychain ? [deps.keychain] : [])], env(), signal, 15_000).catch(() => null)
      : (deps.secretTool === undefined ? SECRET_TOOL_PATHS.find(p => existsSync(p)) : deps.secretTool) ? await exec((deps.secretTool ?? SECRET_TOOL_PATHS.find(p => existsSync(p)))!, ["lookup", "service", AGY_SERVICE, "username", AGY_USERNAME], env(), signal, 15_000).catch(() => null) : null;
    let t = lookup && lookup.code === 0 ? parseAgyToken(decodeKeyringValue(lookup.out)) : null;
    if (!t) {
      // agy falls back to its token file when the keyring has no usable item.
      const dir = join(deps.home ?? homedir(), ...AGY_TOKEN_FILE.slice(0, 2));
      refuseRealHomeInTests(dir);
      try { t = parseAgyToken(readFileSync(join(deps.home ?? homedir(), ...AGY_TOKEN_FILE), "utf8")); } catch (error) { if (error instanceof LoginRefused) throw error; }
    }
    if (!t || t.expires <= now()) return null;
    const who = await businessIdentity(t.access, signal, send);
    if (known && known.subject !== who.sub) throw new LoginRefused("The Google account changed. Select Core and connect again.");
    known = { subject: who.sub };
    return { access: t.access, expires: t.expires, subject: who.sub, ...(t.project && { project: t.project }) };
  }
  return {
    id: "agy",
    hint: () => (noKeyringTool() ? AGY_NEEDS_SECRET_TOOL : null),
    forget: () => { known = undefined; },
    async current() {
      if (platform !== "linux" && platform !== "darwin") return null;
      return read(AbortSignal.timeout(20_000)).catch(error => { if (error instanceof LoginRefused || /real Keychain/.test(String((error as Error)?.message))) throw error; return null; });
    },
    async renew(signal = new AbortController().signal) {
      supported();
      const binary = await deps.binary();
      if (!binary) throw new LoginRefused("Sign in to Antigravity again.");
      if (signal.aborted) throw new LoginRefused("The Antigravity renewal was cancelled.");
      // Any official agy start that needs the account renews the stored token. Listing models is not a model call.
      await exec(binary, ["models"], env(), signal, 60_000).catch(() => null);
      if (signal.aborted) throw new LoginRefused("The Antigravity renewal was cancelled.");
      const login = await read(signal);
      // No keyring tool and no token file with the login: signing in again would not help, installing the tool does.
      if (!login && noKeyringTool()) throw new LoginRefused(AGY_NEEDS_SECRET_TOOL, false);
      if (!login) throw new LoginRefused("Sign in to Antigravity again.");
      return login;
    },
  };
}
