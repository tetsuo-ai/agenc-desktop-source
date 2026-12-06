import { useRef, useState, type ReactNode } from "react";
import type { StateSnapshot } from "../../../shared/types.js";
import { cleanIpcError } from "../settingsData.js";
import { settingAttrs, settingRows, type SettingRow } from "../settingsSearch.js";
import "./advanced-settings.css";

/** Settings > Advanced, for the settings search (settingsSearch.ts). */
export const ADVANCED_ROWS = settingRows("advanced", {
  config: { name: "config.toml", desc: "Open, validate or reload the Core configuration.", also: ["configuration", "settings file"] },
  dataFolder: { name: "Data folder", desc: "Where AgenC keeps its data on this computer.", also: ["agenc home"] },
  plugins: { name: "MCP & plugins", desc: "Manage MCPs and plugins.", also: ["mcp servers", "extensions"] },
  project: { name: "Project", desc: "The folder of the current project.", also: ["project folder"] },
  connection: { name: "Connection", desc: "The daemon's socket and whether AgenC is connected to it.", also: ["daemon", "reconnect"] },
});

type Feedback = { readonly text: string; readonly error: boolean };

function CompactRow({ setting, detail, children }: {
  readonly setting: SettingRow;
  readonly detail?: string;
  readonly children: ReactNode;
}): ReactNode {
  return <div className="advanced-row" {...settingAttrs(setting)}>
    <div className="advanced-label">
      <span>{setting.name}</span>
      {detail && <span className="advanced-detail" title={detail}>{detail}</span>}
    </div>
    <div className="advanced-actions">{children}</div>
  </div>;
}

export function AdvancedSettings({ snapshot, projectCwd, onOpenPlugins, onReconnect, onReloadDaemon }: {
  readonly snapshot: StateSnapshot;
  readonly projectCwd: string | null;
  readonly onOpenPlugins: () => void;
  readonly onReconnect: () => Promise<void>;
  readonly onReloadDaemon: () => Promise<void>;
}): ReactNode {
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const connected = snapshot.status === "connected";
  const status = connected ? "Connected" : snapshot.status === "connecting" ? "Connecting…" : "Disconnected";

  const act = async (name: string, operation: () => Promise<unknown>, success: string): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(name);
    setFeedback(null);
    try {
      await operation();
      setFeedback({ text: success, error: false });
    } catch (error) {
      setFeedback({ text: cleanIpcError(error), error: true });
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  };
  const button = (label: string, name: string, description: string, operation: () => Promise<unknown>, success: string, disabled = false): ReactNode => (
    <button type="button" aria-label={description} title={description} disabled={busy !== null || disabled} onClick={() => void act(name, operation, success)}>
      {busy === name ? `${label}…` : label}
    </button>
  );
  // The sandboxed renderer gets no clipboard-write permission for
  // navigator.clipboard ("Write permission denied"); the preload clipboard
  // is the one every other Copy button in the app uses.
  const folderActions = (path: string, kind: string, open: () => Promise<void>): ReactNode => <>
    {button("Copy", `copy-${kind}`, `Copy ${kind} folder path`, () => window.agenc.clipboardWrite(path), "Path copied")}
    {button("Open", `open-${kind}`, `Open ${kind} folder`, open, "Folder opened")}
  </>;

  return <section className="advanced-settings" aria-label="Advanced settings" aria-busy={busy !== null}>
    <h1 className="settings-heading">Advanced</h1>
    <div className="advanced-card">
      <CompactRow setting={ADVANCED_ROWS.config}>
        {button("Open", "open-config", "Open config.toml", () => window.agenc.openConfigFile(), "Config opened")}
        {button("Validate", "validate", "Validate Core configuration", async () => {
          const result = await window.agenc.validateConfig();
          if (!result.valid) throw new Error(result.errors.join(" · ") || "Invalid configuration");
        }, "Configuration valid")}
        {button("Reload", "reload", "Reload daemon configuration", onReloadDaemon, "Applied", !connected)}
      </CompactRow>
      <CompactRow setting={ADVANCED_ROWS.dataFolder} detail={snapshot.agencHome}>
        {folderActions(snapshot.agencHome, "data", () => window.agenc.openConfigFolder())}
      </CompactRow>
      <CompactRow setting={ADVANCED_ROWS.plugins}>
        <button type="button" aria-label="Manage MCPs and plugins" title="Manage MCPs and plugins" disabled={busy !== null} onClick={onOpenPlugins}>Manage</button>
      </CompactRow>
      {projectCwd && <CompactRow setting={ADVANCED_ROWS.project} detail={projectCwd}>
        {folderActions(projectCwd, "project", () => window.agenc.revealFolder(projectCwd))}
      </CompactRow>}
    </div>

    <h2>Daemon</h2>
    <div className="advanced-card">
      <CompactRow setting={ADVANCED_ROWS.connection} detail={snapshot.socketPath}>
        <span className="advanced-connection" title={snapshot.statusDetail ?? status}>
          <span className={`status-dot ${snapshot.status}`} aria-hidden="true" />{status}
        </span>
        {button("Reconnect", "reconnect", "Reconnect to daemon", onReconnect, "Reconnect requested", snapshot.status === "connecting")}
      </CompactRow>
    </div>
    <div className={`advanced-feedback${feedback?.error ? " is-error" : ""}`} role="status" aria-live="polite" aria-atomic="true" title={feedback?.text}>
      {feedback?.text ?? ""}
    </div>
  </section>;
}
