/**
 * Whether an outside agent's CLI is signed in, asked before a turn (the Agent
 * list, timeline switch on) with the one check its own docs give that makes no
 * model call:
 *
 *   Claude Code: `claude auth status --json`, whose `loggedIn` counts every way
 *   it can sign in (its login, an API key, a cloud provider). Only that field
 *   is read: the rest names the account and never leaves this file.
 *
 *   Codex: its app server's `account/read` with `refreshToken: false`, which
 *   reads the local account only. Signed out means what the chat's own check
 *   before a first turn means (codexEngine.ts): the configured provider needs an
 *   OpenAI login and there is no account. `codex login status` would call a
 *   person who runs Codex on another provider signed out.
 *
 * ACP agents document no such check, so they keep the line after a send.
 *
 * Each check runs as the account reads in cliPlanWindows.ts do: inside
 * Desktop's wall, from a private empty folder, with a short timeout. An error,
 * a timeout or an answer of another shape is "unknown", which shows nothing.
 * Answers are kept for a few minutes, so opening the list again runs nothing.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { OutsideAgentId } from "../../shared/outsideAgents.js";
import { isRecord, type AgentProcess } from "./chat/engine.js";
import { bubblewrapCommand, confinementAvailable, outsideAgentEnv, seatbeltCommand, type ConfinementPlan } from "./confinement.js";
import type { OutsideAgentLauncherDeps } from "./launcher.js";
import { runPiped } from "./ownSession.js";

export type SignInState = "signed-in" | "signed-out" | "unknown";

/** The agents with a documented sign-in check that starts nothing billable. */
export const SIGN_IN_CHECKS = ["claude-code", "codex"] as const;
export type CheckedAgent = (typeof SIGN_IN_CHECKS)[number];

export function hasSignInCheck(id: unknown): id is CheckedAgent {
  return (SIGN_IN_CHECKS as readonly unknown[]).includes(id);
}

/** How long one check takes at most. */
export const SIGN_IN_TIMEOUT_MS = 5_000;
/** How long an answer is kept. */
export const SIGN_IN_TTL_MS = 3 * 60_000;

/** `claude auth status --json`: only `loggedIn`. */
export function claudeAuthState(stdout: string): SignInState {
  let data: unknown;
  try { data = JSON.parse(stdout); } catch { return "unknown"; }
  if (!isRecord(data) || typeof data.loggedIn !== "boolean") return "unknown";
  return data.loggedIn ? "signed-in" : "signed-out";
}

/** Codex's `account/read` result. A provider that needs no OpenAI login counts as signed in. */
export function codexAccountState(result: unknown): SignInState {
  if (!isRecord(result) || typeof result.requiresOpenaiAuth !== "boolean" || !("account" in result)) return "unknown";
  if (!result.requiresOpenaiAuth) return "signed-in";
  if (result.account === null) return "signed-out";
  return isRecord(result.account) ? "signed-in" : "unknown";
}

type CheckDeps = Pick<OutsideAgentLauncherDeps, "platform" | "detect" | "tmpRoot" | "home" | "walletSocketDir" | "userDataPath"
  | "extraDenied" | "baseEnv" | "uid" | "confinementToolForTests"> & {
  readonly spawnPiped: NonNullable<OutsideAgentLauncherDeps["spawnPiped"]>;
  readonly clientVersion: string;
  readonly timeoutMs?: number;
  /** Runs a program to its end. Default: runPiped (a session of its own on macOS). Tests replace it. */
  readonly execute?: (file: string, args: readonly string[], options: { cwd: string; env: Record<string, string>; timeoutMs: number }) =>
    Promise<{ readonly stdout: string; readonly finished: boolean }>;
};

/**
 * Set over the agent's environment for the background check only: what it reads is the same, but it sends nothing
 * the answer does not need. Claude Code's documented switch turns off its telemetry, error reports and other
 * nonessential calls.
 */
export const SIGN_IN_CHECK_ENV: Partial<Record<CheckedAgent, Readonly<Record<string, string>>>> = {
  "claude-code": { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
};

/** The agent's own check, inside Desktop's wall, from a private empty folder. */
export async function readSignInState(deps: CheckDeps, harness: CheckedAgent): Promise<SignInState> {
  const platform = deps.platform ?? process.platform;
  // Login state lives outside a Windows project compartment. An in-app harness may only inspect its own credentials.
  if (platform === "win32") return "unknown";
  const wall = (deps.confinementToolForTests ?? confinementAvailable)(platform);
  if (!wall.ok) return "unknown";
  const cli = await deps.detect(harness);
  if (!cli.installed || cli.path === null) return "unknown";
  const timeoutMs = deps.timeoutMs ?? SIGN_IN_TIMEOUT_MS;
  const dir = await mkdtemp(join(deps.tmpRoot, "agenc-signin-"));
  try {
    const plan: ConfinementPlan = { harness, home: deps.home, cwd: dir, configDir: dir, controlSocketDir: dir,
      walletSocketDir: deps.walletSocketDir, userDataPath: deps.userDataPath, uid: deps.uid ?? process.getuid?.() ?? 0,
      ...(deps.extraDenied ? { extraDenied: deps.extraDenied } : {}) };
    // Codex: the update check is a network call the answer does not need (the chat's launch turns it off the same way),
    // and so is its analytics (analytics.enabled, documented in its config reference).
    const args = harness === "claude-code" ? ["auth", "status", "--json"]
      : ["-c", "check_for_update_on_startup=false", "-c", "analytics.enabled=false", "app-server"];
    const confined = platform === "darwin" ? seatbeltCommand(plan, { file: cli.path, args }, join(dir, "agenc-outside-agent.sb"))
      : bubblewrapCommand(plan, { file: cli.path, args }, { bwrap: wall.tool });
    for (const file of confined.files) await writeFile(join(dir, file.name), file.content, { mode: 0o600 });
    const env = { ...outsideAgentEnv(deps.baseEnv(), harness), ...(SIGN_IN_CHECK_ENV[harness] ?? {}) };
    if (harness === "claude-code") {
      const run = await (deps.execute ?? execute)(confined.file, confined.args, { cwd: dir, env, timeoutMs });
      return run.finished ? claudeAuthState(run.stdout) : "unknown";
    }
    return await codexAccount(deps.spawnPiped(confined.file, confined.args, { cwd: dir, env }), deps.clientVersion, timeoutMs);
  } catch {
    return "unknown";
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Runs to the end; a signed-out Claude Code exits 1 with its answer on stdout. */
async function execute(file: string, args: readonly string[], options: { cwd: string; env: Record<string, string>; timeoutMs: number }):
  Promise<{ readonly stdout: string; readonly finished: boolean }> {
  const run = await runPiped(file, args, { ...options, maxBuffer: 64 * 1024 });
  // Ended (the time ran out), not started, or too much output: no answer.
  return { stdout: run.stdout, finished: run.code !== null && !run.timedOut && !run.overflow };
}

/** initialize, initialized, then account/read; the process is ended once it answered or the time is up. */
function codexAccount(process: AgentProcess, clientVersion: string, timeoutMs: number): Promise<SignInState> {
  return new Promise(resolve => {
    let done = false;
    const finish = (state: SignInState): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      process.closeInput();
      process.kill("SIGKILL");
      resolve(state);
    };
    const timer = setTimeout(() => finish("unknown"), timeoutMs);
    const send = (message: Record<string, unknown>): void => process.write(JSON.stringify({ jsonrpc: "2.0", ...message }));
    process.onExit(() => finish("unknown"));
    process.onLine(line => {
      let message: unknown;
      try { message = JSON.parse(line); } catch { return; }
      if (!isRecord(message) || "method" in message) return;
      if (message.id === 1) {
        if (!isRecord(message.result)) { finish("unknown"); return; }
        send({ method: "initialized" });
        send({ id: 2, method: "account/read", params: { refreshToken: false } });
      } else if (message.id === 2) finish(codexAccountState(message.result));
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "agenc_desktop", title: "AgenC Desktop", version: clientVersion },
      capabilities: null } });
  });
}

/**
 * The answers, kept for a few minutes per agent. Asking again within that time
 * runs nothing; asking while a check runs waits for the same check.
 */
export class SignInStates {
  readonly #entries = new Map<CheckedAgent, { readonly at: number; readonly state: Promise<SignInState>; settled?: SignInState }>();
  constructor(private readonly options: {
    readonly read: (harness: CheckedAgent) => Promise<SignInState>;
    readonly ttlMs?: number;
    readonly now?: () => number;
  }) {}

  state(harness: CheckedAgent): Promise<SignInState> {
    const now = (this.options.now ?? Date.now)();
    const kept = this.#entries.get(harness);
    if (kept !== undefined && now - kept.at < (this.options.ttlMs ?? SIGN_IN_TTL_MS)) return kept.state;
    const state = this.options.read(harness).catch((): SignInState => "unknown");
    const entry: { at: number; state: Promise<SignInState>; settled?: SignInState } = { at: now, state };
    this.#entries.set(harness, entry);
    void state.then(answer => { entry.settled = answer; });
    return state;
  }

  /** The checked agents whose check says they are signed out. */
  async signedOut(): Promise<CheckedAgent[]> {
    const states = await Promise.all(SIGN_IN_CHECKS.map(async harness => [harness, await this.state(harness)] as const));
    return states.filter(([, state]) => state === "signed-out").map(([harness]) => harness);
  }

  /** The agents last read as signed out, without running or waiting for anything. */
  keptSignedOut(): CheckedAgent[] {
    return SIGN_IN_CHECKS.filter(harness => this.#entries.get(harness)?.settled === "signed-out");
  }

  /** What is kept for this agent, without running anything. */
  async kept(harness: CheckedAgent): Promise<SignInState> {
    return await this.#entries.get(harness)?.state ?? "unknown";
  }

  /** Something changed the agent's login (a login ended, a turn said it is signed out): the next ask checks again. */
  forget(harness: OutsideAgentId): void {
    if (hasSignInCheck(harness)) this.#entries.delete(harness);
  }
}
