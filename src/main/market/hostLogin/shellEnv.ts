import { spawn } from "node:child_process";
import { HERMES_PROVIDERS } from "../../outsideAgents/hermesProviders.js";

/**
 * Variables of the seller's login shell that decide where an agent keeps or sends its own key. An app opened from the Dock or
 * Finder has launchd's environment, not the shell's, so Desktop asks the seller's shell for exactly these names, once, in the
 * background. Measured from the pinned versions (strings and docs; see the report):
 *  - Hermes: NOUS_INFERENCE_BASE_URL and NOUS_BASE_URL move the key's endpoint; HERMES_HOME and HERMES_MANAGED_DIR move where
 *    its files and its overlay are.
 *  - Grok Build 1.0.5: GROK_CLI_CHAT_PROXY_BASE_URL and GROK_MODELS_BASE_URL move the endpoints; GROK_HOME moves its folder.
 *  - OpenCode 1.19.6: OPENCODE_CONFIG, OPENCODE_CONFIG_DIR and OPENCODE_CONFIG_CONTENT can set a provider's baseURL;
 *    OPENCODE_AUTH_CONTENT replaces its credentials; OPENCODE_MODELS_URL moves its catalog; OPENCODE_API_KEY is an env key;
 *    XDG_DATA_HOME and XDG_CONFIG_HOME move its folders.
 *  - Pi 1.6.1: OPENAI_BASE_URL and ANTHROPIC_BASE_URL move the providers' endpoints (its bundled SDKs read them);
 *    PI_CODING_AGENT_DIR moves its folder.
 *
 * The names that move a key may hold secrets or URLs (OPENCODE_API_KEY, OPENCODE_AUTH_CONTENT): for them only "set and
 * non-empty" is read and kept, never the value. Only the place names (paths) carry values.
 */
export const MOVING_NAMES = {
  grok: ["GROK_CLI_CHAT_PROXY_BASE_URL", "GROK_MODELS_BASE_URL"],
  hermes: ["NOUS_INFERENCE_BASE_URL", "NOUS_BASE_URL"],
  opencode: ["OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR", "OPENCODE_CONFIG_CONTENT", "OPENCODE_AUTH_CONTENT", "OPENCODE_MODELS_URL", "OPENCODE_API_KEY"],
  "pi-openai": ["OPENAI_BASE_URL"],
  "pi-anthropic": ["ANTHROPIC_BASE_URL"],
  "pi-opencode": [] as string[],
} as const;
/** The variable each Hermes provider's endpoint is moved by (hermesProviders.ts): read as a flag, for the provider in use. */
export const HERMES_BASE_URL_NAMES: readonly string[] = [...new Set(Object.values(HERMES_PROVIDERS).flatMap(p => p.baseUrl === null ? [] : [p.baseUrl]))];
export const PLACE_NAMES = ["GROK_HOME", "HERMES_HOME", "HERMES_MANAGED_DIR", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "PI_CODING_AGENT_DIR"] as const;
export const MOVING_ALL: readonly string[] = [...new Set([...Object.values(MOVING_NAMES).flat(), ...HERMES_BASE_URL_NAMES])];
export const SELLER_ENV_NAMES: readonly string[] = [...new Set([...MOVING_ALL, ...PLACE_NAMES])];

const BEGIN = "@@agenc-env-begin@@", END = "@@agenc-env-end@@";

export interface SellerEnvOptions {
  /** The seller's shell. Default: $SHELL, else /bin/zsh on a Mac and /bin/sh elsewhere. Tests name a stand-in. */
  shell?: string;
  timeoutMs?: number;
  /** Desktop's own environment: a value set there wins over the shell's. */
  own?: () => NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** A failed read is tried again when a reader asks, at most this often. Default 10 minutes. */
  retryMs?: number;
  now?: () => number;
}

export interface SellerEnvSnapshot {
  /** False until the read succeeded: no agent whose key is in its own file has an own key before that, or when it failed. */
  readonly ready: boolean;
  readonly env: Record<string, string | undefined>;
}

export interface SellerEnv {
  start(): Promise<void>;
  /** Waits for a read that is pending (within its time limit) and tries a failed one again when due, then answers. */
  ensure(): Promise<SellerEnvSnapshot>;
  snapshot(): SellerEnvSnapshot;
  /** Called each time a read ends, ready or failed. */
  onEnd(callback: () => void): void;
}

/** Pulls NAME=value lines between the markers (shell start-up noise before and after is ignored). */
export function parseShellEnv(out: string): Record<string, string> | null {
  // Only whole marker lines count. The script never contains the marker text (see shellScript), so a shell that prints the
  // script itself instead of running it (one that does not expand "$AGENC_SELLER_ENV_SCRIPT") yields no markers: fail closed.
  const all = out.split("\n").map(l => l.replace(/\r$/, ""));
  const a = all.indexOf(BEGIN), b = all.indexOf(END, a + 1);
  if (a < 0 || b < 0) return null;
  const values: Record<string, string> = {};
  for (const line of all.slice(a + 1, b)) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.replace(/\r$/, ""));
    if (!m || !SELLER_ENV_NAMES.includes(m[1]!) || m[2]!.length > 4096) continue;
    // A name that moves a key is a flag: its value is never kept, whatever the shell printed.
    if (MOVING_ALL.includes(m[1]!)) { if (m[2]!.trim() !== "") values[m[1]!] = "1"; } else values[m[1]!] = m[2]!;
  }
  return values;
}

/**
 * The POSIX script that /bin/sh runs (so it sees exactly the exported environment): the place names with their values,
 * the names that move a key only as a flag.
 */
export function shellScript(): string {
  const lines = SELLER_ENV_NAMES.map(n => MOVING_ALL.includes(n)
    ? `if [ -n "\${${n}:-}" ]; then printf '%s=1\\n' '${n}'; fi`
    : `if [ -n "\${${n}+x}" ]; then printf '%s=%s\\n' '${n}' "\$${n}"; fi`);
  // The marker text is printed from parts, so the script's own text never holds a marker line.
  return `printf '@@agenc-env-%s@@\\n' begin; ${lines.join("; ")}; printf '@@agenc-env-%s@@\\n' end`;
}

/** The shells that read the one command the same way. Any other shell (nushell, xonsh...) fails closed: no own key. */
export const KNOWN_SHELLS = ["zsh", "bash", "sh", "dash", "ksh", "mksh", "fish"] as const;
export const isKnownShell = (shell: string): boolean => (KNOWN_SHELLS as readonly string[]).includes(shell.split("/").pop() ?? "");

/** What the login shell is asked to run: the same command for zsh, bash and fish. The POSIX script travels in the environment. */
export const SHELL_COMMAND = 'exec /bin/sh -c "$AGENC_SELLER_ENV_SCRIPT"';

export function createSellerEnv(options: SellerEnvOptions = {}): SellerEnv {
  const platform = options.platform ?? process.platform;
  const own = options.own ?? (() => process.env);
  const now = options.now ?? Date.now;
  const retryMs = options.retryMs ?? 10 * 60_000;
  let status: "pending" | "ready" | "failed" = "pending";
  let fromShell: Record<string, string> = {};
  let started: Promise<void> | undefined;
  let attemptAt = 0;
  const listeners: Array<() => void> = [];
  const ended = () => { for (const l of listeners) { try { l(); } catch { /* a listener must not break the read */ } } };
  const run = () => new Promise<void>(resolve => {
    status = "pending";
    attemptAt = now();
    // A test never starts the seller's real login shell: it names a stand-in.
    if (process.env.VITEST && options.shell === undefined) { status = "failed"; ended(); resolve(); return; }
    const shell = options.shell ?? process.env.SHELL ?? (platform === "darwin" ? "/bin/zsh" : "/bin/sh");
    if (!isKnownShell(shell)) { status = "failed"; ended(); resolve(); return; }
    let child;
    try {
      child = spawn(shell, ["-l", "-i", "-c", SHELL_COMMAND], {
        stdio: ["ignore", "pipe", "ignore"], detached: true, env: { ...own(), AGENC_SELLER_ENV_SCRIPT: shellScript() },
      });
    } catch { status = "failed"; ended(); resolve(); return; }
    let out = "", finished = false;
    // The login shell may leave helpers behind: the whole group is stopped.
    const stop = () => { try { if (child.pid) process.kill(0 - child.pid, "SIGKILL"); } catch { /* already gone */ } };
    const end = (next: "ready" | "failed") => { if (finished) return; finished = true; status = next; ended(); resolve(); };
    const timer = setTimeout(() => { stop(); end("failed"); }, options.timeoutMs ?? 8_000);
    // The read is done when the end marker line has arrived: a helper an rc file left running keeps stdout open, so waiting
    // for "close" would time out a good read. Then the whole group is stopped.
    const settle = (code: number | null | undefined) => {
      if (finished) return;
      const parsed = code === 0 || code === undefined ? parseShellEnv(out) : null;
      clearTimeout(timer);
      stop();
      if (parsed) { fromShell = parsed; end("ready"); } else end("failed");
    };
    child.stdout!.on("data", (d: Buffer) => {
      if (out.length < 1 << 20) out += d.toString("utf8");
      if (out.split("\n").some(l => l.replace(/\r$/, "") === END)) settle(undefined);
    });
    child.once("error", () => { clearTimeout(timer); stop(); end("failed"); });
    child.once("exit", code => { if (code !== 0) settle(code); else if (out.split("\n").some(l => l.replace(/\r$/, "") === END)) settle(0); });
    child.once("close", code => settle(code));
  });
  const due = () => status === "failed" && now() - attemptAt >= retryMs;
  const begin = (): Promise<void> => (started = platform === "win32" ? Promise.resolve().then(() => { status = "ready"; ended(); }) : run());
  const snapshot = (): SellerEnvSnapshot => {
    if (due()) void begin();
    if (status !== "ready") return { ready: false, env: {} };
    const env: Record<string, string | undefined> = { ...fromShell };
    for (const name of SELLER_ENV_NAMES) {
      const v = own()[name];
      if (v === undefined || v.trim() === "") continue;
      env[name] = MOVING_ALL.includes(name) ? "1" : v;
    }
    return { ready: true, env };
  };
  return {
    start: () => started ?? begin(),
    async ensure() {
      if (!started) await begin();
      else if (due()) await begin();
      else if (status === "pending") await started;
      return snapshot();
    },
    snapshot,
    onEnd: callback => { listeners.push(callback); },
  };
}

/** Desktop's one reader of the seller's login shell. */
export const sellerShellEnv = createSellerEnv();
