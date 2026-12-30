import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ConnectionPowerState } from "../../../../shared/connections.js";
import { cleanIpcError } from "../../settingsData.js";
import { settingAttrs, settingRows, useSettingReveal } from "../../settingsSearch.js";
import { SSH_ROWS, SshConnections } from "./SshConnections.js";
import { TELEGRAM_ROWS, TelegramSettings } from "./TelegramSettings.js";
import "./connections.css";

const OWN_ROWS = settingRows("connections", {
  keepAwake: { name: "Keep this computer awake", desc: "Prevent automatic sleep while Telegram agents are running and AgenC is open.", also: ["sleep"] },
});

/** Settings > Connections, for the settings search (settingsSearch.ts). */
export const CONNECTION_ROWS = { ...OWN_ROWS, ...TELEGRAM_ROWS, ...SSH_ROWS };

type ConnectionsTab = "this" | "ssh";

/** The tab that holds a row, so the settings search can open it there. */
function tabOf(key: string): ConnectionsTab | null {
  if (key === SSH_ROWS.ssh.key) return "ssh";
  return Object.values(CONNECTION_ROWS).some(row => row.key === key) ? "this" : null;
}

function Toggle({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: () => void }): ReactNode {
  return <button className={`switch ${checked ? "on" : ""}`} role="switch" aria-label={label} aria-checked={checked} disabled={disabled} type="button" onClick={onChange}><span className="knob" /></button>;
}

export function ConnectionsSettings({ projectCwd, onOpenSettings }: { projectCwd: string | null; onOpenSettings?: () => void }): ReactNode {
  const reveal = useSettingReveal();
  const revealTab = reveal === null ? null : tabOf(reveal.key);
  const [tab, setTab] = useState<string>(revealTab ?? "this");
  useEffect(() => { if (revealTab !== null) setTab(revealTab); }, [revealTab, reveal]);
  const [power, setPower] = useState<ConnectionPowerState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    void window.agenc.connectionPower().then(
      next => { if (mounted.current) setPower(next); },
      cause => { if (mounted.current) setError(cleanIpcError(cause)); },
    );
    return () => { mounted.current = false; };
  }, []);

  const toggleKeepAwake = async (): Promise<void> => {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const next = await window.agenc.setConnectionPower(!power?.keepAwake);
      if (mounted.current) setPower(next);
    } catch (cause) { if (mounted.current) setError(cleanIpcError(cause)); }
    finally { if (mounted.current) setBusy(false); }
  };

  return <section className="connections-settings" aria-label="Connections settings">
    <h1 className="settings-heading">Connections</h1>
    <div className="connections-tabs" role="tablist" aria-label="Connection type">
      {[ ["this", "Control this computer"], ["ssh", "SSH"] ].map(([id, label]) =>
        <button key={id} id={`connections-tab-${id}`} role="tab" aria-selected={tab === id} aria-controls={`connections-panel-${id}`} type="button" onClick={() => setTab(id!)}>{label}</button>)}
    </div>
    <div role="tabpanel" id={`connections-panel-${tab}`} aria-labelledby={`connections-tab-${tab}`}>
      {tab === "this" && <>
        <h2>Telegram agents</h2>
        <TelegramSettings projectCwd={projectCwd} onOpenSettings={onOpenSettings} />
        <h2>Other settings</h2>
        <div className="connections-card" {...settingAttrs(OWN_ROWS.keepAwake)}><div className="connections-row"><div><span>{OWN_ROWS.keepAwake.name}</span><p>{OWN_ROWS.keepAwake.desc}</p></div>
          <Toggle label="Keep this computer awake" checked={power?.keepAwake ?? false} disabled={busy || !power?.supported} onChange={() => void toggleKeepAwake()} /></div></div>
        <p className="connections-hint">On macOS, Linux and Windows 11, closing the window offers to keep AgenC running minimized or stop its Telegram agents. Quitting, shutting down or closing the lid can interrupt them. This controls AgenC, not the operating system desktop.</p>
      </>}
      {tab === "ssh" && <SshConnections />}
    </div>
    {error && <div className="connections-feedback is-error" role="alert">{error}</div>}
  </section>;
}
