import { useState } from "react";
import { DSH_SIGN_IN } from "../../../shared/outsideAgents.js";
import { settingAttrs, settingRows } from "../settingsSearch.js";
import { timelineEnabled } from "../timeline.js";
import { invalidateAgentList, useOutsideAgents } from "./AgentPicker.js";

/** Settings > General > ACP agents, for the settings search (settingsSearch.ts). */
export const ACP_AGENT_ROWS = settingRows("general", {
  acpAgents: { name: "ACP agents", desc: "Add an agent by its name and the command that starts it.", also: ["agent client protocol", "custom agent", "outside agents", "DeepSeek Harness", "dsh"] },
});

export function CustomAgentSettings() {
  const state = useOutsideAgents(timelineEnabled());
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  if (!state?.enabled) return typeof window !== "undefined" && window.agenc?.platform === "win32"
    ? <p className="setting-desc" {...settingAttrs(ACP_AGENT_ROWS.acpAgents)}>Claude Code, Codex and other coding agents cannot be connected on Windows yet.</p>
    : null;
  const dsh = state.agents.find(agent => agent.id === "dsh");
  return <>
    <div className="settings-group-label">{ACP_AGENT_ROWS.acpAgents.name}</div>
    <div className="settings-group" {...settingAttrs(ACP_AGENT_ROWS.acpAgents)}>
      {dsh && <div className="setting-row">
        <div>
          <div className="setting-title">{dsh.label}</div>
          <div className="setting-desc">{dsh.installed
            ? "Choose it from the Agent menu in a chat. It uses your dsh login."
            : "Install @deepseek-ai/dsh with Node 24.22.3 (24.x) or 26.13.1 and up. " + DSH_SIGN_IN}</div>
        </div>
      </div>}
      {state.agents.filter(agent => agent.id.startsWith("acp:")).map(agent =>
        <div className="setting-row" key={agent.id}><span className="setting-title">{agent.label}</span></div>)}
      <form className="custom-agent-form setting-cwd setting-control" onSubmit={event => {
        event.preventDefault();
        setSaving(true);
        setError("");
        void window.agenc.addAcpAgent(name, command).then(result => {
          if (!result.ok) { setError(result.message); return; }
          setName(""); setCommand(""); invalidateAgentList();
        }).catch((cause: Error) => setError(cause.message)).finally(() => setSaving(false));
      }}>
        <input type="text" aria-label="Agent name" placeholder="Name" value={name} maxLength={48} onChange={e => { setName(e.target.value); setError(""); }} />
        <input type="text" aria-label="ACP command" placeholder="Command" value={command} maxLength={2048} onChange={e => { setCommand(e.target.value); setError(""); }} />
        <button className="btn-secondary" disabled={saving || !name.trim() || !command.trim()}>Add agent</button>
      </form>
      {error && <div role="alert" className="settings-feedback is-error">{error}</div>}
    </div>
  </>;
}
