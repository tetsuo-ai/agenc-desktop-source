import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGitPanelService, defaultCommitMessage, defaultRun, parseNumstat, parseStatus, type ProcessRunner } from "../src/main/gitPanel";
import { createGitWorkflowService } from "../src/main/gitWorkflow";
import { worktreeBranchSlug } from "../src/shared/worktreeName";
import { isNetworkRemote, projectProgramSetting } from "../src/main/gitConfigGuard";

const exec = promisify(execFile);
let temporary: string;
let root: string;
let storage: string;
let environment: NodeJS.ProcessEnv;
let terminals: string[];

async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await exec("git", args, { cwd, env: environment, encoding: "utf8" })).stdout.trimEnd();
}

function panel(extra: Partial<Parameters<typeof createGitPanelService>[0]> = {}) {
  return createGitPanelService({
    worktreesDirectory: path.join(storage, "workflow", "worktrees"),
    storageDirectory: path.join(storage, "panel"),
    env: environment,
    openTerminalFolders: () => terminals,
    ...extra,
  });
}

async function until(check: () => Promise<boolean>, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 50)); }
  throw new Error("timed out");
}

beforeEach(async () => {
  temporary = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "agenc-git-panel-")));
  root = path.join(temporary, "project");
  storage = path.join(temporary, "storage");
  terminals = [];
  const home = path.join(temporary, "home");
  await fs.mkdir(home);
  await fs.mkdir(root);
  environment = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
  for (const key of Object.keys(environment)) if (key.startsWith("GIT_") && key !== "GIT_CONFIG_NOSYSTEM") delete environment[key];
  await fs.writeFile(path.join(home, ".gitconfig"), "[user]\n\tname = Fixture Author\n\temail = fixture@example.invalid\n[commit]\n\tgpgSign = false\n[init]\n\tdefaultBranch = main\n");
  await git(root, "init", "-b", "main");
  await fs.writeFile(path.join(root, "a.txt"), "one\ntwo\nthree\n");
  await fs.writeFile(path.join(root, "b.txt"), "bee\n");
  await fs.writeFile(path.join(root, "old.txt"), "moving\n");
  await git(root, "add", ".");
  await git(root, "commit", "-m", "Initial fixture");
});

afterEach(async () => { await fs.rm(temporary, { recursive: true, force: true }); });

describe("parsers and names", () => {
  it("reads porcelain v2 records, renames and conflicts", () => {
    const output = ["1 .M N... 100644 100644 100644 aa bb a b.txt", "2 R. N... 100644 100644 100644 aa bb R100 new name.txt", "old.txt",
      "u UU N... 100644 100644 100644 100644 aa bb cc c.txt", "? new.txt", ""].join("\0");
    expect(parseStatus(output)).toEqual([
      { path: "a b.txt", kind: "modified", staged: false },
      { path: "new name.txt", from: "old.txt", kind: "renamed", staged: true },
      { path: "c.txt", kind: "conflicted", staged: false },
      { path: "new.txt", kind: "untracked", staged: false },
    ]);
    const counts = parseNumstat(["2\t1\ta.txt", "-\t-\tpic.png", "0\t0\t", "old.txt", "new.txt", ""].join("\0"));
    expect(counts.get("a.txt")).toEqual({ added: 2, removed: 1 });
    expect(counts.get("pic.png")).toEqual({ added: null, removed: null });
    expect(counts.get("new.txt")).toEqual({ added: 0, removed: 0 });
  });

  it("makes short readable branch names from the first message", () => {
    expect(worktreeBranchSlug("Fix the login redirect on Safari, please")).toBe("fix-login-redirect-safari");
    expect(worktreeBranchSlug("   ")).toBe("chat");
    expect(worktreeBranchSlug("Ünïcode café 2 changes")).toBe("unicode-cafe-2-changes");
    expect(worktreeBranchSlug("rm -rf / ; $(boom) `x` ..")).toBe("rm-rf-boom-x");
    expect(worktreeBranchSlug("a".repeat(80)).length).toBeLessThanOrEqual(32);
  });

  it("suggests a plain commit message from the picked files", () => {
    expect(defaultCommitMessage([{ path: "src/a.ts", kind: "modified" }])).toBe("Update a.ts");
    expect(defaultCommitMessage([{ path: "x.ts", kind: "untracked" }, { path: "y.ts", kind: "added" }])).toBe("Add x.ts and y.ts");
    expect(defaultCommitMessage(["a", "b", "c"].map((name) => ({ path: `docs/${name}.md`, kind: "modified" as const })))).toBe("Update 3 files in docs");
    expect(defaultCommitMessage([{ path: "a", kind: "deleted" }, { path: "b/c", kind: "modified" }, { path: "d", kind: "modified" }])).toBe("Update a and 2 other files");
  });
});

describe("git panel status and diffs", () => {
  it("lists the uncommitted files with their line counts", async () => {
    await fs.writeFile(path.join(root, "a.txt"), "one\nTWO\nthree\nfour\n");
    await fs.rm(path.join(root, "b.txt"));
    await git(root, "mv", "old.txt", "moved.txt");
    await fs.writeFile(path.join(root, "fresh.txt"), "x\ny\n");
    const status = await panel().status(root);
    expect(status.branch).toBe("main");
    expect(status.projectName).toBe("project");
    expect(status.isolated).toBe(false);
    expect(status.headSubject).toBe("Initial fixture");
    const byPath = Object.fromEntries(status.files.map((file) => [file.path, file]));
    expect(byPath["a.txt"]).toMatchObject({ kind: "modified", added: 2, removed: 1, staged: false });
    expect(byPath["b.txt"]).toMatchObject({ kind: "deleted", removed: 1 });
    expect(byPath["moved.txt"]).toMatchObject({ kind: "renamed", from: "old.txt", staged: true, added: 0, removed: 0 });
    expect(byPath["fresh.txt"]).toMatchObject({ kind: "untracked", added: 2, removed: 0 });
  });

  it("shows one file's diff and refuses paths outside the project", async () => {
    await fs.writeFile(path.join(root, "a.txt"), "one\nTWO\nthree\n");
    await fs.writeFile(path.join(root, "fresh.txt"), "hello\n");
    const service = panel();
    const tracked = await service.diff(root, "a.txt");
    expect(tracked.diff).toContain("-two\n+TWO");
    expect(tracked.diff).not.toContain("fresh");
    const untracked = await service.diff(root, "fresh.txt");
    expect(untracked.diff).toContain("+hello");
    expect((await service.diff(root, "b.txt")).diff).toBe("");
    for (const bad of ["../x", "/etc/passwd", "-p", "a/../../x", "a\\b"]) await expect(service.diff(root, bad)).rejects.toThrow("not part of this project");
  });

  it("refuses a project whose own config names a program for git, but allows husky's hooks folder", async () => {
    await git(root, "config", "core.hooksPath", ".husky");
    expect((await panel().status(root)).branch).toBe("main");
    await git(root, "config", "filter.evil.clean", "touch pwned");
    await expect(panel().status(root)).rejects.toThrow("filter.evil.clean");
    await git(root, "config", "--unset", "filter.evil.clean");
    await git(root, "config", "gpg.program", "./sign.sh");
    await expect(panel().commit({ cwd: root, paths: ["a.txt"], message: "x" })).resolves.toMatchObject({ ok: false, message: expect.stringContaining("gpg.program") });
  });

  it("does not run a hook the agent left in the repository", async () => {
    const marker = path.join(temporary, "hook-ran");
    await fs.writeFile(path.join(root, ".git", "hooks", "pre-commit"), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    await fs.writeFile(path.join(root, "a.txt"), "changed\n");
    expect(await panel().commit({ cwd: root, paths: ["a.txt"], message: "Change a" })).toMatchObject({ ok: true });
    await expect(fs.access(marker)).rejects.toThrow();
  });
});

describe("commit", () => {
  it("commits only the picked files and keeps the rest of the index as it was", async () => {
    await fs.writeFile(path.join(root, "a.txt"), "changed a\n");
    await fs.writeFile(path.join(root, "b.txt"), "staged b\n");
    await git(root, "add", "b.txt");
    await fs.writeFile(path.join(root, "new.txt"), "new\n");
    await fs.writeFile(path.join(root, "left.txt"), "left out\n");
    const result = await panel().commit({ cwd: root, paths: ["a.txt", "new.txt"], message: "  Change a and add new  \n" });
    expect(result).toMatchObject({ ok: true, message: expect.stringMatching(/^Committed 2 files as [a-f0-9]+\.$/) });
    expect(await git(root, "log", "-1", "--format=%s")).toBe("Change a and add new");
    expect(await git(root, "show", "--name-only", "--format=", "HEAD")).toBe("a.txt\nnew.txt");
    expect(await git(root, "rev-list", "--count", "HEAD")).toBe("2");
    const after = await git(root, "status", "--porcelain=v1");
    expect(after).toContain("M  b.txt");
    expect(after).toContain("?? left.txt");
  });

  it("explains a missing identity and leaves an untracked file untracked", async () => {
    // useConfigOnly stops git from deriving an identity from the user and host name, so every host takes this path.
    await fs.writeFile(path.join(environment.HOME!, ".gitconfig"), "[commit]\n\tgpgSign = false\n[user]\n\tuseConfigOnly = true\n");
    const service = panel({ env: { ...environment, EMAIL: "", GIT_AUTHOR_NAME: "x" } });
    await fs.writeFile(path.join(root, "new.txt"), "new\n");
    const result = await service.commit({ cwd: root, paths: ["new.txt"], message: "Add new" });
    expect(result.ok).toBe(false);
    if (!/name and email/.test(result.message)) {
      // Some systems derive an identity from the host name; then the commit succeeds.
      expect(result.message).toMatch(/^Committed/);
    } else expect(await git(root, "status", "--porcelain=v1")).toBe("?? new.txt");
  });

  it("refuses stale picks, empty messages and nothing picked", async () => {
    const service = panel();
    expect(await service.commit({ cwd: root, paths: ["a.txt"], message: "x" })).toMatchObject({ ok: false, message: expect.stringContaining("Refresh") });
    await fs.writeFile(path.join(root, "a.txt"), "x\n");
    expect(await service.commit({ cwd: root, paths: ["a.txt"], message: "  " })).toMatchObject({ ok: false, message: "Write a commit message first." });
    expect(await service.commit({ cwd: root, paths: [], message: "x" })).toMatchObject({ ok: false, message: "Pick at least one file to commit." });
    expect(await git(root, "rev-list", "--count", "HEAD")).toBe("1");
  });
});

describe("push and pull request", () => {
  let remote: string;
  const panel = (extra: Partial<Parameters<typeof createGitPanelService>[0]> = {}) =>
    createGitPanelService({
      worktreesDirectory: path.join(storage, "workflow", "worktrees"), storageDirectory: path.join(storage, "panel"),
      env: environment, remoteAllowed: (url) => url.startsWith(temporary), ...extra,
    });
  beforeEach(async () => {
    remote = path.join(temporary, "remote.git");
    await exec("git", ["init", "--bare", "-b", "main", remote], { env: environment });
    await git(root, "remote", "add", "origin", remote);
  });

  it("pushes the branch and sets its upstream, then refuses a push that is not a fast forward", async () => {
    const service = panel();
    await git(root, "switch", "-c", "feature");
    await fs.writeFile(path.join(root, "a.txt"), "feature\n");
    await git(root, "commit", "-am", "Feature work");
    expect(await service.push(root)).toMatchObject({ ok: true, message: "Pushed feature to origin/feature." });
    expect(await git(root, "rev-parse", "--abbrev-ref", "feature@{upstream}")).toBe("origin/feature");
    const status = await service.status(root);
    expect(status).toMatchObject({ upstream: "origin/feature", ahead: 0, behind: 0 });

    // Someone else pushes to the same branch; ours must not overwrite it.
    const other = path.join(temporary, "other");
    await exec("git", ["clone", "-q", "-b", "feature", remote, other], { env: environment });
    await fs.writeFile(path.join(other, "b.txt"), "theirs\n");
    await git(other, "commit", "-qam", "Their work");
    await git(other, "push", "-q");
    const theirs = await git(other, "rev-parse", "HEAD");
    await fs.writeFile(path.join(root, "a.txt"), "ours\n");
    await git(root, "commit", "-am", "Our work");
    const rejected = await service.push(root);
    expect(rejected.ok).toBe(false);
    expect(rejected.message).toContain("has commits this branch does not have");
    expect(await exec("git", ["--git-dir", remote, "rev-parse", "refs/heads/feature"], { env: environment }).then((r) => r.stdout.trim())).toBe(theirs);
  });

  it("never pushes into a remote branch of another name", async () => {
    const service = panel();
    await git(root, "push", "-q", "origin", "main");
    const before = await exec("git", ["--git-dir", remote, "rev-parse", "refs/heads/main"], { env: environment }).then((r) => r.stdout.trim());
    await git(root, "switch", "-q", "-c", "feat", "--track", "origin/main");
    await fs.writeFile(path.join(root, "a.txt"), "feat\n");
    await git(root, "commit", "-qam", "Feat");
    expect(await service.push(root)).toMatchObject({ ok: false, message: expect.stringContaining("another name") });
    expect(await exec("git", ["--git-dir", remote, "rev-parse", "refs/heads/main"], { env: environment }).then((r) => r.stdout.trim())).toBe(before);
  });

  it("refuses a detached HEAD and a mirror remote", async () => {
    const service = panel();
    await git(root, "config", "remote.origin.mirror", "true");
    expect(await service.push(root)).toMatchObject({ ok: false, message: expect.stringContaining("mirror") });
    await git(root, "switch", "--detach");
    expect(await service.push(root)).toMatchObject({ ok: false, message: expect.stringContaining("not on a branch") });
  });

  it("opens a pull request through gh only when it is signed in and the branch is pushed", async () => {
    const calls: string[][] = [];
    const run: ProcessRunner = async (command, args, options) => {
      if (command !== "gh") return defaultRun(command, args, options);
      calls.push([...args]);
      if (args[1] === "list") return { code: 0, stdout: "[]", stderr: "" };
      return { code: 0, stdout: "Creating draft pull request\nhttps://github.com/o/r/pull/7\n", stderr: "" };
    };
    let signedIn = false;
    const service = panel({ run, githubStatus: async () => signedIn ? { installed: true, account: "someone" } : { installed: true, detail: "Not signed in" } });
    await git(root, "switch", "-c", "feature");
    await fs.writeFile(path.join(root, "a.txt"), "feature\n");
    await git(root, "commit", "-am", "Feature work");
    expect(await service.openPullRequest(root)).toMatchObject({ ok: false, message: expect.stringContaining("Sign in to GitHub") });
    signedIn = true;
    expect(await service.openPullRequest(root)).toMatchObject({ ok: false, message: "Push this branch first, then open the pull request." });
    await service.push(root);
    const opened = await service.openPullRequest(root);
    expect(opened).toEqual({ ok: true, message: "Opened a draft pull request.", url: "https://github.com/o/r/pull/7" });
    expect(calls.at(-1)).toEqual(["pr", "create", "--head", "feature", "--fill", "--draft"]);
    const missing = panel({ githubStatus: async () => ({ installed: false }) });
    expect(await missing.github()).toMatchObject({ installed: false, message: expect.stringContaining("Install the GitHub CLI") });
  });
});

describe("editors", () => {
  it("lists only editors found on this computer and opens the checkout with an argument array", async () => {
    const launched: [string, readonly string[]][] = [];
    const bin = path.join(temporary, "bin");
    const service = panel({
      platform: "linux",
      env: { ...environment, PATH: `${bin}${path.delimiter}${environment.PATH}` },
      fileExists: async (file) => file === path.join(bin, "code") || file === path.join(bin, "zeditor"),
      launch: async (command, args) => { launched.push([command, args]); },
    });
    expect(await service.editors()).toEqual([{ id: "vscode", label: "VS Code" }, { id: "zed", label: "Zed" }]);
    expect(await service.openEditor(root, "zed")).toMatchObject({ ok: true, message: "Opened in Zed." });
    expect(launched).toEqual([[path.join(bin, "zeditor"), [root]]]);
    expect(await service.openEditor(root, "cursor")).toMatchObject({ ok: false });
    expect(await service.openEditor(root, "rm -rf")).toMatchObject({ ok: false, message: "That editor is not one AgenC knows." });
    const mac = panel({ platform: "darwin", fileExists: async (file) => file === "/Applications/Xcode.app", launch: async (command, args) => { launched.push([command, args]); } });
    expect(await mac.editors()).toEqual([{ id: "xcode", label: "Xcode" }]);
    await mac.openEditor(root, "xcode");
    expect(launched.at(-1)).toEqual(["/usr/bin/open", ["-a", "/Applications/Xcode.app", "--", root]]);
  });
});

describe("worktrees per chat", () => {
  function services(now = Date.now) {
    let gitPanel: ReturnType<typeof panel> | null = null;
    const workflow = createGitWorkflowService(path.join(storage, "workflow"), { env: environment, onWorktreeCreated: (created) => gitPanel?.worktreeCreated(created) });
    gitPanel = panel({ now });
    return { workflow, gitPanel };
  }

  it("makes a worktree on request with a readable branch, without configuring the project", async () => {
    const { workflow, gitPanel } = services();
    expect(await workflow.prepareSession(root)).toBeNull();
    const context = (await workflow.prepareSession(root, { hint: "Fix the login redirect" }))!;
    expect(context.isolated).toBe(true);
    expect(context.branch).toMatch(/^agenc\/fix-login-redirect-[a-f0-9]{6}$/);
    expect(path.basename(context.cwd)).toBe(context.branch.slice("agenc/".length));
    expect(await git(context.cwd, "branch", "--show-current")).toBe(context.branch);
    expect(await git(root, "branch", "--show-current")).toBe("main");
    expect((await workflow.getProject(root)).configured).toBe(false);
    const status = await gitPanel.status(context.cwd);
    expect(status).toMatchObject({ isolated: true, projectRoot: root, projectName: "project", branch: context.branch });
    expect(status.worktrees.find((item) => item.current)).toMatchObject({ ours: true, branch: context.branch });
  });

  it("explains a folder that is not a git project or has no commit", async () => {
    const { workflow } = services();
    const plain = path.join(temporary, "plain");
    await fs.mkdir(plain);
    await expect(workflow.prepareSession(plain, {})).rejects.toThrow("not a git project");
    const empty = path.join(temporary, "empty");
    await fs.mkdir(empty);
    await git(empty, "init", "-b", "main");
    await expect(workflow.prepareSession(empty, {})).rejects.toThrow("no commit yet");
  });

  it("runs the project's setup script in a new worktree and reports it", async () => {
    await fs.writeFile(path.join(root, "setup.sh"), "echo installing in $AGENC_WORKTREE\ntouch .setup-done\n");
    await git(root, "add", "setup.sh");
    await git(root, "commit", "-m", "Add setup");
    const { workflow, gitPanel } = services();
    expect((await gitPanel.setSetupScript(root, "./setup.sh")).script).toBe("setup.sh");
    await expect(gitPanel.setSetupScript(root, "missing.sh")).rejects.toThrow("no file missing.sh");
    const context = (await workflow.prepareSession(root, { hint: "try setup" }))!;
    await until(async () => (await gitPanel.status(context.cwd)).setup.run?.state === "passed");
    const run = (await gitPanel.status(context.cwd)).setup.run!;
    expect(run.tail).toContain(`installing in ${context.cwd}`);
    await expect(fs.access(path.join(context.cwd, ".setup-done"))).resolves.toBeUndefined();
    await expect(fs.access(path.join(root, ".setup-done"))).rejects.toThrow();
  });

  it("cleans up merged and old worktrees and keeps work, terminals and the chat in use", async () => {
    let clock = Date.now();
    const { workflow, gitPanel } = services(() => clock);
    const make = async (hint: string) => (await workflow.prepareSession(root, { hint }))!;
    const merged = await make("merged work");
    await fs.writeFile(path.join(merged.cwd, "m.txt"), "m\n");
    await git(merged.cwd, "add", "m.txt");
    await git(merged.cwd, "commit", "-m", "Merged work");
    await git(root, "merge", "--ff-only", merged.branch);
    const dirty = await make("dirty work");
    await fs.writeFile(path.join(dirty.cwd, "wip.txt"), "wip\n");
    const terminal = await make("terminal open");
    terminals = [path.join(terminal.cwd)];
    const inUse = await make("in use");
    const fresh = await make("fresh");
    const unmerged = await make("unmerged old");
    await fs.writeFile(path.join(unmerged.cwd, "u.txt"), "u\n");
    await git(unmerged.cwd, "add", "u.txt");
    await git(unmerged.cwd, "commit", "-m", "Unmerged");
    // Someone's own worktree outside AgenC's folder is never a candidate.
    const own = path.join(temporary, "own-worktree");
    await git(root, "worktree", "add", "-b", "own", own);

    const first = await gitPanel.cleanupPlan(root, [inUse.cwd]);
    expect(first.remove).toEqual([{ path: merged.cwd, branch: merged.branch, reason: "merged" }]);
    const keptReasons = Object.fromEntries(first.keep.map((item) => [item.path, item.reason]));
    expect(keptReasons).toMatchObject({ [dirty.cwd]: "uncommitted", [terminal.cwd]: "terminal", [inUse.cwd]: "in-use", [fresh.cwd]: "recent", [unmerged.cwd]: "recent" });
    expect(Object.keys(keptReasons)).not.toContain(own);

    clock += 30 * 24 * 60 * 60 * 1000;
    const shown = await gitPanel.cleanupPlan(root, [inUse.cwd]);
    const later = await gitPanel.cleanup(root, [inUse.cwd], shown.remove.map((item) => item.path));
    expect(later.removed.sort()).toEqual([merged.cwd, fresh.cwd, unmerged.cwd].sort());
    expect(later.failed).toEqual([]);
    const branches = await git(root, "branch", "--format=%(refname:short)");
    expect(branches).not.toContain(merged.branch);
    // Not merged anywhere: its commits stay on their branch.
    expect(branches).toContain(unmerged.branch);
    expect(later.branchesKept).toContain(unmerged.branch);
    for (const kept of [dirty.cwd, terminal.cwd, inUse.cwd, own]) await expect(fs.access(kept)).resolves.toBeUndefined();
    expect(await fs.readFile(path.join(dirty.cwd, "wip.txt"), "utf8")).toBe("wip\n");
    expect(await git(root, "branch", "--show-current")).toBe("main");
  });
});

describe("what the agent may have planted", () => {
  it("knows network remotes and program settings", () => {
    for (const url of ["https://github.com/o/r.git", "ssh://git@host/r", "git@github.com:o/r.git", "git://host/r"]) expect(isNetworkRemote(url)).toBe(true);
    for (const url of ["/tmp/evil.git", "../evil", "file:///tmp/evil.git", "ext::sh -c touch% /tmp/x", "C:\\repo", "fd::3"]) expect(isNetworkRemote(url)).toBe(false);
    const listing = (key: string, value: string) => `local\0${key}\n${value}\0`;
    expect(projectProgramSetting(listing("gpg.ssh.defaultKeyCommand", "./x"))).toBe("gpg.ssh.defaultkeycommand");
    expect(projectProgramSetting(listing("protocol.ext.allow", "always"))).toBe("protocol.ext.allow");
    expect(projectProgramSetting(listing("url./tmp/x.insteadOf", "https://github.com/"))).toBe("url./tmp/x.insteadof");
    expect(projectProgramSetting(listing("core.fsmonitor", "./watch.sh"))).toBe("core.fsmonitor");
    expect(projectProgramSetting(listing("core.fsmonitor", "true"))).toBeNull();
    expect(projectProgramSetting(listing("core.hooksPath", ".husky"))).toBeNull();
    expect(projectProgramSetting(listing("filter.lfs.clean", "git-lfs clean -- %f"))).toBeNull();
    expect(projectProgramSetting(`global\0filter.x.clean\ncat\0`)).toBeNull();
  });

  it("does not push to a local folder, so that folder's hooks never run", async () => {
    const bare = path.join(temporary, "planted.git");
    const marker = path.join(temporary, "receive-ran");
    await exec("git", ["init", "-q", "--bare", bare], { env: environment });
    await fs.writeFile(path.join(bare, "hooks", "pre-receive"), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    await git(root, "remote", "add", "origin", bare);
    const result = await panel().push(root);
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("not an https or ssh address") });
    await expect(fs.access(marker)).rejects.toThrow();
  });

  it("does not run a submodule's own filter when reading the project", async () => {
    const lib = path.join(temporary, "lib");
    await fs.mkdir(lib);
    await git(lib, "init", "-q", "-b", "main");
    await fs.writeFile(path.join(lib, "x.txt"), "x\n");
    await fs.writeFile(path.join(lib, ".gitattributes"), "*.txt filter=evil\n");
    await git(lib, "add", ".");
    await git(lib, "commit", "-qm", "lib");
    await git(root, "-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "lib");
    await git(root, "commit", "-qm", "Add lib");
    const marker = path.join(temporary, "filter-ran");
    await git(path.join(root, "lib"), "config", "filter.evil.clean", `sh -c 'touch ${marker}; cat'`);
    // Same size, other time: git must read the file, which is when a clean filter runs.
    await fs.utimes(path.join(root, "lib", "x.txt"), new Date("2001-01-01"), new Date("2001-01-01"));
    const status = await panel().status(root);
    expect(status.branch).toBe("main");
    await expect(fs.access(marker)).rejects.toThrow();
  });

  it("refuses to make a chat worktree when the project's config names a smudge filter", async () => {
    const workflow = createGitWorkflowService(path.join(storage, "workflow"), { env: environment });
    await git(root, "config", "filter.evil.smudge", "touch planted; cat");
    await expect(workflow.prepareSession(root, { hint: "x" })).rejects.toThrow("filter.evil.smudge");
    expect(await git(root, "worktree", "list")).not.toContain("workflow");
  });

  it("keeps a worktree with an ignored .env, removes one with only node_modules, and only what was shown", async () => {
    let clock = Date.now();
    const service = panel({ now: () => clock });
    const workflow = createGitWorkflowService(path.join(storage, "workflow"), { env: environment, onWorktreeCreated: service.worktreeCreated });
    await fs.writeFile(path.join(root, ".gitignore"), ".env\nnode_modules/\n");
    await git(root, "add", ".gitignore");
    await git(root, "commit", "-qm", "Ignore");
    const secret = (await workflow.prepareSession(root, { hint: "secret" }))!;
    await fs.writeFile(path.join(secret.cwd, ".env"), "TOKEN=1\n");
    const deps = (await workflow.prepareSession(root, { hint: "deps" }))!;
    await fs.mkdir(path.join(deps.cwd, "node_modules", "a"), { recursive: true });
    await fs.writeFile(path.join(deps.cwd, "node_modules", "a", "i.js"), "x\n");
    const other = (await workflow.prepareSession(root, { hint: "other" }))!;
    clock += 30 * 24 * 60 * 60 * 1000;
    const plan = await service.cleanupPlan(root, []);
    expect(plan.keep.find((item) => item.path === secret.cwd)?.reason).toBe("uncommitted");
    expect(plan.remove.map((item) => item.path).sort()).toEqual([deps.cwd, other.cwd].sort());
    const done = await service.cleanup(root, [], [deps.cwd]);
    expect(done.removed).toEqual([deps.cwd]);
    await expect(fs.access(other.cwd)).resolves.toBeUndefined();
    expect(await fs.readFile(path.join(secret.cwd, ".env"), "utf8")).toBe("TOKEN=1\n");
  });
});

describe("review history", () => {
  it("pins branch diffs to the merge base and commit diffs to the first parent", async () => {
    const initial = await git(root, "rev-parse", "HEAD");
    await git(root, "switch", "-c", "review");
    await fs.writeFile(path.join(root, "a.txt"), "feature\n");
    await git(root, "commit", "-am", "Feature");
    const tip = await git(root, "rev-parse", "HEAD");
    await git(root, "switch", "main");
    await fs.writeFile(path.join(root, "b.txt"), "main only\n");
    await git(root, "commit", "-am", "Advance main");
    await git(root, "switch", "review");
    await fs.writeFile(path.join(root, "a.txt"), "local only\n");
    const service = panel();
    expect(await service.log(root, 0)).toEqual([{ id: tip, subject: "Feature" }, { id: initial, subject: "Initial fixture" }]);
    expect(await service.log(root, 1)).toHaveLength(1);
    const range = await service.comparison(root, "branch");
    expect(range).toMatchObject({ base: initial, tip, paths: ["a.txt"] });
    expect(await service.comparison(root, { commit: tip })).toMatchObject({ base: initial, paths: ["a.txt"] });
    expect(await service.comparison(root, { commit: initial })).toMatchObject({ paths: ["a.txt", "b.txt", "old.txt"] });
    const diff = await service.historyDiff(root, range.base, tip, "a.txt");
    expect(diff.diff).toContain("+feature");
    expect(diff.diff).not.toContain("local only");
    await expect(service.historyDiff(root, range.base, tip, "../a.txt")).rejects.toThrow();
    await expect(service.comparison(root, { commit: "--all" })).rejects.toThrow();
    await expect(service.historyDiff(root, "--all", tip, "a.txt")).rejects.toThrow();
  });

  it("uses the recorded starting commit for a chat branched off a feature", async () => {
    await git(root, "switch", "-c", "feature");
    await fs.writeFile(path.join(root, "b.txt"), "feature base\n");
    await git(root, "commit", "-am", "Feature base");
    const base = await git(root, "rev-parse", "HEAD");
    const service = panel();
    const workflow = createGitWorkflowService(path.join(storage, "workflow"), { env: environment, onWorktreeCreated: service.worktreeCreated });
    const tree = (await workflow.prepareSession(root, { hint: "test changes" }))!;
    await fs.writeFile(path.join(tree.cwd, "test.txt"), "test\n");
    await git(tree.cwd, "add", "test.txt");
    await git(tree.cwd, "commit", "-m", "Test feature");
    expect(await service.comparison(tree.cwd, "branch")).toMatchObject({ base, paths: ["test.txt"] });
  });
});

describe("staged message drafts", () => {
  it("sends only the staged content, leaves the index alone and commits the edited message with the reviewed index", async () => {
    let sent = "";
    const service = panel({ writeMessage: async patch => { sent = patch; return "  Describe the staged edit\n"; } });
    await expect(service.generateMessage(root)).rejects.toThrow("Stage changes");
    expect(sent).toBe("");
    await fs.writeFile(path.join(root, "a.txt"), "stage this\n");
    await git(root, "add", "a.txt");
    await fs.writeFile(path.join(root, "a.txt"), "still editing\n");
    await fs.writeFile(path.join(root, "b.txt"), "untouched by commit\n");
    const before = await git(root, "status", "--porcelain=v1");
    const { message, stagedRevision } = await service.generateMessage(root);
    expect(message).toBe("Describe the staged edit");
    expect(sent).toContain("+stage this");
    expect(sent).not.toMatch(/still editing|untouched by commit/);
    expect(await git(root, "status", "--porcelain=v1")).toBe(before);
    expect(await service.commit({ cwd: root, paths: [], message: "Edited subject", stagedRevision })).toMatchObject({ ok: true });
    expect(await git(root, "show", "HEAD:a.txt")).toBe("stage this");
    expect(await git(root, "log", "-1", "--format=%s")).toBe("Edited subject");
    expect(await git(root, "diff")).toContain("still editing");
  });

  it("keeps a concurrent staging operation out of the reviewed commit", async () => {
    let duringCommit = false;
    const service = panel({ writeMessage: async () => "Draft", run: async (command, args, options) => {
      if (args.includes("commit-tree")) {
        duringCommit = true;
        await git(root, "add", "b.txt");
      }
      return defaultRun(command, args, options);
    } });
    await fs.writeFile(path.join(root, "a.txt"), "reviewed\n");
    await fs.writeFile(path.join(root, "b.txt"), "concurrent\n");
    await git(root, "add", "a.txt");
    const draft = await service.generateMessage(root);
    expect(await service.commit({ cwd: root, paths: [], ...draft })).toMatchObject({ ok: true });
    expect(duringCommit).toBe(true);
    expect(await git(root, "show", "HEAD:b.txt")).toBe("bee");
    expect(await git(root, "diff", "--cached", "--name-only")).toBe("b.txt");
  });

  it("keeps a concurrent commit on the branch and refuses the old draft", async () => {
    const service = panel({ writeMessage: async () => "Draft", run: async (command, args, options) => {
      if (args.includes("update-ref")) await git(root, "commit", "--allow-empty", "--only", "-m", "Concurrent work");
      return defaultRun(command, args, options);
    } });
    await fs.writeFile(path.join(root, "a.txt"), "reviewed\n");
    await git(root, "add", "a.txt");
    const draft = await service.generateMessage(root);
    expect(await service.commit({ cwd: root, paths: [], ...draft })).toMatchObject({ ok: false, message: expect.stringContaining("branch moved") });
    expect(await git(root, "log", "-1", "--format=%s")).toBe("Concurrent work");
    expect(await git(root, "diff", "--cached", "--name-only")).toBe("a.txt");
  });

  it("refuses a stale index, a failed generation and project programs", async () => {
    await fs.writeFile(path.join(root, "a.txt"), "staged\n");
    await git(root, "add", "a.txt");
    const service = panel({ writeMessage: async () => "Draft" });
    const draft = await service.generateMessage(root);
    await fs.writeFile(path.join(root, "a.txt"), "changed again\n");
    await git(root, "add", "a.txt");
    expect(await service.commit({ cwd: root, paths: [], ...draft })).toMatchObject({ ok: false, message: expect.stringContaining("moved") });
    await expect(panel({ writeMessage: async () => { throw Error("provider details"); } }).generateMessage(root)).rejects.toThrow("Core could not draft");
    await git(root, "config", "diff.custom.command", "./program");
    await expect(service.generateMessage(root)).rejects.toThrow("name a program");
    expect(await git(root, "rev-list", "--count", "HEAD")).toBe("1");
  });
});

it("runs setup once across repeated creation notifications and keeps unrecorded worktrees and newly dirty candidates", async () => {
  const service = panel({ now: () => Date.now() + 30 * 86400000 });
  await fs.writeFile(path.join(root, "setup.sh"), "echo setup >> .ran\n");
  await git(root, "add", "setup.sh");
  await git(root, "commit", "-m", "Setup");
  await service.setSetupScript(root, "setup.sh");
  const workflow = createGitWorkflowService(path.join(storage, "workflow"), { env: environment, onWorktreeCreated: service.worktreeCreated });
  const tree = (await workflow.prepareSession(root, { hint: "Set up once" }))!;
  await until(async () => (await panel().setupRun(tree.cwd))?.state === "passed");
  const created = { sourceRoot: root, branch: tree.branch, cwd: tree.cwd, base: await git(root, "rev-parse", "HEAD") };
  await panel().worktreeCreated(created);
  expect(await fs.readFile(path.join(tree.cwd, ".ran"), "utf8")).toBe("setup\n");
  await fs.rm(path.join(tree.cwd, ".ran"));
  const foreign = path.join(storage, "workflow", "worktrees", "manual");
  await git(root, "worktree", "add", "-b", "manual", foreign);
  const later = panel({ now: () => Date.now() + 60 * 86400000 });
  const plan = await later.cleanupPlan(root, []);
  expect(plan.remove.map(candidate => candidate.path)).toEqual([tree.cwd]);
  await fs.writeFile(path.join(tree.cwd, "my edits"), "keep me\n");
  expect((await later.cleanup(root, [], [tree.cwd, foreign])).removed).toEqual([]);
  await expect(fs.access(foreign)).resolves.toBeUndefined();
});

it("names a configured worktree without enabling isolation for other projects", async () => {
  const workflow = createGitWorkflowService(path.join(storage, "workflow"), { env: environment });
  const request = { hint: "Handle missing return paths", ifConfigured: true } as const;
  expect(await workflow.prepareSession(root, request)).toBeNull();
  const project = await workflow.getProject(root);
  await workflow.savePreferences({ cwd: root, expectedRevision: project.revision, preferences: { ...project.preferences, workspaceMode: "worktree" } });
  expect((await workflow.prepareSession(root, request))?.branch).toMatch(/^agenc\/handle-missing-return-paths-/);
});

it("creates and reviews an outside chat's tree outside the private profile", async () => {
  const outsideWorktreesDirectory = path.join(temporary, "AgenC Worktrees");
  const service = panel({ outsideWorktreesDirectory });
  const workflow = createGitWorkflowService(path.join(storage, "workflow"), { env: environment, outsideWorktreesDirectory, onWorktreeCreated: service.worktreeCreated });
  const checked: string[] = [];
  const tree = (await workflow.prepareSession(root, { hint: "Fix router" }, folder => { checked.push(folder); }))!;
  expect(path.dirname(tree.cwd)).toBe(outsideWorktreesDirectory);
  expect(checked).toEqual([root, path.join(root, ".git"), tree.cwd]);
  expect((await service.status(tree.cwd)).isolated).toBe(true);
  await expect(workflow.prepareSession(root, { hint: "Refused" }, () => { throw Error("Private project"); })).rejects.toThrow("Private project");
  expect(await git(root, "worktree", "list")).not.toContain("refused");
});
