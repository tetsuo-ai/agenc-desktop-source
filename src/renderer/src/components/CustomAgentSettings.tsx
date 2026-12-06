import { useState } from "react";
import { settingAttrs, settingRows } from "../settingsSearch.js";
import { timelineEnabled } from "../timeline.js";
import { invalidateAgentList, useOutsideAgents } from "./AgentPicker.js";

/** Settings > General > ACP agents, for the settings search (settingsSearch.ts). */
export const ACP_AGENT_ROWS = settingRows("general", {
  acpAgents: { name: "ACP agents", desc: "Add an agent by its name and the command that starts it.", also: ["agent client protocol", "custom agent", "outside agents"] },
});

export function CustomAgentSettings() {
  const state = useOutsideAgents(timelineEnabled());
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  if (!state?.enabled) return null;
  return <>
    <div className="settings-group-label">{ACP_AGENT_ROWS.acpAgents.name}</div>
    <div className="settings-group" {...settingAttrs(ACP_AGENT_ROWS.acpAgents)}>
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
        <input type="text" aria-label="Agent name" placeholder="Name" value={name} maxLength={48} onChange={e => setName(e.target.value)} />
        <input type="text" aria-label="ACP command" placeholder="Command" value={command} maxLength={2048} onChange={e => setCommand(e.target.value)} />
        <button className="btn-secondary" disabled={saving || !name.trim() || !command.trim()}>Add agent</button>
      </form>
      {error && <div role="alert" className="settings-feedback is-error">{error}</div>}
    </div>
  </>;
}
