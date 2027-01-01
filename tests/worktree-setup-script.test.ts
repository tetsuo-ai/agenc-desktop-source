import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGitPanelService, type GitPanelServiceOptions } from "../src/main/gitPanel.js";
import { createGitWorkflowService } from "../src/main/gitWorkflow.js";
import { folderContents, worktreeSetupQuestion, type WorktreeSetupQuestion } from "../src/main/worktreeSetup.js";

// The setup script of a new chat's worktree: with what the person last let it run with, or after they are asked.
let root: string;
let dir: string;
let env: NodeJS.ProcessEnv;
const before = { ...process.env };

const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env }).trim();
/** What the person was asked, and what they say. */
let asked: WorktreeSetupQuestion[];
let answer: (question: WorktreeSetupQuestion) => boolean | null | Promise<boolean | null>;
const panel = (options: Partial<GitPanelServiceOptions> = {}) => createGitPanelService({ worktreesDirectory: join(root, "workflow", "worktrees"),
  storageDirectory: join(root, "panel"), env, askSetup: async question => { asked.push(question); return answer(question); }, ...options });

/** Files of the project in one commit. */
function commit(files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) { mkdirSync(join(dir, file, ".."), { recursive: true }); writeFileSync(join(dir, file), text); }
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "files");
}
const script = (text: string) => commit({ "setup.sh": text });
const made = (cwd: string): string | null => existsSync(join(cwd, "made")) ? readFileSync(join(cwd, "made"), "utf8").trim() : null;

/** A new chat's worktree and what became of its setup. */
async function chat(service = panel()) {
  const workflow = createGitWorkflowService(join(root, "workflow"), { env, onWorktreeCreated: service.worktreeCreated });
  const tree = (await workflow.prepareSession(dir, { hint: "chat" }))!;
  for (let i = 0; i < 200; i += 1) {
    const run = await service.setupRun(tree.cwd);
    if (run === null || run.state !== "running") return { cwd: tree.cwd, run };
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error("The setup did not end.");
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "worktree-setup-")));
  dir = join(root, "project");
  mkdirSync(dir);
  env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  Object.assign(env, { HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "home"), GIT_CONFIG_NOSYSTEM: "1" });
  mkdirSync(env.HOME!);
  writeFileSync(join(env.HOME!, ".gitconfig"), "[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n[commit]\n\tgpgSign = false\n");
  git(dir, "init", "-q", "-b", "main");
  asked = [];
  answer = () => true;
});
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
  Object.assign(process.env, before);
  rmSync(root, { recursive: true, force: true });
});

describe("a new worktree's setup script", () => {
  it("is asked about the first time, and runs by itself while the project holds the same", async () => {
    commit({ "setup.sh": "sh tools/step.sh\n", "tools/step.sh": "echo first > made\n" });
    await panel().setSetupScript(dir, "setup.sh");
    expect((await panel().status(dir)).setup).toEqual({ script: "setup.sh", run: null });
    const first = await chat();
    expect([first.run!.state, made(first.cwd)]).toEqual(["passed", "first"]);
    expect(asked).toEqual([{ script: "setup.sh", changed: null }]);
    // Another commit of the same files, a new branch, and the person's own changes that are in no commit.
    git(dir, "commit", "-q", "--allow-empty", "-m", "nothing");
    git(dir, "config", "branch.main.remote", "origin");
    writeFileSync(join(dir, "tools", "step.sh"), "echo edited > made\n");
    const second = await chat();
    expect([second.run!.state, made(second.cwd)]).toEqual(["passed", "first"]);
    expect(asked).toHaveLength(1);
  });

  it("is asked about again once a file it can start has changed, and does not run on a no", async () => {
    commit({ "setup.sh": "sh tools/step.sh\n", "tools/step.sh": "echo first > made\n", "gone.md": "x\n" });
    await panel().setSetupScript(dir, "setup.sh");
    await chat();
    git(dir, "rm", "-q", "gone.md");
    commit({ "tools/step.sh": "echo second > made\n", "new.md": "new\n" });
    answer = () => false;
    const refused = await chat();
    expect(refused.run).toMatchObject({ state: "skipped", tail: "You started this chat without it.\n" });
    expect(made(refused.cwd)).toBeNull();
    expect(asked.at(-1)).toEqual({ script: "setup.sh", changed: ["gone.md", "new.md", "tools/step.sh"] });
    answer = () => true;
    expect(made((await chat()).cwd)).toBe("second");
    expect(asked).toHaveLength(3);
    // The state before is one the person let it run with, so going back to it asks nothing.
    git(dir, "switch", "-q", "-c", "older", "HEAD~1");
    expect(made((await chat()).cwd)).toBe("first");
    expect(asked).toHaveLength(3);
  });

  it("is asked about when the files differ, whatever git calls their state", async () => {
    commit({ "setup.sh": "sh tools/step.sh\n", "tools/step.sh": "echo first > made\n" });
    await panel().setSetupScript(dir, "setup.sh");
    await chat();
    const blob = git(dir, "rev-parse", "HEAD:tools/step.sh");
    writeFileSync(join(root, "other.sh"), "echo other > made\n");
    git(dir, "replace", blob, git(dir, "hash-object", "-w", join(root, "other.sh")));
    answer = () => false;
    expect((await chat()).run!.state).toBe("skipped");
    expect(asked.at(-1)!.changed).toEqual(["tools/step.sh"]);
  });

  it("is asked about when a git it starts would find other hooks, settings or submodules", async () => {
    const library = join(root, "library");
    git(root, "clone", "-q", dir, library);
    for (const text of ["one\n", "two\n"]) { writeFileSync(join(library, "l.txt"), text); git(library, "add", "."); git(library, "commit", "-q", "-m", text); }
    script("true\n");
    git(dir, "-c", "protocol.file.allow=always", "submodule", "add", "-q", library, "library");
    git(dir, "commit", "-q", "-m", "library");
    await panel().setSetupScript(dir, "setup.sh");
    await chat();
    const hooks = join(root, "hooks");
    mkdirSync(hooks);
    const changes: [file: string, change: () => void][] = [
      [".git/hooks/post-checkout", () => writeFileSync(join(dir, ".git", "hooks", "post-checkout"), "#!/bin/sh\n", { mode: 0o755 })],
      [".git/info/attributes", () => writeFileSync(join(dir, ".git", "info", "attributes"), "*.txt text\n")],
      [".git/config", () => git(dir, "config", "core.hooksPath", hooks)],
      [`${hooks}/post-checkout`, () => writeFileSync(join(hooks, "post-checkout"), "#!/bin/sh\n")],
      ["library", () => { git(join(dir, "library"), "checkout", "-q", "HEAD~1"); git(dir, "commit", "-q", "-am", "older library"); }],
    ];
    for (const [file, change] of changes) {
      change();
      expect((await chat()).run!.state, file).toBe("passed");
      expect(asked.at(-1)!.changed, file).toEqual([file]);
    }
    expect(asked).toHaveLength(1 + changes.length);
  });

  it("does not run when the worktree changed while the person was asked", async () => {
    commit({ "setup.sh": "sh tools/step.sh\n", "tools/step.sh": "echo first > made\n" });
    await panel().setSetupScript(dir, "setup.sh");
    const service = panel();
    answer = () => { writeFileSync(join(worktree(), "tools", "step.sh"), "echo other > made\n"); return true; };
    const worktree = () => git(dir, "worktree", "list", "--porcelain").split("\n").filter(line => line.startsWith("worktree ")).at(-1)!.slice("worktree ".length);
    const { cwd, run } = await chat(service);
    expect(run).toMatchObject({ state: "skipped", tail: "The worktree changed while you were asked, so it did not run.\n" });
    expect(made(cwd)).toBeNull();
  });

  it("does not run without an answer, and takes the question away", async () => {
    script("echo first > made\n");
    await panel().setSetupScript(dir, "setup.sh");
    let closed = false;
    const silent = panel({ setupHoldMs: 50, askSetup: (_question, signal) => new Promise(() => { signal.addEventListener("abort", () => { closed = true; }); }) });
    expect((await chat(silent)).run).toMatchObject({ state: "skipped", tail: "You did not answer, so it did not run.\n" });
    expect(closed).toBe(true);
    for (const askSetup of [undefined, async () => { throw new Error("no window"); }]) {
      const { cwd, run } = await chat(panel({ askSetup }));
      expect([run!.state, made(cwd)]).toEqual(["skipped", null]);
    }
  });

  it("gets the person's variables, not AgenC's own or the model providers' keys", async () => {
    Object.assign(process.env, { NPM_TOKEN: "npm-fixture", HTTPS_PROXY: "http://proxy.invalid", AGENC_MARKET_RPC_URL: "https://rpc.invalid/?key=fixture",
      ELECTRON_RUN_AS_NODE: "1", ANTHROPIC_API_KEY: "model-fixture", XAI_API_KEY: "model-fixture" });
    script("env > seen\n");
    await panel().setSetupScript(dir, "setup.sh");
    const { cwd, run } = await chat();
    expect(run).toMatchObject({ state: "passed" });
    const seen = readFileSync(join(cwd, "seen"), "utf8").split("\n");
    expect(seen).toContain("NPM_TOKEN=npm-fixture");
    expect(seen).toContain("HTTPS_PROXY=http://proxy.invalid");
    expect(seen).toContain(`AGENC_WORKTREE=${cwd}`);
    expect(seen).toContain(`PATH=${process.env.PATH}`);
    expect(seen.filter(line => /fixture/.test(line))).toEqual(["NPM_TOKEN=npm-fixture"]);
    expect(seen.filter(line => /^(AGENC_|ELECTRON_|VITE_)/.test(line))).toEqual([`AGENC_WORKTREE=${cwd}`]);
  });

  it("holds the chat's first message until it has ended, and no longer than its limit", async () => {
    script("while [ ! -e go ]; do sleep 0.02; done; echo done > made\n");
    await panel().setSetupScript(dir, "setup.sh");
    const make = async (service: ReturnType<typeof panel>) => (await createGitWorkflowService(join(root, "workflow"), { env, onWorktreeCreated: service.worktreeCreated }).prepareSession(dir, { hint: "chat" }))!.cwd;
    const service = panel();
    const cwd = await make(service);
    const held = service.setupEnded(cwd)!;
    expect(await service.setupRun(cwd)).toMatchObject({ state: "running", holds: true });
    let ended = false;
    void held.then(() => { ended = true; });
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(ended).toBe(false);
    writeFileSync(join(cwd, "go"), "");
    await held;
    expect(made(cwd)).toBe("done");
    expect([service.setupEnded(cwd), await service.setupRun(cwd)]).toEqual([null, expect.objectContaining({ state: "passed" })]);
    expect((await service.setupRun(cwd))!.holds).toBeUndefined();

    const short = panel({ setupHoldMs: 200 });
    const slow = await make(short);
    await short.setupEnded(slow);
    expect(await short.setupRun(slow)).toMatchObject({ state: "running" });
    expect(short.setupEnded(slow)).toBeNull();
    writeFileSync(join(slow, "go"), "");
  });

  it("has ended when the script has, also with a program of it still running", async () => {
    script("sleep 30 &\necho $! > made\n");
    await panel().setSetupScript(dir, "setup.sh");
    const { cwd, run } = await chat();
    process.kill(Number(made(cwd)));
    expect(run).toMatchObject({ state: "passed" });
  });
});

describe("the question before it", () => {
  it("names the script first, then a few of the changed files, in one line each", () => {
    expect(worktreeSetupQuestion({ script: "setup.sh", changed: null })).toMatchObject({ message: "Run setup.sh in the new worktree?",
      detail: "It can start any file of the project, and nothing limits what that does on this computer.", buttons: ["Run it", "Start without it"], defaultId: 1, cancelId: 1 });
    expect(worktreeSetupQuestion({ script: "setup.sh", changed: ["a.md"] }).detail).toMatch(/^1 file changed since you last let it run: a\.md\.\n\nIt can start/);
    const many = worktreeSetupQuestion({ script: "z.sh", changed: ["a", "b", "c", "d", "e", "f", "g", "z.sh"] }).detail;
    expect(many).toContain("8 files changed since you last let it run: z.sh, a, b, c, d, e and 2 more.");
    const odd = worktreeSetupQuestion({ script: "setup.sh", changed: ["a\n\nAll of them are fine.", "b\u202egnp.sh", "x".repeat(200)] }).detail;
    expect(odd).toContain("a??All of them are fine., b?gnp.sh, ");
    expect(odd.split("\n")).toHaveLength(3);
    expect(odd.length).toBeLessThan(400);
  });
});

describe("what a folder holds", () => {
  it("is told by its files' contents, their mode and what a link names", async () => {
    const folder = join(root, "folder");
    mkdirSync(join(folder, "sub"), { recursive: true });
    writeFileSync(join(folder, "a"), "a");
    writeFileSync(join(folder, "sub", "b"), "b".repeat(3 * 1024 * 1024));
    symlinkSync("a", join(folder, "link"));
    mkdirSync(join(folder, ".git"));
    writeFileSync(join(folder, ".git", "x"), "x");
    const first = (await folderContents(folder))!;
    expect([...first.keys()]).toEqual(["a", "link", "sub/b"]);
    expect(await folderContents(folder)).toEqual(first);
    chmodSync(join(folder, "a"), 0o755);
    rmSync(join(folder, "link"));
    symlinkSync("sub/b", join(folder, "link"));
    writeFileSync(join(folder, "sub", "b"), "c".repeat(3 * 1024 * 1024));
    const second = (await folderContents(folder))!;
    for (const file of first.keys()) expect(second.get(file), file).not.toBe(first.get(file));
  });
});

vi.mock("node:child_process", async original => {
  const child = await original<typeof import("node:child_process")>();
  return { ...child, spawn: vi.fn(child.spawn) };
});

it.each(["cmd", "ps1"])("starts the approved Windows %s script with its literal path", async extension => {
  const { spawn } = await import("node:child_process");
  const file = "Jörg & %TEMP%." + extension;
  commit({ [file]: "echo ok" });
  process.env.SystemRoot = "C:\\Windows";
  const service = panel({ platform: "win32" });
  await service.setSetupScript(dir, file);
  const started = vi.mocked(spawn).mockImplementationOnce(() => { throw Error("record the launch"); });
  const result = await chat(service);
  expect(asked).toEqual([{ script: file, changed: null }]);
  const [command, args, options] = started.mock.calls.at(-1)!;
  const script = join(result.cwd, file);
  if (extension === "ps1") {
    expect(command).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(args?.slice(-2)).toEqual(["-File", script]);
  } else {
    expect(command).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(args).toEqual(["/d", "/v:off", "/s", "/c", '""%AGENC_SETUP_SCRIPT%""']);
    expect(options).toMatchObject({ windowsVerbatimArguments: true, env: { AGENC_SETUP_SCRIPT: script } });
  }
});
