import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SshApi, SshApproval, SshHost, SshSession, SshTranscript } from "../../../../shared/ssh.js";
import { settingAttrs, settingRows } from "../../settingsSearch.js";
import { Markdown } from "../Markdown.js";
import { Select } from "../Select.js";
import "./ssh-connections.css";

/** Settings > Connections > SSH, for the settings search (settingsSearch.ts). */
export const SSH_ROWS = settingRows("connections", {
  ssh: { name: "SSH connections", desc: "Connect to Core running on another computer using its SSH alias or user@host.", also: ["ssh", "remote host", "server"] },
});

const messages: Record<string, string> = {
  SSH_HOST_KEY: "The host key is unknown or changed. Verify this host in your system SSH client before connecting here.",
  SSH_AUTH: "SSH authentication failed. Use an existing SSH key or agent authorized on this host.",
  SSH_UNAVAILABLE: "The system OpenSSH client is unavailable. Enable OpenSSH Client on this computer.",
  SSH_CORE_OFFLINE: "Core is not running on this host. Start Core there, then reconnect.",
  SSH_CORE_VERSION: "This host needs a Core version that supports Desktop SSH connections.",
  SSH_DISCONNECTED: "The SSH connection closed. Reconnect to continue.",
  SSH_TIMEOUT: "The remote host did not respond in time.",
  SSH_MESSAGE_LIMIT: "The remote response exceeded the connection limit. Open a smaller task on the host.",
  SSH_APPROVAL_EXPIRED: "This permission request is no longer available.",
  SSH_HOST_EXISTS: "This SSH host is already in your connections.",
  SSH_HOST_LIMIT: "Remove an old SSH host before adding another.",
  SSH_CATALOG_UNAVAILABLE: "The saved SSH host list could not be read or saved.",
};
const explain = (error: unknown): string => {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const code = text.match(/SSH_[A-Z_]+/u)?.[0];
  return code && messages[code] ? messages[code] : "The SSH request failed. Check the host details and connection.";
};
const api = (): SshApi => window.agenc as typeof window.agenc & SshApi;

export function SshConnections(): ReactNode {
  const [hosts, setHosts] = useState<SshHost[]>([]);
  const [hostId, setHostId] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [target, setTarget] = useState("");
  const [port, setPort] = useState("");
  const [coreHome, setCoreHome] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sessions, setSessions] = useState<SshSession[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<SshTranscript | null>(null);
  const [approvals, setApprovals] = useState<SshApproval[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const busyRef = useRef(false), sendingRef = useRef(false);
  const pending = useRef<{ hostId: string; sessionId: string; clientMessageId: string; text: string } | null>(null);
  const selected = hosts.find(host => host.id === hostId);
  const connected = selected?.status === "connected";
  const chooseHost = (next: string): void => {
    if (next === hostId) return;
    if (sendingRef.current || draft.trim() || uncertain) { setError("Send or clear your draft before switching hosts."); return; }
    setHostId(next); setSessions([]); setSessionId(null); setTranscript(null); setApprovals([]); setDraft(""); setError(null);
  };
  useEffect(() => {
    let stopped = false;
    const load = (): void => { void api().sshList().then(value => { if (!stopped) setHosts(value); }).catch(cause => { if (!stopped) setError(explain(cause)); }); };
    load(); const timer = setInterval(load, 2000);
    return () => { stopped = true; clearInterval(timer); };
  }, []);
  useEffect(() => {
    setSessions([]); setSessionId(null); setTranscript(null); setApprovals([]); setDraft(""); setError(null);
  }, [hostId]);
  useEffect(() => {
    if (!hostId || !connected) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async (): Promise<void> => {
      try {
        const result = await api().sshSessions(hostId);
        if (stopped) return;
        setSessions(result.sessions);
        const next = result.sessions.some(session => session.sessionId === sessionId) ? sessionId : result.sessions[0]?.sessionId ?? null;
        if (next !== sessionId) { setSessionId(next); setTranscript(null); return; }
        if (next) {
          const value = await api().sshTranscript({ hostId, sessionId: next });
          if (stopped) return;
          setTranscript(value);
          const outstanding = pending.current;
          if (outstanding?.hostId === hostId && outstanding.sessionId === next && value.messages.some(message => message.clientMessageId === outstanding.clientMessageId)) {
            pending.current = null; setUncertain(false); setDraft(current => current === outstanding.text ? "" : current);
          }
          const nextApprovals = await api().sshApprovals(hostId);
          if (!stopped) setApprovals(nextApprovals.filter(approval => approval.sessionId === next));
        }
      } catch (cause) { if (!stopped) setError(explain(cause)); }
      if (!stopped) timer = setTimeout(() => { void poll(); }, 3000);
    };
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [hostId, connected, sessionId, refresh]);
  const action = async (fn: () => Promise<unknown>): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true); setError(null);
    try { await fn(); setHosts(await api().sshList()); setRefresh(value => value + 1); }
    catch (cause) { setError(explain(cause)); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const send = async (): Promise<void> => {
    if (!hostId || !sessionId || !connected || busyRef.current || sendingRef.current || uncertain || transcript?.activeTurnId || !draft.trim()) return;
    sendingRef.current = true;
    const message = { hostId, sessionId, clientMessageId: crypto.randomUUID(), text: draft.trim() };
    pending.current = message; setSending(true); setError(null);
    try { await api().sshSend(message); pending.current = null; setDraft(current => current.trim() === message.text ? "" : current); }
    catch (cause) { if (pending.current === message) setUncertain(true); setError(`${explain(cause)} Check the transcript before sending again.`); }
    finally { sendingRef.current = false; setSending(false); setRefresh(value => value + 1); }
  };
  return <section className="ssh-connections" {...settingAttrs(SSH_ROWS.ssh)}>
    <h2>SSH connections from this computer</h2>
    <p>{SSH_ROWS.ssh.desc} Your existing system SSH keys and verified host keys stay in use.</p>
    <form className="ssh-host-form" onSubmit={event => { event.preventDefault();
      if (sendingRef.current || draft.trim() || uncertain) { setError("Send or clear your draft before adding a host."); return; }
      void action(async () => {
      const host = await api().sshAdd({ label: label.trim() || target.trim(), target: target.trim(), ...(port ? { port: Number(port) } : {}), ...(coreHome ? { coreHome } : {}) });
      setHostId(host.id); setLabel(""); setTarget(""); setPort(""); setCoreHome("");
    }); }}>
      <label>Name<input value={label} onChange={event => setLabel(event.target.value)} maxLength={80} placeholder="Workstation" /></label>
      <label>SSH host<input value={target} onChange={event => setTarget(event.target.value)} maxLength={320} placeholder="user@host or saved alias" required autoComplete="off" spellCheck={false} /></label>
      <label>Port<input value={port} onChange={event => setPort(event.target.value)} type="number" min={1} max={65535} placeholder="From SSH config" /></label>
      <button type="submit" disabled={busy || sending || uncertain || !target.trim()}>Add host</button>
      <label className="ssh-core-home">Remote Core home (optional)<input value={coreHome} onChange={event => setCoreHome(event.target.value)} maxLength={4096} placeholder="Absolute path on the remote computer" autoComplete="off" spellCheck={false} /><small>For a separate Desktop runtime, use its Core data directory. Leave blank for the remote account’s default Core.</small></label>
    </form>
    {error && <p className="ssh-error" role="alert">{error}</p>}
    <div className="ssh-host-list">{hosts.map(host => <button type="button" disabled={sending || busy} aria-pressed={host.id === hostId} className={host.id === hostId ? "is-selected" : ""} key={host.id} onClick={() => chooseHost(host.id)}>
      <span>{host.label}</span><small>{host.target} · {host.status}</small></button>)}</div>
    {selected && <div className="ssh-workspace"><div className="ssh-actions"><strong>{selected.label}</strong>
      <button type="button" disabled={busy || selected.status === "connecting"} onClick={() => void action(async () => {
        if (selected.status === "connected") await api().sshDisconnect(selected.id);
        else { const result = await api().sshConnect(selected.id); if (result.error) throw new Error(result.error); }
      })}>{selected.status === "connected" ? "Disconnect" : selected.status === "connecting" ? "Connecting…" : "Connect"}</button>
      <button type="button" disabled={busy || sending || selected.status === "connecting"} onClick={() => {
        if (draft.trim() || uncertain) { setError("Clear your draft before removing this host."); return; }
        void action(async () => { await api().sshDelete(selected.id); setHostId(null); });
      }}>Remove</button>
    </div>{selected.error && <p className="ssh-error" role="status">{explain(selected.error)}</p>}
      {!connected && (draft.trim() || uncertain) && <div><p role="status">Your draft is retained for this host. Reconnect to check its transcript before sending again.</p>
        <button type="button" disabled={sending} onClick={() => { pending.current = null; setUncertain(false); setDraft(""); }}>Clear retained draft</button></div>}
      {connected && <><fieldset className="ssh-session-picker" disabled={sending || uncertain || busy}><legend>Remote task</legend>
        <Select ariaLabel="Remote SSH task" value={sessionId ?? ""} options={sessions.length ? sessions.map(session => ({ value: session.sessionId, label: `${session.title} · ${session.workspaceId}` })) : [{ value: "", label: "No tasks on this host" }]} onChange={next => {
          if (sendingRef.current || draft.trim() || uncertain) { setError("Send or clear your draft before switching tasks."); return; }
          setSessionId(next || null); setTranscript(null); setApprovals([]); setError(null);
        }} />
      </fieldset>
      <div className="ssh-transcript" aria-label="Remote task transcript">{transcript?.messages.map((message, index) => <article key={index}><strong>{message.role === "user" ? "You" : "AgenC"}</strong><Markdown text={message.text} /></article>)}
        {transcript?.activeTurnId && <p role="status">AgenC is working…</p>}
      </div>
      {approvals.map(approval => <section className="ssh-approval" key={approval.requestId}><strong>Permission: {approval.toolName}</strong><p>{approval.reason}</p><pre>{approval.input}</pre>
        <button type="button" disabled={busy} onClick={() => void action(() => api().sshApprove({ hostId: selected.id, sessionId: approval.sessionId, requestId: approval.requestId, allow: true }))}>Allow once</button>
        <button type="button" disabled={busy} onClick={() => void action(() => api().sshApprove({ hostId: selected.id, sessionId: approval.sessionId, requestId: approval.requestId, allow: false }))}>Deny</button>
      </section>)}
      {sessionId && <form className="ssh-composer" onSubmit={event => { event.preventDefault(); void send(); }}><label>Message<textarea value={draft} onChange={event => setDraft(event.target.value)} onKeyDown={event => {
        if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); void send(); }
      }} rows={3} maxLength={64000} disabled={uncertain} /></label>
        <div className="ssh-actions"><button type="submit" disabled={busy || sending || uncertain || !!transcript?.activeTurnId || !draft.trim()}>{sending ? "Sending…" : "Send"}</button>
          <button type="button" disabled={busy || (!transcript?.activeTurnId && !sending)} onClick={() => void action(() => api().sshCancel({ hostId: selected.id, sessionId }))}>Stop</button>
        </div>{uncertain && <><p role="status">Delivery is uncertain. This message will not be retried automatically; reconnect and check the transcript.</p>
          <button type="button" onClick={() => { pending.current = null; setUncertain(false); setDraft(""); }}>Clear unconfirmed draft</button></>}
      </form>}</>}
    </div>}
  </section>;
}
