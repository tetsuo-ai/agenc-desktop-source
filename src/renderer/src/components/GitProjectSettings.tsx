import { useEffect, useRef, useState, type ReactNode } from "react";
import { MAX_GIT_CHECK_COMMANDS, type GitWorkflowPreferences, type GitWorkflowProject } from "../../../shared/gitWorkflow.js";
import { cleanIpcError } from "../settingsData.js";
import { settingAttrs, settingRows, type SettingRow } from "../settingsSearch.js";
import { timelineEnabled } from "../timeline.js";
import { canSaveSetup, readSetupRow, savedSetupRow, UNREAD_SETUP_ROW } from "../worktreeSetupRow.js";
import { Select } from "./Select.js";
import "./git-workflow-settings.css";

/**
 * Settings > Git > Project settings, for the settings search
 * (settingsSearch.ts). A project's rows show once a repository is read, so
 * each one lands on the project's card until then.
 */
export const GIT_PROJECT_ROWS = settingRows("git", {
  project: { name: "Project settings", desc: "Choose a Git repository to configure its workflow and commit identity.", also: ["repository", "repo"] },
  workspace: { name: "Workspace", desc: "Keep this folder or create an isolated worktree and branch.", also: ["worktree"], under: "project" },
  setupScript: { name: "Worktree setup script", desc: "Runs in each new worktree before the chat starts. AgenC asks first when the project changed since you last let it run.", also: ["setup"], under: "project" },
  baseBranch: { name: "Base branch", desc: "Starting commit for worktrees and preferred PR target. Does not fetch.", under: "project" },
  branchPrefix: { name: "Branch prefix", desc: "Each worktree gets a unique branch with this prefix.", under: "project" },
  agentWorkflow: { name: "Agent workflow", desc: "Included in the agent's context for new sessions. These preferences do not grant permission to commit, push or merge.", also: ["save workflow"], under: "project" },
  commitStyle: { name: "Commit messages", also: ["conventional commits", "commit style"], under: "project" },
  checks: { name: "Local checks", desc: `Ask the agent to run these before a PR. One command per line, up to ${MAX_GIT_CHECK_COMMANDS}. Saving does not execute them.`, also: ["tests", "lint"], under: "project" },
  prMode: { name: "Pull requests", also: ["draft", "ready for review"], under: "project" },
  mergeMethod: { name: "Preferred merge method", also: ["squash", "rebase", "merge commit"], under: "project" },
  projectIdentity: { name: "Project commit identity", desc: "Only this repository. Does not change your global Git identity.", also: ["name", "email"], under: "project" },
});

/** A row of the project's settings: its own entry above, or a part of the card it sits in. */
function Row({ setting, title, description, children }: { setting?: SettingRow; title?: string; description?: string; children: ReactNode }): ReactNode {
  const text = description ?? setting?.desc;
  return <div className="setting-row" {...(setting === undefined ? {} : settingAttrs(setting))}><div className="setting-text"><div className="setting-title">{title ?? setting?.name}</div>
    {text && <div className="setting-desc">{text}</div>}</div><div className="setting-control">{children}</div></div>;
}

/** `reads` counts the project's refreshes: each one reads the script's state again. */
function WorktreeSetup({ cwd, reads }: { cwd: string; reads: number }): ReactNode {
  const [row, setRow] = useState(UNREAD_SETUP_ROW);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // A read that a save overtook is out of date.
  const latest = useRef(0);
  useEffect(() => {
    let active = true;
    const turn = ++latest.current;
    const current = (): boolean => active && turn === latest.current;
    window.agenc.gitPanelStatus(cwd).then(status => {
      if (!current()) return;
      setRow(before => readSetupRow(before, status.setup));
      setError("");
    }).catch(cause => { if (current()) setError(cleanIpcError(cause)); });
    return () => { active = false; };
  }, [cwd, reads]);
  async function save() {
    latest.current += 1;
    setSaving(true);
    setError("");
    try {
      setRow(savedSetupRow(await window.agenc.gitPanelSetSetup(cwd, row.draft.trim() || null)));
    } catch (cause) { setError(cleanIpcError(cause)); }
    finally { setSaving(false); }
  }
  return <Row setting={GIT_PROJECT_ROWS.setupScript}>
    <div className="git-project-controls">
      <input type="text" aria-label="Setup script path" placeholder="scripts/setup.sh" spellCheck={false}
        disabled={row.saved === null || saving} value={row.draft} onChange={event => { const draft = event.target.value; setRow(before => ({ ...before, draft })); }} />
      <button className="btn-secondary" disabled={saving || !canSaveSetup(row)} onClick={() => void save()}>Save</button>
    </div>
    {error && <span role="alert">{error}</span>}
  </Row>;
}

function ProjectEditor({ cwd, chooseProject, selectionError }: { cwd: string; chooseProject: ReactNode; selectionError: string }): ReactNode {
  const [project, setProject] = useState<GitWorkflowProject | null>(null);
  const [draft, setDraft] = useState<GitWorkflowPreferences | null>(null);
  const [checks, setChecks] = useState("");
  const [identity, setIdentity] = useState({ name: "", email: "" });
  const [override, setOverride] = useState(false);
  const [busy, setBusy] = useState(true);
  const [reads, setReads] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const mounted = useRef(false), operation = useRef(false), workflowEdited = useRef(false), identityEdited = useRef(false);
  const baseline = useRef<GitWorkflowProject | null>(null);
  const accept = (actual: GitWorkflowProject): void => {
    const previous = baseline.current;
    baseline.current = actual;
    setProject(actual);
    if (!workflowEdited.current) { setDraft(actual.preferences); setChecks(actual.preferences.verificationCommands.join("\n")); }
    else if (previous) {
      // Refresh adopts external edits to untouched fields, retaining only this
      // window's own draft changes before advancing the optimistic revision.
      setDraft(current => current ? Object.fromEntries(Object.entries(actual.preferences).map(([key, value]) => {
        const field = key as keyof GitWorkflowPreferences;
        return [key, JSON.stringify(current[field]) === JSON.stringify(previous.preferences[field]) ? value : current[field]];
      })) as unknown as GitWorkflowPreferences : actual.preferences);
      setChecks(current => current === previous.preferences.verificationCommands.join("\n") ? actual.preferences.verificationCommands.join("\n") : current);
    }
    if (!identityEdited.current) {
      setOverride(actual.localIdentity.name !== null || actual.localIdentity.email !== null); setIdentity(actual.identity);
    } else if (previous) {
      setIdentity(current => ({
        name: current.name === previous.identity.name ? actual.identity.name : current.name,
        email: current.email === previous.identity.email ? actual.identity.email : current.email,
      }));
      const wasOverride = previous.localIdentity.name !== null || previous.localIdentity.email !== null;
      setOverride(current => current === wasOverride ? actual.localIdentity.name !== null || actual.localIdentity.email !== null : current);
    }
  };
  const run = async (action: () => Promise<GitWorkflowProject>, success = ""): Promise<void> => {
    if (operation.current) return;
    operation.current = true; setBusy(true); setError(""); setNotice("");
    try { const actual = await action(); if (mounted.current) { accept(actual); setNotice(success); } }
    catch (cause) { if (mounted.current) setError(cleanIpcError(cause)); }
    finally { operation.current = false; if (mounted.current) setBusy(false); }
  };
  useEffect(() => {
    mounted.current = true; void run(() => window.agenc.gitWorkflowGet(cwd));
    return () => { mounted.current = false; };
    // The parent keys this editor by cwd, isolating requests and drafts per project.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const change = <K extends keyof GitWorkflowPreferences>(key: K, value: GitWorkflowPreferences[K]): void => {
    workflowEdited.current = true; setNotice(""); setDraft(current => current ? { ...current, [key]: value } : current);
  };
  const commands = checks.split("\n").map(line => line.trim()).filter(Boolean);
  const invalidChecks = commands.length > MAX_GIT_CHECK_COMMANDS || commands.some(line => line.length > 500);
  const saveWorkflow = (): void => {
    if (!project || !draft || invalidChecks) return;
    void run(async () => {
      const actual = await window.agenc.gitWorkflowSave({ cwd, expectedRevision: project.revision, preferences: { ...draft, verificationCommands: commands } });
      workflowEdited.current = false; return actual;
    }, "Saved for new Desktop sessions. No commands were run.");
  };
  const saveIdentity = (): void => {
    if (!project) return;
    void run(async () => {
      const actual = await window.agenc.gitProjectIdentitySave({ cwd, expectedLocalIdentity: project.localIdentity,
        identity: override ? { name: identity.name.trim(), email: identity.email.trim() } : null });
      identityEdited.current = false; return actual;
    }, "Project identity saved and verified.");
  };
  const refs = project ? Array.from(new Set([...(draft?.baseRef ? [draft.baseRef] : []), ...project.branches])) : [];
  const select = <K extends keyof GitWorkflowPreferences>(key: K, label: string, options: readonly { value: string; label: string }[]): ReactNode =>
    <Select ariaLabel={label} value={String(draft?.[key] ?? "")} options={options} onChange={value => change(key, value as GitWorkflowPreferences[K])} />;
  return <div className="git-project-editor">
    <div className="settings-group git-project-card" {...settingAttrs(GIT_PROJECT_ROWS.project)}>
      <Row title={(project?.root ?? cwd).split(/[\\/]/).filter(Boolean).pop() ?? "Repository"}
        description={project ? `${project.branch || "Detached HEAD"} · ${project.dirtyFiles === null ? "Changes not counted, its git settings name a program" : project.dirtyFiles === 0 ? "Working tree clean" : `${project.dirtyFiles} changed files`}` : busy ? "Reading repository…" : "Could not read this folder as a Git repository."}>
        <div className="git-project-controls">{chooseProject}
          <button className="btn-secondary" disabled={busy} onClick={() => { setReads(count => count + 1); void run(() => window.agenc.gitWorkflowGet(cwd)); }}>Refresh project</button>
        </div>
      </Row>
      <div className="git-project-location setting-desc" title={project?.root ?? cwd}>{project?.root ?? cwd}</div>
      {project && project.remotes.length > 0 && <div className="git-project-remotes">{project.remotes.map(remote =>
        <div key={`${remote.name}:${remote.url}`}><span>{remote.name}</span><span title={remote.url}>{remote.url}</span></div>)}</div>}
      {selectionError && <p role="alert" className="git-project-feedback">{selectionError}</p>}
      {error && <div className="git-project-feedback git-project-error" role="alert">
        <p>{project ? "The changes could not be confirmed. Refresh the project and try again." : "Choose a folder containing a Git repository, or refresh if its access has changed."}</p>
        <details><summary>Details</summary><p>{error}</p></details>
      </div>}
    </div>
    {notice && <p className="git-project-feedback setting-desc" role="status">{notice}</p>}
    {project && draft && <>
      <div className="settings-group-label">New sessions</div>
      <fieldset className="settings-group git-workflow-fields" disabled={busy}>
        <Row setting={GIT_PROJECT_ROWS.workspace}>
          {select("workspaceMode", "Git workspace", [{ value: "current", label: "Current folder" }, { value: "worktree", label: "Isolated worktree" }])}
        </Row>
        {timelineEnabled() && <WorktreeSetup cwd={cwd} reads={reads} />}
        <Row setting={GIT_PROJECT_ROWS.baseBranch}>
          {select("baseRef", "Git base branch", [{ value: "", label: "Current commit (HEAD)" }, ...refs.map(ref => ({ value: ref, label: ref }))])}
        </Row>
        <Row setting={GIT_PROJECT_ROWS.branchPrefix}>
          <input type="text" aria-label="Git branch prefix" value={draft.branchPrefix} maxLength={100} spellCheck={false} onChange={event => change("branchPrefix", event.target.value)} />
        </Row>
      </fieldset>
      <div className="settings-group-label">{GIT_PROJECT_ROWS.agentWorkflow.name}</div>
      <p className="setting-desc git-workflow-hint">{GIT_PROJECT_ROWS.agentWorkflow.desc}</p>
      <fieldset className="settings-group git-workflow-fields" disabled={busy} {...settingAttrs(GIT_PROJECT_ROWS.agentWorkflow)}>
        <Row setting={GIT_PROJECT_ROWS.commitStyle}>{select("commitStyle", "Git commit style", [{ value: "repository", label: "Repository convention" }, { value: "conventional", label: "Conventional commits" }])}</Row>
        <div className="setting-row git-workflow-checks" {...settingAttrs(GIT_PROJECT_ROWS.checks)}><label className="setting-text" htmlFor="git-local-checks">
          <span className="setting-title">{GIT_PROJECT_ROWS.checks.name}</span><span className="setting-desc">{GIT_PROJECT_ROWS.checks.desc}</span>
        </label><textarea id="git-local-checks" aria-label="Git local checks" aria-describedby="git-local-checks-count" rows={3} spellCheck={false} value={checks}
          placeholder={"npm run typecheck\nnpm test"} onChange={event => { workflowEdited.current = true; setChecks(event.target.value); setNotice(""); }} />
          <span id="git-local-checks-count" className="setting-desc">{commands.length} of {MAX_GIT_CHECK_COMMANDS} commands</span>
          {invalidChecks && <span role="alert" className="setting-desc">Use up to {MAX_GIT_CHECK_COMMANDS} commands, at most 500 characters each.</span>}
        </div>
        <Row setting={GIT_PROJECT_ROWS.prMode}>{select("prMode", "Git pull request mode", [{ value: "draft", label: "Draft" }, { value: "ready", label: "Ready for review" }])}</Row>
        <Row setting={GIT_PROJECT_ROWS.mergeMethod}>{select("mergeMethod", "Git merge method", [{ value: "squash", label: "Squash" }, { value: "merge", label: "Merge commit" }, { value: "rebase", label: "Rebase" }])}</Row>
        <Row title="Save project workflow" description="Existing sessions keep the settings they started with.">
          <button className="btn-primary" disabled={busy || invalidChecks || !draft.branchPrefix.trim() || (!workflowEdited.current && project.configured)} onClick={saveWorkflow}>Save workflow</button>
        </Row>
      </fieldset>
      <div className="settings-group-label">{GIT_PROJECT_ROWS.projectIdentity.name}</div>
      <fieldset className="settings-group git-workflow-fields" disabled={busy} {...settingAttrs(GIT_PROJECT_ROWS.projectIdentity)}>
        <Row title="Identity" description="Only this repository. Does not change your global Git identity.">
          <Select ariaLabel="Git project identity" value={override ? "project" : "inherit"} options={[{ value: "inherit", label: "Inherit Git identity" }, { value: "project", label: "Project override" }]}
            onChange={value => { identityEdited.current = true; setOverride(value === "project"); setNotice(""); }} />
        </Row>
        {override ? (["name", "email"] as const).map(key => <Row key={key} title={key === "name" ? "Name" : "Email"}>
          <input type="text" aria-label={`Project Git ${key}`} value={identity[key]} maxLength={500} onChange={event => {
            identityEdited.current = true; setIdentity(current => ({ ...current, [key]: event.target.value })); setNotice("");
          }} />
        </Row>) : <div className="git-project-location setting-desc">Current identity: {project.identity.name || "Name not set"} · {project.identity.email || "Email not set"}</div>}
        <Row title="Save project identity" description={override ? "Writes name and email to local Git config." : "Removes local name and email overrides on save."}>
          <button className="btn-secondary" disabled={!identityEdited.current || (override && (!identity.name.trim() || !identity.email.trim()))} onClick={saveIdentity}>Save project identity</button>
        </Row>
      </fieldset>
    </>}
  </div>;
}

export function GitProjectSettings({ projectCwd }: { projectCwd?: string | null }): ReactNode {
  const [chosen, setChosen] = useState<string | null>(null), [picking, setPicking] = useState(false), [error, setError] = useState("");
  const cwd = chosen ?? projectCwd;
  if (window.agenc.platform === "browser" || typeof window.agenc.gitWorkflowGet !== "function") return null;
  const pick = async (): Promise<void> => {
    if (picking) return;
    setPicking(true); setError("");
    try { const selected = await window.agenc.pickDirectory(); if (selected) setChosen(selected); }
    catch (cause) { setError(cleanIpcError(cause)); }
    finally { setPicking(false); }
  };
  const chooseProject = <button className="btn-secondary" disabled={picking} onClick={() => void pick()}>Choose project</button>;
  return <section className="git-project-settings" aria-label="Project Git settings">
    <div className="git-project-heading"><div className="settings-group-label">Project settings</div></div>
    {cwd ? <ProjectEditor key={cwd} cwd={cwd} chooseProject={chooseProject} selectionError={error} /> :
      <div className="settings-group git-project-card git-project-empty" {...settingAttrs(GIT_PROJECT_ROWS.project)}>
        <Row title="No repository selected" description="Choose a Git repository to configure its workflow and commit identity.">{chooseProject}</Row>
        {error && <p role="alert" className="git-project-feedback">{error}</p>}
      </div>}
  </section>;
}
