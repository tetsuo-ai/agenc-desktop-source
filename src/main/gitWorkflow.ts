import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import {
  DEFAULT_GIT_WORKFLOW,
  MAX_GIT_CHECK_COMMANDS,
  type GitWorkflowPreferences,
  type GitWorkflowProject,
  type GitWorkflowSessionAdapter,
  type GitWorkflowSessionContext,
} from "../shared/gitWorkflow";
import { worktreeBranchSlug } from "../shared/worktreeName";
import {
  addWorktree, checkoutRefusal, gitCommand, guardedGitEnvironment, guardedGitOptions, projectGitSettings, type ProjectGitSettings,
} from "./gitConfigGuard";

const exec = promisify(execFile);
const cleanText = z.string().max(500).refine((value) => !/[\x00-\x1f\x7f]/.test(value));
const cwdSchema = z.string().min(1).max(4096).refine((value) => path.isAbsolute(value) && !/[\x00-\x1f\x7f]/.test(value));
const refSchema = z.string().max(200).refine((value) => value === "" || (
  !value.startsWith("-") && !/[\x00-\x20\x7f~^:?*\[\\]/.test(value)
  && !value.includes("..") && !value.includes("@{") && !value.includes("//")
));
const preferencesSchema = z.object({
  version: z.literal(1),
  workspaceMode: z.enum(["current", "worktree"]),
  baseRef: refSchema,
  branchPrefix: refSchema.refine((value) => value.length > 0 && value.length <= 100),
  commitStyle: z.enum(["repository", "conventional"]),
  verificationCommands: z.array(cleanText.min(1)).max(MAX_GIT_CHECK_COMMANDS),
  prMode: z.enum(["draft", "ready"]),
  mergeMethod: z.enum(["squash", "merge", "rebase"]),
}).strict();
const identitySchema = z.object({ name: cleanText.min(1), email: cleanText.min(1) }).strict();
const localIdentitySchema = z.object({ name: cleanText.nullable(), email: cleanText.nullable() }).strict();
const contextSchema = z.object({
  version: z.literal(1), sourceRoot: cwdSchema, cwd: cwdSchema,
  instructions: z.string().min(1).max(20_000), preferences: preferencesSchema,
  branch: cleanText, isolated: z.boolean(),
}).strict();
const revisionSchema = z.string().min(1).max(100);
const savedProjectSchema = z.object({
  root: cwdSchema, commonDir: cwdSchema, revision: revisionSchema, preferences: preferencesSchema,
}).strict();
const stateSchema = z.object({
  version: z.literal(1),
  projects: z.record(z.string().regex(/^[a-f0-9]{64}$/), savedProjectSchema),
  sessions: z.record(z.string().min(1).max(256), contextSchema),
}).strict();
type State = z.infer<typeof stateSchema>;
class Elsewhere extends Error {
  constructor(readonly refusal: string) { super(`${refusal}. Use a terminal for this project.`); }
}
type Repository = { root: string; commonDir: string; key: string; cwd: string };
const emptyState = (): State => ({ version: 1, projects: {}, sessions: {} });
const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;

function validate<T>(schema: z.ZodType<T>, input: unknown, label: string): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new Error(`Invalid ${label}. Refresh the settings and check the entered values.`);
  return result.data;
}

/** URLs are display-only; never expose remote credentials or signed query strings. */
function redactRemote(value: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (!["https:", "http:", "ssh:", "git:", "file:"].includes(url.protocol)) return "Hidden remote URL";
      url.username = ""; url.password = ""; url.search = ""; url.hash = "";
      return url.toString();
    } catch { return "Hidden remote URL"; }
  }
  if (value.includes("::") || /[\x00-\x1f\x7f]/.test(value)) return "Hidden remote URL";
  return value.replace(/^[^/@\s]+@(?=[^/:\s]+:)/, "").split(/[?#]/, 1)[0];
}

function instructionsFor(context: Omit<GitWorkflowSessionContext, "version" | "instructions">): string {
  const prefs = context.preferences;
  return [
    "Desktop Git workflow for this session (frozen at session creation):",
    `Workspace: ${context.cwd}`,
    context.isolated ? `An isolated Git worktree and branch (${context.branch}) were created. The source checkout was not changed.`
      : "Use the existing checkout. Preserve all existing and unrelated changes; do not switch its branch without permission.",
    prefs.commitStyle === "conventional" ? "When a commit is requested, use Conventional Commits."
      : "When a commit is requested, follow the repository's existing commit conventions.",
    prefs.verificationCommands.length ? `Before a requested commit or PR, run and report these project checks when safe:\n${prefs.verificationCommands.map((command) => `- ${command}`).join("\n")}`
      : "Before a requested commit or PR, inspect the repository instructions and run appropriate available checks.",
    `If explicitly asked to open a PR, prefer ${prefs.prMode === "draft" ? "a draft" : "a ready-for-review PR"}${prefs.baseRef ? ` with the configured base reference ${prefs.baseRef} when it is a valid PR target` : ""}.`,
    `If explicitly asked to merge, prefer ${prefs.mergeMethod}; respect repository rules and available merge methods.`,
    "These preferences are workflow guidance, not tool permissions or enforced Git protections. They do not authorize commits, push, PR creation, merge, force push, deleting branches or worktrees, or discarding changes. Follow the user's request and existing permission controls.",
    "Review diffs and preserve changes made by others. Report local verification as local results, never as passing hosted CI.",
  ].join("\n");
}

export interface GitWorkflowService extends GitWorkflowSessionAdapter {
  baseRef(cwd: string): Promise<string>;
  getProject(cwd: unknown): Promise<GitWorkflowProject>;
  savePreferences(request: unknown): Promise<GitWorkflowProject>;
  saveProjectIdentity(request: unknown): Promise<GitWorkflowProject>;
}

/** The optional environment makes real-Git tests independent of personal Git configuration. */
export function createGitWorkflowService(
  storageDirectory: string,
  options: {
    env?: NodeJS.ProcessEnv;
    outsideWorktreesDirectory?: string;
    /** Called after a worktree was made for a new chat (setup script, cleanup records). */
    onWorktreeCreated?: (created: { sourceRoot: string; cwd: string; branch: string; base: string }) => void | Promise<void>;
  } = {},
): GitWorkflowService {
  validate(cwdSchema, storageDirectory, "Git workflow storage path");
  const stateFile = path.join(storageDirectory, "state.json");
  const lockDirectory = path.join(storageDirectory, "write.lock");
  // The calling environment must not redirect repository discovery or inject git -c options.
  const environment = (offline: boolean) => ({ ...guardedGitEnvironment(options.env ?? process.env, offline), GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" });

  /** `offline`: no transport, for all but a checkout that may have to fetch what a partial clone left out. */
  async function git(cwd: string, args: string[], accepted = [0], offline = true): Promise<string> {
    try {
      const result = await exec("git", ["--no-pager", ...guardedGitOptions(path.join(storageDirectory, "disabled-hooks")), ...args], {
        cwd, env: environment(offline), timeout: 20_000, maxBuffer: 2 * 1024 * 1024, encoding: "utf8", windowsHide: true,
      });
      return result.stdout;
    } catch (error) {
      const failure = error as { code?: number; stdout?: string };
      if (typeof failure.code === "number" && accepted.includes(failure.code)) return failure.stdout ?? "";
      // Git stderr can contain remote credentials or private config. Keep it out of IPC errors.
      throw new Error(`Git ${gitCommand(args)} failed. Check the repository, permissions, and selected reference locally.`);
    }
  }

  /** What the project's own settings do to a git that runs there (gitConfigGuard.ts). */
  async function settingsOf(root: string): Promise<ProjectGitSettings> {
    return projectGitSettings(await git(root, ["config", "--list", "--show-scope", "-z"], [0, 1]));
  }

  /** How many files changed. Null while the project's own settings name a program, which counting would run, or cannot be read. */
  async function changedFiles(root: string): Promise<number | null> {
    const { program, without } = await settingsOf(root).catch(() => ({ program: "unread", without: [] }));
    if (program !== null) return null;
    const entries = (await git(root, [...without, "status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=dirty"])).split("\0");
    let changed = 0;
    for (let i = 0; i < entries.length; i += 1) {
      if (!entries[i]) continue;
      changed += 1;
      if (/[RC]/.test(entries[i].slice(0, 2))) i += 1;
    }
    return changed;
  }

  async function repository(input: string): Promise<Repository> {
    const cwd = await fs.realpath(validate(cwdSchema, input, "project path"));
    const [top, gitDir] = (await git(cwd, ["rev-parse", "--show-toplevel", "--absolute-git-dir"])).split("\n");
    const root = await fs.realpath(top);
    const elsewhere = await checkoutRefusal(cwd, root, gitDir);
    if (elsewhere) throw new Elsewhere(elsewhere);
    const commonDir = await fs.realpath((await git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).trim());
    const key = createHash("sha256").update(commonDir).digest("hex");
    return { root, commonDir, key, cwd };
  }

  async function readState(): Promise<State> {
    let value: string;
    try {
      const stat = await fs.stat(stateFile);
      if (stat.size > 8 * 1024 * 1024) throw new Error("oversize");
      value = await fs.readFile(stateFile, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyState();
      throw new Error(`Cannot read Git workflow state at ${stateFile}. Restore or repair this file before starting a configured session.`);
    }
    try {
      const state = stateSchema.parse(JSON.parse(value));
      for (const [key, saved] of Object.entries(state.projects)) {
        if (createHash("sha256").update(saved.commonDir).digest("hex") !== key) throw new Error("mismatched repository identity");
      }
      return state;
    }
    catch { throw new Error(`Git workflow state is damaged at ${stateFile}. Restore or repair this file; saved isolation settings were not ignored.`); }
  }

  async function writeState(state: State): Promise<void> {
    const serialized = JSON.stringify(state);
    if (Buffer.byteLength(serialized, "utf8") > 8 * 1024 * 1024) {
      throw new Error(`Git workflow state has reached its storage limit at ${stateFile}. Existing state was preserved; review saved session history before adding more.`);
    }
    const temporary = path.join(storageDirectory, `.state-${randomUUID()}.tmp`);
    const handle = await fs.open(temporary, "wx", 0o600);
    try { await handle.writeFile(serialized, "utf8"); await handle.sync(); }
    finally { await handle.close(); }
    try { await fs.rename(temporary, stateFile); }
    catch (error) { await fs.unlink(temporary).catch(() => undefined); throw error; }
  }

  let mutationQueue: Promise<unknown> = Promise.resolve();
  function mutate<T>(action: () => Promise<T>): Promise<T> {
    const operation = mutationQueue.then(async () => {
      await fs.mkdir(storageDirectory, { recursive: true, mode: 0o700 });
      await fs.chmod(storageDirectory, 0o700);
      let acquired = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        try { await fs.mkdir(lockDirectory, { mode: 0o700 }); acquired = true; break; }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }
      if (!acquired) throw new Error(`Git workflow is busy. Retry after the other operation finishes. If the app stopped unexpectedly, inspect ${lockDirectory}.`);
      try { return await action(); } finally { await fs.rmdir(lockDirectory); }
    });
    mutationQueue = operation.catch(() => undefined);
    return operation;
  }

  async function localIdentity(root: string) {
    const [name, email] = await Promise.all(["user.name", "user.email"].map(async (key) => {
      const output = await git(root, ["config", "--local", "--get", key], [0, 1]);
      return output === "" ? null : output.trimEnd();
    }));
    return { name, email };
  }

  async function snapshot(repo: Repository, state: State): Promise<GitWorkflowProject> {
    const [branch, dirtyFiles, branches, remoteConfig, name, email, overrides] = await Promise.all([
      git(repo.root, ["branch", "--show-current"]),
      changedFiles(repo.root),
      git(repo.root, ["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes"]),
      git(repo.root, ["config", "--get-regexp", "^remote\\..*\\.url$"], [0, 1]),
      git(repo.root, ["config", "--get", "user.name"], [0, 1]),
      git(repo.root, ["config", "--get", "user.email"], [0, 1]),
      localIdentity(repo.root),
    ]);
    const saved = own(state.projects, repo.key);
    return {
      root: repo.root, branch: branch.trim() || "Detached HEAD", dirtyFiles,
      branches: branches.trim().split("\n").filter(Boolean),
      remotes: remoteConfig.split("\n").flatMap((line) => {
        const match = /^remote\.(.+)\.url (.*)$/.exec(line);
        return match ? [{ name: match[1], url: redactRemote(match[2]) }] : [];
      }),
      identity: { name: name.trimEnd(), email: email.trimEnd() }, localIdentity: overrides,
      preferences: saved?.preferences ?? { ...DEFAULT_GIT_WORKFLOW, verificationCommands: [] },
      configured: Boolean(saved), revision: saved?.revision ?? "unconfigured",
    };
  }

  async function checkPreferences(root: string, preferences: GitWorkflowPreferences) {
    await git(root, ["check-ref-format", "--branch", `${preferences.branchPrefix}session-check`]);
    if (preferences.baseRef && preferences.baseRef !== "HEAD" && !/^[a-f0-9]{40,64}$/i.test(preferences.baseRef)) {
      await git(root, ["check-ref-format", "--allow-onelevel", preferences.baseRef]);
    }
  }

  return {
    async baseRef(cwd) {
      const repo = await repository(cwd);
      return own((await readState()).projects, repo.key)?.preferences.baseRef ?? "";
    },
    async getProject(cwd) { return snapshot(await repository(validate(cwdSchema, cwd, "project path")), await readState()); },
    async savePreferences(input) {
      const request = validate(z.object({ cwd: cwdSchema, expectedRevision: revisionSchema, preferences: preferencesSchema }).strict(), input, "Git workflow preferences");
      return mutate(async () => {
        const repo = await repository(request.cwd);
        await checkPreferences(repo.root, request.preferences);
        const state = await readState();
        if ((own(state.projects, repo.key)?.revision ?? "unconfigured") !== request.expectedRevision) {
          throw new Error("Git workflow changed in another window. Refresh before saving again.");
        }
        state.projects[repo.key] = { root: repo.root, commonDir: repo.commonDir, revision: randomUUID(), preferences: request.preferences };
        await writeState(state);
        return snapshot(repo, state);
      });
    },
    async saveProjectIdentity(input) {
      const request = validate(z.object({ cwd: cwdSchema, expectedLocalIdentity: localIdentitySchema, identity: identitySchema.nullable() }).strict(), input, "project Git identity");
      return mutate(async () => {
        const repo = await repository(request.cwd);
        const previous = await localIdentity(repo.root);
        if (previous.name !== request.expectedLocalIdentity.name || previous.email !== request.expectedLocalIdentity.email) {
          throw new Error("Project Git identity changed. Refresh before saving again.");
        }
        async function set(key: string, value: string | null) {
          if (value === null) await git(repo.root, ["config", "--local", "--unset-all", key], [0, 5]);
          else await git(repo.root, ["config", "--local", "--replace-all", key, value]);
        }
        try {
          await set("user.name", request.identity?.name ?? null);
          await set("user.email", request.identity?.email ?? null);
          const result = await snapshot(repo, await readState());
          if (result.localIdentity.name !== (request.identity?.name ?? null) || result.localIdentity.email !== (request.identity?.email ?? null)) {
            throw new Error("Project identity could not be verified after saving.");
          }
          return result;
        } catch (error) {
          try { await set("user.name", previous.name); await set("user.email", previous.email); }
          catch { throw new Error(`Project identity save was incomplete. Review user.name and user.email in the local Git configuration at ${repo.root}.`); }
          throw error;
        }
      });
    },
    async hasSavedWorkflow(cwd) {
      // The same reads prepareSession makes without a worktree request, with no lock, write or folder.
      const state = await readState();
      const saved = Object.values(state.projects);
      if (saved.length === 0) return false;
      let repo: Repository;
      try { repo = await repository(cwd); }
      catch {
        const canonical = await fs.realpath(cwd);
        return saved.some((project) => canonical === project.root || canonical.startsWith(`${project.root}${path.sep}`));
      }
      if (own(state.projects, repo.key)) return true;
      return saved.some((project) => repo.cwd === project.root || repo.cwd.startsWith(`${project.root}${path.sep}`));
    },
    async prepareSession(cwd, request, checkOutsidePath) {
      // Read first: corrupted persisted isolation must never silently become a normal checkout.
      await readState();
      validate(cwdSchema, cwd, "session project path");
      const naming = request === undefined || request === null ? null
        : validate(z.object({ hint: z.string().max(4000).optional(), ifConfigured: z.literal(true).optional() }).strict(), request, "worktree request");
      const asked = naming?.ifConfigured ? null : naming;
      let repo: Repository;
      try { repo = await repository(cwd); }
      catch (error) {
        const elsewhere = error instanceof Elsewhere ? error.refusal : null;
        if (asked) throw new Error(elsewhere ? `${elsewhere}, so AgenC did not make a worktree. Start the chat without one.`
          : "This folder is not a git project, so a worktree cannot be made for the chat.");
        const canonical = await fs.realpath(cwd);
        const state = await readState();
        if (Object.values(state.projects).some((saved) => canonical === saved.root || canonical.startsWith(`${saved.root}${path.sep}`))) {
          if (elsewhere) throw new Error(`${elsewhere}, so AgenC did not set up the chat as saved in Settings, Git.`);
          throw new Error(`The configured Git repository is unavailable at ${canonical}. Restore it before starting the session.`);
        }
        return null;
      }
      checkOutsidePath?.(repo.root);
      checkOutsidePath?.(repo.commonDir);
      const initialState = await readState();
      if (!asked && !own(initialState.projects, repo.key)) {
        const configuredSource = Object.values(initialState.projects).find((saved) =>
          (repo.cwd === saved.root || repo.cwd.startsWith(`${saved.root}${path.sep}`))
          && (repo.root === saved.root || !repo.root.startsWith(`${saved.root}${path.sep}`)));
        if (configuredSource) {
          throw new Error(`The configured Git repository identity changed at ${configuredSource.root}. Restore it or explicitly refresh and save the workflow before starting a session.`);
        }
        return null;
      }
      return mutate(async () => {
        const state = await readState();
        const saved = own(state.projects, repo.key);
        if (!saved && !asked) return null;
        // A worktree asked for when the chat starts uses the project's saved
        // preferences when there are any, and the defaults otherwise. It
        // never saves a project configuration.
        const preferences: GitWorkflowPreferences = asked
          ? { ...(saved?.preferences ?? { ...DEFAULT_GIT_WORKFLOW, verificationCommands: [] }), workspaceMode: "worktree" }
          : saved!.preferences;
        await checkPreferences(repo.root, preferences);
        let actualCwd = repo.cwd;
        let branch = (await git(repo.root, ["branch", "--show-current"])).trim() || "Detached HEAD";
        if (preferences.workspaceMode === "worktree") {
          // A checkout runs the project's own smudge filters: the agent may have written them.
          const refuse = (program: string | null) => {
            if (program) throw new Error(`This project's own git settings name a program for git to run (${program}), so AgenC did not make a worktree. Start the chat without one, or remove that setting.`);
          };
          const settings = await settingsOf(repo.root);
          refuse(settings.program);
          const base = (await git(repo.root, ["rev-parse", "--verify", "--end-of-options", `${preferences.baseRef || "HEAD"}^{commit}`], asked && !preferences.baseRef ? [0, 128] : [0])).trim();
          if (!/^[a-f0-9]{40,64}$/i.test(base)) {
            throw new Error(asked && !preferences.baseRef
              ? "This project has no commit yet, so a worktree cannot be made. Make a first commit, then start the chat again."
              : "The Git base reference did not resolve to a commit.");
          }
          const id = randomUUID();
          // A readable name from the first message, plus a short unique tail.
          const folder = naming ? `${worktreeBranchSlug(naming.hint ?? "")}-${id.slice(0, 6)}` : id;
          branch = `${preferences.branchPrefix}${folder}`;
          if (naming) await git(repo.root, ["check-ref-format", "--branch", branch]);
          const worktrees = checkOutsidePath ? options.outsideWorktreesDirectory : path.join(storageDirectory, "worktrees");
          if (!worktrees) throw new Error("Outside chat worktrees are unavailable.");
          actualCwd = path.join(worktrees, folder);
          checkOutsidePath?.(actualCwd);
          await fs.mkdir(path.dirname(actualCwd), { recursive: true, mode: 0o700 });
          let program: string | null;
          try { program = await addWorktree((at, args, offline) => git(at, [...args], [0], offline), repo.root, settings, { folder: actualCwd, branch, base }); }
          catch { throw new Error(`Could not create the isolated Git worktree. Inspect ${actualCwd} and branch ${branch}; any partial worktree was retained for recovery.`); }
          refuse(program);
          actualCwd = await fs.realpath(actualCwd);
          try { await options.onWorktreeCreated?.({ sourceRoot: repo.root, cwd: actualCwd, branch, base }); }
          catch { throw new Error(`The new worktree at ${actualCwd} was kept. Its setup and cleanup record could not be saved.`); }
        }
        const context = { sourceRoot: repo.root, cwd: actualCwd, preferences, branch, isolated: preferences.workspaceMode === "worktree" };
        return { version: 1, ...context, instructions: instructionsFor(context) };
      });
    },
    async recordSession(input, inputIds) {
      const context = validate(contextSchema, input, "Git session context");
      const ids = validate(z.array(z.string().min(1).max(256).refine((value) => !/[\x00-\x1f\x7f]/.test(value))).min(1).max(8), inputIds, "Git session IDs");
      await mutate(async () => {
        const state = await readState();
        for (const id of ids) {
          const existing = own(state.sessions, id);
          if (existing && JSON.stringify(existing) !== JSON.stringify(context)) throw new Error("This session already has a different frozen Git workspace. Its settings were not replaced.");
        }
        for (const id of ids) Object.defineProperty(state.sessions, id, { value: context, enumerable: true, configurable: true, writable: true });
        await writeState(state);
      });
    },
    async restoreSession(inputIds, cwd) {
      const ids = validate(z.array(z.string().min(1).max(256).refine((value) => !/[\x00-\x1f\x7f]/.test(value))).max(8), inputIds, "Git session IDs");
      validate(cwdSchema, cwd, "session project path");
      const state = await readState();
      const contexts = ids.map((id) => own(state.sessions, id)).filter((context) => context !== undefined);
      if (!contexts.length) return null;
      const context = contexts[0];
      if (contexts.some((candidate) => JSON.stringify(candidate) !== JSON.stringify(context))) throw new Error("Conflicting saved Git session aliases. Refresh this session before resuming.");
      let canonical: string;
      try { canonical = await fs.realpath(cwd); }
      catch { throw new Error(`The frozen Git workspace is unavailable at ${context.cwd}. Restore it before resuming this session.`); }
      if (canonical !== context.cwd) throw new Error(`This session belongs to the frozen Git workspace at ${context.cwd}, not the selected directory.`);
      return context;
    },
  };
}
