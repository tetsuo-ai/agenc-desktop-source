/**
 * The workspace and git panel (behind AGENC_DESKTOP_TIMELINE=1): what a chat's
 * project holds, its uncommitted changes, and the three actions a person may
 * take on them (commit, push, open a pull request). Every action runs only on
 * the person's click; the main process does the git work with argument arrays.
 */

export type GitChangeKind = "added" | "modified" | "deleted" | "renamed" | "untracked" | "conflicted" | "typechange";

export interface GitChangedFile {
  /** Repository-relative path, forward slashes. */
  readonly path: string;
  /** The old path of a rename. */
  readonly from?: string;
  readonly kind: GitChangeKind;
  /** Null for binary files. */
  readonly added: number | null;
  readonly removed: number | null;
  /** The file has staged changes in the index. */
  readonly staged: boolean;
}

export interface GitPanelWorktree {
  readonly path: string;
  readonly branch: string | null;
  /** Made by AgenC for a chat (lives in AgenC's own worktree folder). */
  readonly ours: boolean;
  /** The checkout this panel is showing. */
  readonly current: boolean;
}

export interface GitPanelStatus {
  readonly cwd: string;
  /** Top of the checkout the chat runs in. */
  readonly root: string;
  /** The project's main checkout (differs from root inside a worktree). */
  readonly projectRoot: string;
  readonly projectName: string;
  /** Null on a detached HEAD. */
  readonly branch: string | null;
  /** Short commit id, null before the first commit. */
  readonly head: string | null;
  readonly headSubject: string | null;
  /** The chat runs in a worktree AgenC made for it. */
  readonly isolated: boolean;
  readonly upstream: string | null;
  readonly ahead: number;
  readonly behind: number;
  readonly remotes: readonly string[];
  readonly files: readonly GitChangedFile[];
  /** More files changed than the panel lists. */
  readonly truncated: boolean;
  readonly worktrees: readonly GitPanelWorktree[];
  readonly setup: GitSetupState;
}

export interface GitSetupState {
  /** Repository-relative path of the person's setup script, or null. */
  readonly script: string | null;
  /** The last run of it in this checkout, if any. */
  readonly run: GitSetupRun | null;
}

export interface GitSetupRun {
  readonly state: "running" | "passed" | "failed";
  readonly startedAt: string;
  readonly endedAt?: string;
  /** The last lines of its output, plain text. */
  readonly tail: string;
}

export interface GitFileDiff {
  readonly path: string;
  /** A unified diff of this file against HEAD, or "" when there is none to show. */
  readonly diff: string;
  readonly binary: boolean;
  readonly truncated: boolean;
}

export interface GitCommitRequest {
  readonly cwd: string;
  readonly paths: readonly string[];
  readonly message: string;
  /** Commit the reviewed index when the message was generated from it. */
  readonly stagedRevision?: string;
}

export interface GitMessageDraft {
  readonly message: string;
  readonly stagedRevision: string;
}

export type GitHistoryScope = "branch" | { readonly commit: string };

export interface GitComparison {
  readonly base: string;
  readonly tip: string;
  readonly label: string;
  readonly paths: readonly string[];
  readonly truncated: boolean;
}

export interface GitLogEntry {
  readonly id: string;
  readonly subject: string;
}

export interface GitActionResult {
  readonly ok: boolean;
  /** One plain sentence for the panel. */
  readonly message: string;
  readonly url?: string;
}

export interface GitHubCliReadiness {
  readonly installed: boolean;
  readonly signedIn: boolean;
  readonly account?: string;
  readonly message: string;
}

export type EditorId = "vscode" | "cursor" | "zed" | "xcode" | "intellij" | "sublime";

export interface EditorChoice {
  readonly id: EditorId;
  readonly label: string;
}

export interface CleanupCandidate {
  readonly path: string;
  readonly branch: string | null;
  readonly reason: "merged" | "old";
}

export interface CleanupKept {
  readonly path: string;
  readonly branch: string | null;
  readonly reason: "uncommitted" | "terminal" | "in-use" | "recent";
}

export interface CleanupPlan {
  readonly remove: readonly CleanupCandidate[];
  readonly keep: readonly CleanupKept[];
}

export interface CleanupResult {
  readonly removed: readonly string[];
  /** Branches kept because they hold commits merged nowhere. */
  readonly branchesKept: readonly string[];
  readonly failed: readonly string[];
}

/** Asked for when a chat starts: run it in a new worktree on a new branch. */
export interface WorktreeRequest {
  /** Only name a tree when the project's saved workspace mode creates one. */
  readonly ifConfigured?: true;
  /** The first message, used for a short readable branch name. */
  readonly hint?: string;
}

export interface GitPanelApi {
  readonly gitPanelStatus: (cwd: string) => Promise<GitPanelStatus>;
  readonly gitPanelDiff: (cwd: string, path: string) => Promise<GitFileDiff>;
  readonly gitPanelLog: (cwd: string, skip: number) => Promise<readonly GitLogEntry[]>;
  readonly gitPanelComparison: (cwd: string, scope: GitHistoryScope) => Promise<GitComparison>;
  readonly gitPanelHistoryDiff: (cwd: string, base: string, tip: string, path: string) => Promise<GitFileDiff>;
  readonly gitPanelGenerateMessage: (cwd: string) => Promise<GitMessageDraft>;
  readonly gitPanelCommit: (request: GitCommitRequest) => Promise<GitActionResult>;
  readonly gitPanelPush: (cwd: string) => Promise<GitActionResult>;
  readonly gitPanelGitHub: () => Promise<GitHubCliReadiness>;
  readonly gitPanelOpenPr: (cwd: string) => Promise<GitActionResult>;
  readonly gitPanelEditors: () => Promise<readonly EditorChoice[]>;
  readonly gitPanelOpenEditor: (cwd: string, editor: EditorId) => Promise<GitActionResult>;
  readonly gitPanelCleanupPlan: (cwd: string, keep: readonly string[]) => Promise<CleanupPlan>;
  readonly gitPanelCleanup: (cwd: string, keep: readonly string[], shown: readonly string[]) => Promise<CleanupResult>;
  readonly gitPanelSetupRun: (cwd: string) => Promise<GitSetupRun | null>;
  readonly gitPanelSetSetup: (cwd: string, script: string | null) => Promise<GitSetupState>;
}
