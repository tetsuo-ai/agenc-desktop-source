/**
 * The workspace and git panel's main-process side (behind AGENC_DESKTOP_TIMELINE=1).
 *
 * Reads a chat's checkout (branch, changes, diffs, worktrees) and does the
 * three things a person may click: commit the files they picked, push the
 * branch to its remote, and open a pull request with the GitHub CLI. Rules:
 * - Git runs with argument arrays, never a shell string, and with the
 *   caller's GIT_* variables removed so nothing redirects the repository.
 * - Never force, never amend, never rewrite history, never delete a branch
 *   that is not merged (`branch -d` only), never touch a worktree AgenC did
 *   not make, and never remove one with uncommitted work or an open terminal.
 * - A chat's agent can write to the repository, so hooks, fsmonitor and
 *   external diff or textconv programs are switched off for every call: a
 *   click in the panel must not run a program the agent left behind.
 * - Git's own error text can hold remote credentials: it never reaches the
 *   renderer. Each failure is one plain sentence chosen here.
 */
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs, constants as fsConstants } from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  CleanupKept,
  CleanupPlan,
  CleanupResult,
  CleanupCandidate,
  EditorChoice,
  EditorId,
  GitActionResult,
  GitChangedFile,
  GitChangeKind,
  GitCommitRequest, GitComparison, GitLogEntry, GitMessageDraft,
  GitFileDiff,
  GitHubCliReadiness,
  GitPanelStatus,
  GitPanelWorktree,
  GitSetupRun,
  GitSetupState,
} from "../shared/gitPanel";
export { defaultCommitMessage } from "../shared/commitMessage";
import { searchPathFolders } from "../shared/commandLaunch";
import {
  checkoutRefusal, guardedGitCallerEnvironment, guardedGitEnvironment, guardedGitOptions, isNetworkRemote, projectGitSettings,
  type ProjectGitSettings,
} from "./gitConfigGuard";
import { scrubProviderSecrets } from "./providerEnvOverrides.js";
import { changedPaths, contentsId, folderContents, type FolderContents, type WorktreeSetupQuestion } from "./worktreeSetup.js";

const MAX_FILES = 500;
const MAX_DIFF_BYTES = 512 * 1024;
const MAX_LISTED_BYTES = 32 * 1024 * 1024;
const MAX_UNTRACKED_COUNT_BYTES = 1024 * 1024;
const OLD_AFTER_MS = 14 * 24 * 60 * 60 * 1000;
const SETUP_TIMEOUT_MS = 15 * 60 * 1000;
const SETUP_TAIL = 4000;
/** How long the first message of a chat waits for its worktree's setup: for the person's answer, and again for the script. */
const SETUP_HOLD_MS = 5 * 60 * 1000;
/** How many states of a project the person let its setup script run with are kept (one per branch, say). */
const SETUP_STATES = 10;
/** Ignored folders a cleanup may delete with a worktree: output that is rebuilt, never written by hand. */
const REBUILDABLE = new Set(["node_modules", "dist", "build", "out", "target", ".next", ".nuxt", ".turbo", ".cache", ".parcel-cache",
  "coverage", ".venv", "venv", "__pycache__", ".pytest_cache", ".mypy_cache", ".gradle", "DerivedData", ".build", "vendor"]);
const EMPTY_TREE: Record<string, string> = {
  sha1: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
  sha256: "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321",
};

export interface GitRunResult { readonly code: number; readonly stdout: string; readonly stderr: string }
export type ProcessRunner = (command: string, args: readonly string[], options: {
  cwd: string; env: NodeJS.ProcessEnv; timeout: number; maxBuffer?: number;
}) => Promise<GitRunResult>;

export interface GitPanelServiceOptions {
  /** AgenC's own worktree folder (the git workflow's `worktrees`). */
  readonly worktreesDirectory: string;
  readonly outsideWorktreesDirectory?: string;
  /** Where the panel keeps its small state file (setup scripts, made worktrees). */
  readonly storageDirectory: string;
  readonly env?: NodeJS.ProcessEnv | (() => Promise<NodeJS.ProcessEnv>);
  readonly writeMessage?: (diff: string) => Promise<string>;
  readonly baseRef?: (cwd: string) => Promise<string>;
  readonly platform?: NodeJS.Platform;
  readonly run?: ProcessRunner;
  /** Folders of the terminals that are open now. */
  readonly openTerminalFolders?: () => readonly string[];
  /** The GitHub CLI's sign-in state, from the existing Settings check. */
  readonly githubStatus?: () => Promise<{ installed: boolean; account?: string; detail?: string }>;
  /** The project's saved pull request preference ("draft" unless set). */
  readonly prMode?: (cwd: string) => Promise<"draft" | "ready">;
  /** Starts an editor detached; tests replace it. */
  readonly launch?: (command: string, args: readonly string[]) => Promise<void>;
  /** Where editors are searched for. Tests replace it. */
  readonly fileExists?: (file: string) => Promise<boolean>;
  readonly now?: () => number;
  /**
   * Asks the person whether a new worktree's setup script may run (worktreeSetup.ts). The signal takes the question
   * away again. Absent, or null for an answer: it does not run.
   */
  readonly askSetup?: (question: WorktreeSetupQuestion, signal: AbortSignal) => Promise<boolean | null>;
  /** Tests use a shorter one. */
  readonly setupHoldMs?: number;
  /** Which push addresses are allowed. Tests allow a temporary folder; the app never does. */
  readonly remoteAllowed?: (url: string) => boolean;
}

export interface GitPanelService {
  status(cwd: unknown): Promise<GitPanelStatus>;
  diff(cwd: unknown, file: unknown): Promise<GitFileDiff>;
  log(cwd: unknown, skip: unknown): Promise<readonly GitLogEntry[]>;
  comparison(cwd: unknown, scope: unknown): Promise<GitComparison>;
  historyDiff(cwd: unknown, base: unknown, tip: unknown, file: unknown): Promise<GitFileDiff>;
  generateMessage(cwd: unknown): Promise<GitMessageDraft>;
  commit(request: unknown): Promise<GitActionResult>;
  push(cwd: unknown): Promise<GitActionResult>;
  github(): Promise<GitHubCliReadiness>;
  openPullRequest(cwd: unknown): Promise<GitActionResult>;
  editors(): Promise<readonly EditorChoice[]>;
  openEditor(cwd: unknown, editor: unknown): Promise<GitActionResult>;
  cleanupPlan(cwd: unknown, keep: unknown): Promise<CleanupPlan>;
  cleanup(cwd: unknown, keep: unknown, shown: unknown): Promise<CleanupResult>;
  setupRun(cwd: unknown): Promise<GitSetupRun | null>;
  setSetupScript(cwd: unknown, script: unknown): Promise<GitSetupState>;
  /** The git workflow made a worktree for a new chat: record it, run the setup script. */
  worktreeCreated(created: { sourceRoot: string; cwd: string; branch: string; base: string }): Promise<void>;
  /** The setup of a worktree while a chat there has to wait for it, or null. */
  setupEnded(cwd: string): Promise<void> | null;
}

class PanelError extends Error {}

export const defaultRun: ProcessRunner = (command, args, options) => new Promise((resolve, reject) => {
  execFile(command, [...args], {
    cwd: options.cwd, env: options.env, timeout: options.timeout, maxBuffer: options.maxBuffer ?? 4 * 1024 * 1024,
    encoding: "utf8", windowsHide: true,
  }, (error, stdout, stderr) => {
    if (error && typeof (error as { code?: unknown }).code !== "number") { reject(error); return; }
    resolve({ code: error ? Number((error as { code: number }).code) : 0, stdout: String(stdout), stderr: String(stderr) });
  });
});

const defaultLaunch = (command: string, args: readonly string[]): Promise<void> => new Promise((resolve, reject) => {
  const child = spawn(command, [...args], { detached: true, stdio: "ignore", windowsHide: true });
  child.once("error", reject);
  child.once("spawn", () => { child.unref(); resolve(); });
});

const defaultExists = async (file: string): Promise<boolean> => {
  try { await fs.access(file, fsConstants.F_OK); return true; } catch { return false; }
};

function absoluteFolder(value: unknown, label = "project folder"): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096 || !path.isAbsolute(value) || /[\x00-\x1f\x7f]/.test(value)) {
    throw new PanelError(`That ${label} is not a valid folder.`);
  }
  return value;
}

/** A repository-relative path from the renderer: no escape, no option, no control bytes. */
function relativeFile(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value)
    || value.startsWith("/") || value.startsWith("-") || /^[a-zA-Z]:/.test(value) || value.includes("\\")
    || value.split("/").some((part) => part === ".." || part === "")) {
    throw new PanelError("That file is not part of this project.");
  }
  return value;
}

const literal = (file: string): string => `:(literal)${file}`;

function kindOf(xy: string, record: string): GitChangeKind {
  if (record === "u") return "conflicted";
  if (record === "2") return "renamed";
  if (xy.includes("D")) return "deleted";
  if (xy[0] === "A") return "added";
  if (xy.includes("T")) return "typechange";
  return "modified";
}

/** `git status --porcelain=v2 -z`, the parts the panel needs. */
export function parseStatus(output: string): { path: string; from?: string; kind: GitChangeKind; staged: boolean }[] {
  const entries = output.split("\0");
  const files: { path: string; from?: string; kind: GitChangeKind; staged: boolean }[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry) continue;
    const record = entry[0];
    if (record === "?") { files.push({ path: entry.slice(2), kind: "untracked", staged: false }); continue; }
    if (record === "1") {
      const parts = entry.split(" ");
      const xy = parts[1];
      files.push({ path: parts.slice(8).join(" "), kind: kindOf(xy, "1"), staged: xy[0] !== "." });
    } else if (record === "2") {
      const parts = entry.split(" ");
      const xy = parts[1];
      const from = entries[i + 1];
      i += 1;
      files.push({ path: parts.slice(9).join(" "), from, kind: "renamed", staged: xy[0] !== "." });
    } else if (record === "u") {
      const parts = entry.split(" ");
      files.push({ path: parts.slice(10).join(" "), kind: "conflicted", staged: false });
    }
  }
  return files;
}

/** `git diff --numstat -z`: added and removed lines per path (null for binary). */
export function parseNumstat(output: string): Map<string, { added: number | null; removed: number | null }> {
  const counts = new Map<string, { added: number | null; removed: number | null }>();
  const entries = output.split("\0");
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry) continue;
    const match = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(entry);
    if (!match) continue;
    let file = match[3];
    // A rename: the path field is empty and the old and new paths follow.
    if (file === "") { file = entries[i + 2] ?? ""; i += 2; }
    counts.set(file, { added: match[1] === "-" ? null : Number(match[1]), removed: match[2] === "-" ? null : Number(match[2]) });
  }
  return counts;
}

/** `git worktree list --porcelain`. */
export function parseWorktrees(output: string): { path: string; head: string | null; branch: string | null; locked: boolean }[] {
  const list: { path: string; head: string | null; branch: string | null; locked: boolean }[] = [];
  let current: { path: string; head: string | null; branch: string | null; locked: boolean } | null = null;
  for (const line of output.split("\n")) {
    if (line.startsWith("worktree ")) {
      current = { path: line.slice(9), head: null, branch: null, locked: false };
      list.push(current);
    } else if (current && line.startsWith("HEAD ")) current.head = line.slice(5);
    else if (current && line.startsWith("branch ")) current.branch = line.slice(7).replace(/^refs\/heads\//, "");
    else if (current && (line === "locked" || line.startsWith("locked "))) current.locked = true;
  }
  return list;
}

interface PanelState {
  version: 1;
  setup: Record<string, string>;
  made: Record<string, { branch: string; base: string; createdAt: number; setupRun?: GitSetupRun }>;
}

const EDITORS: readonly {
  id: EditorId; label: string; commands: readonly string[]; macApps: readonly string[]; windows: readonly string[];
}[] = [
  { id: "vscode", label: "VS Code", commands: ["code"], macApps: ["Visual Studio Code.app"],
    windows: ["Programs\\Microsoft VS Code\\Code.exe"] },
  { id: "cursor", label: "Cursor", commands: ["cursor"], macApps: ["Cursor.app"], windows: ["Programs\\cursor\\Cursor.exe"] },
  { id: "zed", label: "Zed", commands: ["zed", "zeditor"], macApps: ["Zed.app"], windows: ["Programs\\Zed\\Zed.exe"] },
  { id: "xcode", label: "Xcode", commands: [], macApps: ["Xcode.app"], windows: [] },
  { id: "intellij", label: "IntelliJ IDEA", commands: ["idea", "intellij-idea-ultimate", "intellij-idea-community"],
    macApps: ["IntelliJ IDEA.app", "IntelliJ IDEA CE.app", "IntelliJ IDEA Ultimate.app"], windows: [] },
  { id: "sublime", label: "Sublime Text", commands: ["subl"], macApps: ["Sublime Text.app"], windows: [] },
];

export function createGitPanelService(options: GitPanelServiceOptions): GitPanelService {
  const platform = options.platform ?? process.platform;
  const run = options.run ?? defaultRun;
  const launch = options.launch ?? defaultLaunch;
  const exists = options.fileExists ?? defaultExists;
  const now = options.now ?? Date.now;
  const stateFile = path.join(options.storageDirectory, "panel-state.json");
  const disabledHooks = path.join(options.storageDirectory, "no-hooks");
  const environment = () => typeof options.env === "function" ? options.env() : options.env ?? process.env;
  const gitEnv = async (offline: boolean) => ({
    ...guardedGitEnvironment(await environment(), offline), GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C",
  });
  /** Checkouts whose own settings change how git reaches a remote: git gets no transport there, and those settings put back. */
  const rewired = new Map<string, ProjectGitSettings>();
  const setupRuns = new Map<string, GitSetupRun>();
  const settingUp = new Map<string, Promise<void>>();
  const setupHoldMs = options.setupHoldMs ?? SETUP_HOLD_MS;

  async function git(cwd: string, args: readonly string[], accepted: readonly number[] = [0], extra: {
    timeout?: number; maxBuffer?: number;
  } = {}): Promise<GitRunResult> {
    const own = rewired.get(cwd);
    const result = await run("git", ["--no-pager", ...guardedGitOptions(disabledHooks),
      "-c", "core.quotePath=false", "-c", "color.ui=false", ...(own?.without ?? []), ...args], {
      cwd, env: await gitEnv(!!own), timeout: extra.timeout ?? 20_000, ...(extra.maxBuffer ? { maxBuffer: extra.maxBuffer } : {}),
    }).catch(() => { throw new PanelError(`Git could not run ${args[0]} here.`); });
    if (!accepted.includes(result.code)) {
      const failure = new PanelError(`Git ${args[0]} failed.`);
      (failure as PanelError & { result?: GitRunResult }).result = result;
      throw failure;
    }
    return result;
  }
  const out = async (cwd: string, args: readonly string[], accepted?: readonly number[]) =>
    (await git(cwd, args, accepted)).stdout;

  async function readState(): Promise<PanelState> {
    try {
      const parsed = JSON.parse(await fs.readFile(stateFile, "utf8")) as PanelState;
      if (parsed?.version === 1 && typeof parsed.setup === "object" && typeof parsed.made === "object") return parsed;
    } catch { /* missing or damaged: start empty; it only holds conveniences */ }
    return { version: 1, setup: {}, made: {} };
  }
  let writes: Promise<unknown> = Promise.resolve();
  function updateState(change: (state: PanelState) => void): Promise<PanelState> {
    const next = writes.then(async () => {
      const state = await readState();
      change(state);
      await fs.mkdir(options.storageDirectory, { recursive: true, mode: 0o700 });
      const temporary = `${stateFile}.${process.pid}.${now()}.tmp`;
      await fs.writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
      await fs.rename(temporary, stateFile);
      return state;
    });
    writes = next.catch(() => undefined);
    return next;
  }

  /**
   * Changes, untracked files, or ignored files that are not rebuildable output.
   * `git worktree remove` deletes ignored files without asking, so an ignored
   * .env keeps its worktree; node_modules and build folders do not.
   */
  function hasWork(porcelain: string): boolean {
    for (const entry of porcelain.split("\0")) {
      if (!entry) continue;
      if (!entry.startsWith("!! ")) return true;
      const top = entry.slice(3).split("/")[0];
      if (!REBUILDABLE.has(top) && !/\.(log|pyc|o|class)$/.test(entry)) return true;
    }
    return false;
  }

  async function worktreeParents(): Promise<string[]> {
    const parents = [options.worktreesDirectory, ...(options.outsideWorktreesDirectory ? [options.outsideWorktreesDirectory] : [])];
    return Promise.all(parents.map(folder => fs.realpath(folder).catch(() => path.resolve(folder))));
  }
  const inside = (child: string, parent: string) => child === parent || child.startsWith(parent + path.sep);

  /** The project's own config names a program for git to run: refuse rather than run it on a click. */
  async function refuseProjectPrograms(cwd: string): Promise<void> {
    const own = projectGitSettings(await out(cwd, ["config", "--list", "--show-scope", "-z"], [0, 1]));
    if (own.remote === null) rewired.delete(cwd); else rewired.set(cwd, own);
    const key = own.program;
    if (key) throw new PanelError(`This project's own git settings name a program for git to run (${key}). The panel does not run it. Use a terminal for this project.`);
  }

  interface Checkout { cwd: string; root: string; commonDir: string; projectRoot: string; key: string }
  async function checkout(input: unknown): Promise<Checkout> {
    const folder = absoluteFolder(input);
    let cwd: string;
    try { cwd = await fs.realpath(folder); } catch { throw new PanelError("This chat's folder no longer exists."); }
    let root: string;
    let gitDir: string;
    try {
      const [top, dir] = (await out(cwd, ["rev-parse", "--show-toplevel", "--absolute-git-dir"])).split("\n");
      root = await fs.realpath(top);
      gitDir = dir;
    } catch { throw new PanelError("This folder is not a git project."); }
    const elsewhere = await checkoutRefusal(cwd, root, gitDir);
    if (elsewhere) throw new PanelError(`${elsewhere}. Use a terminal for this project.`);
    await refuseProjectPrograms(root);
    const commonDir = await fs.realpath((await out(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).trim());
    const main = parseWorktrees(await out(root, ["worktree", "list", "--porcelain"]))[0];
    const projectRoot = main ? await fs.realpath(main.path).catch(() => main.path) : root;
    // The main checkout shares these settings.
    const own = rewired.get(root);
    if (own === undefined) rewired.delete(projectRoot); else rewired.set(projectRoot, own);
    return { cwd, root, commonDir, projectRoot, key: createHash("sha256").update(commonDir).digest("hex") };
  }

  async function emptyTree(root: string): Promise<string> {
    const format = (await out(root, ["rev-parse", "--show-object-format"], [0, 128])).trim() || "sha1";
    return EMPTY_TREE[format] ?? EMPTY_TREE.sha1;
  }
  async function headCommit(root: string): Promise<string | null> {
    const head = (await out(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], [0, 1, 128])).trim();
    return /^[a-f0-9]{40,64}$/.test(head) ? head : null;
  }

  async function changedFiles(repo: Checkout): Promise<{ files: GitChangedFile[]; truncated: boolean }> {
    const listed = parseStatus(await out(repo.root, ["status", "--porcelain=v2", "-z", "--untracked-files=all", "--ignore-submodules=all"]));
    const head = await headCommit(repo.root);
    const counts = parseNumstat(await out(repo.root, ["diff", "--numstat", "-z", "-M", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all", head ?? await emptyTree(repo.root)]));
    const truncated = listed.length > MAX_FILES;
    const files: GitChangedFile[] = [];
    for (const file of listed.slice(0, MAX_FILES)) {
      let count = counts.get(file.path);
      if (!count && file.kind === "untracked") count = await countUntracked(repo.root, file.path);
      files.push({ path: file.path, ...(file.from ? { from: file.from } : {}), kind: file.kind,
        added: count ? count.added : 0, removed: count ? count.removed : 0, staged: file.staged });
    }
    return { files, truncated };
  }

  async function countUntracked(root: string, file: string): Promise<{ added: number | null; removed: number | null }> {
    try {
      const full = path.join(root, file);
      const stat = await fs.lstat(full);
      if (!stat.isFile()) return { added: stat.isSymbolicLink() ? 1 : 0, removed: 0 };
      if (stat.size > MAX_UNTRACKED_COUNT_BYTES) return { added: null, removed: null };
      const bytes = await fs.readFile(full);
      if (bytes.subarray(0, 8000).includes(0)) return { added: null, removed: null };
      if (bytes.length === 0) return { added: 0, removed: 0 };
      let lines = 0;
      for (const byte of bytes) if (byte === 10) lines += 1;
      if (bytes[bytes.length - 1] !== 10) lines += 1;
      return { added: lines, removed: 0 };
    } catch { return { added: 0, removed: 0 }; }
  }

  async function setupState(repo: Checkout): Promise<GitSetupState> {
    const state = await readState();
    return { script: state.setup[repo.key] ?? null, run: lastSetupRun(state, repo.root) };
  }

  /** A new worktree, its repository and the project's name in the state file. */
  interface SetupPlace { root: string; commonDir: string; key: string }
  /** What the person last let a project's setup script run with, and the ids of the states before. */
  interface SetupAllowed { version: 1; script: string; states: string[]; files: [string, string][] }
  const allowedFile = (key: string) => path.join(options.storageDirectory, "setup-allowed", `${key}.json`);
  async function setupAllowed(key: string, script: string): Promise<SetupAllowed | null> {
    try {
      const allowed = JSON.parse(await fs.readFile(allowedFile(key), "utf8")) as SetupAllowed;
      return allowed.version === 1 && allowed.script === script && Array.isArray(allowed.states) && Array.isArray(allowed.files) ? allowed : null;
    } catch { return null; }
  }
  async function keepAllowed(key: string, allowed: SetupAllowed): Promise<void> {
    const file = allowedFile(key);
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await fs.writeFile(`${file}.tmp`, JSON.stringify(allowed), { mode: 0o600 });
    await fs.rename(`${file}.tmp`, file);
  }

  /**
   * What the setup script can start: the worktree's files, and what a git that it starts takes from the repository. Of
   * the repository's settings all but those of its branches, which every new branch and push changes.
   */
  async function setupContents(root: string, commonDir: string): Promise<FolderContents | null> {
    const files = await folderContents(root);
    if (files === null) return null;
    const contents = new Map(files);
    const listing = (await out(root, ["config", "--list", "--show-scope", "-z"])).split("\0");
    const settings = listing.filter((_, at) => at % 2 === 1 && ["local", "worktree"].includes(listing[at - 1]) && !/^branch\./i.test(listing[at]));
    contents.set(".git/config", createHash("sha256").update(settings.join("\0")).digest("base64url"));
    contents.set(".git/info/attributes", await fs.readFile(path.join(commonDir, "info", "attributes"), "utf8").catch(() => ""));
    const elsewhere = settings.filter((setting) => /^core\.hookspath\n/i.test(setting)).map((setting) => path.resolve(root, setting.slice(setting.indexOf("\n") + 1)));
    for (const folder of [path.join(commonDir, "hooks"), ...elsewhere.filter((folder) => !inside(folder, root))]) {
      const hooks = await folderContents(folder).catch(() => new Map<string, string>());
      if (hooks === null) return null;
      for (const [file, hash] of hooks) contents.set(`${folder === path.join(commonDir, "hooks") ? ".git/hooks" : folder}/${file}`, hash);
    }
    // A submodule's folder is empty here. The commit it stands for is in the index.
    for (const entry of (await git(root, ["ls-files", "-s", "-z"], [0], { maxBuffer: MAX_LISTED_BYTES })).stdout.split("\0")) {
      if (entry.startsWith("160000 ")) contents.set(entry.slice(entry.indexOf("\t") + 1), entry.slice(0, entry.indexOf("\t")));
    }
    return contents;
  }

  /**
   * Whether the setup script may run with what a new worktree holds: as the person last let it, or because they say so
   * now. Otherwise why not, in words for its step in the chat.
   */
  async function setupRefusal({ root, commonDir, key }: SetupPlace, script: string, waiting: () => void): Promise<string | null> {
    const contents = await setupContents(root, commonDir);
    const id = contents && contentsId(contents);
    const allowed = await setupAllowed(key, script);
    if (id === null || allowed?.states.includes(id) !== true) {
      waiting();
      const late = new AbortController();
      const timer = setTimeout(() => late.abort(), setupHoldMs);
      const question = { script, changed: contents && allowed && changedPaths(new Map(allowed.files), contents) };
      const answer = await Promise.race([
        options.askSetup?.(question, late.signal) ?? null,
        new Promise<null>((resolve) => { late.signal.addEventListener("abort", () => resolve(null)); }),
      ]).catch(() => null).finally(() => clearTimeout(timer));
      if (answer !== true) return answer === false ? "You started this chat without it." : "You did not answer, so it did not run.";
      // The answer is about what was there when it was asked.
      if (contents !== null) {
        const now = await setupContents(root, commonDir);
        if (now === null || contentsId(now) !== id) return "The worktree changed while you were asked, so it did not run.";
      }
    }
    if (contents !== null && id !== null) {
      await keepAllowed(key, { version: 1, script, files: [...contents],
        states: [...(allowed?.states ?? []).filter((state) => state !== id), id].slice(-SETUP_STATES) });
    }
    return null;
  }

  /** What the setup script gets of Desktop's environment: the person's, without AgenC's own variables and the model providers' keys. */
  function setupEnvironment(root: string): NodeJS.ProcessEnv {
    const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(AGENC_|ELECTRON_|VITE_)/.test(name)));
    return { ...scrubProviderSecrets(own), AGENC_WORKTREE: root };
  }

  function lastSetupRun(state: PanelState, root: string): GitSetupRun | null {
    const saved = state.made[root]?.setupRun;
    return setupRuns.get(root) ?? (saved?.state === "running"
      ? { ...saved, state: "failed" as const, tail: "Setup was interrupted." } : saved ?? null);
  }

  function friendly(error: unknown, fallback: string): string {
    return error instanceof PanelError && !/^Git \S+ failed\.$/.test(error.message) ? error.message : fallback;
  }

  async function upstreamOf(root: string, branch: string): Promise<{ remote: string; merge: string } | null> {
    const remote = (await out(root, ["config", "--get", `branch.${branch}.remote`], [0, 1])).trim();
    const merge = (await out(root, ["config", "--get", `branch.${branch}.merge`], [0, 1])).trim();
    return remote && merge.startsWith("refs/heads/") && remote !== "." ? { remote, merge } : null;
  }

  async function aheadBehind(root: string): Promise<{ upstream: string | null; ahead: number; behind: number }> {
    const upstream = (await out(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"], [0, 128])).trim();
    if (!upstream) return { upstream: null, ahead: 0, behind: 0 };
    const counts = (await out(root, ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], [0, 128])).trim().split(/\s+/);
    return { upstream, ahead: Number(counts[0]) || 0, behind: Number(counts[1]) || 0 };
  }

  async function worktreeList(repo: Checkout): Promise<GitPanelWorktree[]> {
    const ours = await worktreeParents();
    const state = await readState();
    const list = parseWorktrees(await out(repo.root, ["worktree", "list", "--porcelain"]));
    return Promise.all(list.map(async (item) => {
      const real = await fs.realpath(item.path).catch(() => item.path);
      return { path: real, branch: item.branch, ours: ours.includes(path.dirname(real)) && !!state.made[real], current: real === repo.root };
    }));
  }

  /** Commits that hold a project's finished work: its main checkout, its default branches. */
  async function mergeTargets(repo: Checkout): Promise<string[]> {
    const refs = ["refs/remotes/origin/HEAD", "refs/heads/main", "refs/heads/master", "refs/remotes/origin/main", "refs/remotes/origin/master"];
    const targets = new Set<string>();
    const mainHead = await headCommit(repo.projectRoot).catch(() => null);
    if (mainHead) targets.add(mainHead);
    for (const ref of refs) {
      const commit = (await out(repo.root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], [0, 1, 128])).trim();
      if (/^[a-f0-9]{40,64}$/.test(commit)) targets.add(commit);
    }
    return [...targets];
  }

  async function plan(input: unknown, keepInput: unknown): Promise<{ repo: Checkout; plan: CleanupPlan; heads: Map<string, string> }> {
    const repo = await checkout(input);
    if (!Array.isArray(keepInput) || keepInput.length > 200) throw new PanelError("The list of chats in use is not valid.");
    const keep = new Set<string>();
    for (const folder of keepInput) {
      const valid = absoluteFolder(folder, "chat folder");
      keep.add(await fs.realpath(valid).catch(() => valid));
    }
    keep.add(repo.root);
    const terminals = await Promise.all((options.openTerminalFolders?.() ?? []).map((folder) => fs.realpath(folder).catch(() => folder)));
    const state = await readState();
    const targets = await mergeTargets(repo);
    const ours = await worktreeParents();
    const remove: CleanupCandidate[] = [];
    const kept: CleanupKept[] = [];
    const heads = new Map<string, string>();
    for (const item of parseWorktrees(await out(repo.root, ["worktree", "list", "--porcelain"]))) {
      const real = await fs.realpath(item.path).catch(() => null);
      if (real === null || !ours.includes(path.dirname(real))) continue;
      const made = state.made[real];
      if (!made) continue;
      const branch = item.branch;
      if (item.locked || branch !== made.branch || setupRuns.get(real)?.state === "running" || [...keep].some((folder) => inside(folder, real))) { kept.push({ path: real, branch, reason: "in-use" }); continue; }
      if (terminals.some((folder) => inside(folder, real))) { kept.push({ path: real, branch, reason: "terminal" }); continue; }
      // This worktree's own config (config.worktree) is checked too; a refusal keeps it.
      const guarded = await refuseProjectPrograms(real).then(() => true, () => false);
      if (!guarded) { kept.push({ path: real, branch, reason: "uncommitted" }); continue; }
      const dirty = await out(real, ["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignored=matching", "--ignore-submodules=all"], [0]).catch(() => "?");
      if (hasWork(dirty)) { kept.push({ path: real, branch, reason: "uncommitted" }); continue; }
      const head = item.head ?? "";
      heads.set(real, head);
      let merged = false;
      if (head && made.base !== head) {
        for (const target of targets) {
          const answer = await git(repo.root, ["merge-base", "--is-ancestor", head, target], [0, 1, 128]);
          if (answer.code === 0) { merged = true; break; }
        }
      }
      if (merged) { remove.push({ path: real, branch, reason: "merged" }); continue; }
      const committed = Number((await out(real, ["log", "-1", "--format=%ct"], [0, 128])).trim()) * 1000 || 0;
      const created = made.createdAt;
      if (now() - Math.max(committed, created) > OLD_AFTER_MS) remove.push({ path: real, branch, reason: "old" });
      else kept.push({ path: real, branch, reason: "recent" });
    }
    return { repo, plan: { remove, keep: kept }, heads };
  }

  /** Sets a new worktree up. Resolves when that has ended, or when it takes longer than a chat waits for it. */
  function runSetup(place: SetupPlace, script: string): Promise<void> {
    const { root } = place;
    let ended = (): void => {};
    const end = new Promise<void>((resolve) => { ended = resolve; });
    const started = new Date(now()).toISOString();
    let tail = "";
    const append = (chunk: Buffer | string) => { tail = (tail + chunk.toString()).slice(-SETUP_TAIL); };
    let finished = false;
    const finish = (outcome: "passed" | "failed" | "skipped", note?: string) => {
      if (finished) return;
      finished = true;
      ended();
      if (note) append(`${tail && !tail.endsWith("\n") ? "\n" : ""}${note}\n`);
      const run: GitSetupRun = { state: outcome, startedAt: started, endedAt: new Date(now()).toISOString(), tail };
      setupRuns.set(root, run);
      void updateState(state => { if (state.made[root]) state.made[root].setupRun = run; }).catch(() => {});
    };
    const running = (note: string) => setupRuns.set(root, { state: "running", startedAt: started, tail: note });
    running("");
    void (async () => {
      const full = path.join(root, script);
      const real = await fs.realpath(full).catch(() => null);
      if (real === null || !inside(real, root)) { finish("failed", `The setup script ${script} is not in this worktree. Commit it first.`); return; }
      const stat = await fs.stat(real);
      if (!stat.isFile()) { finish("failed", `The setup script ${script} is not a file.`); return; }
      const refusal = await setupRefusal(place, script, () => { running("Waiting for your answer."); });
      if (refusal !== null) { finish("skipped", refusal); return; }
      running("");
      let command = real;
      let args: string[] = [];
      const env = setupEnvironment(root);
      let windowsVerbatimArguments = false;
      if (platform === "win32") {
        const system = path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
        if (/\.ps1$/i.test(real)) {
          command = path.win32.join(system, "WindowsPowerShell", "v1.0", "powershell.exe");
          args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", real];
        } else if (/\.(cmd|bat)$/i.test(real)) {
          // cmd does its own quoting. Expand the approved name once inside
          // quotes, including any literal percent signs, spaces and ampersands.
          command = path.win32.join(system, "cmd.exe");
          env.AGENC_SETUP_SCRIPT = real;
          args = ["/d", "/v:off", "/s", "/c", '""%AGENC_SETUP_SCRIPT%""'];
          windowsVerbatimArguments = true;
        }
      } else if ((stat.mode & 0o111) === 0) { command = "/bin/sh"; args = [real]; }
      const child = spawn(command, args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments });
      const timer = setTimeout(() => child.kill("SIGTERM"), SETUP_TIMEOUT_MS);
      const hold = setTimeout(ended, setupHoldMs);
      const exited = (code: number | null, signal: NodeJS.Signals | null) => {
        clearTimeout(timer);
        clearTimeout(hold);
        if (signal) finish("failed", `The setup script was stopped after ${SETUP_TIMEOUT_MS / 60000} minutes.`);
        else finish(code === 0 ? "passed" : "failed", code === 0 ? undefined : `The setup script ended with code ${code}.`);
      };
      child.stdout?.on("data", append);
      child.stderr?.on("data", append);
      child.once("error", () => { clearTimeout(timer); clearTimeout(hold); finish("failed", "The setup script could not start."); });
      child.once("close", exited);
      // A program the script left running keeps its output open. The script itself has ended.
      child.once("exit", (code, signal) => { setTimeout(() => exited(code, signal), 1_000); });
    })().catch(() => finish("failed", "The setup script could not start."));
    return end;
  }

  const objectId = (id: unknown): id is string => typeof id === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id);
  const diffFlags = ["--no-ext-diff", "--no-textconv", "--no-color", "--ignore-submodules=all", "--src-prefix=a/", "--dst-prefix=b/"];

  function fileDiff(file: string, text: string): GitFileDiff {
    const binary = /^Binary files .* differ$/m.test(text) || /^GIT binary patch$/m.test(text);
    const bytes = Buffer.from(text);
    const truncated = bytes.length > MAX_DIFF_BYTES;
    const body = truncated ? bytes.subarray(0, MAX_DIFF_BYTES).toString("utf8").replace(/[^\n]*$/, "") : text;
    return { path: file, diff: binary ? "" : body, binary, truncated };
  }

  async function branchBase(repo: Checkout): Promise<string> {
    const made = (await readState()).made[repo.root];
    if (made && objectId(made.base)) return made.base;
    const configured = await options.baseRef?.(repo.root);
    const refs = configured && configured !== "HEAD" ? [configured] :
      ["refs/remotes/origin/HEAD", "refs/heads/main", "refs/heads/master", "refs/remotes/origin/main", "refs/remotes/origin/master"];
    for (const ref of refs) {
      const commit = (await out(repo.root, ["rev-parse", "--verify", "--quiet", "--end-of-options", ref + "^{commit}"], [0, 1, 128])).trim();
      if (objectId(commit)) return commit;
    }
    throw new PanelError("Set the project's base reference in Git settings.");
  }

  // Short gitlink records include staged submodule pointers without entering submodules.
  const stagedFlags = [...diffFlags, "--ignore-submodules=none", "--submodule=short"];
  async function stagedSnapshot(root: string) {
    const ref = (await out(root, ["symbolic-ref", "--quiet", "HEAD"], [0, 1])).trim() || "HEAD";
    if (ref !== "HEAD" && !ref.startsWith("refs/heads/")) throw new PanelError("Pick a local branch first.");
    const parent = await headCommit(root);
    const tree = (await out(root, ["write-tree"])).trim();
    if (!objectId(tree)) throw new PanelError("The index could not be read.");
    const revision = createHash("sha256").update([ref, parent ?? "", tree].join("\0")).digest("hex");
    return { ref, parent, tree, revision };
  }

  const api: GitPanelService = {
    async status(input) {
      const repo = await checkout(input);
      const [branchOut, head, subject, remotes, changes, worktrees, sync, setup] = await Promise.all([
        out(repo.root, ["branch", "--show-current"]),
        out(repo.root, ["rev-parse", "--verify", "--quiet", "--short", "HEAD"], [0, 1, 128]),
        out(repo.root, ["log", "-1", "--format=%s"], [0, 128]),
        out(repo.root, ["remote"]),
        changedFiles(repo),
        worktreeList(repo),
        aheadBehind(repo.root),
        setupState(repo),
      ]);
      return {
        cwd: repo.cwd, root: repo.root, projectRoot: repo.projectRoot,
        projectName: path.basename(repo.projectRoot),
        branch: branchOut.trim() || null, head: head.trim() || null, headSubject: subject.trim() || null,
        isolated: worktrees.some(tree => tree.current && tree.ours),
        upstream: sync.upstream, ahead: sync.ahead, behind: sync.behind,
        remotes: remotes.split("\n").map((line) => line.trim()).filter(Boolean),
        files: changes.files, truncated: changes.truncated, worktrees, setup,
      };
    },

    async diff(input, fileInput) {
      const repo = await checkout(input);
      const file = relativeFile(fileInput);
      const listed = parseStatus(await out(repo.root, ["status", "--porcelain=v2", "-z", "--untracked-files=all", "--ignore-submodules=all"]));
      const entry = listed.find((item) => item.path === file);
      if (!entry) return { path: file, diff: "", binary: false, truncated: false };
      let text: string;
      if (entry.kind === "untracked") {
        const full = path.join(repo.root, file);
        const stat = await fs.lstat(full).catch(() => null);
        if (!stat || !stat.isFile()) return { path: file, diff: "", binary: false, truncated: false };
        text = (await git(repo.root, ["diff", "--no-index", "--no-ext-diff", "--no-textconv", "--", "/dev/null", file], [0, 1],
          { maxBuffer: MAX_DIFF_BYTES * 4 })).stdout;
      } else {
        const base = await headCommit(repo.root) ?? await emptyTree(repo.root);
        const paths = entry.from ? [literal(entry.from), literal(file)] : [literal(file)];
        text = (await git(repo.root, ["diff", "-M", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all", base, "--", ...paths], [0],
          { maxBuffer: MAX_DIFF_BYTES * 4 })).stdout;
      }
      return fileDiff(file, text);
    },

    async log(input, skip) {
      const { root } = await checkout(input);
      if (typeof skip !== "number" || !Number.isSafeInteger(skip) || skip < 0) throw new PanelError("Invalid history offset.");
      if (!await headCommit(root)) return [];
      const entries = (await out(root, ["log", "--no-show-signature", "--format=%H%x00%s", "-z", "-50", `--skip=${skip}`, "HEAD", "--"])).split("\0");
      const commits: GitLogEntry[] = [];
      for (let i = 0; i + 1 < entries.length; i += 2) commits.push({ id: entries[i], subject: entries[i + 1] });
      return commits;
    },

    async comparison(input, scope) {
      const repo = await checkout(input);
      let base: string;
      let tip: string;
      let label: string;
      if (scope === "branch") {
        const head = await headCommit(repo.root);
        if (!head) throw new PanelError("No commits yet.");
        tip = head;
        base = (await out(repo.root, ["merge-base", await branchBase(repo), tip], [0, 1])).trim();
        if (!objectId(base)) throw new PanelError("The branch and its base have no shared commit.");
        label = `${base.slice(0, 8)}…${tip.slice(0, 8)}`;
      } else {
        const id = (scope as { commit?: unknown } | null)?.commit;
        if (!objectId(id)) throw new PanelError("Pick a commit from this project.");
        const [commit, parent] = (await out(repo.root, ["rev-list", "--parents", "-1", id, "--"])).trim().split(" ");
        if (commit !== id) throw new PanelError("That commit is unavailable.");
        tip = id;
        base = parent ?? await emptyTree(repo.root);
        label = tip.slice(0, 8);
      }
      const paths = (await out(repo.root, ["diff", ...diffFlags, "--no-renames", "--name-only", "-z", base, tip, "--"])).split("\0").filter(Boolean);
      return { base, tip, label, paths: paths.slice(0, MAX_FILES), truncated: paths.length > MAX_FILES };
    },

    async historyDiff(input, base, tip, fileInput) {
      const file = relativeFile(fileInput);
      if (!objectId(base) || !objectId(tip)) throw new PanelError("Pick a comparison first.");
      const { root } = await checkout(input);
      const result = await git(root, ["diff", ...diffFlags, "--no-renames", base, tip, "--", literal(file)], [0], { maxBuffer: MAX_DIFF_BYTES * 4 });
      return fileDiff(file, result.stdout);
    },

    async generateMessage(input) {
      const { root } = await checkout(input);
      const { parent, tree, revision } = await stagedSnapshot(root);
      const patch = await out(root, ["diff", ...stagedFlags, parent ?? await emptyTree(root), tree, "--"]);
      if (!patch) throw new PanelError("Stage changes first.");
      if (Buffer.byteLength(patch) > 64 * 1024) throw new PanelError("The staged diff is too large to send to Core.");
      const message = (await options.writeMessage?.(patch).catch(() => ""))?.trim();
      if (!message || message.length > 20_000 || message.includes("\0")) throw new PanelError("Core could not draft the message. Check the provider or write one here.");
      return { message, stagedRevision: revision };
    },

    async commit(input) {
      const request = input as GitCommitRequest;
      if (typeof request !== "object" || request === null || !Array.isArray(request.paths)) {
        return { ok: false, message: "Pick at least one file to commit." };
      }
      try {
        const repo = await checkout(request.cwd);
        if (typeof request.message !== "string" || request.message.includes("\0") || request.message.trim().length === 0) {
          return { ok: false, message: "Write a commit message first." };
        }
        if (request.message.length > 20_000) return { ok: false, message: "The commit message is too long." };
        if (request.stagedRevision !== undefined) {
          // The tree is immutable. Advance the reviewed ref only if its parent
          // still matches, even if another program stages or commits meanwhile.
          const { ref, parent, tree, revision } = await stagedSnapshot(repo.root);
          if (revision !== request.stagedRevision) throw new PanelError("Staged changes moved. Generate the message again.");
          for (const marker of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer"]) {
            const location = (await out(repo.root, ["rev-parse", "--path-format=absolute", "--git-path", marker])).trim();
            if (await defaultExists(location)) throw new PanelError("Finish the active Git operation in a terminal first.");
          }
          const sign = (await out(repo.root, ["config", "--bool", "--get", "commit.gpgSign"], [0, 1])).trim() === "true";
          const message = request.message.trim();
          const committed = await git(repo.root, ["commit-tree", tree, ...(parent ? ["-p", parent] : []),
            ...(sign ? ["-S"] : []), "-m", message], [0], { timeout: 60_000 });
          const id = committed.stdout.trim();
          if (!objectId(id)) throw new PanelError("Git did not make the commit.");
          const updated = await git(repo.root, ["update-ref", "-m", "commit: " + message.split("\n")[0], ref, id, parent ?? "0".repeat(id.length)], [0, 1, 128]);
          if (updated.code !== 0) throw new PanelError("The branch moved. Generate the message again.");
          return { ok: true, message: "Committed staged changes." };
        }
        if (request.paths.length === 0) return { ok: false, message: "Pick at least one file to commit." };
        if (request.paths.length > 2000) return { ok: false, message: "Too many files at once. Commit fewer files." };
        const wanted = request.paths.map(relativeFile);
        const listed = parseStatus(await out(repo.root, ["status", "--porcelain=v2", "-z", "--untracked-files=all", "--ignore-submodules=all"]));
        const byPath = new Map(listed.map((item) => [item.path, item]));
        const chosen = wanted.map((file) => byPath.get(file));
        if (chosen.some((item) => item === undefined)) return { ok: false, message: "The changes moved on. Refresh the panel and pick the files again." };
        if (chosen.some((item) => item!.kind === "conflicted")) return { ok: false, message: "A picked file has a merge conflict. Resolve it first." };
        const untracked = chosen.filter((item) => item!.kind === "untracked").map((item) => item!.path);
        const pathspec = chosen.flatMap((item) => item!.from ? [item!.from, item!.path] : [item!.path]).map(literal);
        if (untracked.length) await git(repo.root, ["add", "--", ...untracked.map(literal)]);
        // --only commits exactly these paths and leaves everything else the
        // person had staged where it was. No --amend, no --no-verify needed:
        // hooks are already off for every panel call.
        const committed = await git(repo.root, ["commit", "--only", "--quiet", "--cleanup=whitespace", "-m", request.message.trim(), "--", ...pathspec],
          [0, 1, 128], { timeout: 60_000 });
        if (committed.code !== 0) {
          if (untracked.length) await git(repo.root, ["rm", "--cached", "--quiet", "--", ...untracked.map(literal)], [0, 128]).catch(() => undefined);
          const text = committed.stderr + committed.stdout;
          if (/user\.(name|email)|Please tell me who you are|empty ident/i.test(text)) {
            return { ok: false, message: "Git does not know your name and email yet. Set them in Settings, Git, then commit again." };
          }
          if (/partial commit during a merge|cherry-pick|rebase/i.test(text)) {
            return { ok: false, message: "A merge or rebase is under way here. Finish it in a terminal first." };
          }
          if (/gpg|sign/i.test(text)) return { ok: false, message: "Git could not sign the commit. Check your signing setup in a terminal." };
          return { ok: false, message: "Git did not make the commit. Refresh the panel and try again." };
        }
        const short = (await out(repo.root, ["rev-parse", "--short", "HEAD"])).trim();
        const count = chosen.length;
        return { ok: true, message: `Committed ${count} ${count === 1 ? "file" : "files"} as ${short}.` };
      } catch (error) {
        return { ok: false, message: friendly(error, "Git did not make the commit. Refresh the panel and try again.") };
      }
    },

    async push(input) {
      try {
        const repo = await checkout(input);
        const branch = (await out(repo.root, ["branch", "--show-current"])).trim();
        if (!branch) return { ok: false, message: "This checkout is not on a branch, so there is nothing to push." };
        const changed = rewired.get(repo.root)?.remote;
        if (changed !== undefined) return { ok: false, message: `This project's own git settings change how git reaches its remote (${changed}). Push from a terminal instead.` };
        await git(repo.root, ["check-ref-format", "--branch", branch]);
        const remotes = (await out(repo.root, ["remote"])).split("\n").map((line) => line.trim()).filter(Boolean);
        const upstream = await upstreamOf(repo.root, branch);
        const remote = upstream?.remote ?? (remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0] : null);
        if (!remote || !remotes.includes(remote) || remote.startsWith("-")) {
          return { ok: false, message: remotes.length === 0 ? "This project has no remote to push to." : "Pick a remote for this branch in a terminal first; there is more than one." };
        }
        const pushUrls = (await out(repo.root, ["remote", "get-url", "--push", "--all", remote], [0, 2, 128])).split("\n").map((line) => line.trim()).filter(Boolean);
        if (pushUrls.length === 0 || !pushUrls.every(options.remoteAllowed ?? isNetworkRemote)) {
          return { ok: false, message: `The remote ${remote} is not an https or ssh address. The panel pushes only to those; push from a terminal instead.` };
        }
        const mirror = (await out(repo.root, ["config", "--bool", "--get", `remote.${remote}.mirror`], [0, 1, 128])).trim();
        if (mirror === "true") return { ok: false, message: `The remote ${remote} is set up as a mirror. Push from a terminal instead.` };
        // Like git's "simple" default: never push into a remote branch of another name (a
        // feature branch that tracks origin/main must not land on main).
        if (upstream && upstream.merge !== `refs/heads/${branch}`) {
          return { ok: false, message: `This branch tracks ${upstream.remote}/${upstream.merge.replace(/^refs\/heads\//, "")}, a branch with another name. Push it from a terminal.` };
        }
        const target = `refs/heads/${branch}`;
        // An explicit refspec without "+": a push that is not a fast forward is refused by git.
        const args = ["push", "--porcelain", ...(upstream ? [] : ["--set-upstream"]), remote, `refs/heads/${branch}:${target}`];
        const pushed = await git(repo.root, args, [0, 1, 128], { timeout: 120_000 });
        const shortTarget = target.replace(/^refs\/heads\//, "");
        if (pushed.code === 0) return { ok: true, message: `Pushed ${branch} to ${remote}/${shortTarget}.` };
        if (/\[rejected\]|non-fast-forward|fetch first/.test(pushed.stdout + pushed.stderr)) {
          return { ok: false, message: `${remote}/${shortTarget} has commits this branch does not have. Bring them in from a terminal, then push again.` };
        }
        return { ok: false, message: `The push to ${remote} did not go through. Check your access and the network, then try again.` };
      } catch (error) {
        return { ok: false, message: friendly(error, "The push did not go through. Refresh the panel and try again.") };
      }
    },

    async github() {
      if (!options.githubStatus) return { installed: false, signedIn: false, message: "The GitHub CLI check is not available here." };
      try {
        const status = await options.githubStatus();
        if (!status.installed) return { installed: false, signedIn: false, message: "Install the GitHub CLI (gh) to open pull requests from here." };
        if (!status.account) return { installed: true, signedIn: false, message: "Sign in to GitHub in Settings to open pull requests from here." };
        return { installed: true, signedIn: true, account: status.account, message: `Signed in to GitHub as ${status.account}.` };
      } catch (error) {
        return { installed: true, signedIn: false, message: error instanceof Error ? error.message : "Could not check GitHub." };
      }
    },

    async openPullRequest(input) {
      try {
        const repo = await checkout(input);
        const ready = await api.github();
        if (!ready.signedIn) return { ok: false, message: ready.message };
        const branch = (await out(repo.root, ["branch", "--show-current"])).trim();
        if (!branch) return { ok: false, message: "This checkout is not on a branch." };
        const changed = rewired.get(repo.root)?.remote;
        if (changed !== undefined) return { ok: false, message: `This project's own git settings change how git reaches its remote (${changed}). Open the pull request from a terminal instead.` };
        const sync = await aheadBehind(repo.root);
        if (!sync.upstream) return { ok: false, message: "Push this branch first, then open the pull request." };
        if (sync.ahead > 0) return { ok: false, message: "Push your latest commits first, then open the pull request." };
        // gh runs git itself: the same guard through git's environment config.
        const ghEnv: NodeJS.ProcessEnv = { ...guardedGitCallerEnvironment(await environment(), disabledHooks),
          GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };
        const upstream = await upstreamOf(repo.root, branch);
        const head = upstream ? upstream.merge.replace(/^refs\/heads\//, "") : branch;
        const ghRun = (args: string[]) => run("gh", args, { cwd: repo.root, env: ghEnv, timeout: 60_000 })
          .catch(() => ({ code: -1, stdout: "", stderr: "" }));
        const existing = await ghRun(["pr", "list", "--head", head, "--state", "open", "--json", "url", "--limit", "1"]);
        if (existing.code === 0) {
          try {
            const found = JSON.parse(existing.stdout) as { url?: unknown }[];
            const url = found[0]?.url;
            if (typeof url === "string" && /^https:\/\//.test(url)) return { ok: true, message: "A pull request for this branch is already open.", url };
          } catch { /* fall through to create */ }
        }
        const draft = (await options.prMode?.(repo.root).catch(() => "draft" as const)) ?? "draft";
        const created = await ghRun(["pr", "create", "--head", head, "--fill", ...(draft === "draft" ? ["--draft"] : [])]);
        const url = created.stdout.split("\n").map((line) => line.trim()).reverse().find((line) => /^https:\/\/\S+$/.test(line));
        if (created.code === 0 && url) {
          return { ok: true, message: draft === "draft" ? "Opened a draft pull request." : "Opened a pull request.", url };
        }
        if (/No commits between|no commits between/i.test(created.stderr)) {
          return { ok: false, message: "This branch has no commits the base branch lacks, so there is nothing to review yet." };
        }
        return { ok: false, message: "GitHub did not open the pull request. Check that the remote is on GitHub and you can push to it." };
      } catch (error) {
        return { ok: false, message: friendly(error, "GitHub did not open the pull request.") };
      }
    },

    async editors() {
      const found: EditorChoice[] = [];
      const folders = searchPathFolders(await environment(), platform);
      const home = os.homedir();
      for (const editor of EDITORS) {
        let present = false;
        if (platform === "darwin") {
          for (const app of editor.macApps) {
            if (await exists(path.join("/Applications", app)) || await exists(path.join(home, "Applications", app))) { present = true; break; }
          }
        } else if (platform === "win32") {
          const local = (await environment()).LOCALAPPDATA;
          for (const relative of editor.windows) if (local && await exists(path.join(local, relative))) { present = true; break; }
        } else {
          outer: for (const command of editor.commands) {
            for (const folder of folders) {
              if (await exists(path.join(folder, command))) { present = true; break outer; }
            }
          }
        }
        if (present) found.push({ id: editor.id, label: editor.label });
      }
      return found;
    },

    async openEditor(input, editorInput) {
      const editor = EDITORS.find((item) => item.id === editorInput);
      if (!editor) return { ok: false, message: "That editor is not one AgenC knows." };
      try {
        const repo = await checkout(input);
        const home = os.homedir();
        if (platform === "darwin") {
          for (const app of editor.macApps) {
            for (const folder of ["/Applications", path.join(home, "Applications")]) {
              const full = path.join(folder, app);
              if (await exists(full)) { await launch("/usr/bin/open", ["-a", full, "--", repo.root]); return { ok: true, message: `Opened in ${editor.label}.` }; }
            }
          }
        } else if (platform === "win32") {
          const local = (await environment()).LOCALAPPDATA;
          for (const relative of editor.windows) {
            const full = local ? path.join(local, relative) : "";
            if (full && await exists(full)) { await launch(full, [repo.root]); return { ok: true, message: `Opened in ${editor.label}.` }; }
          }
        } else {
          const folders = searchPathFolders(await environment(), platform);
          for (const command of editor.commands) {
            for (const folder of folders) {
              const full = path.join(folder, command);
              if (await exists(full)) { await launch(full, [repo.root]); return { ok: true, message: `Opened in ${editor.label}.` }; }
            }
          }
        }
        return { ok: false, message: `${editor.label} was not found on this computer.` };
      } catch (error) {
        return { ok: false, message: friendly(error, `${editor.label} did not open.`) };
      }
    },

    async cleanupPlan(input, keep) { return (await plan(input, keep)).plan; },

    async cleanup(input, keep, shown) {
      const { repo, plan: fresh, heads } = await plan(input, keep);
      // Only what the person was shown and still qualifies now.
      if (!Array.isArray(shown) || shown.some((item) => typeof item !== "string")) throw new PanelError("Look at the cleanup list again first.");
      const listed = new Set(shown as string[]);
      const found = { ...fresh, remove: fresh.remove.filter((item) => listed.has(item.path)) };
      const removed: string[] = [];
      const branchesKept: string[] = [];
      const failed: string[] = [];
      for (const candidate of found.remove) {
        // No --force: git itself refuses a worktree with changes or untracked files.
        const gone = await git(repo.projectRoot, ["worktree", "remove", "--", candidate.path], [0, 128]).catch(() => null);
        if (!gone || gone.code !== 0) { failed.push(candidate.path); continue; }
        removed.push(candidate.path);
        await updateState((state) => { delete state.made[candidate.path]; }).catch(() => undefined);
        const branch = candidate.branch;
        if (!branch || branch.startsWith("-")) continue;
        // Delete the branch only when its commits are in the main checkout's
        // branch (git's own -d check) and it still points where the worktree left it.
        const tip = (await out(repo.projectRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], [0, 1, 128])).trim();
        if (candidate.reason !== "merged" || tip !== heads.get(candidate.path)) { branchesKept.push(branch); continue; }
        const deleted = await git(repo.projectRoot, ["branch", "-d", "--", branch], [0, 1]).catch(() => null);
        if (!deleted || deleted.code !== 0) branchesKept.push(branch);
      }
      return { removed, branchesKept, failed };
    },

    async setupRun(input) {
      const cwd = await fs.realpath(absoluteFolder(input));
      const run = lastSetupRun(await readState(), cwd);
      return run?.state === "running" && settingUp.has(cwd) ? { ...run, holds: true } : run;
    },

    async setSetupScript(input, scriptInput) {
      const repo = await checkout(input);
      if (scriptInput === null || scriptInput === "") {
        await updateState((state) => { delete state.setup[repo.key]; });
        return setupState(repo);
      }
      const script = relativeFile(typeof scriptInput === "string" ? scriptInput.trim().replace(/^\.\//, "") : scriptInput);
      const real = await fs.realpath(path.join(repo.root, script)).catch(() => null);
      if (real === null || !inside(real, repo.root) || !(await fs.stat(real)).isFile()) {
        throw new PanelError(`There is no file ${script} in this project.`);
      }
      await updateState((state) => { state.setup[repo.key] = script; });
      return setupState(repo);
    },

    async worktreeCreated(created) {
      const commonDir = await fs.realpath((await out(created.cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).trim());
      const key = createHash("sha256").update(commonDir).digest("hex");
      let script: string | undefined;
      await updateState((next) => {
        if (next.made[created.cwd]) return;
        script = next.setup[key];
        next.made[created.cwd] = {
          branch: created.branch, base: created.base, createdAt: now(),
          ...(script ? { setupRun: { state: "running", startedAt: new Date(now()).toISOString(), tail: "" } } : {}),
        };
      });
      if (script) settingUp.set(created.cwd, runSetup({ root: created.cwd, commonDir, key }, script).finally(() => settingUp.delete(created.cwd)));
    },

    setupEnded: (cwd) => settingUp.get(cwd) ?? null,
  };
  return api;
}

/** Renderer-facing messages for unexpected failures; never git's own text. */
export function gitPanelErrorMessage(error: unknown): string {
  return error instanceof PanelError ? error.message : "The git panel could not read this project.";
}
