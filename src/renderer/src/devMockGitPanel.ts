/**
 * The git panel in the browser preview (AGENC_DESKTOP_TIMELINE=1 as
 * ?timeline=1): a pretend project with a few changes, so the panel can be
 * designed and captured without a repository. Nothing here touches git.
 */
import type { GitPanelApi, GitPanelStatus, GitFileDiff } from "../../shared/gitPanel.js";

const DIFFS: Record<string, string> = {
  "src/auth/login.ts": [
    "diff --git a/src/auth/login.ts b/src/auth/login.ts",
    "--- a/src/auth/login.ts",
    "+++ b/src/auth/login.ts",
    "@@ -12,4 +12,6 @@ export async function login(request: Request) {",
    "   const session = await readSession(request);",
    "-  if (!session) return redirect(\"/login\");",
    "+  if (!session) {",
    "+    return redirect(`/login?next=${encodeURIComponent(request.url)}`);",
    "+  }",
    "   return session;",
    " }",
  ].join("\n"),
  "src/auth/redirect.test.ts": [
    "diff --git a/src/auth/redirect.test.ts b/src/auth/redirect.test.ts",
    "--- /dev/null",
    "+++ b/src/auth/redirect.test.ts",
    "@@ -0,0 +1,6 @@",
    "+import { login } from \"./login\";",
    "+",
    "+it(\"keeps the page the person asked for\", async () => {",
    "+  const response = await login(new Request(\"https://app.test/billing\"));",
    "+  expect(response.headers.get(\"location\")).toBe(\"/login?next=https%3A%2F%2Fapp.test%2Fbilling\");",
    "+});",
  ].join("\n"),
};

export function createMockGitPanel(): GitPanelApi {
  let committed = false;
  const status = (cwd: string): GitPanelStatus => ({
    cwd, root: cwd, projectRoot: "/Users/demo/code/storefront", projectName: "storefront",
    branch: "agenc/fix-login-redirect-3f2a1c", head: "3f2a1c9", headSubject: "Add the billing page",
    isolated: true, upstream: committed ? "origin/agenc/fix-login-redirect-3f2a1c" : null, ahead: 0, behind: 0,
    remotes: ["origin"], truncated: false,
    files: committed ? [] : [
      { path: "src/auth/login.ts", kind: "modified", added: 3, removed: 1, staged: true },
      { path: "src/auth/redirect.test.ts", kind: "untracked", added: 6, removed: 0, staged: false },
      { path: "docs/auth.md", kind: "modified", added: 4, removed: 2, staged: false },
      { path: "public/logo.png", kind: "modified", added: null, removed: null, staged: false },
    ],
    worktrees: [
      { path: "/Users/demo/code/storefront", branch: "main", ours: false, current: false },
      { path: cwd, branch: "agenc/fix-login-redirect-3f2a1c", ours: true, current: true },
      { path: "/tmp/agenc/worktrees/add-dark-mode-91be02", branch: "agenc/add-dark-mode-91be02", ours: true, current: false },
    ],
    setup: { script: "scripts/setup.sh", run: { state: "passed", startedAt: "2026-11-17T14:02:00Z", endedAt: "2026-11-17T14:02:41Z", tail: "added 412 packages in 39s\n" } },
  });
  return {
    gitPanelStatus: async (cwd) => status(cwd),
    gitPanelDiff: async (_cwd, path): Promise<GitFileDiff> => ({ path, diff: DIFFS[path] ?? "", binary: path.endsWith(".png"), truncated: false }),
    gitPanelLog: async (_cwd, skip) => skip ? [] : [{ id: "3f2a1c9".padEnd(40, "0"), subject: "Keep the return address" }],
    gitPanelComparison: async () => ({ base: "9c20b5a".padEnd(40, "0"), tip: "3f2a1c9".padEnd(40, "0"), label: "3f2a1c9", paths: Object.keys(DIFFS), truncated: false }),
    gitPanelHistoryDiff: async (_cwd, _base, _tip, path) => ({ path, diff: DIFFS[path] ?? "", binary: false, truncated: false }),
    gitPanelGenerateMessage: async () => ({ message: "Preserve the return address after login", stagedRevision: "fixture-index" }),
    gitPanelCommit: async (request) => { committed = true; return { ok: true, message: `Committed ${request.paths.length} files as 8d1e0b4.` }; },
    gitPanelPush: async () => ({ ok: true, message: "Pushed to origin." }),
    gitPanelGitHub: async () => ({ installed: true, signedIn: true, account: "demo", message: "Signed in to GitHub as demo." }),
    gitPanelOpenPr: async () => ({ ok: true, message: "Opened a draft pull request.", url: "https://github.com/demo/storefront/pull/42" }),
    gitPanelEditors: async () => [{ id: "vscode", label: "VS Code" }, { id: "cursor", label: "Cursor" }, { id: "zed", label: "Zed" }],
    gitPanelOpenEditor: async (_cwd, editor) => ({ ok: true, message: `Opened in ${editor}.` }),
    gitPanelCleanupPlan: async () => ({
      remove: [{ path: "/tmp/agenc/worktrees/add-dark-mode-91be02", branch: "agenc/add-dark-mode-91be02", reason: "merged" }],
      keep: [{ path: "/tmp/agenc/worktrees/fix-login-redirect-3f2a1c", branch: "agenc/fix-login-redirect-3f2a1c", reason: "in-use" }],
    }),
    gitPanelCleanup: async () => ({ removed: ["/tmp/agenc/worktrees/add-dark-mode-91be02"], branchesKept: [], failed: [] }),
    gitPanelSetupRun: async cwd => status(cwd).setup.run,
    gitPanelSetSetup: async (_cwd, script) => ({ script, run: null }),
  };
}
