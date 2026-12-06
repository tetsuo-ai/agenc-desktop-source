/**
 * Checkpoints of a chat's project folder, one before each turn (behind
 * AGENC_DESKTOP_TIMELINE=1), and the file side of a rollback.
 *
 * A git project: the whole working tree, untracked files included and
 * ignored files left out, is written as a commit under a hidden ref
 * (`refs/agenc/checkpoints/<chat>/<turn>`). The tree is built in a temporary
 * index that starts as a copy of the person's index (so unchanged files are
 * not read again). The person's index, branch, HEAD, stash and working files
 * are never touched by a checkpoint.
 *
 * A folder without git: the same commits in a private repository in app data
 * (`<storage>/folders/<hash>/git`) with the folder as its work tree, bounded
 * by file count and size, rebuildable folders (node_modules and the like)
 * left out.
 *
 * Rules shared with the git panel (gitPanel.ts, gitConfigGuard.ts): argument
 * arrays only, the caller's GIT_* variables removed, hooks, fsmonitor and
 * submodule walks off on every call, and a project whose own config names a
 * program is refused. A project with a submodule or a nested repository is
 * refused too: its inner files are not ours to snapshot or to rewrite.
 *
 * Restoring writes only the files that differ between now and the checkpoint,
 * never into `.git`, never through a symlinked folder. It first records the
 * current state as the chat's undo point, so a restore can itself be undone.
 * Files too large to keep are left as they are and listed as skipped.
 *
 * Pruning: per chat the newest `keepPerChat` checkpoints, none older than
 * `maxAgeMs`; only refs under refs/agenc/checkpoints/ are ever deleted.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs, constants as fsConstants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { editedText, type FileEdit } from "./checkpointEdits";
import type { CheckpointConflict, CheckpointFile, CheckpointFileChange } from "../shared/checkpoints";
import { guardedGitOptions, projectProgramSetting } from "./gitConfigGuard";

export const CHECKPOINT_REF_PREFIX = "refs/agenc/checkpoints/";

export interface CheckpointLimits {
  /** A file larger than this is left out of a checkpoint (and out of a restore). */
  readonly maxFileBytes: number;
  /** New or changed content one checkpoint may take; above it the turn gets none. */
  readonly maxTotalBytes: number;
  /** Untracked or changed files one checkpoint may take (a folder without git: all files). */
  readonly maxFiles: number;
  readonly keepPerChat: number;
  readonly maxAgeMs: number;
  /** One git call. */
  readonly timeoutMs: number;
  /** A restore that would write more files than this is refused before it starts. */
  readonly maxRestoreFiles: number;
  /** How long a folder without git may go unused before its private store goes. */
  readonly sweepEveryMs: number;
}

export const DEFAULT_CHECKPOINT_LIMITS: CheckpointLimits = {
  maxFileBytes: 20 * 1024 * 1024,
  maxTotalBytes: 200 * 1024 * 1024,
  maxFiles: 20_000,
  keepPerChat: 50,
  maxAgeMs: 30 * 24 * 60 * 60 * 1000,
  timeoutMs: 60_000,
  maxRestoreFiles: 2_000,
  sweepEveryMs: 60 * 60 * 1000,
};

/** Rebuildable output a folder without git leaves out (as the git panel's cleanup treats it). */
const REBUILDABLE = ["node_modules", "dist", "build", "out", "target", ".next", ".nuxt", ".turbo", ".cache", ".parcel-cache",
  "coverage", ".venv", "venv", "__pycache__", ".pytest_cache", ".mypy_cache", ".gradle", "DerivedData", ".build"];

export interface CheckpointServiceOptions {
  /** Where the index of checkpoints and the private stores live (app data). */
  readonly storageDirectory: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => number;
  readonly limits?: Partial<CheckpointLimits>;
}

export interface RecordedPoint {
  readonly turn: string;
  readonly ref: string;
  readonly commit: string;
  readonly at: number;
  readonly skipped: readonly string[];
}

export type RecordResult =
  | { readonly ok: true; readonly point: RecordedPoint }
  | { readonly ok: false; readonly reason: "refused" | "too-large" | "failed"; readonly message: string };

export interface PreviewResult {
  readonly conflicts: readonly CheckpointConflict[];
  readonly files: readonly CheckpointFile[];
  readonly skipped: readonly string[];
}

export interface CheckpointService {
  /** Records the folder before a turn. Never throws. */
  record(chat: string, turn: string, cwd: string): Promise<RecordResult>;
  recordEdits(chat: string, turn: string, edits: readonly FileEdit[]): Promise<void>;
  /** The chat's checkpoints, oldest first. */
  points(chat: string): Promise<readonly RecordedPoint[]>;
  /** What restoring the turn's checkpoint would change now. */
  preview(chat: string, turn: string): Promise<PreviewResult>;
  /** Records the current state as the undo point, then puts the files back. */
  restore(chat: string, turn: string, selected?: readonly CheckpointConflict[]): Promise<PreviewResult>;
  /** The undo point of the chat's last restore, if any. */
  undoPoint(chat: string): Promise<{ readonly turn: string; readonly at: number } | null>;
  /** Puts the files back as they were before the last restore (and makes that undoable in turn). */
  undo(chat: string, restoreHistory?: boolean): Promise<PreviewResult>;
  /** Drops the undo point (after a new turn the restore is final). */
  dropUndo(chat: string): Promise<void>;
  /** Prunes by count and age, every chat. */
  prune(): Promise<void>;
  /** Forgets a chat and deletes its refs. */
  forget(chat: string): Promise<void>;
}

export class CheckpointError extends Error {}

interface EditVersion { path: string; before: string; after: string }
interface StoredPoint { edits?: EditVersion[]; retired?: boolean; turn: string; ref: string; commit: string; at: number; skipped: string[] }
interface StoredChat {
  cwd: string;
  root: string;
  kind: "repo" | "private";
  points: StoredPoint[];
  undo?: StoredPoint & { forTurn: string; writes?: EditVersion[]; previousRetired?: string[] };
}
interface StoredState { version: 1; chats: Record<string, StoredChat>; lastSweep?: number }

interface Store {
  readonly kind: "repo" | "private";
  /** The work tree root. */
  readonly root: string;
  /** Extra git arguments: the private store's --git-dir and --work-tree. */
  readonly args: readonly string[];
  /** The person's index to start from (repo only). */
  readonly index: string | null;
  readonly privateDir: string | null;
}

interface RunResult { code: number; stdout: Buffer; stderr: string }

function runGit(args: readonly string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number }): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    execFile("git", [...args], { cwd: options.cwd, env: options.env, timeout: options.timeout, maxBuffer: 256 * 1024 * 1024,
      encoding: "buffer", windowsHide: true }, (error, stdout, stderr) => {
      if (error && typeof (error as { code?: unknown }).code !== "number") { reject(error); return; }
      resolve({ code: error ? Number((error as { code: number }).code) : 0, stdout: stdout as Buffer, stderr: String(stderr) });
    });
  });
}

/** A chat or turn id as one ref component: plain characters, a hash when the id had others. */
export function refComponent(value: string): string {
  const plain = value.replace(/[^A-Za-z0-9_-]/g, "-").replace(/^-+/, "").slice(0, 80);
  if (plain === value && plain.length > 0) return plain;
  return `${plain || "x"}-${createHash("sha256").update(value).digest("hex").slice(0, 12)}`;
}

/** A path for a gitignore-style exclude line, matched literally from the top. */
function excludeLine(rel: string): string {
  return "/" + rel.replace(/[\\*?[\]!#]/g, ch => `\\${ch}`).replace(/ $/, "\\ ");
}

/** A path from git's output (relative, forward slashes) that may be written: nothing outside, nothing in .git. */
function safeRelative(rel: string): boolean {
  if (rel.length === 0 || rel.length > 4096 || rel.startsWith("/") || /[\x00]/.test(rel) || rel.includes("\\")) return false;
  const parts = rel.split("/");
  return !parts.some(part => part === "" || part === "." || part === ".." || part.toLowerCase() === ".git");
}

/**
 * Copies the person's index with its own times. Git trusts an entry's saved
 * file times only when the index file is newer than the file: an entry from
 * the second the index was written is checked by content ("racily clean"). A
 * copy made later, with new times, would let a file rewritten at the same size
 * in that second pass as unchanged, and the checkpoint would keep its old
 * content. The times are read before the copy: if git replaces the index in
 * between, the copy only looks older than it is, which costs a reread. No
 * index, or no copy with its times: git reads every file.
 */
async function copyIndex(from: string, to: string): Promise<void> {
  try {
    const { atime, mtime } = await fs.stat(from);
    await fs.copyFile(from, to);
    await fs.utimes(to, atime, mtime);
  } catch {
    await fs.rm(to, { force: true }).catch(() => undefined);
  }
}

function changeOf(status: string): CheckpointFileChange {
  // diff-tree from now to the checkpoint: A = the checkpoint has it and now does not.
  if (status.startsWith("A")) return "add";
  if (status.startsWith("D")) return "remove";
  return "restore";
}

export function createCheckpointService(options: CheckpointServiceOptions): CheckpointService {
  const limits: CheckpointLimits = { ...DEFAULT_CHECKPOINT_LIMITS, ...options.limits };
  const now = options.now ?? Date.now;
  const storage = options.storageDirectory;
  const stateFile = path.join(storage, "checkpoints.json");
  const disabledHooks = path.join(storage, "no-hooks");
  const baseEnv: NodeJS.ProcessEnv = { ...(options.env ?? process.env) };
  for (const key of Object.keys(baseEnv)) if (key.startsWith("GIT_") && key !== "GIT_CONFIG_NOSYSTEM") delete baseEnv[key];
  Object.assign(baseEnv, {
    GIT_TERMINAL_PROMPT: "0", LC_ALL: "C",
    GIT_AUTHOR_NAME: "AgenC", GIT_AUTHOR_EMAIL: "checkpoints@agenc.invalid",
    GIT_COMMITTER_NAME: "AgenC", GIT_COMMITTER_EMAIL: "checkpoints@agenc.invalid",
  });

  async function git(store: Store | { root: string; args: readonly string[] }, args: readonly string[], extra: {
    accepted?: readonly number[]; env?: NodeJS.ProcessEnv;
  } = {}): Promise<Buffer> {
    await fs.mkdir(disabledHooks, { recursive: true, mode: 0o700 });
    const result = await runGit(["--no-pager", ...guardedGitOptions(disabledHooks), "-c", "core.quotePath=false",
      "-c", "core.autocrlf=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false", ...store.args, ...args], {
      cwd: store.root, env: { ...baseEnv, ...extra.env }, timeout: limits.timeoutMs,
    }).catch(() => { throw new CheckpointError(`Git could not run ${args[0]}.`); });
    if (!(extra.accepted ?? [0]).includes(result.code)) {
      throw new CheckpointError(`Git ${args[0]} failed: ${result.stderr.trim().split("\n").at(-1)?.slice(0, 200) ?? ""}`);
    }
    return result.stdout;
  }
  const text = async (store: Store | { root: string; args: readonly string[] }, args: readonly string[], extra?: Parameters<typeof git>[2]) =>
    (await git(store, args, extra)).toString("utf8");

  // ── state ──
  async function readState(): Promise<StoredState> {
    try {
      const parsed = JSON.parse(await fs.readFile(stateFile, "utf8")) as StoredState;
      if (parsed?.version === 1 && typeof parsed.chats === "object" && parsed.chats !== null) return parsed;
    } catch { /* missing or damaged: start empty; the refs stay until the age sweep */ }
    return { version: 1, chats: {} };
  }
  let stateWrites: Promise<unknown> = Promise.resolve();
  function updateState<T>(change: (state: StoredState) => T | Promise<T>): Promise<T> {
    const next = stateWrites.then(async () => {
      const state = await readState();
      const result = await change(state);
      await fs.mkdir(storage, { recursive: true, mode: 0o700 });
      const temporary = `${stateFile}.${process.pid}.${now()}.tmp`;
      await fs.writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
      await fs.rename(temporary, stateFile);
      return result;
    });
    stateWrites = next.catch(() => undefined);
    return next;
  }

  /** One git job per work tree at a time. */
  const queues = new Map<string, Promise<unknown>>();
  function serial<T>(key: string, job: () => Promise<T>): Promise<T> {
    const next = (queues.get(key) ?? Promise.resolve()).then(job, job);
    const settled = next.catch(() => undefined);
    queues.set(key, settled);
    void settled.then(() => { if (queues.get(key) === settled) queues.delete(key); });
    return next;
  }

  // ── where a folder's checkpoints live ──
  async function locate(cwdInput: string, touch = false): Promise<Store> {
    if (typeof cwdInput !== "string" || !path.isAbsolute(cwdInput) || /[\x00-\x1f\x7f]/.test(cwdInput)) {
      throw new CheckpointError("That folder is not valid.");
    }
    let cwd: string;
    try { cwd = await fs.realpath(cwdInput); } catch { throw new CheckpointError("The folder no longer exists."); }
    if (!(await fs.stat(cwd)).isDirectory()) throw new CheckpointError("That folder is not valid.");
    const probe = { root: cwd, args: [] as string[] };
    let top: string | null = null;
    let index = "";
    try {
      // One git process for the three answers: each costs about 11 ms on macOS, on every turn.
      // Outside a work tree git exits 128 after printing "false" or nothing.
      const [inside, shownTop, gitIndex] = (await text(probe,
        ["rev-parse", "--is-inside-work-tree", "--show-toplevel", "--path-format=absolute", "--git-path", "index"],
        { accepted: [0, 128] })).split("\n").map(line => line.trim());
      if (inside === "true" && shownTop && gitIndex) { top = shownTop; index = gitIndex; }
    } catch { top = null; }
    if (top) {
      const root = await fs.realpath(top);
      const repo = { root, args: [] as string[] };
      const key = projectProgramSetting(await text(repo, ["config", "--list", "--show-scope", "-z"], { accepted: [0, 1] }));
      if (key) throw new CheckpointError(`This project's own git settings name a program (${key}). No checkpoint is taken.`);
      return { kind: "repo", root, args: [], index, privateDir: null };
    }
    const privateDir = path.join(storage, "folders", createHash("sha256").update(cwd).digest("hex").slice(0, 32));
    const gitDir = path.join(privateDir, "git");
    const store: Store = { kind: "private", root: cwd, args: ["--git-dir", gitDir, "--work-tree", cwd], index: null, privateDir };
    try { await fs.access(path.join(gitDir, "HEAD"), fsConstants.F_OK); } catch {
      await fs.mkdir(privateDir, { recursive: true, mode: 0o700 });
      await git({ root: privateDir, args: [] }, ["init", "-q", "--bare", gitDir]);
      await git({ root: privateDir, args: ["--git-dir", gitDir] }, ["config", "core.bare", "false"]);
      await fs.writeFile(path.join(privateDir, "folder"), cwd, { mode: 0o600 });
    }
    if (touch) await fs.writeFile(path.join(privateDir, "used"), String(now()), { mode: 0o600 });
    return store;
  }

  function storeFor(chat: StoredChat): Promise<Store> {
    return locate(chat.cwd).then((store) => {
      if (store.root !== chat.root || store.kind !== chat.kind) throw new CheckpointError("This chat's folder changed since its checkpoints were taken.");
      return store;
    });
  }

  // ── snapshot ──
  /** Builds a commit of the work tree as it is now. Returns it with the files left out. */
  async function snapshot(store: Store, message: string): Promise<{ commit: string; skipped: string[] }> {
    const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "agenc-checkpoint-"));
    try {
      if (store.kind === "repo") return await snapshotRepo(store, scratch, message);
      return await snapshotPrivate(store, scratch, message);
    } finally {
      await fs.rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async function snapshotRepo(store: Store, scratch: string, message: string): Promise<{ commit: string; skipped: string[] }> {
    const index = path.join(scratch, "index");
    if (store.index !== null) await copyIndex(store.index, index);
    const env = { GIT_INDEX_FILE: index };
    // The parent commit is read beside the snapshot steps, not after them: it does not depend on them.
    const parent = text(store, ["rev-parse", "-q", "--verify", "HEAD^{commit}"], { accepted: [0, 1] });
    parent.catch(() => undefined);
    const listed = (await git(store, ["ls-files", "-z", "--modified", "--others", "--exclude-standard"], { env }))
      .toString("utf8").split("\0").filter(Boolean);
    const skipped: string[] = [];
    let total = 0;
    let count = 0;
    for (const rel of new Set(listed)) {
      if (rel.endsWith("/")) {
        // Git lists a nested repository as its folder, never its files.
        throw new CheckpointError("This project holds a nested repository. No checkpoint is taken.");
      }
      let stat;
      try { stat = await fs.lstat(path.join(store.root, rel)); } catch { continue; }
      if (!stat.isFile()) continue;
      count += 1;
      if (stat.size > limits.maxFileBytes) { skipped.push(rel); continue; }
      total += stat.size;
      if (count > limits.maxFiles || total > limits.maxTotalBytes) throw new TooLarge();
    }
    const specs = path.join(scratch, "pathspec");
    await fs.writeFile(specs, [":/", ...skipped.map(rel => `:(top,exclude,literal)${rel}`)].join("\0") + "\0");
    await git(store, ["add", "-A", "--pathspec-from-file", specs, "--pathspec-file-nul"], { env });
    await refuseGitlinks(store, env);
    const tree = (await text(store, ["write-tree"], { env })).trim();
    const head = (await parent).trim();
    const commit = (await text(store, ["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", message])).trim();
    return { commit, skipped };
  }

  async function snapshotPrivate(store: Store, scratch: string, message: string): Promise<{ commit: string; skipped: string[] }> {
    const skipped: string[] = [];
    const excluded: string[] = REBUILDABLE.map(name => `${name}/`);
    let total = 0;
    let count = 0;
    const walk = async (dir: string, rel: string): Promise<void> => {
      let names: string[];
      try { names = await fs.readdir(dir); } catch { return; }
      if (rel !== "" && names.includes(".git")) {
        // A repository inside the folder: its files are its own.
        throw new CheckpointError("This folder holds a repository inside it. No checkpoint is taken.");
      }
      for (const name of names) {
        if (name === ".git") continue;
        const childRel = rel === "" ? name : `${rel}/${name}`;
        const full = path.join(dir, name);
        let stat;
        try { stat = await fs.lstat(full); } catch { continue; }
        if (stat.isDirectory()) {
          if (REBUILDABLE.includes(name)) continue;
          await walk(full, childRel);
          continue;
        }
        if (!stat.isFile() && !stat.isSymbolicLink()) continue;
        count += 1;
        if (stat.isFile() && stat.size > limits.maxFileBytes) { skipped.push(childRel); excluded.push(excludeLine(childRel)); continue; }
        total += stat.size;
        if (count > limits.maxFiles || total > limits.maxTotalBytes) throw new TooLarge();
      }
    };
    await walk(store.root, "");
    const gitDir = path.join(store.privateDir!, "git");
    await fs.mkdir(path.join(gitDir, "info"), { recursive: true });
    await fs.writeFile(path.join(gitDir, "info", "exclude"), excluded.join("\n") + "\n");
    // The folder's own .gitignore files count, as they do in a git project.
    const env = { GIT_INDEX_FILE: path.join(store.privateDir!, "index") };
    await git(store, ["add", "-A", "--", "."], { env });
    await refuseGitlinks(store, env);
    const tree = (await text(store, ["write-tree"], { env })).trim();
    void scratch;
    const commit = (await text(store, ["commit-tree", tree, "-m", message])).trim();
    return { commit, skipped };
  }

  async function refuseGitlinks(store: Store, env: NodeJS.ProcessEnv): Promise<void> {
    const staged = (await git(store, ["ls-files", "-s", "-z"], { env })).toString("utf8");
    if (staged.split("\0").some(entry => entry.startsWith("160000 "))) {
      throw new CheckpointError("This project has a submodule. No checkpoint is taken.");
    }
  }

  async function updateRef(store: Store, ref: string, commit: string): Promise<void> {
    await git(store, ["update-ref", "--no-deref", ref, commit]);
  }
  async function deleteRef(store: Store, ref: string): Promise<void> {
    if (!ref.startsWith(CHECKPOINT_REF_PREFIX)) return;
    await git(store, ["update-ref", "--no-deref", "-d", ref], { accepted: [0, 1] }).catch(() => undefined);
  }

  // ── diff and restore ──
  type Change = CheckpointFile & EditVersion;
  const version = (mode: string, oid: string) => mode === "000000" ? "absent" : mode + ":" + oid;
  function blobVersion(mode: string, bytes: Buffer, hash: string): string {
    return version(mode, createHash(hash).update(`blob ${bytes.length}\0`).update(bytes).digest("hex"));
  }

  async function diff(store: Store, from: string, to: string, skipped: readonly string[]): Promise<Change[]> {
    const out = (await text(store, ["diff-tree", "-r", "-z", "--no-renames", "--raw", "--no-abbrev", from, to])).split("\0");
    const skip = new Set(skipped);
    const files: Change[] = [];
    for (let i = 0; i + 1 < out.length; i += 2) {
      const match = /^:(\d+) (\d+) ([0-9a-f]+) ([0-9a-f]+) ([ADMT])$/.exec(out[i]!);
      const rel = out[i + 1]!;
      if (!match) throw new CheckpointError("The file changes could not be compared.");
      if (!skip.has(rel)) files.push({ path: rel, change: changeOf(match[5]!), before: version(match[1]!, match[3]!),
        after: version(match[2]!, match[4]!) });
    }
    return files;
  }

  /** Derive post-images from successful edits and the turn's pre-image. An
   * unrelated write during the turn cannot become evidence of ownership. */
  async function recordEdits(chat: string, turn: string, edits: readonly FileEdit[]): Promise<void> {
    const stored = await requireChat(chat);
    const point = stored.points.find(p => p.turn === turn && !p.retired);
    if (!point) return;
    const store = await storeFor(stored);
    const byFile = new Map<string, FileEdit[]>();
    for (const edit of edits) {
      const rel = path.relative(store.root, path.resolve(stored.cwd, edit.path)).split(path.sep).join("/");
      if (!safeRelative(rel) || point.skipped.includes(rel)) continue;
      const list = byFile.get(rel) ?? [];
      list.push(edit);
      byFile.set(rel, list);
    }
    const versions: EditVersion[] = [];
    for (const [rel, list] of byFile) {
      const entry = await text(store, ["ls-tree", "-z", point.commit, "--", rel], { env: { GIT_LITERAL_PATHSPECS: "1" } });
      const match = /^(100644|100755) blob ([0-9a-f]+)\t/.exec(entry);
      if (entry && !match) continue;
      const mode = match?.[1] ?? "100644";
      const oid = match?.[2];
      const bytes = oid ? await git(store, ["cat-file", "blob", oid]) : null;
      if (bytes && (bytes.length > limits.maxFileBytes || bytes.includes(0) || !Buffer.from(bytes.toString()).equals(bytes))) continue;
      let content: string | null | undefined = bytes?.toString() ?? null;
      for (const edit of list) {
        content = editedText(content, edit);
        if (content === undefined) break;
      }
      if (content === undefined) continue;
      versions.push({ path: rel, before: oid ? version(mode, oid) : "absent",
        after: content === null ? "absent" : blobVersion(mode, Buffer.from(content), point.commit.length === 64 ? "sha256" : "sha1") });
    }
    await updateState(state => {
      const saved = state.chats[chat]?.points.find(p => p.turn === turn && p.commit === point.commit);
      if (saved) saved.edits = versions;
    });
  }

  function previewFiles(points: StoredPoint[], target: StoredPoint, changes: Change[], skipped: string[]): PreviewResult {
    const byPath = new Map<string, EditVersion[]>();
    for (const p of points.slice(points.indexOf(target))) {
      if (p.retired) continue;
      for (const edit of p.edits ?? []) {
        const history = byPath.get(edit.path) ?? [];
        history.push(edit);
        byPath.set(edit.path, history);
      }
    }
    const files: CheckpointFile[] = [];
    const conflicts: CheckpointConflict[] = [];
    for (const { path, change, before, after } of changes) {
      let expected = after; // Target checkpoint, then replay this chat's edits in order.
      for (const edit of byPath.get(path) ?? []) {
        if (edit.before !== expected) { expected = "conflict"; break; }
        expected = edit.after;
      }
      if (expected === before) files.push({ path, change });
      else conflicts.push({ path, change, version: before });
    }
    return { files, conflicts, skipped };
  }

  async function checkWritable(root: string, rel: string): Promise<void> {
    if (!safeRelative(rel)) throw new CheckpointError(`The checkpoint names a path that is not restored (${rel}).`);
    const parts = rel.split("/");
    let current = root;
    for (const part of parts.slice(0, -1)) {
      current = path.join(current, part);
      try {
        const stat = await fs.lstat(current);
        if (stat.isSymbolicLink() || !stat.isDirectory()) throw new CheckpointError(`A folder on the way to ${rel} is not a plain folder.`);
      } catch (error) {
        if (error instanceof CheckpointError) throw error;
        return; // missing: made on write
      }
    }
  }

  async function apply(store: Store, file: Change): Promise<void> {
    const target = path.join(store.root, file.path);
    await checkWritable(store.root, file.path);
    if (file.change === "remove") {
      await verifyWorkingVersion(store, file);
      await fs.unlink(target);
      await removeEmptyParents(store.root, path.dirname(target));
      return;
    }
    const [mode, oid] = file.after.split(":");
    if (!oid || !["100644", "100755", "120000"].includes(mode!)) throw new CheckpointError("Unknown checkpoint file type.");
    const content = await git(store, ["cat-file", "blob", oid]);
    await fs.mkdir(path.dirname(target), { recursive: true });
    const scratch = await fs.mkdtemp(path.join(path.dirname(target), ".agenc-restore-"));
    const replacement = path.join(scratch, "file");
    try {
      if (mode === "120000") await fs.symlink(content, replacement);
      else {
        await fs.writeFile(replacement, content);
        await fs.chmod(replacement, mode === "100755" ? 0o755 : 0o644);
      }
      await verifyWorkingVersion(store, file);
      // A replacement also preserves other names linked to the previous inode.
      if (file.change === "add") await fs.link(replacement, target);
      else await fs.rename(replacement, target);
    } finally {
      await fs.rm(scratch, { recursive: true, force: true });
    }
  }

  async function removeEmptyParents(root: string, dir: string): Promise<void> {
    let current = dir;
    while (current !== root && current.startsWith(root + path.sep)) {
      try { await fs.rmdir(current); } catch { return; }
      current = path.dirname(current);
    }
  }

  async function requireChat(chat: string): Promise<StoredChat> {
    const stored = (await readState()).chats[chat];
    if (stored === undefined) throw new CheckpointError("This chat has no checkpoints.");
    return stored;
  }

  async function verifyWorkingVersion(store: Store, file: Change): Promise<void> {
    await checkWritable(store.root, file.path);
    const full = path.join(store.root, file.path);
    const stat = await fs.lstat(full).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    let actual = "absent";
    if (stat) {
      if ((!stat.isFile() && !stat.isSymbolicLink()) || stat.size > limits.maxFileBytes) actual = "changed";
      else {
        const bytes = stat.isSymbolicLink() ? await fs.readlink(full, { encoding: "buffer" }) : await fs.readFile(full);
        const hash = file.before.split(":")[1]?.length === 64 ? "sha256" : "sha1";
        actual = blobVersion(stat.isSymbolicLink() ? "120000" : stat.mode & 0o111 ? "100755" : "100644", bytes, hash);
      }
    }
    if (actual !== file.before) throw new CheckpointError(`${file.path} changed. Open Restore again to review it.`);
  }

  async function restoreTo(chat: string, stored: StoredChat, target: StoredPoint, forTurn: string,
    selected: readonly CheckpointConflict[], undoing = false, restoreHistory = true): Promise<PreviewResult> {
    const store = await storeFor(stored);
    const at = now();
    const current = await snapshot(store, `agenc checkpoint ${chat} before restore`);
    const ref = `${CHECKPOINT_REF_PREFIX}${refComponent(chat)}/undo`;
    const skipped = [...new Set([...target.skipped, ...current.skipped])];
    const changes = await diff(store, current.commit, target.commit, skipped);
    const allowed = new Set<string>();
    if (undoing) {
      const restoredPoint = stored.points.find(p => p.turn === forTurn);
      // Older restores wrote exactly the difference between their two saved trees.
      const writes = stored.undo?.writes ?? (restoredPoint ? await diff(store, target.commit, restoredPoint.commit,
        [...target.skipped, ...restoredPoint.skipped]) : null);
      if (!writes) throw new CheckpointError("The original checkpoint for this undo is missing.");
      for (const write of writes) {
        const change = changes.find(file => file.path === write.path);
        if (skipped.includes(write.path) || (change && change.before !== write.after)) {
          throw new CheckpointError(`${write.path} changed after the restore. Undo would overwrite it.`);
        }
        allowed.add(write.path);
      }
    } else {
      const preview = previewFiles(stored.points, target, changes, skipped);
      for (const file of preview.files) allowed.add(file.path);
      for (const pick of selected) {
        if (!preview.conflicts.some(file => file.path === pick.path && file.version === pick.version)) {
          throw new CheckpointError("The selected files changed. Open Restore again to review them.");
        }
        allowed.add(pick.path);
      }
    }
    const writes = changes.filter(file => allowed.has(file.path));
    if (writes.length > limits.maxRestoreFiles) throw new CheckpointError("Too many files to restore together.");
    for (const file of writes) await verifyWorkingVersion(store, file);
    const previousRetired = stored.points.filter(p => p.retired).map(p => p.turn);
    const applied: Change[] = [];
    await updateRef(store, ref, current.commit);
    try {
      await updateState(state => {
        state.chats[chat]!.undo = { turn: `undo-${at}`, ref, commit: current.commit, at, skipped: current.skipped,
          forTurn, writes, previousRetired };
      });
      for (const file of writes) {
        await apply(store, file);
        applied.push(file);
      }
      await updateState(state => {
        const entry = state.chats[chat]!;
        if (undoing && restoreHistory) {
          const retired = new Set(stored.undo?.previousRetired);
          for (const p of entry.points) p.retired = retired.has(p.turn);
        } else if (!undoing) {
          for (const p of entry.points.slice(entry.points.findIndex(p => p.turn === forTurn))) p.retired = true;
        }
      });
    } catch (error) {
      for (const file of applied.reverse()) {
        const inverse = { ...file, before: file.after, after: file.before,
          change: file.change === "add" ? "remove" as const : file.change === "remove" ? "add" as const : "restore" as const };
        await apply(store, inverse);
      }
      if (stored.undo) await updateRef(store, ref, stored.undo.commit);
      else await deleteRef(store, ref);
      await updateState(state => {
        if (stored.undo) state.chats[chat]!.undo = stored.undo;
        else delete state.chats[chat]!.undo;
      });
      throw error;
    }
    return { files: writes.map(({ path, change }) => ({ path, change })), conflicts: [], skipped };
  }

  async function pruneChat(state: StoredState, chat: string, entry: StoredChat): Promise<void> {
    const cutoff = now() - limits.maxAgeMs;
    const sorted = [...entry.points].sort((a, b) => a.at - b.at);
    const keep = sorted.filter(point => point.at >= cutoff).slice(-limits.keepPerChat);
    const drop = sorted.filter(point => !keep.includes(point));
    const undoOld = entry.undo !== undefined && entry.undo.at < cutoff;
    if (drop.length === 0 && !undoOld) return;
    let store: Store | null = null;
    try { store = await storeFor(entry); } catch { store = null; }
    if (store !== null) {
      for (const point of drop) await deleteRef(store, point.ref);
      if (undoOld && entry.undo) await deleteRef(store, entry.undo.ref);
    }
    entry.points = keep;
    if (undoOld) delete entry.undo;
    if (entry.points.length === 0 && entry.undo === undefined) delete state.chats[chat];
  }

  /** Refs AgenC made that no chat knows any more (the index was lost), past the age limit. */
  async function sweepRepo(store: Store, known: ReadonlySet<string>): Promise<number> {
    const listing = await text(store, ["for-each-ref", "--format=%(refname)%00%(committerdate:unix)", CHECKPOINT_REF_PREFIX]).catch(() => "");
    const cutoff = (now() - limits.maxAgeMs) / 1000;
    let removed = 0;
    for (const line of listing.split("\n")) {
      const [ref, when] = line.split("\0");
      if (!ref || !ref.startsWith(CHECKPOINT_REF_PREFIX) || known.has(ref)) continue;
      if (Number(when) < cutoff) { await deleteRef(store, ref); removed += 1; }
    }
    return removed;
  }

  async function prune(): Promise<void> {
    await updateState(async (state) => {
      for (const [chat, entry] of Object.entries(state.chats)) await pruneChat(state, chat, entry).catch(() => undefined);
      if (state.lastSweep !== undefined && now() - state.lastSweep < limits.sweepEveryMs) return;
      state.lastSweep = now();
      const roots = new Map<string, StoredChat>();
      const known = new Set<string>();
      for (const entry of Object.values(state.chats)) {
        roots.set(entry.root, entry);
        for (const point of entry.points) known.add(point.ref);
        if (entry.undo) known.add(entry.undo.ref);
      }
      for (const entry of roots.values()) {
        const store = await storeFor(entry).catch(() => null);
        if (store === null) continue;
        const removed = await sweepRepo(store, known);
        if (store.kind === "private" && removed > 0) await git(store, ["gc", "--prune=now", "--quiet"]).catch(() => undefined);
      }
      // Private stores of folders no chat uses, unused past the age limit, go whole.
      const foldersDir = path.join(storage, "folders");
      const used = new Set([...roots.values()].filter(entry => entry.kind === "private").map(entry => entry.root));
      for (const name of await fs.readdir(foldersDir).catch(() => [] as string[])) {
        const dir = path.join(foldersDir, name);
        const folder = await fs.readFile(path.join(dir, "folder"), "utf8").catch(() => null);
        const last = Number(await fs.readFile(path.join(dir, "used"), "utf8").catch(() => "0"));
        if (folder !== null && used.has(folder)) continue;
        if (now() - last > limits.maxAgeMs) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    });
  }

  return {
    async record(chat, turn, cwd) {
      try {
        const store = await locate(cwd, true);
        return await serial(store.root, async () => {
          const ref = `${CHECKPOINT_REF_PREFIX}${refComponent(chat)}/${refComponent(turn)}`;
          const { commit, skipped } = await snapshot(store, `agenc checkpoint ${chat} ${turn}`);
          await updateRef(store, ref, commit);
          const point: StoredPoint = { turn, ref, commit, at: now(), skipped };
          await updateState(async (state) => {
            const existing = state.chats[chat];
            const entry: StoredChat = existing && existing.root === store.root
              ? existing : { cwd, root: store.root, kind: store.kind, points: [] };
            entry.cwd = cwd;
            entry.points = [...entry.points.filter(candidate => candidate.turn !== turn), point];
            state.chats[chat] = entry;
            await pruneChat(state, chat, entry);
          });
          await prune().catch(() => undefined);
          return { ok: true as const, point };
        });
      } catch (error) {
        if (error instanceof TooLarge) return { ok: false, reason: "too-large", message: "This folder is too large for a checkpoint." };
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, reason: error instanceof CheckpointError ? "refused" : "failed", message };
      }
    },
    recordEdits,
    async points(chat) {
      const entry = (await readState()).chats[chat];
      return entry ? entry.points.filter(p => !p.retired).sort((a, b) => a.at - b.at) : [];
    },
    async preview(chat, turn) {
      const stored = await requireChat(chat);
      const target = stored.points.find(point => point.turn === turn && !point.retired);
      if (!target) throw new CheckpointError("This turn has no checkpoint.");
      const store = await storeFor(stored);
      return serial(store.root, async () => {
        const current = await snapshot(store, `agenc checkpoint ${chat} preview`);
        const skipped = [...new Set([...target.skipped, ...current.skipped])];
        return previewFiles(stored.points, target, await diff(store, current.commit, target.commit, skipped), skipped);
      });
    },
    async restore(chat, turn, selected = []) {
      const stored = await requireChat(chat);
      const target = stored.points.find(point => point.turn === turn && !point.retired);
      if (!target) throw new CheckpointError("This turn has no checkpoint.");
      return serial(stored.root, async () => {
        const latest = await requireChat(chat);
        const point = latest.points.find(p => p.turn === turn && !p.retired);
        if (!point) throw new CheckpointError("This turn was already restored.");
        return restoreTo(chat, latest, point, turn, selected);
      });
    },
    async undoPoint(chat) {
      const entry = (await readState()).chats[chat];
      return entry?.undo ? { turn: entry.undo.forTurn, at: entry.undo.at } : null;
    },
    async undo(chat, restoreHistory = true) {
      const stored = await requireChat(chat);
      const undo = stored.undo;
      if (!undo) throw new CheckpointError("There is nothing to undo.");
      return serial(stored.root, async () => {
        const latest = await requireChat(chat);
        if (!latest.undo || latest.undo.commit !== undo.commit) throw new CheckpointError("The undo point changed.");
        return restoreTo(chat, latest, latest.undo, undo.forTurn, [], true, restoreHistory);
      });
    },
    async dropUndo(chat) {
      await updateState(async (state) => {
        const entry = state.chats[chat];
        if (!entry?.undo) return;
        const store = await storeFor(entry).catch(() => null);
        if (store) await deleteRef(store, entry.undo.ref);
        delete entry.undo;
      });
    },
    prune,
    async forget(chat) {
      await updateState(async (state) => {
        const entry = state.chats[chat];
        if (!entry) return;
        const store = await storeFor(entry).catch(() => null);
        if (store) {
          for (const point of entry.points) await deleteRef(store, point.ref);
          if (entry.undo) await deleteRef(store, entry.undo.ref);
        }
        delete state.chats[chat];
      });
    },
  };
}

class TooLarge extends Error {}

export function checkpointErrorMessage(error: unknown): string {
  if (error instanceof CheckpointError) return error.message;
  return "The checkpoint could not be read.";
}
