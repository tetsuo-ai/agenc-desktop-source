import { RoomPeer } from "./RoomPeer.js";
import { useEffect, useState } from "react";
import { marketCall } from "../../market.js";
import type {
  ConnectionScope,
  HandoffPermission,
} from "../../../../vendor/agenc-wallet/connections.js";
import type {
  AgentView,
  JobView,
} from "../../../../vendor/agenc-wallet/types.js";

/** Mounted in Market's Connect view. Only the main frame can issue or edit grants. */
export function PairedClients() {
  const [open, setOpen] = useState(false);
  const [agents, setAgents] = useState<AgentView[]>([]);
  const [jobs, setJobs] = useState<JobView[]>([]);
  const [connections, setConnections] = useState<ConnectionScope[]>([]);
  const [label, setLabel] = useState("");
  const [project, setProject] = useState("");
  const [agent, setAgent] = useState("");
  const [trade, setTrade] = useState(false);
  const [selected, setSelected] = useState("");
  const [job, setJob] = useState("");
  const [permissions, setPermissions] = useState<HandoffPermission[]>([]);
  const [config, setConfig] = useState("");
  const [message, setMessage] = useState("");
  const [grants, setGrants] = useState<
    import("../../../../vendor/agenc-wallet/connections.js").JobHandoff[]
  >([]);
  const [audit, setAudit] = useState<
    import("../../../../vendor/agenc-wallet/connections.js").ConnectionAudit[]
  >([]);
  const [available, setAvailable] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    const [overview, list, work] = await Promise.all([
      marketCall("overview", {}),
      marketCall("connections.list", {}),
      marketCall("jobs.list", {}),
    ]);
    const capability = await window.agenc.marketContinuity();
    setAvailable(
      capability.background
        ? "The wallet keeps serving paired clients after Desktop closes."
        : capability.appImage
          ? "The AppImage must stay open for this connection."
          : "Keep Desktop open for this wallet connection.",
    );
    setAudit(list.audit ?? []);
    setGrants(list.handoffs);
    setAgents(overview.agents);
    setConnections(list.connections);
    setJobs(work.jobs);
  };
  useEffect(() => {
    if (open) void refresh().catch((e) => setMessage(e.message));
  }, [open]);
  if (typeof window.agenc.marketPair !== "function") return null;
  async function change(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try {
      await action();
      await refresh();
    } catch (err) {
      setMessage(
        err instanceof Error
          ? err.message
          : "Market could not save the change.",
      );
    } finally {
      setBusy(false);
    }
  }
  if (!open)
    return (
      <button className="market-button" onClick={() => setOpen(true)}>
        Pair a project or another MCP client
      </button>
    );
  return (
    <div className="market-connect">
      <label>
        Client name{" "}
        <input
          maxLength={60}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
      </label>
      <label>
        Project{" "}
        <input
          maxLength={120}
          value={project}
          onChange={(e) => setProject(e.target.value)}
        />
      </label>
      <div className="market-inline">
        <button
          className="market-button"
          aria-pressed={!agent}
          onClick={() => setAgent("")}
        >
          New project allowance
        </button>
        {agents.map((a) => (
          <button
            className="market-button"
            key={a.id}
            aria-pressed={agent === a.id}
            onClick={() => setAgent(a.id)}
          >
            Share {a.name}’s allowance
          </button>
        ))}
      </div>
      <label>
        <input
          type="checkbox"
          checked={trade}
          onChange={(e) => setTrade(e.target.checked)}
        />{" "}
        Allow this client to buy services, settle deliveries, pay rating fees and request refunds under this agent’s spending rules.
      </label>
      <button
        className="market-button"
        disabled={busy || !label.trim() || !project.trim()}
        onClick={() =>
          void change(async () => {
            const issued = await window.agenc.marketPair({
              label,
              project,
              access: trade ? "trade" : "read",
              ...(agent && { agentId: agent }),
            });
            setConfig(
              JSON.stringify(
                { mcpServers: { agenc_market: issued.config } },
                null,
                2,
              ),
            );
            setMessage(
              "Add this configuration to one MCP client on this computer. Connect within five minutes.",
            );
          })
        }
      >
        Create pairing configuration
      </button>
      {config && (
        <textarea
          aria-label="One-use MCP configuration"
          readOnly
          value={config}
          onFocus={(e) => e.target.select()}
        />
      )}
      <p>{available}</p>
      <RoomPeer agents={agents} />
      {connections.map((c) => (
        <div className="market-setting" key={c.id}>
          <span>
            {c.label} · {c.project}
            <small>
              {agents.find((a) => a.id === c.agentId)?.name ?? c.agentId} ·{" "}
              {c.access === "read" ? "Read only" : "Agent allowance"} · Expires{" "}
              {new Date(c.expiresAt).toLocaleDateString()}
            </small>
          </span>
          <button
            className="market-button"
            onClick={() => {
              setSelected(c.id);
              setJob("");
              setPermissions([]);
            }}
          >
            Job access
          </button>
          <button
            className="market-button"
            disabled={busy}
            onClick={() =>
              void change(async () => {
                await marketCall("connections.revoke", { id: c.id });
                setConfig("");
              })
            }
          >
            Revoke
          </button>
        </div>
      ))}
      {connections.some((c) => c.id === selected) && (
        <div>
          <div className="market-inline">
            {jobs.map((j) => (
              <button
                key={j.id}
                className="market-button"
                aria-pressed={job === j.id}
                onClick={() => {
                  setJob(j.id);
                  setPermissions(
                    grants.find(
                      (g) => g.jobId === j.id && g.connectionId === selected,
                    )?.permissions ?? [],
                  );
                }}
              >
                {j.title}
              </button>
            ))}
          </div>
          {job && (
            <>
              <p>The original payer keeps control of payment.</p>
              {(["status", "artifacts", "propose"] as const).map((p, i) => (
                <label key={p}>
                  <input
                    type="checkbox"
                    checked={permissions.includes(p)}
                    onChange={(e) =>
                      setPermissions((old) =>
                        e.target.checked
                          ? [...old, p]
                          : old.filter((v) => v !== p),
                      )
                    }
                  />
                  {
                    [
                      "Read status",
                      "Read delivery and files",
                      "Propose a review decision",
                    ][i]
                  }
                </label>
              ))}
              <button
                className="market-button"
                disabled={busy}
                onClick={() =>
                  void change(async () => {
                    await marketCall("connections.handoff", {
                      id: selected,
                      jobId: job,
                      permissions,
                    });
                    setMessage("Job access saved.");
                  })
                }
              >
                Save job access
              </button>
            </>
          )}
        </div>
      )}
      {message && <p role="status">{message}</p>}
      {audit.length > 0 && (
        <details>
          <summary>Connection activity</summary>
          <ul>
            {audit
              .slice(-20)
              .reverse()
              .map((row, i) => (
                <li key={i}>
                  {row.project} · {row.action} · {row.payer ?? row.agentId}
                  {row.jobId && " · " + row.jobId}
                  {row.operationId && " · " + row.operationId}
                </li>
              ))}
          </ul>
        </details>
      )}
    </div>
  );
}
