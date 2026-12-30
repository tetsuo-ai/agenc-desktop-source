/**
 * New-session dialog: working directory (native folder picker), optional
 * model/provider override and the daemon permission mode.
 */

import { useId, useMemo, useState, type ReactNode } from "react";

import type {
  PermissionMode,
  ProviderInfo,
} from "../../../shared/types.js";
import { Select } from "./Select.js";
import { permissionOptionsFor } from "./SettingsView.js";
import { ModalOverlay } from "./ModalOverlay.js";

export interface NewSessionRequest {
  readonly cwd: string;
  readonly model: string;
  readonly provider: string;
  readonly permissionMode: PermissionMode;
}

export function NewSessionDialog({
  busy,
  error,
  defaultCwd,
  homeDir,
  providers,
  defaultProvider,
  defaultModel,
  initialProvider,
  onCancel,
  onCreate,
}: {
  readonly busy: boolean;
  readonly error: string | null;
  readonly defaultCwd: string;
  readonly homeDir: string;
  readonly providers: readonly ProviderInfo[];
  readonly defaultProvider: string | null;
  readonly defaultModel: string | null;
  readonly initialProvider: string;
  readonly onCancel: () => void;
  readonly onCreate: (request: NewSessionRequest) => void;
}): ReactNode {
  const [cwd, setCwd] = useState(defaultCwd);
  const [permissionMode, setPermissionMode] = useState<PermissionMode>("default");
  const [localError, setLocalError] = useState<string | null>(null);
  const [provider, setProvider] = useState(initialProvider);
  const [modelEdited, setModelEdited] = useState(false);
  const [customModel, setCustomModel] = useState("");
  const [restarting, setRestarting] = useState(false);
  const [restarted, setRestarted] = useState(false);
  // Unique per mounted dialog, so each label reaches its own input.
  const cwdId = useId();
  const modelId = useId();

  // Electron prefixes IPC errors with the remote method name; keep the meat.
  const shownError = (localError ?? error)?.replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    "",
  );
  const daemonStuck =
    shownError !== undefined && /timed out/i.test(shownError);

  const restartDaemon = async (): Promise<void> => {
    setRestarting(true);
    setRestarted(false);
    try {
      await window.agenc.restartDaemon();
      setRestarted(true);
    } catch (restartError) {
      setLocalError(
        restartError instanceof Error
          ? restartError.message
          : String(restartError),
      );
    } finally {
      setRestarting(false);
    }
  };

  const providerOptions = useMemo(() => {
    const options: { readonly value: string; readonly label: string }[] = [
      {
        value: "",
        label:
          defaultProvider !== null
            ? `daemon default (${defaultProvider}${defaultModel !== null ? ` · ${defaultModel}` : ""})`
            : "daemon default",
      },
    ];
    for (const entry of providers) {
      options.push({
        value: entry.name,
        label:
          entry.defaultModel !== null
            ? `${entry.name} · ${entry.defaultModel}`
            : entry.name,
      });
    }
    return options;
  }, [providers, defaultProvider, defaultModel]);

  const selectedProvider = providers.find((entry) => entry.name === provider);
  const effectiveModel = modelEdited
    ? customModel
    : (selectedProvider?.defaultModel ?? "");

  // The daemon's sandbox policy rejects the home directory as a workspace:
  // its Linux sandbox helper lives under ~/.local, and the helper must stay
  // outside the agent's writable workspace.
  const isHomeWorkspace =
    cwd.trim() === "~" ||
    cwd.trim().length > 0 &&
      (cwd.trim() === homeDir || cwd.trim() === `${homeDir}/`);

  const browse = async (): Promise<void> => {
    const picked = await window.agenc.pickDirectory();
    if (picked !== null) setCwd(picked);
  };

  const create = (): void => {
    if (isHomeWorkspace) {
      setLocalError(
        "The daemon rejects the home directory as a workspace: choose a project folder.",
      );
      return;
    }
    if (cwd.trim().length === 0) {
      setLocalError("A working directory is required: the daemon rejects relative paths.");
      return;
    }
    onCreate({
      cwd: cwd.trim(),
      model: effectiveModel.trim(),
      provider: provider.trim(),
      permissionMode,
    });
  };

  return (
    <ModalOverlay className="overlay">
      <div className="dialog">
        <h2>New session</h2>
        <p className="dialog-sub">
          Sessions run in the AgenC daemon; this window is just the harness.
        </p>
        <div className="field">
          <label htmlFor={cwdId}>Working directory</label>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              id={cwdId}
              type="text"
              value={cwd}
              placeholder="Choose a project directory…"
              onChange={(event) => setCwd(event.target.value)}
              style={{ flex: 1 }}
            />
            <button className="btn-secondary" onClick={() => void browse()}>
              Browse…
            </button>
          </div>
          {isHomeWorkspace && (
            <span className="field-warning">
              The home directory itself is rejected by the daemon's sandbox
              policy (its helper lives under ~/.local). Pick a project folder.
            </span>
          )}
        </div>
        <div className="field-row">
          <div className="field">
            <label>Provider</label>
            <Select
              ariaLabel="Provider"
              value={provider}
              options={providerOptions}
              onChange={(value) => {
                setProvider(value);
                setModelEdited(false);
                setCustomModel("");
              }}
            />
          </div>
          <div className="field">
            <label htmlFor={modelId}>Model</label>
            <input
              id={modelId}
              type="text"
              value={effectiveModel}
              placeholder={
                selectedProvider?.defaultModel ?? defaultModel ?? "provider default"
              }
              onChange={(event) => {
                setModelEdited(true);
                setCustomModel(event.target.value);
              }}
            />
          </div>
        </div>
        <div className="field">
          <label>Permission mode</label>
          <Select
            ariaLabel="Permission mode"
            value={permissionMode}
            options={[...permissionOptionsFor()]}
            onChange={(value) => setPermissionMode(value as PermissionMode)}
          />
        </div>
        {shownError !== undefined && (
          <p className="dialog-sub" style={{ color: "var(--err)" }}>
            {shownError}
            {daemonStuck &&
              " · the daemon looks stuck; restart it and try again"}
          </p>
        )}
        {restarted && (
          <p className="dialog-sub" style={{ color: "var(--ok)" }}>
            Daemon restarted, try creating the session again
          </p>
        )}
        <div className="dialog-actions">
          {daemonStuck && (
            <button
              className="btn-secondary"
              onClick={() => void restartDaemon()}
              disabled={restarting || busy}
            >
              {restarting ? "Restarting…" : "Restart daemon"}
            </button>
          )}
          <button className="btn-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn-primary" onClick={create} disabled={busy}>
            {busy ? "Creating…" : "Create session"}
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}
