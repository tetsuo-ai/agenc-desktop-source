# Project Git workflow

Settings → Git configures a repository on this computer. Choosing a folder or
refreshing reads Git status, branches, remotes and identity without changing them.
Remote URL credentials are removed from the displayed status.

Use **Save workflow** to apply preferences to new Desktop sessions:

- Current folder leaves the checkout and branch unchanged.
- Isolated worktree creates a new branch from the selected locally available ref
  (or committed HEAD). Uncommitted source changes are not copied or discarded.
- Branch prefix names the unique branches created for isolated worktrees.
- Commit convention, local checks, PR state/base and merge method are passed as
  user-configured context to the agent. They are guidance, not enforced gates or
  permission to commit, publish, merge, force-push or discard changes.

Saving does not run verification commands, fetch branches or create a PR. The
existing session permission mode still controls tool actions. Explicit bypass
trust is applied to the actual session workspace, not the unused source checkout.

Preferences are shared across linked worktrees of the same repository. A session
keeps a frozen snapshot; reopening or automatically continuing a dead session
reuses its workspace and preferences, including any uncommitted work. Editing the
project settings does not retrofit them onto older sessions.

Project commit identity writes only `git config --local user.name` and
`user.email`. Choosing inheritance removes those two local overrides on save.
The separate global identity form retains its existing behavior. Another
window's changed preferences or identity must be refreshed before overwriting.

Desktop stores preferences and frozen session aliases in
`<Electron userData>/git-workflow/state.json`. Managed worktrees live under
`<Electron userData>/git-workflow/worktrees`. Worktrees and branches are not
automatically deleted, including after a failed session start. Review their
changes before manually removing them with Git. Damaged saved state surfaces an
error instead of silently disabling a configured worktree.

The project-settings IPC is restricted to the trusted native main frame. It is
not exposed as a remote-browser repository configuration API.

Implementation checks cover real temporary Git repositories, mocked daemon
transport, native Settings interaction with isolated profiles, typechecking and
Desktop/Remote builds. No provider request or hosted CI result is implied by
these local checks.
