import { boundedText } from "../boundedText.js";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { LoginRefused, RenewalNotRun, type HostLogin, type HostLoginCredential } from "./types.js";
import { loginEnv, refuseRealHomeInTests, sellerClaudeDir } from "./home.js";

const TOKEN = /^[A-Za-z0-9._~-]{16,8192}$/;

/**
 * Where the official Claude Code keeps its login on a Mac: an item of the login
 * Keychain that Claude Code itself reads and writes through /usr/bin/security
 * (find-generic-password and add-generic-password). The service is
 * "Claude Code-credentials", followed by "-" and the first 8 hex digits of the
 * SHA-256 of the config folder when CLAUDE_CONFIG_DIR is set. The account is the
 * user name (USER, else the account's own name, else "claude-code-user").
 */
export function claudeKeychainItem(configDir: string, env: Record<string, string | undefined> = process.env, userName?: string) {
  // CLAUDE_SECURESTORAGE_CONFIG_DIR, when set (even empty), names the folder the item and the file are keyed by:
  // none for an empty value, else the hash of the folder. Otherwise CLAUDE_CONFIG_DIR does, as before.
  const secure = env.CLAUDE_SECURESTORAGE_CONFIG_DIR;
  const keyed = secure !== undefined ? secure.normalize("NFC") : configDir.normalize("NFC");
  const custom = secure !== undefined ? secure !== "" : env.CLAUDE_CONFIG_DIR !== undefined && env.CLAUDE_CONFIG_DIR !== "";
  const suffix = custom ? "-" + createHash("sha256").update(keyed).digest("hex").slice(0, 8) : "";
  let name = env.USER || userName;
  if (!name) { try { name = userInfo().username; } catch { name = "claude-code-user"; } }
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) name = "claude-code-user";
  return { service: "Claude Code-credentials" + suffix, account: name };
}

/** The folder whose .credentials.json holds the login: CLAUDE_SECURESTORAGE_CONFIG_DIR (empty: ~/.claude), else the config folder. */
export function claudeStoreDir(configDir: string, env: Record<string, string | undefined>, home: string): string {
  const secure = env.CLAUDE_SECURESTORAGE_CONFIG_DIR;
  return secure === undefined ? configDir : (secure || join(home, ".claude")).normalize("NFC");
}

/** The stored login's access token and expiry. The refresh token is never returned. */
export const CLAUDE_OVERFLOW_LINE = "Claude Code keeps this login in a form Desktop cannot read yet.";
/** "overflow": the main item holds a keychainOverflow pointer and no claudeAiOauth. Claude Code's encrypted overflow items are not read. */
export function parseClaudeStore(text: string): { access: string; expires: number } | "overflow" | null {
  try {
    let value = text.trim();
    // security prints a value it cannot show as text in hex.
    if (!value.startsWith("{") && /^(?:[0-9a-f]{2})+$/i.test(value)) value = Buffer.from(value, "hex").toString("utf8");
    const store: unknown = JSON.parse(value);
    const top = store as { claudeAiOauth?: { accessToken?: unknown; expiresAt?: unknown }; keychainOverflow?: unknown } | null;
    const oauth = top?.claudeAiOauth;
    if (!oauth && top?.keychainOverflow !== undefined && top.keychainOverflow !== null) return "overflow";
    if (!oauth || typeof oauth.accessToken !== "string" || !TOKEN.test(oauth.accessToken)) return null;
    if (typeof oauth.expiresAt !== "number" || !Number.isFinite(oauth.expiresAt) || oauth.expiresAt <= 0) return null;
    return { access: oauth.accessToken, expires: oauth.expiresAt };
  } catch { return null; }
}

export const isClaudeAccountId = (id: unknown): id is string =>
  typeof id === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);

/** `<config>/.claude.json` names the account. Only its id is read. */
function accountId(configDir: string, env: Record<string, string | undefined>, home: string): string | null {
  const files = env.CLAUDE_CONFIG_DIR ? [join(configDir, ".claude.json")] : [join(home, ".claude.json"), join(configDir, ".claude.json")];
  for (const file of files) {
    try {
      const id = (JSON.parse(readFileSync(file, "utf8")) as { oauthAccount?: { accountUuid?: unknown } } | null)?.oauthAccount?.accountUuid;
      if (isClaudeAccountId(id)) return id;
    } catch (error) {
      if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT") return null;
    }
  }
  return null;
}

export type SecurityRun = (args: string[], signal: AbortSignal) => Promise<{ code: number | null; out: string }>;
const runSecurity: SecurityRun = (args, signal) => new Promise(resolve => {
  const child = spawn("/usr/bin/security", args, { stdio: ["ignore", "pipe", "ignore"], signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
  let out = "";
  child.stdout.on("data", (d: Buffer) => { if (out.length < 1 << 20) out += d.toString("utf8"); });
  child.once("error", () => resolve({ code: null, out: "" }));
  child.once("close", code => resolve({ code, out }));
});

export interface ClaudeLoginDeps {
  /** The seller's own Claude Code binary, found on PATH the way signInState does. Null when not installed. */
  binary: () => Promise<string | null>;
  /** Environment to read the seller's paths from. Default: process.env. */
  env?: Record<string, string | undefined>;
  /** The seller's home folder. Default: the account's home. */
  home?: string;
  platform?: NodeJS.Platform;
  fetchProfile?: typeof fetch;
  /** Reads a Keychain item (macOS). Default: /usr/bin/security. Tests pass a throwaway keychain. */
  security?: SecurityRun;
  /** A keychain file for /usr/bin/security to search instead of the login keychain. Tests only. */
  keychain?: string;
  /** Environment added for the official program (stand-in servers in tests). */
  programEnv?: Record<string, string>;
  /** How long `claude auth status` may run. Default 30 s; tests pass less. */
  renewTimeoutMs?: number;
}

export function claudeLogin(deps: ClaudeLoginDeps): HostLogin {
  const platform = deps.platform ?? process.platform;
  const sourceEnv = () => deps.env ?? process.env;
  const home = () => deps.home ?? sourceEnv().HOME ?? process.env.HOME ?? "";
  const dir = () => sellerClaudeDir(sourceEnv(), home());
  async function read(signal: AbortSignal): Promise<HostLoginCredential | null> {
    const configDir = dir();
    refuseRealHomeInTests(configDir);
    refuseRealHomeInTests(claudeStoreDir(configDir, sourceEnv(), home()));
    let stored: { access: string; expires: number } | "overflow" | null = null;
    overflow = false;
    if (platform === "darwin") {
      // Under test, a macOS read needs a throwaway keychain or a stand-in for /usr/bin/security: never the login Keychain.
      if (process.env.VITEST && !deps.keychain && !deps.security) throw new Error("A test must not read the real Keychain.");
      const item = claudeKeychainItem(configDir, sourceEnv());
      const result = await (deps.security ?? runSecurity)(["find-generic-password", "-a", item.account, "-w", "-s", item.service, ...(deps.keychain ? [deps.keychain] : [])], signal);
      if (result.code === 0) stored = parseClaudeStore(result.out);
    }
    if (stored === "overflow") { overflow = true; return null; }
    if (!stored) {
      try { stored = parseClaudeStore(readFileSync(join(claudeStoreDir(configDir, sourceEnv(), home()), ".credentials.json"), "utf8")); } catch { /* no file */ }
      if (stored === "overflow") { overflow = true; return null; }
    }
    if (!stored) return null;
    const subject = accountId(configDir, sourceEnv(), home());
    return subject ? { ...stored, subject } : null;
  }
  let overflow = false;
  const current = () => read(AbortSignal.timeout(15_000));
  return {
    id: "claude",
    current,
    hint: () => (overflow ? CLAUDE_OVERFLOW_LINE : null),
    async verifyIdentity(cred, signal) {
      const stop = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
      const response = await (deps.fetchProfile ?? fetch)("https://api.anthropic.com/api/oauth/profile", {
        signal: stop, redirect: "error", credentials: "omit",
        headers: { authorization: "Bearer " + cred.access, "anthropic-beta": "oauth-2025-04-20" },
      });
      if (!response.ok) await response.body?.cancel();
      if (response.status === 401) throw new LoginRefused("Claude Code refused this login. Sign in again.");
      if (!response.ok) throw new RenewalNotRun("Desktop could not check the Claude account.");
      let uuid: unknown;
      try { uuid = JSON.parse(await boundedText(response, 64 * 1024))?.account?.uuid; } catch { /* Retry an incomplete reply. */ }
      if (!isClaudeAccountId(uuid)) throw new RenewalNotRun("Desktop could not check the Claude account.");
      if (uuid.toLowerCase() !== cred.subject.toLowerCase()) throw new LoginRefused("The Claude account does not match the saved login.", false);
      const latest = await read(stop);
      stop.throwIfAborted();
      if (latest?.access !== cred.access || latest.subject !== cred.subject) throw new RenewalNotRun("The Claude login changed. Check again.");
    },
    async renew(signal = new AbortController().signal) {
      const cancelled = () => new LoginRefused("The Claude Code renewal was cancelled.");
      if (signal.aborted) throw cancelled();
      const binary = await deps.binary();
      if (!binary) throw new LoginRefused("Sign in to Claude Code again.");
      refuseRealHomeInTests(dir());
      // `claude auth status --json` is Claude Code's own check. It renews an expired or nearly expired
      // login in its own store on the way, with no model call, and says nothing about the tokens.
      const timeout = AbortSignal.timeout(deps.renewTimeoutMs ?? 30_000);
      const ran = await new Promise<"ran" | "not-started" | "timed-out">(resolve => {
        const env = loginEnv({ CLAUDE_CONFIG_DIR: dir(), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", ...deps.programEnv });
        if (!sourceEnv().CLAUDE_CONFIG_DIR) delete env.CLAUDE_CONFIG_DIR;
        if (sourceEnv().CLAUDE_SECURESTORAGE_CONFIG_DIR !== undefined) env.CLAUDE_SECURESTORAGE_CONFIG_DIR = sourceEnv().CLAUDE_SECURESTORAGE_CONFIG_DIR!;
        if (deps.home) env.HOME = deps.home;
        const child = spawn(binary, ["auth", "status", "--json"], { env, stdio: ["ignore", "ignore", "ignore"], signal: AbortSignal.any([signal, timeout]), killSignal: "SIGKILL" });
        child.once("error", () => { if (child.pid === undefined) resolve("not-started"); });
        child.once("close", () => resolve(timeout.aborted && !signal.aborted ? "timed-out" : "ran"));
      });
      if (signal.aborted) throw cancelled();
      const login = await read(signal);
      if (overflow) throw new LoginRefused(CLAUDE_OVERFLOW_LINE, false);
      // A renewal that could not start or did not finish says nothing about the login: the next check tries again.
      if ((!login || login.expires <= Date.now()) && ran !== "ran")
        throw new RenewalNotRun(ran === "timed-out" ? "Claude Code did not finish renewing its login in time." : "Claude Code could not be started to renew its login.");
      if (!login || login.expires <= Date.now()) throw new LoginRefused("Sign in to Claude Code again.");
      return login;
    },
  };
}
