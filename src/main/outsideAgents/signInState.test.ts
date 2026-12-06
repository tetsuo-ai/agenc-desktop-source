/**
 * The sign-in checks the Agent list asks before a turn, on what the CLIs
 * answered on this PC (2026-11-19, Claude Code 2.1.328 and Codex 0.169.0, in
 * an empty home and in a signed-in one, the account's own values replaced):
 * the documented check, run inside the wall from a private folder, read to one
 * of three answers, and kept for a few minutes.
 */
import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { abstractSocketScope, confinementAvailable } from "./confinement.js";
import { FakeProcess, readFixture } from "./chat/fakeProcess.js";
import { HARNESSES, type HarnessId } from "./harnesses.js";
import {
  claudeAuthState, codexAccountState, hasSignInCheck, readSignInState, SIGN_IN_TTL_MS, SignInStates, type CheckedAgent, type SignInState,
} from "./signInState.js";

const fixtures = join(import.meta.dirname, "chat", "fixtures");
/** What follows the wall's "--": the abstract socket scope's step on this computer (if it has one), then the program. */
const walledProgram = (...program: string[]) => {
  const scope = abstractSocketScope();
  return [...(scope === null ? [] : [scope.file, ...scope.args]), ...program];
};
const recorded = (name: string): string => readFileSync(join(fixtures, name), "utf8");
/** The account/read answer (id 2) and the initialize answer (id 1) of a recorded app server. */
const codexAnswers = (name: string) => {
  const lines = readFixture(recorded(name));
  return { initialize: lines.find(line => line.id === 1)!, account: lines.find(line => line.id === 2)! };
};
const cleanup: string[] = [];
afterEach(() => { for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true }); });

describe("reading the answers", () => {
  it("takes Claude Code's loggedIn and nothing else", () => {
    expect(claudeAuthState(recorded("claude-auth-status-signed-out.json"))).toBe("signed-out");
    expect(claudeAuthState(recorded("claude-auth-status-signed-in.json"))).toBe("signed-in");
    // Its --text answer, an empty or cut answer, and a field of another type say nothing.
    expect(claudeAuthState("Not logged in. Run claude auth login to authenticate.\n")).toBe("unknown");
    expect(claudeAuthState("")).toBe("unknown");
    expect(claudeAuthState(recorded("claude-auth-status-signed-out.json").slice(0, 40))).toBe("unknown");
    expect(claudeAuthState(JSON.stringify({ loggedIn: "false" }))).toBe("unknown");
    expect(claudeAuthState(JSON.stringify({ authMethod: "none" }))).toBe("unknown");
  });

  it("calls Codex signed out only when its provider needs an OpenAI login and it has no account", () => {
    expect(codexAccountState(codexAnswers("codex-app-server-account-signed-out.jsonl").account.result)).toBe("signed-out");
    expect(codexAccountState(codexAnswers("codex-app-server-account-signed-in.jsonl").account.result)).toBe("signed-in");
    // Recorded with a provider of the person's own (`model_provider`): no OpenAI login is needed, so no marker.
    expect(codexAccountState(codexAnswers("codex-app-server-account-own-provider.jsonl").account.result)).toBe("signed-in");
    // The answer the chat's own check before a first turn was built on reads the same.
    expect(codexAccountState(readFixture(recorded("codex-signed-out-account.jsonl"))[0]!.result)).toBe("signed-out");
    expect(codexAccountState({ account: null })).toBe("unknown");
    expect(codexAccountState({ requiresOpenaiAuth: true })).toBe("unknown");
    expect(codexAccountState({ account: "chatgpt", requiresOpenaiAuth: true })).toBe("unknown");
    expect(codexAccountState(undefined)).toBe("unknown");
  });

  it("asks only the agents whose own docs give such a check", () => {
    expect(["claude-code", "codex", "grok", "antigravity", "gemini", "opencode", "hermes", "pi", "acp:Peer"].filter(hasSignInCheck))
      .toEqual(["claude-code", "codex"]);
  });
});

interface Run { readonly file: string; readonly args: readonly string[]; readonly cwd: string; readonly env: Record<string, string> }

function deps(options: {
  installed?: boolean; platform?: NodeJS.Platform; timeoutMs?: number;
  stdout?: string; finished?: boolean; codex?: () => FakeProcess;
  runs?: Run[]; processes?: FakeProcess[];
}) {
  const home = mkdtempSync(join(tmpdir(), "agenc-signin-test-"));
  cleanup.push(home);
  return {
    home,
    deps: {
      platform: options.platform ?? "linux" as NodeJS.Platform,
      detect: async (id: HarnessId) => ({ id, label: HARNESSES[id].label, installed: options.installed ?? true,
        path: options.installed === false ? null : `/usr/bin/${HARNESSES[id].binary}`, version: "1" }),
      tmpRoot: tmpdir(), home, walletSocketDir: "/tmp/agenc-desktop-wallet-test", userDataPath: join(home, "profile"),
      baseEnv: () => ({ PATH: "/usr/bin:/bin", HOME: home, AGENC_HOME: join(home, ".agenc"), AGENC_MARKET_RPC_URL: "https://example.invalid/key" }),
      uid: 1000, clientVersion: "test", ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      confinementToolForTests: (platform: NodeJS.Platform) => confinementAvailable(platform, () => true),
      execute: async (file: string, args: readonly string[], run: { cwd: string; env: Record<string, string> }) => {
        options.runs?.push({ file, args, cwd: run.cwd, env: run.env });
        expect(existsSync(run.cwd)).toBe(true);
        return { stdout: options.stdout ?? "", finished: options.finished ?? true };
      },
      spawnPiped: (file: string, args: readonly string[], run: { cwd: string; env: Record<string, string> }) => {
        options.runs?.push({ file, args, cwd: run.cwd, env: run.env });
        const process = options.codex?.() ?? new FakeProcess();
        options.processes?.push(process);
        return process;
      },
    },
  };
}

/** A recorded Codex app server: it answers initialize and account/read as it did on this PC. */
function recordedCodex(name: string): () => FakeProcess {
  const { initialize, account } = codexAnswers(name);
  return () => new FakeProcess((message, process) => {
    if (message.method === "initialize") process.emit({ id: message.id, result: initialize.result });
    if (message.method === "account/read") process.emit({ id: message.id, result: account.result });
  });
}

describe("running the check", () => {
  it("runs `claude auth status --json` inside the wall, from a private folder that is gone after", async () => {
    const runs: Run[] = [];
    const { deps: d, home } = deps({ runs, stdout: recorded("claude-auth-status-signed-out.json") });
    expect(await readSignInState(d, "claude-code")).toBe("signed-out");
    const run = runs[0]!;
    expect(run.file).toBe("/usr/bin/bwrap");
    expect(run.args.slice(run.args.indexOf("--") + 1)).toEqual(walledProgram("/usr/bin/claude", "auth", "status", "--json"));
    // No terminal tab: a session of its own (kill 0 inside cannot reach Desktop's process group).
    expect(run.args.slice(0, run.args.indexOf("--"))).toContain("--new-session");
    // The wall's rules: the private folder is its working folder, Core's home and the person's keys are covered.
    expect(run.args.slice(run.args.indexOf("--chdir"), run.args.indexOf("--chdir") + 2)).toEqual(["--chdir", run.cwd]);
    expect(run.cwd.startsWith(join(tmpdir(), "agenc-signin-"))).toBe(true);
    expect(existsSync(run.cwd)).toBe(false);
    expect(Object.keys(run.env).filter(key => key.startsWith("AGENC_"))).toEqual([]);
    expect(run.env.HOME).toBe(home);
    // Claude Code's own telemetry and other nonessential calls are off for this check; the rest of its environment stays.
    expect(run.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe("1");
    expect(run.env.PATH).toBeDefined();
    expect(await readSignInState(deps({ stdout: recorded("claude-auth-status-signed-in.json") }).deps, "claude-code")).toBe("signed-in");
  });

  it("reads no answer from a check that ran out of time or could not start", async () => {
    expect(await readSignInState(deps({ stdout: recorded("claude-auth-status-signed-out.json"), finished: false }).deps, "claude-code"))
      .toBe("unknown");
  });

  it("asks Codex's app server for its local account only, then ends it", async () => {
    const runs: Run[] = [];
    const processes: FakeProcess[] = [];
    const { deps: d } = deps({ runs, processes, codex: recordedCodex("codex-app-server-account-signed-out.jsonl") });
    expect(await readSignInState(d, "codex")).toBe("signed-out");
    const run = runs[0]!;
    expect(run.file).toBe("/usr/bin/bwrap");
    expect(run.args.slice(run.args.indexOf("--") + 1)).toEqual(walledProgram("/usr/bin/codex", "-c", "check_for_update_on_startup=false", "-c", "analytics.enabled=false", "app-server"));
    expect(run.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBeUndefined();
    // Codex's own wall: read-only but for its own folders and the private one.
    expect(run.args.slice(0, 6)).toEqual(["--die-with-parent", "--unshare-pid", "--unshare-ipc", "--ro-bind", "/", "/"]);
    expect(run.args.slice(0, run.args.indexOf("--"))).toContain("--new-session");
    const sent = processes[0]!.written as Array<Record<string, unknown>>;
    expect(sent.map(message => message.method)).toEqual(["initialize", "initialized", "account/read"]);
    expect(sent[2]!.params).toEqual({ refreshToken: false });
    expect(processes[0]!.signals).toEqual(["SIGKILL"]);
    expect(processes[0]!.inputClosed).toBe(true);
    for (const [name, state] of [["codex-app-server-account-signed-in.jsonl", "signed-in"], ["codex-app-server-account-own-provider.jsonl", "signed-in"]] as const) {
      expect(await readSignInState(deps({ codex: recordedCodex(name) }).deps, "codex")).toBe(state);
    }
  });

  it("gives up on an app server that does not answer in time or exits first", async () => {
    const silent: FakeProcess[] = [];
    expect(await readSignInState(deps({ timeoutMs: 30, processes: silent }).deps, "codex")).toBe("unknown");
    expect(silent[0]!.signals).toEqual(["SIGKILL"]);
    const exits = () => new FakeProcess((message, process) => { if (message.method === "initialize") process.exit(1); });
    expect(await readSignInState(deps({ codex: exits }).deps, "codex")).toBe("unknown");
    const refuses = () => new FakeProcess((message, process) => {
      process.emit({ id: message.id, ...(message.method === "initialize" ? { result: {} } : { error: { code: -32601, message: "Method not found" } }) });
    });
    expect(await readSignInState(deps({ codex: refuses }).deps, "codex")).toBe("unknown");
  });

  it("runs nothing for a CLI that is not installed, or where there is no wall", async () => {
    const runs: Run[] = [];
    expect(await readSignInState(deps({ runs, installed: false }).deps, "claude-code")).toBe("unknown");
    expect(await readSignInState(deps({ runs, platform: "win32" }).deps, "codex")).toBe("unknown");
    expect(runs).toEqual([]);
  });
});

describe("keeping the answers", () => {
  function states(answers: Partial<Record<CheckedAgent, SignInState | Error>>) {
    const asked: CheckedAgent[] = [];
    let now = 1_000;
    const kept = new SignInStates({ now: () => now, read: async harness => {
      asked.push(harness);
      const answer = answers[harness] ?? "unknown";
      if (answer instanceof Error) throw answer;
      return answer;
    } });
    return { kept, asked, later: (ms: number) => { now += ms; } };
  }

  it("checks each agent once for a few minutes, and once more after that", async () => {
    const { kept, asked, later } = states({ "claude-code": "signed-out", codex: "signed-in" });
    expect(await kept.signedOut()).toEqual(["claude-code"]);
    expect(await kept.signedOut()).toEqual(["claude-code"]);
    later(SIGN_IN_TTL_MS - 1);
    expect(await kept.signedOut()).toEqual(["claude-code"]);
    expect(asked).toEqual(["claude-code", "codex"]);
    later(1);
    await kept.signedOut();
    expect(asked).toEqual(["claude-code", "codex", "claude-code", "codex"]);
  });

  it("shares one running check between two askers, and says what it keeps only once it is answered", async () => {
    let release: (state: SignInState) => void = () => {};
    let runs = 0;
    const kept = new SignInStates({ read: () => { runs += 1; return new Promise(resolve => { release = resolve; }); } });
    const first = kept.state("claude-code");
    const second = kept.state("claude-code");
    expect(kept.keptSignedOut()).toEqual([]);
    release("signed-out");
    expect(await Promise.all([first, second])).toEqual(["signed-out", "signed-out"]);
    expect(runs).toBe(1);
    expect(kept.keptSignedOut()).toEqual(["claude-code"]);
    kept.forget("claude-code");
    expect(kept.keptSignedOut()).toEqual([]);
  });

  it("reads a failed check as unknown, and checks again after a login ends", async () => {
    const { kept, asked } = states({ "claude-code": new Error("spawn EACCES"), codex: "signed-out" });
    expect(await kept.signedOut()).toEqual(["codex"]);
    expect(await kept.kept("claude-code")).toBe("unknown");
    expect(await kept.kept("codex")).toBe("signed-out");
    kept.forget("codex");
    kept.forget("grok");
    expect(await kept.kept("codex")).toBe("unknown");
    await kept.signedOut();
    expect(asked).toEqual(["claude-code", "codex", "codex"]);
  });
});

/**
 * Live, off by default: the installed CLIs' own checks inside the real wall, in an
 * empty home (signed out, nothing signed in) and in the person's own (signed in).
 *
 *   AGENC_SIGN_IN_LIVE=1 npx vitest run src/main/outsideAgents/signInState.test.ts
 */
describe.runIf(process.env.AGENC_SIGN_IN_LIVE === "1")("the installed CLIs on this computer", () => {
  async function live(home: string, harness: CheckedAgent): Promise<{ state: SignInState; ms: number }> {
    const { detectHarness } = await import("./harnesses.js");
    const { spawnPiped } = await import("./launcher.js");
    const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, LANG: "C.UTF-8" };
    const started = Date.now();
    const state = await readSignInState({ detect: id => detectHarness(id, env), baseEnv: () => env, home, tmpRoot: tmpdir(),
      walletSocketDir: join(home, ".agenc-wallet-test"), userDataPath: join(home, "profile"), spawnPiped, clientVersion: "live" }, harness);
    return { state, ms: Date.now() - started };
  }

  it.each(["claude-code", "codex"] as const)("reads %s as signed out in an empty home", async harness => {
    const home = mkdtempSync(join(process.env.AGENC_SIGN_IN_LIVE_ROOT ?? tmpdir(), "agenc-signin-home-"));
    cleanup.push(home);
    const { state, ms } = await live(home, harness);
    console.log(`${harness} empty home: ${state} in ${ms} ms`);
    expect(state).toBe("signed-out");
  }, 20_000);

  it.each(["claude-code", "codex"] as const)("reads %s as signed in in the person's own home", async harness => {
    const { homedir } = await import("node:os");
    const { state, ms } = await live(homedir(), harness);
    console.log(`${harness} own home: ${state} in ${ms} ms`);
    expect(state).toBe("signed-in");
  }, 20_000);
});
