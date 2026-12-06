import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CHECKPOINT_REF_PREFIX, createCheckpointService, refComponent } from "../src/main/checkpoints";

const exec = promisify(execFile);
let temporary: string;
let root: string;
let storage: string;
let environment: NodeJS.ProcessEnv;
let clock: number;

async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await exec("git", args, { cwd, env: environment, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })).stdout.trimEnd();
}

function service(limits: Parameters<typeof createCheckpointService>[0]["limits"] = {}) {
  return createCheckpointService({ storageDirectory: storage, env: environment, now: () => clock, limits });
}

// These storage tests exercise binary, mode and unreported edits through
// the same explicit selection that the restore dialog sends.
async function restoreSelected(checkpoints: ReturnType<typeof service>, chat: string, turn: string) {
  const preview = await checkpoints.preview(chat, turn);
  return checkpoints.restore(chat, turn, preview.conflicts);
}

const read = (rel: string) => fs.readFile(path.join(root, rel), "utf8");
const exists = (rel: string) => fs.lstat(path.join(root, rel)).then(() => true, () => false);

beforeEach(async () => {
  temporary = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "agenc-checkpoints-")));
  root = path.join(temporary, "project");
  storage = path.join(temporary, "storage");
  clock = Date.UTC(2026, 10, 17, 12);
  const home = path.join(temporary, "home");
  await fs.mkdir(home);
  await fs.mkdir(root);
  environment = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
  for (const key of Object.keys(environment)) if (key.startsWith("GIT_") && key !== "GIT_CONFIG_NOSYSTEM") delete environment[key];
  await fs.writeFile(path.join(home, ".gitconfig"), "[user]\n\tname = Fixture Author\n\temail = fixture@example.invalid\n[commit]\n\tgpgSign = false\n[init]\n\tdefaultBranch = main\n");
});

afterEach(async () => { await fs.rm(temporary, { recursive: true, force: true }); });

async function initRepo(): Promise<void> {
  await git(root, "init", "-b", "main");
  await fs.writeFile(path.join(root, "a.txt"), "one\n");
  await fs.writeFile(path.join(root, "b.txt"), "bee\n");
  await fs.writeFile(path.join(root, ".gitignore"), "ignored.log\n");
  await git(root, "add", ".");
  await git(root, "commit", "-m", "Initial fixture");
}

/** Everything a checkpoint must leave alone: index, HEAD, branch, stash, status. */
async function personState(): Promise<Record<string, string>> {
  return {
    index: (await fs.readFile(path.join(root, ".git", "index"))).toString("base64"),
    head: await git(root, "rev-parse", "HEAD"),
    branch: await git(root, "symbolic-ref", "HEAD"),
    stash: await git(root, "stash", "list"),
    status: await git(root, "status", "--porcelain=v1", "-z"),
  };
}

describe("refs and names", () => {
  it("keeps plain ids and hashes others", () => {
    expect(refComponent("oa-1234_abc")).toBe("oa-1234_abc");
    expect(refComponent("a/b..c")).toMatch(/^a-b--c-[0-9a-f]{12}$/);
    expect(refComponent("")).toMatch(/^x-[0-9a-f]{12}$/);
  });
});

describe("a git project", () => {
  beforeEach(initRepo);

  it("records under a hidden ref without touching the index, branch, stash or files", async () => {
    // A dirty index: one change staged, another not, one untracked file, one ignored.
    await fs.writeFile(path.join(root, "a.txt"), "one\nstaged\n");
    await git(root, "add", "a.txt");
    await fs.writeFile(path.join(root, "a.txt"), "one\nstaged\nnot staged\n");
    await fs.writeFile(path.join(root, "new.txt"), "untracked\n");
    await fs.writeFile(path.join(root, "ignored.log"), "noise\n");
    await git(root, "stash", "list");
    const before = await personState();
    const checkpoints = service();
    const result = await checkpoints.record("chat-1", "turn-1", root);
    expect(result.ok).toBe(true);
    expect(await personState()).toEqual(before);
    const refs = await git(root, "for-each-ref", "--format=%(refname)", CHECKPOINT_REF_PREFIX);
    expect(refs).toBe(`${CHECKPOINT_REF_PREFIX}chat-1/turn-1`);
    // The checkpoint holds the working tree as it is, untracked included, ignored left out.
    expect(await git(root, "show", `${CHECKPOINT_REF_PREFIX}chat-1/turn-1:a.txt`)).toBe("one\nstaged\nnot staged");
    expect(await git(root, "show", `${CHECKPOINT_REF_PREFIX}chat-1/turn-1:new.txt`)).toBe("untracked");
    const tree = await git(root, "ls-tree", "-r", "--name-only", `${CHECKPOINT_REF_PREFIX}chat-1/turn-1`);
    expect(tree.split("\n").sort()).toEqual([".gitignore", "a.txt", "b.txt", "new.txt"]);
    expect(await git(root, "branch", "--list")).toBe("* main");
    expect(await git(root, "log", "--format=%s", "main")).toBe("Initial fixture");
  });

  it("previews and restores what a turn changed, and undoes the restore", async () => {
    const checkpoints = service();
    await checkpoints.record("chat-1", "turn-1", root);
    // The turn: edits a.txt, deletes b.txt, adds a file in a new folder.
    await fs.writeFile(path.join(root, "a.txt"), "changed by the agent\n");
    await fs.rm(path.join(root, "b.txt"));
    await fs.mkdir(path.join(root, "src", "deep"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "deep", "made.js"), "x\n");
    const indexBefore = await fs.readFile(path.join(root, ".git", "index"));
    const preview = await checkpoints.preview("chat-1", "turn-1");
    expect(preview.conflicts.map(({ path, change }) => ({ path, change })).sort((x, y) => x.path.localeCompare(y.path))).toEqual([
      { path: "a.txt", change: "restore" }, { path: "b.txt", change: "add" }, { path: "src/deep/made.js", change: "remove" },
    ]);
    const restored = await restoreSelected(checkpoints, "chat-1", "turn-1");
    expect(restored.files).toHaveLength(3);
    expect(await read("a.txt")).toBe("one\n");
    expect(await read("b.txt")).toBe("bee\n");
    expect(await exists("src")).toBe(false);
    expect(await fs.readFile(path.join(root, ".git", "index"))).toEqual(indexBefore);
    expect(await git(root, "status", "--porcelain")).toBe("");
    expect(await checkpoints.undoPoint("chat-1")).toEqual({ turn: "turn-1", at: clock });
    // Undo brings the turn's work back, and is itself undoable.
    await checkpoints.undo("chat-1");
    expect(await read("a.txt")).toBe("changed by the agent\n");
    expect(await exists("b.txt")).toBe(false);
    expect(await read("src/deep/made.js")).toBe("x\n");
    await checkpoints.undo("chat-1");
    expect(await read("a.txt")).toBe("one\n");
    await checkpoints.dropUndo("chat-1");
    expect(await checkpoints.undoPoint("chat-1")).toBeNull();
    expect(await git(root, "for-each-ref", "--format=%(refname)", `${CHECKPOINT_REF_PREFIX}chat-1/undo`)).toBe("");
  });

  it("keeps binary files byte for byte, modes and symlinks", async () => {
    const binary = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 37) % 256));
    await fs.writeFile(path.join(root, "image.bin"), binary);
    await fs.writeFile(path.join(root, "run.sh"), "#!/bin/sh\necho hi\n", { mode: 0o755 });
    await fs.symlink("a.txt", path.join(root, "link"));
    const checkpoints = service();
    await checkpoints.record("chat-1", "turn-1", root);
    await fs.writeFile(path.join(root, "image.bin"), Buffer.from([0, 1, 2]));
    await fs.rm(path.join(root, "run.sh"));
    await fs.rm(path.join(root, "link"));
    await fs.writeFile(path.join(root, "link"), "now a file\n");
    await restoreSelected(checkpoints, "chat-1", "turn-1");
    expect(await fs.readFile(path.join(root, "image.bin"))).toEqual(binary);
    expect((await fs.stat(path.join(root, "run.sh"))).mode & 0o111).not.toBe(0);
    expect(await fs.readlink(path.join(root, "link"))).toBe("a.txt");
  });

  it("leaves a file above the size limit out and alone", async () => {
    await fs.writeFile(path.join(root, "big.dat"), Buffer.alloc(3000, 1));
    await fs.writeFile(path.join(root, "small.txt"), "small\n");
    const checkpoints = service({ maxFileBytes: 2000 });
    const result = await checkpoints.record("chat-1", "turn-1", root);
    expect(result.ok && result.point.skipped).toEqual(["big.dat"]);
    await fs.writeFile(path.join(root, "big.dat"), Buffer.alloc(3500, 2));
    await fs.writeFile(path.join(root, "small.txt"), "changed\n");
    const preview = await checkpoints.preview("chat-1", "turn-1");
    expect(preview.conflicts.map(({ path, change }) => ({ path, change }))).toEqual([{ path: "small.txt", change: "restore" }]);
    expect(preview.skipped).toEqual(["big.dat"]);
    await restoreSelected(checkpoints, "chat-1", "turn-1");
    expect((await fs.readFile(path.join(root, "big.dat")))[0]).toBe(2);
    expect(await read("small.txt")).toBe("small\n");
  });

  it("takes no checkpoint above the total limit", async () => {
    for (let i = 0; i < 5; i += 1) await fs.writeFile(path.join(root, `f${i}.dat`), Buffer.alloc(1000, i));
    const result = await service({ maxTotalBytes: 3000 }).record("chat-1", "turn-1", root);
    expect(result).toMatchObject({ ok: false, reason: "too-large" });
    expect(await git(root, "for-each-ref", CHECKPOINT_REF_PREFIX)).toBe("");
  });

  it("refuses a project with a submodule", async () => {
    const inner = path.join(temporary, "inner");
    await fs.mkdir(inner);
    await git(inner, "init", "-b", "main");
    await fs.writeFile(path.join(inner, "x"), "x\n");
    await git(inner, "add", ".");
    await git(inner, "commit", "-m", "inner");
    await git(root, "-c", "protocol.file.allow=always", "submodule", "add", inner, "vendor/inner");
    await git(root, "commit", "-m", "Add submodule");
    const result = await service().record("chat-1", "turn-1", root);
    expect(result).toMatchObject({ ok: false, reason: "refused" });
    expect(!result.ok && result.message).toMatch(/submodule/);
    expect(await git(root, "for-each-ref", CHECKPOINT_REF_PREFIX)).toBe("");
  });

  it("refuses an untracked nested repository", async () => {
    const nested = path.join(root, "nested");
    await fs.mkdir(nested);
    await git(nested, "init", "-b", "main");
    await fs.writeFile(path.join(nested, "x"), "x\n");
    await git(nested, "add", ".");
    await git(nested, "commit", "-m", "nested");
    const result = await service().record("chat-1", "turn-1", root);
    expect(result).toMatchObject({ ok: false, reason: "refused" });
  });

  it("refuses a project whose own config names a program, and runs no hook", async () => {
    await fs.writeFile(path.join(root, ".git", "hooks", "post-index-change"), `#!/bin/sh\ntouch "${temporary}/hook-ran"\n`, { mode: 0o755 });
    const checkpoints = service();
    expect((await checkpoints.record("chat-1", "turn-1", root)).ok).toBe(true);
    await fs.writeFile(path.join(root, "a.txt"), "edit\n");
    await restoreSelected(checkpoints, "chat-1", "turn-1");
    expect(await fs.access(path.join(temporary, "hook-ran")).then(() => true, () => false)).toBe(false);
    await git(root, "config", "filter.evil.clean", `touch ${temporary}/filter-ran`);
    const refused = await checkpoints.record("chat-1", "turn-2", root);
    expect(refused).toMatchObject({ ok: false, reason: "refused" });
    expect(await fs.access(path.join(temporary, "filter-ran")).then(() => true, () => false)).toBe(false);
  });

  it("never writes through a symlinked folder or into .git", async () => {
    const checkpoints = service();
    await fs.mkdir(path.join(root, "src"));
    await fs.writeFile(path.join(root, "src", "f.txt"), "f\n");
    await checkpoints.record("chat-1", "turn-1", root);
    const outside = path.join(temporary, "outside");
    await fs.mkdir(outside);
    await fs.rm(path.join(root, "src"), { recursive: true });
    await fs.symlink(outside, path.join(root, "src"));
    await expect(restoreSelected(checkpoints, "chat-1", "turn-1")).rejects.toThrow(/plain folder/);
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it("prunes by count and age, only its own refs", async () => {
    await git(root, "update-ref", "refs/agenc/other", "HEAD");
    await git(root, "update-ref", "refs/heads/keep", "HEAD");
    const checkpoints = service({ keepPerChat: 3 });
    for (let i = 1; i <= 5; i += 1) {
      clock += 1000;
      await checkpoints.record("chat-1", `turn-${i}`, root);
    }
    expect((await checkpoints.points("chat-1")).map(point => point.turn)).toEqual(["turn-3", "turn-4", "turn-5"]);
    let refs = (await git(root, "for-each-ref", "--format=%(refname)")).split("\n");
    expect(refs.filter(ref => ref.startsWith(CHECKPOINT_REF_PREFIX))).toHaveLength(3);
    clock += 31 * 24 * 60 * 60 * 1000;
    await checkpoints.prune();
    expect(await checkpoints.points("chat-1")).toEqual([]);
    refs = (await git(root, "for-each-ref", "--format=%(refname)")).split("\n");
    expect(refs.filter(ref => ref.startsWith(CHECKPOINT_REF_PREFIX))).toEqual([]);
    expect(refs).toContain("refs/agenc/other");
    expect(refs).toContain("refs/heads/keep");
  });

  it("takes a turn's checkpoint with nine git processes, one probe before the config guard", async () => {
    // Every git process costs about 11 ms on macOS, and the checkpoint runs before each turn is sent.
    const shim = path.join(temporary, "shim");
    const log = path.join(temporary, "git-calls.log");
    const realGit = (await exec("/usr/bin/env", ["which", "git"], { env: environment, encoding: "utf8" })).stdout.trim();
    await fs.mkdir(shim);
    await fs.writeFile(path.join(shim, "git"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
    const counted = { ...environment, PATH: `${shim}${path.delimiter}${environment.PATH ?? ""}` };
    await fs.writeFile(path.join(root, "new.txt"), "untracked\n");
    const checkpoints = createCheckpointService({ storageDirectory: storage, env: counted, now: () => clock, limits: {} });
    expect((await checkpoints.record("chat-1", "turn-1", root)).ok).toBe(true);
    const calls = (await fs.readFile(log, "utf8")).trim().split("\n");
    const subcommands = calls.map(line => line.split(" ").find(word => /^[a-z][a-z-]+$/.test(word)));
    // Up to the checkpoint's ref; the store's occasional pruning that follows is not part of it.
    expect(subcommands.indexOf("update-ref") + 1).toBeLessThanOrEqual(9);
    expect(subcommands.slice(0, subcommands.indexOf("config")).filter(sub => sub === "rev-parse")).toHaveLength(1);
    expect(await git(root, "show", `${CHECKPOINT_REF_PREFIX}chat-1/turn-1:new.txt`)).toBe("untracked");
    expect(await git(root, "rev-parse", `${CHECKPOINT_REF_PREFIX}chat-1/turn-1^`)).toBe(await git(root, "rev-parse", "HEAD"));
  });

  it("works in a repository without a commit yet", async () => {
    const fresh = path.join(temporary, "fresh");
    await fs.mkdir(fresh);
    await git(fresh, "init", "-b", "main");
    await fs.writeFile(path.join(fresh, "x.txt"), "x\n");
    const checkpoints = service();
    expect((await checkpoints.record("chat-2", "turn-1", fresh)).ok).toBe(true);
    await fs.writeFile(path.join(fresh, "x.txt"), "y\n");
    await restoreSelected(checkpoints, "chat-2", "turn-1");
    expect(await fs.readFile(path.join(fresh, "x.txt"), "utf8")).toBe("x\n");
  });

  it("records a file rewritten at the same size in the second the person's index was written", async () => {
    // Git reads such a file again only while the index looks no newer than the file. ctime is
    // left out so the file's own times can be put back exactly, with whole seconds.
    await git(root, "config", "core.trustctime", "false");
    const second = new Date(Math.floor(Date.now() / 1000) * 1000 - 10_000);
    const file = path.join(root, "a.txt");
    await fs.utimes(file, second, second);
    await git(root, "add", "a.txt");
    await fs.writeFile(file, "two\n");
    await fs.utimes(file, second, second);
    await fs.utimes(path.join(root, ".git", "index"), second, second);
    const checkpoints = service();
    expect((await checkpoints.record("chat-1", "turn-1", root)).ok).toBe(true);
    expect(await git(root, "show", `${CHECKPOINT_REF_PREFIX}chat-1/turn-1:a.txt`)).toBe("two");
  });
});

describe("a folder without git", () => {
  it("keeps a bounded snapshot in app data and restores it", async () => {
    await fs.writeFile(path.join(root, "notes.md"), "notes\n");
    await fs.mkdir(path.join(root, "node_modules", "pkg"), { recursive: true });
    await fs.writeFile(path.join(root, "node_modules", "pkg", "index.js"), "skip\n");
    await fs.writeFile(path.join(root, ".gitignore"), "*.log\n");
    await fs.writeFile(path.join(root, "run.log"), "log\n");
    const checkpoints = service();
    const result = await checkpoints.record("chat-1", "turn-1", root);
    expect(result.ok).toBe(true);
    expect(await exists(".git")).toBe(false);
    await fs.writeFile(path.join(root, "notes.md"), "rewritten\n");
    await fs.writeFile(path.join(root, "extra.txt"), "new\n");
    await fs.writeFile(path.join(root, "node_modules", "pkg", "index.js"), "changed\n");
    const preview = await checkpoints.preview("chat-1", "turn-1");
    // The folder's .gitignore counts; rebuildable folders stay out.
    await fs.writeFile(path.join(root, "run.log"), "changed log\n");
    expect(preview.conflicts.map(({ path, change }) => ({ path, change })).sort((x, y) => x.path.localeCompare(y.path))).toEqual([
      { path: "extra.txt", change: "remove" }, { path: "notes.md", change: "restore" },
    ]);
    await restoreSelected(checkpoints, "chat-1", "turn-1");
    expect(await read("notes.md")).toBe("notes\n");
    expect(await exists("extra.txt")).toBe(false);
    expect(await read("node_modules/pkg/index.js")).toBe("changed\n");
    expect(await exists(".git")).toBe(false);
  });

  it("takes no checkpoint of a folder with too many files", async () => {
    for (let i = 0; i < 12; i += 1) await fs.writeFile(path.join(root, `f${i}`), "x");
    const result = await service({ maxFiles: 10 }).record("chat-1", "turn-1", root);
    expect(result).toMatchObject({ ok: false, reason: "too-large" });
  });

  it("drops a private store nobody used past the age limit", async () => {
    await fs.writeFile(path.join(root, "a"), "a");
    const checkpoints = service();
    await checkpoints.record("chat-1", "turn-1", root);
    expect(await fs.readdir(path.join(storage, "folders"))).toHaveLength(1);
    clock += 31 * 24 * 60 * 60 * 1000;
    await checkpoints.prune();
    expect(await fs.readdir(path.join(storage, "folders"))).toHaveLength(0);
  });
});

it("keeps edits with no tool evidence, including checkpoints from older versions", async () => {
  await initRepo();
  const checkpoints = service();
  await checkpoints.record("A", "old-turn", root);
  await fs.writeFile(path.join(root, "b.txt"), "another chat\n");
  await checkpoints.restore("A", "old-turn");
  expect(await read("b.txt")).toBe("another chat\n");
});
