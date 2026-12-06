import { existsSync, realpathSync, rmSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, resolve, sep } from "node:path";
import { searchPath } from "../../../shared/commandLaunch.js";

/** AgenC's own folder of earlier test builds that kept a second, private login. Dropped at start. */
export const LEGACY_LOGIN_HOMES = ".host-logins";
/** Earlier test builds kept private login homes under the rooms folder. This removes them, silently. */
export function dropLegacyLoginHomes(rooms: string) {
  if (existsSync(join(rooms, LEGACY_LOGIN_HOMES))) rmSync(join(rooms, LEGACY_LOGIN_HOMES), { recursive: true, force: true });
}

type Env = Record<string, string | undefined>;
const present = (v: string | undefined) => (v !== undefined && v !== "" ? v : undefined);
/** The folder Claude Code itself uses: CLAUDE_CONFIG_DIR, else ~/.claude. */
export const sellerClaudeDir = (env: Env = process.env, home = homedir()) => present(env.CLAUDE_CONFIG_DIR) ?? join(home, ".claude");
/** The folder Codex itself uses: CODEX_HOME, else ~/.codex. */
export const sellerCodexHome = (env: Env = process.env, home = homedir()) => present(env.CODEX_HOME) ?? join(home, ".codex");

/**
 * A test that would reach the owner's real agent folders fails closed. The real home
 * is the account's own home from the user database, not the HOME variable a test sets.
 */
export function refuseRealHomeInTests(dir: string) {
  if (!process.env.VITEST) return;
  let real: string;
  try { real = userInfo().homedir; } catch { return; }
  const inside = (base: string) => { const d = resolve(dir); return d === base || d.startsWith(base + sep); };
  const bad = [".claude", ".codex", ".config", ".local", ".antigravity", ".agy", ".gemini", ".grok", ".pi", ".hermes", ".opencode"].map(n => join(real, n));
  let resolved = resolve(dir);
  try { resolved = realpathSync(dir); } catch { /* a missing folder is judged by its name */ }
  if (bad.some(b => inside(b) || resolved === b || resolved.startsWith(b + sep)) || resolve(dir) === real)
    throw new Error("A test must not use a real agent home: " + dir);
}

let programEnv: () => NodeJS.ProcessEnv = () => process.env;
/**
 * Where the seller's own programs are looked up and what PATH they run with. An app opened from the
 * Dock gets launchd's short PATH, so Desktop passes the merged one the Agent list uses (spawnPathEnv).
 */
export const setProgramEnv = (fn: () => NodeJS.ProcessEnv) => { programEnv = fn; };
export const programEnvironment = () => programEnv();

let packaged = false;
/** A packaged build ignores every test override of the official programs. */
export const setPackagedBuild = (value: boolean) => { packaged = value; };
export const overridesHonored = () => !packaged;

// The seller's own variables the official program needs to find the seller's own login and network.
const KEEP = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TERM", "TMPDIR", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR",
  "XDG_CONFIG_HOME", "XDG_DATA_HOME", "BROWSER", "DBUS_SESSION_BUS_ADDRESS", "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS",
  "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy"];
/**
 * The official binary gets a small environment: the seller's own paths for that one agent,
 * but no provider keys and no other agent's home.
 */
export function loginEnv(extra: Record<string, string>) {
  const env: Record<string, string> = {};
  for (const name of KEEP) if (process.env[name] !== undefined) env[name] = process.env[name]!;
  // The merged search path, so a node script such as the npm codex finds its node.
  env.PATH = searchPath(programEnv());
  // Only with a stand-in program named by an override variable do tests pass their own settings through.
  if (overridesHonored() && Object.keys(process.env).some(n => /^AGENC_HOST_LOGIN_[A-Z]+_BINARY$/.test(n)))
    for (const [n, v] of Object.entries(process.env)) if (n.startsWith("STANDIN_") && v !== undefined) env[n] = v;
  return { ...env, ...extra };
}
