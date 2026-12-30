import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { settingAttrs, settingRows } from "../settingsSearch.js";
import { GitProjectSettings } from "./GitProjectSettings.js";
import "./git-settings.css";

/** Settings > Git, for the settings search (settingsSearch.ts). Project settings are in GitProjectSettings.tsx. */
export const GIT_ROWS = settingRows("git", {
  github: { name: "GitHub account", desc: "Connect the GitHub CLI with a personal access token.", also: ["gh", "token", "sign in"] },
  identity: { name: "Default commit identity", desc: "Applies to Git outside AgenC too. A project can override it.", also: ["name", "email", "author"] },
});

import {
  cleanIpcError,
  gitSettingsFreshness,
  refreshGitHubData,
  refreshGitIdentityData,
  settingsCache,
  type GitIdentity,
} from "../settingsData.js";

const MISSING_IDENTITY = "Enter both a name and an email. Saving does not remove Git identity values.";

function GitRow({ title, description, children }: {
  readonly title: string;
  readonly description: string;
  readonly children?: ReactNode;
}): ReactNode {
  return <div className="setting-row">
    <div className="setting-text">
      <div className="setting-title">{title}</div>
      <div className="setting-desc">{description}</div>
    </div>
    {children !== undefined && <div className="setting-control">{children}</div>}
  </div>;
}

export function GitSettings({ onSignIn, projectCwd }: { readonly onSignIn: () => void; readonly projectCwd?: string | null }): ReactNode {
  // Decided once per visit; whatever the cache holds shows at once.
  const [freshness] = useState(() => gitSettingsFreshness());
  const [identity, setIdentity] = useState<GitIdentity | null>(settingsCache.git);
  const [draft, setDraft] = useState<GitIdentity | null>(settingsCache.git);
  const [identityError, setIdentityError] = useState<string | null>(settingsCache.gitError);
  // Busy for Refresh, and for a first load that has nothing to show yet.
  const [refreshing, setRefreshing] = useState(freshness === "empty");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [, render] = useState(0);
  const baseline = useRef(identity);
  const mounted = useRef(false);
  const operation = useRef<"refresh" | "save" | null>(null);
  /** The visit's background read, with no busy state. Refresh joins it; Save waits for it. */
  const quietRead = useRef<Promise<void> | null>(null);
  const id = useId();
  const nameInput = useRef<HTMLInputElement>(null);

  const acceptIdentity = (actual: GitIdentity, replaceDraft = false): void => {
    if (!mounted.current) return;
    const previous = baseline.current;
    baseline.current = actual;
    setIdentity(actual);
    setDraft((current) => ({
      name: !replaceDraft && current !== null && current.name !== previous?.name ? current.name : actual.name,
      email: !replaceDraft && current !== null && current.email !== previous?.email ? current.email : actual.email,
    }));
    setIdentityError(null);
  };

  const read = async (): Promise<void> => {
    try {
      await Promise.all([
        refreshGitHubData(),
        refreshGitIdentityData().then((actual) => acceptIdentity(actual)).catch((error: unknown) => {
          if (mounted.current) setIdentityError(cleanIpcError(error));
        }),
      ]);
    } finally {
      if (mounted.current) render((value) => value + 1);
    }
  };

  const refresh = async (): Promise<void> => {
    if (operation.current !== null) return;
    operation.current = "refresh";
    setRefreshing(true);
    setSaved(false);
    try {
      // A background read already under way answers this click as well.
      await (quietRead.current ?? read());
    } finally {
      operation.current = null;
      if (mounted.current) setRefreshing(false);
    }
  };

  useEffect(() => {
    mounted.current = true;
    // Only a first load with nothing to show is busy. A cache older than
    // GIT_STATUS_FRESH_MS is read again behind what it shows; a fresh one is
    // not read at all. Refresh always reads, for changes made outside AgenC.
    if (freshness === "empty") void refresh();
    else if (freshness === "stale" && quietRead.current === null) {
      const flight: Promise<void> = read().finally(() => {
        if (quietRead.current === flight) quietRead.current = null;
      });
      quietRead.current = flight;
    }
    return () => { mounted.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async (): Promise<void> => {
    if (operation.current !== null || draft === null) return;
    const requested = { name: draft.name.trim(), email: draft.email.trim() };
    setSaved(false);
    if (requested.name.length === 0 || requested.email.length === 0) {
      setIdentityError(MISSING_IDENTITY);
      return;
    }
    operation.current = "save";
    setSaving(true);
    setIdentityError(null);
    try {
      // A background read that lands after this save's readback would show
      // the old values again, so it finishes first.
      await quietRead.current;
      await window.agenc.gitConfigSet(requested.name, requested.email);
      const actual = await refreshGitIdentityData();
      acceptIdentity(actual, true);
      if (mounted.current) {
        if (actual.name === requested.name && actual.email === requested.email) setSaved(true);
        else setIdentityError("Git returned different identity values. Review them before saving again.");
      }
    } catch (error) {
      if (mounted.current) setIdentityError(`Save could not be confirmed. Some values may have changed. ${cleanIpcError(error)} Refresh to check.`);
    } finally {
      operation.current = null;
      if (mounted.current) setSaving(false);
    }
  };

  const github = settingsCache.github;
  const githubError = settingsCache.githubError;
  const account = githubError === null ? github?.account : undefined;
  const githubTitle = githubError !== null ? "GitHub status unavailable"
    : github === null ? (refreshing ? "Checking GitHub…" : "GitHub status unavailable")
      : !github.installed ? "GitHub CLI not found"
        : account !== undefined ? `Signed in as ${account}` : "Not signed in";
  const githubDescription = githubError ?? (account !== undefined
    ? "Access follows your GitHub account and token permissions." : github?.detail?.trim() || (
    github?.installed === false ? "Install gh, then refresh."
      : "Connect the GitHub CLI with a personal access token."
  ));
  const dirty = draft !== null && (draft.name !== identity?.name || draft.email !== identity?.email);
  const change = (key: keyof GitIdentity, value: string): void => {
    setDraft((current) => ({ name: current?.name ?? "", email: current?.email ?? "", [key]: value }));
    setSaved(false);
  };
  /** Back to what Git last reported. A failed save or read stays reported. */
  const discard = (): void => {
    setDraft(identity);
    setIdentityError((current) => current === MISSING_IDENTITY ? null : current);
    // This button goes away with the edits.
    nameInput.current?.focus();
  };

  return <section className="git-settings" aria-labelledby={`${id}-heading`}>
    <h1 id={`${id}-heading`} className="settings-heading">Git</h1>
    <div className="settings-group-label">GitHub</div>
    <div className="settings-group git-account-card" {...settingAttrs(GIT_ROWS.github)}>
      <GitRow title={githubTitle} description={githubDescription}>
        <div className="git-account-actions">
          <button className="btn-secondary" type="button" onClick={() => void refresh()} disabled={refreshing || saving}>
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
          {github?.installed === true && <button className="btn-secondary" type="button"
            disabled={refreshing || saving} onClick={onSignIn}>
            {account !== undefined ? "Switch token" : "Sign in"}
          </button>}
        </div>
      </GitRow>
      <div className="git-card-footer">
        <span className="setting-desc">Control which repositories your token can access.</span>
        <a className="git-settings-link" href="https://github.com/settings/tokens"
          target="_blank" rel="noreferrer noopener">Manage access tokens</a>
      </div>
      {githubError !== null && <div className="git-card-feedback" role="alert"><span className="setting-desc">Refresh to retry the GitHub check.</span></div>}
    </div>

    <div className="settings-group-label">{GIT_ROWS.identity.name}</div>
    <form className="settings-group git-identity-card" {...settingAttrs(GIT_ROWS.identity)} onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <div className="git-identity-fields">
        <label htmlFor={`${id}-name`}><span className="setting-title">Name</span>
          <span className="setting-control"><input ref={nameInput} id={`${id}-name`} aria-label="Git name" type="text" value={draft?.name ?? ""}
            placeholder={identity === null && refreshing ? "Loading…" : "Not set"}
            disabled={saving || identity === null} onChange={(event) => change("name", event.target.value)} /></span>
        </label>
        <label htmlFor={`${id}-email`}><span className="setting-title">Email</span>
          <span className="setting-control"><input id={`${id}-email`} aria-label="Git email" type="text" value={draft?.email ?? ""} spellCheck={false}
            placeholder={identity === null && refreshing ? "Loading…" : "Not set"}
            disabled={saving || identity === null} onChange={(event) => change("email", event.target.value)} /></span>
        </label>
      </div>
      {identityError !== null && <div className="git-card-feedback" role="alert"><span className="setting-desc">{identityError}</span></div>}
      <div className="git-card-footer">
        <span className="setting-desc" role={saved ? "status" : undefined}>{saved ? "Identity saved and verified." : "Applies to Git outside AgenC too. A project can override it."}</span>
        {identity !== null && dirty && <button className="btn-secondary" type="button"
          disabled={refreshing || saving} onClick={discard}>Discard edits</button>}
        <button className="btn-primary" type="submit" disabled={identity === null || !dirty || refreshing || saving}>
          {saving ? "Saving…" : saved ? "Saved" : "Save"}
        </button>
      </div>
    </form>
    <GitProjectSettings projectCwd={projectCwd} />
  </section>;
}
