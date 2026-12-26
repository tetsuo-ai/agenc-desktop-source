/** Project-scoped Desktop Git workflow. Guidance never grants tool permissions. */
export interface GitWorkflowPreferences {
  readonly version: 1;
  readonly workspaceMode: "current" | "worktree";
  /** Empty means the current committed HEAD. No implicit fetch is performed. */
  readonly baseRef: string;
  readonly branchPrefix: string;
  readonly commitStyle: "repository" | "conventional";
  readonly verificationCommands: readonly string[];
  readonly prMode: "draft" | "ready";
  readonly mergeMethod: "squash" | "merge" | "rebase";
}

/** The most local check commands one project can save. */
export const MAX_GIT_CHECK_COMMANDS = 8;

export const DEFAULT_GIT_WORKFLOW: GitWorkflowPreferences = {
  version: 1,
  workspaceMode: "current",
  baseRef: "",
  branchPrefix: "agenc/",
  commitStyle: "repository",
  verificationCommands: [],
  prMode: "draft",
  mergeMethod: "squash",
};

export interface GitProjectIdentity {
  readonly name: string;
  readonly email: string;
}

export interface GitWorkflowProject {
  readonly root: string;
  readonly branch: string;
  /** Null when the project's own git settings name a program, which counting would run. */
  readonly dirtyFiles: number | null;
  readonly branches: readonly string[];
  readonly remotes: readonly { readonly name: string; readonly url: string }[];
  readonly identity: GitProjectIdentity;
  readonly localIdentity: { readonly name: string | null; readonly email: string | null };
  readonly preferences: GitWorkflowPreferences;
  readonly configured: boolean;
  /** Optimistic write guard. Changes in another window must be refreshed. */
  readonly revision: string;
}

export interface SaveGitWorkflowRequest {
  readonly cwd: string;
  readonly expectedRevision: string;
  readonly preferences: GitWorkflowPreferences;
}

export interface SaveGitProjectIdentityRequest {
  readonly cwd: string;
  readonly expectedLocalIdentity: GitWorkflowProject["localIdentity"];
  /** Null explicitly removes these two project overrides, restoring inheritance. */
  readonly identity: GitProjectIdentity | null;
}

export interface GitWorkflowApi {
  readonly gitWorkflowGet: (cwd: string) => Promise<GitWorkflowProject>;
  readonly gitWorkflowSave: (request: SaveGitWorkflowRequest) => Promise<GitWorkflowProject>;
  readonly gitProjectIdentitySave: (request: SaveGitProjectIdentityRequest) => Promise<GitWorkflowProject>;
}

/** Frozen when a session starts and reused on cold resume. Not a global policy. */
export interface GitWorkflowSessionContext {
  readonly version: 1;
  readonly sourceRoot: string;
  readonly cwd: string;
  readonly instructions: string;
  readonly preferences: GitWorkflowPreferences;
  readonly branch: string;
  readonly isolated: boolean;
}

/** Main-process adapter; the bridge stays testable without Electron globals. */
export interface GitWorkflowSessionAdapter {
  /** `worktree` asks for a new worktree and branch for this chat, whatever the project's saved mode. */
  prepareSession(cwd: string, worktree?: import("./gitPanel").WorktreeRequest | null, checkOutsidePath?: (folder: string) => void): Promise<GitWorkflowSessionContext | null>;
  /** Whether prepareSession(cwd) would set anything up from saved settings; reads only, and says true when unsure. */
  hasSavedWorkflow?(cwd: string): Promise<boolean>;
  recordSession(context: GitWorkflowSessionContext, ids: readonly string[]): Promise<void>;
  restoreSession(ids: readonly string[], cwd: string): Promise<GitWorkflowSessionContext | null>;
}
