import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGitWorkflowService } from "../src/main/gitWorkflow";
import { DEFAULT_GIT_WORKFLOW, type GitWorkflowPreferences, type SaveGitWorkflowRequest } from "../src/shared/gitWorkflow";

const exec = promisify(execFile);
let temporary: string;
let root: string;
let storage: string;
let environment: NodeJS.ProcessEnv;
let service: ReturnType<typeof createGitWorkflowService>;

async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await exec("git", args, { cwd, env: environment, encoding: "utf8" })).stdout.trimEnd();
}

async function save(overrides: Partial<GitWorkflowPreferences> = {}, cwd = root) {
  const current = await service.getProject(cwd);
  return service.savePreferences({ cwd, expectedRevision: current.revision, preferences: { ...current.preferences, ...overrides } });
}

beforeEach(async () => {
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), "agenc-git-workflow-"));
  root = path.join(temporary, "project");
  storage = path.join(temporary, "workflow");
  const home = path.join(temporary, "isolated-home");
  await fs.mkdir(home);
  await fs.mkdir(root);
  environment = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
  for (const key of Object.keys(environment)) {
    if (key.startsWith("GIT_") && key !== "GIT_CONFIG_NOSYSTEM") delete environment[key];
  }
  await fs.writeFile(path.join(home, ".gitconfig"), "[user]\n\tname = Fixture Author\n\temail = fixture@example.invalid\n[commit]\n\tgpgSign = false\n");
  await git(root, "init", "-b", "main");
  await fs.writeFile(path.join(root, "tracked.txt"), "original\n");
  await git(root, "add", "tracked.txt");
  await git(root, "commit", "-m", "Initial fixture");
  service = createGitWorkflowService(storage, { env: environment });
});

afterEach(async () => { await fs.rm(temporary, { recursive: true, force: true }); });

describe("project Git workflow service", () => {
  it("reads live status and defaults without configuring or mutating the repository", async () => {
    await fs.writeFile(path.join(root, "untracked.txt"), "keep me\n");
    const before = await git(root, "status", "--porcelain=v1");
    const project = await service.getProject(root);
    expect(project).toMatchObject({ root: await fs.realpath(root), branch: "main", dirtyFiles: 1,
      configured: false, revision: "unconfigured", preferences: DEFAULT_GIT_WORKFLOW,
      identity: { name: "Fixture Author", email: "fixture@example.invalid" }, localIdentity: { name: null, email: null } });
    expect(await service.prepareSession(root)).toBeNull();
    expect(await git(root, "status", "--porcelain=v1")).toBe(before);
    await expect(fs.stat(storage)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not discover a child repository when the selected directory is not Git", async () => {
    expect(await service.prepareSession(temporary)).toBeNull();
    await expect(service.getProject(temporary)).rejects.toThrow("Git rev-parse failed");
  });

  it("shares project preferences through canonical paths and linked worktrees", async () => {
    const linked = path.join(temporary, "linked");
    await git(root, "worktree", "add", "-b", "linked", linked, "HEAD");
    const symlink = path.join(temporary, "project-link");
    await fs.symlink(root, symlink, "dir");
    const written = await save({ branchPrefix: "agent/", commitStyle: "conventional" }, symlink);
    const other = await service.getProject(linked);
    expect(other.revision).toBe(written.revision);
    expect(other.preferences.branchPrefix).toBe("agent/");
    expect(other.root).toBe(await fs.realpath(linked));
    expect((await service.getProject(root)).preferences).toEqual(other.preferences);
  });

  it("saving preferences alone performs no checkout, commit, fetch, or new branch", async () => {
    const beforeHead = await git(root, "rev-parse", "HEAD");
    await save({ workspaceMode: "worktree", baseRef: "main", verificationCommands: ["npm test"] });
    expect(await git(root, "branch", "--format=%(refname:short)")).toBe("main");
    expect(await git(root, "rev-parse", "HEAD")).toBe(beforeHead);
    expect(await git(root, "worktree", "list", "--porcelain")).not.toContain("/worktrees/");
    const stat = await fs.stat(path.join(storage, "state.json"));
    expect(stat.mode & 0o777).toBe(0o600);
    expect((await fs.stat(storage)).mode & 0o777).toBe(0o700);
  });

  it("rejects stale optimistic revisions across independently created services", async () => {
    const initial = await service.getProject(root);
    const other = createGitWorkflowService(storage, { env: environment });
    await save({ commitStyle: "conventional" });
    await expect(other.savePreferences({ cwd: root, expectedRevision: initial.revision, preferences: DEFAULT_GIT_WORKFLOW })).rejects.toThrow("another window");
    expect((await service.getProject(root)).preferences.commitStyle).toBe("conventional");
  });

  it("serializes racing saves and rejects one stale writer", async () => {
    const request = { cwd: root, expectedRevision: "unconfigured", preferences: DEFAULT_GIT_WORKFLOW };
    const other = createGitWorkflowService(storage, { env: environment });
    const results = await Promise.allSettled([service.savePreferences(request), other.savePreferences(request)]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
  });

  it("creates an isolated branch from the requested committed base while preserving staged, dirty and untracked files", async () => {
    const original = await git(root, "rev-parse", "HEAD");
    await git(root, "branch", "baseline");
    await fs.writeFile(path.join(root, "tracked.txt"), "new head\n");
    await git(root, "commit", "-am", "Advance source");
    await fs.writeFile(path.join(root, "tracked.txt"), "staged\n");
    await git(root, "add", "tracked.txt");
    await fs.writeFile(path.join(root, "tracked.txt"), "dirty\n");
    await fs.writeFile(path.join(root, "untracked.txt"), "precious\n");
    const before = await git(root, "status", "--porcelain=v1");
    const sourceHead = await git(root, "rev-parse", "HEAD");
    await save({ workspaceMode: "worktree", baseRef: "baseline", branchPrefix: "feature/", verificationCommands: ["npm test", "npm run typecheck"] });
    const context = await service.prepareSession(root);
    expect(context).toMatchObject({ isolated: true, sourceRoot: await fs.realpath(root) });
    expect(context!.branch).toMatch(/^feature\/[a-f0-9-]+$/);
    expect(await git(context!.cwd, "rev-parse", "HEAD")).toBe(original);
    expect(await git(context!.cwd, "branch", "--show-current")).toBe(context!.branch);
    expect(await fs.readFile(path.join(context!.cwd, "tracked.txt"), "utf8")).toBe("original\n");
    expect(await git(root, "status", "--porcelain=v1")).toBe(before);
    expect(await git(root, "rev-parse", "HEAD")).toBe(sourceHead);
    expect(await git(root, "branch", "--show-current")).toBe("main");
    expect(await fs.readFile(path.join(root, "untracked.txt"), "utf8")).toBe("precious\n");
    expect(context!.instructions).toContain("npm run typecheck");
    expect(context!.instructions).toContain("not tool permissions");
    expect(context!.instructions).toContain("do not authorize");
  });

  it("defaults the isolated base to committed HEAD and does not execute repository checkout hooks", async () => {
    const marker = path.join(temporary, "hook-ran");
    const hook = path.join(root, ".git", "hooks", "post-checkout");
    await fs.writeFile(hook, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    await save({ workspaceMode: "worktree" });
    const context = await service.prepareSession(root);
    expect(await git(context!.cwd, "rev-parse", "HEAD")).toBe(await git(root, "rev-parse", "HEAD"));
    await expect(fs.stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("retains the selected subdirectory for the configured current-checkout mode", async () => {
    const sub = path.join(root, "package");
    await fs.mkdir(sub);
    await save({ commitStyle: "conventional", prMode: "ready", mergeMethod: "rebase" });
    const context = await service.prepareSession(sub);
    expect(context!.cwd).toBe(await fs.realpath(sub));
    expect(context!.isolated).toBe(false);
    expect(context!.instructions).toContain("Conventional Commits");
    expect(context!.instructions).toContain("ready-for-review");
    expect(context!.instructions).toContain("prefer rebase");
    expect(await git(root, "branch", "--format=%(refname:short)")).toBe("main");
  });

  it.each(["--help", "main~1", "main^{tree}", "main..other", "main\n--help", "main:path", "HEAD@{1}"])("rejects unsafe or expression base refs %s", async (baseRef) => {
    await expect(save({ baseRef })).rejects.toThrow("Invalid");
  });

  it.each(["", "--bad", "../bad/", "bad space/", "feature@{/", "bad.lock/"])("rejects invalid branch prefixes %s", async (branchPrefix) => {
    await expect(save({ branchPrefix })).rejects.toThrow();
  });

  it("resolves a literal ref without fetching a missing remote branch", async () => {
    await git(root, "remote", "add", "origin", "https://credentials:secret@example.invalid/private.git?token=hidden");
    await save({ workspaceMode: "worktree", baseRef: "origin/not-fetched" });
    await expect(service.prepareSession(root)).rejects.toThrow("Git rev-parse failed");
    expect(await git(root, "branch", "--format=%(refname:short)")).toBe("main");
  });

  it("passes valid shell-looking Git ref names literally, never through a shell", async () => {
    const literal = "literal$(touch${IFS}owned)";
    await git(root, "branch", literal);
    await save({ workspaceMode: "worktree", baseRef: literal });
    const context = await service.prepareSession(root);
    expect(await git(context!.cwd, "rev-parse", "HEAD")).toBe(await git(root, "rev-parse", literal));
    await expect(fs.stat(path.join(root, "owned"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([
    { version: 2 }, { workspaceMode: "branch" }, { commitStyle: "anything" }, { prMode: "automatic" },
    { mergeMethod: "force" }, { verificationCommands: Array(9).fill("npm test") },
    { verificationCommands: ["x".repeat(501)] }, { verificationCommands: ["npm test\nrm something"] },
    { unexpectedOption: true },
  ])("validates the entire preferences payload at runtime: %j", async (bad) => {
    const request = { cwd: root, expectedRevision: "unconfigured", preferences: { ...DEFAULT_GIT_WORKFLOW, ...bad } };
    await expect(service.savePreferences(request as SaveGitWorkflowRequest)).rejects.toThrow("Invalid");
  });

  it("redacts remote userinfo and query credentials without making network calls", async () => {
    await git(root, "remote", "add", "origin", "https://oauth-token:secret@example.invalid/team/repo.git?token=sensitive#secret");
    await git(root, "remote", "add", "ssh", "personal@example.invalid:team/repo.git");
    const remotes = (await service.getProject(root)).remotes;
    expect(remotes).toEqual([{ name: "origin", url: "https://example.invalid/team/repo.git" }, { name: "ssh", url: "example.invalid:team/repo.git" }]);
    expect(JSON.stringify(remotes)).not.toMatch(/oauth-token|sensitive|personal|secret/);
  });

  it("changes only local identity, guards concurrent edits, and explicitly restores inherited identity", async () => {
    const globalFile = path.join(environment.HOME!, ".gitconfig");
    const originalGlobal = await fs.readFile(globalFile, "utf8");
    const initial = await service.getProject(root);
    const changed = await service.saveProjectIdentity({ cwd: root, expectedLocalIdentity: initial.localIdentity,
      identity: { name: "Project Author", email: "project@example.invalid" } });
    expect(changed.localIdentity).toEqual(changed.identity);
    expect(changed.identity.name).toBe("Project Author");
    await expect(service.saveProjectIdentity({ cwd: root, expectedLocalIdentity: initial.localIdentity, identity: null })).rejects.toThrow("changed");
    const restored = await service.saveProjectIdentity({ cwd: root, expectedLocalIdentity: changed.localIdentity, identity: null });
    expect(restored.identity).toEqual(initial.identity);
    expect(restored.localIdentity).toEqual({ name: null, email: null });
    expect(await fs.readFile(globalFile, "utf8")).toBe(originalGlobal);
    expect((await service.getProject(root)).configured).toBe(false);
  });

  it("freezes session preferences by aliases across restarts instead of applying new settings", async () => {
    await save({ workspaceMode: "worktree", commitStyle: "conventional", verificationCommands: ["npm test"] });
    const context = (await service.prepareSession(root))!;
    await service.recordSession(context, ["session-fixture", "agent-fixture"]);
    await save({ workspaceMode: "current", verificationCommands: ["npm run changed"] });
    const restarted = createGitWorkflowService(storage, { env: environment });
    expect(await restarted.restoreSession(["agent-fixture"], context.cwd)).toEqual(context);
    expect(await restarted.restoreSession(["unknown"], root)).toBeNull();
    await expect(restarted.restoreSession(["session-fixture"], root)).rejects.toThrow("frozen Git workspace");
    await expect(restarted.recordSession({ ...context, instructions: "changed" }, ["session-fixture"])).rejects.toThrow("different frozen");
  });

  it("does not silently ignore corrupted saved isolation state", async () => {
    await save({ workspaceMode: "worktree" });
    await fs.writeFile(path.join(storage, "state.json"), "{invalid}");
    await expect(service.prepareSession(root)).rejects.toThrow("damaged");
    await expect(service.restoreSession(["unknown"], root)).rejects.toThrow("damaged");
    await expect(service.getProject(root)).rejects.toThrow("damaged");
    expect(await git(root, "branch", "--format=%(refname:short)")).toBe("main");
  });

  it("rejects unknown persisted schema versions instead of discarding preferences", async () => {
    await save({ workspaceMode: "worktree" });
    const stateFile = path.join(storage, "state.json");
    const stored = JSON.parse(await fs.readFile(stateFile, "utf8"));
    stored.version = 2;
    await fs.writeFile(stateFile, JSON.stringify(stored));
    await expect(service.prepareSession(root)).rejects.toThrow("saved isolation settings were not ignored");
  });

  it("preserves an isolated worktree if later session recording fails", async () => {
    await save({ workspaceMode: "worktree" });
    const context = (await service.prepareSession(root))!;
    await service.recordSession(context, ["existing-session"]);
    await expect(service.recordSession({ ...context, instructions: "conflict" }, ["existing-session"])).rejects.toThrow("different frozen");
    expect((await fs.stat(context.cwd)).isDirectory()).toBe(true);
    expect(await git(context.cwd, "branch", "--show-current")).toBe(context.branch);
  });

  it("surfaces missing Git metadata for a configured project instead of disabling isolation", async () => {
    await save({ workspaceMode: "worktree" });
    await fs.rename(path.join(root, ".git"), path.join(root, ".git-saved"));
    await expect(service.prepareSession(root)).rejects.toThrow("configured Git repository is unavailable");
  });

  it("does not fall through into a parent repository when a configured checkout loses its metadata", async () => {
    await git(temporary, "init", "-b", "outer");
    await save({ workspaceMode: "worktree" });
    await fs.rename(path.join(root, ".git"), path.join(root, ".git-saved"));
    await expect(service.prepareSession(root)).rejects.toThrow("configured Git repository identity changed");
  });

  it("ignores inherited GIT_DIR and injected Git config arguments", async () => {
    const isolated = createGitWorkflowService(storage, { env: { ...environment, GIT_DIR: "/missing/repository",
      GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "Injected identity" } });
    expect((await isolated.getProject(root)).identity.name).toBe("Fixture Author");
  });
});
