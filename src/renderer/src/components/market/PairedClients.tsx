import { useEffect, useState } from "react";
import { marketCall } from "../../market.js";
import type {
  ConnectionScope,
  HandoffPermission,
  JobHandoff,
} from "../../../../vendor/agenc-wallet/connections.js";
import type {
  AgentView,
  JobView,
} from "../../../../vendor/agenc-wallet/types.js";

const ACCESS_WORDS: Record<HandoffPermission, string> = {
  status: "read job status",
  artifacts: "read the delivery and files",
  propose: "propose a review decision",
};

/**
 * Plain lines describing what a paired client can effectively do, derived
 * only from its saved job permissions. `grants` is undefined while the saved
 * permissions have not loaded: that is unavailable data, which must never be
 * shown as no access. This is a summary only; it changes no permission.
 */
export function pairedClientAccessLines(input: {
  readonly connection: Pick<ConnectionScope, "id" | "access">;
  readonly grants: readonly JobHandoff[] | undefined;
  readonly jobs: readonly Pick<JobView, "id" | "title">[];
}): string[] {
  const lines = [
    input.connection.access === "read"
      ? "This client is read only: it cannot buy services or settle deliveries."
      : "This client may act under the agent allowance shown above.",
  ];
  if (input.grants === undefined) {
    lines.push(
      "Saved job permissions are unavailable right now, so job access cannot be summarised yet. Unavailable does not mean this client has no access.",
    );
    return lines;
  }
  const saved = input.grants.filter(
    (g) => g.connectionId === input.connection.id,
  );
  if (saved.length === 0) {
    lines.push("No saved job access for this client.");
    return lines;
  }
  for (const grant of saved) {
    const title =
      input.jobs.find((j) => j.id === grant.jobId)?.title ?? grant.jobId;
    const known = (Object.keys(ACCESS_WORDS) as HandoffPermission[]).filter(
      (permission) => grant.permissions.includes(permission),
    );
    const unknown = grant.permissions.filter(
      (permission) => !(permission in ACCESS_WORDS),
    );
    if (known.length === 0 && unknown.length === 0) {
      lines.push(`${title}: no job access saved.`);
    } else if (known.length > 0) {
      lines.push(
        `${title}: can ${known.map((permission) => ACCESS_WORDS[permission]).join("; can ")}.`,
      );
    }
    if (known.includes("propose")) {
      lines.push(
        "A review proposal does not decide the review or move payment; the original payer keeps control.",
      );
    }
    if (unknown.length > 0) {
      lines.push(
        `${title}: includes a saved permission this version does not recognise, so that part of its access is unavailable to summarise. That is not the same as no access.`,
      );
    }
  }
  return lines;
}

/** Read-only effective-access summary for the selected paired client. */
export function PairedClientAccessSummary(input: {
  readonly connection: Pick<ConnectionScope, "id" | "label" | "access">;
  readonly grants: readonly JobHandoff[] | undefined;
  readonly jobs: readonly Pick<JobView, "id" | "title">[];
}) {
  return (
    <div aria-label={`Effective access for ${input.connection.label}`}>
      <p>
        <strong>Effective access for {input.connection.label}</strong>
      </p>
      <ul>
        {pairedClientAccessLines(input).map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
      <small>
        Read-only summary of saved permissions. Ticking boxes below changes
        nothing until you save job access.
      </small>
    </div>
  );
}

/** Mounted in Market's Connect view. Only the main frame can issue or edit grants. */
export function PairedClients({ earlier = [] }: { readonly earlier?: readonly string[] }) {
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
  const [grants, setGrants] = useState<JobHandoff[]>([]);
  const [grantsLoaded, setGrantsLoaded] = useState(false);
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
        ? "Market keeps serving paired clients after Desktop closes."
        : capability.appImage
          ? "The AppImage must stay open for this connection."
          : "Keep Desktop open for this connection.",
    );
    setAudit(list.audit ?? []);
    setGrants(list.handoffs);
    setGrantsLoaded(true);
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
      {connections.map((c) => (
        <div className="market-setting" key={c.id}>
          <span>
            {c.label} · {c.project}
            <small>
              {agents.find((a) => a.id === c.agentId)?.name ?? c.agentId} ·{" "}
              {c.access === "read" ? "Read only" : "Agent allowance"} · Expires{" "}
              {new Date(c.expiresAt).toLocaleDateString()}
            </small>
            {earlier.includes(c.id) && <small>If this client no longer starts, pair it again.</small>}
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
          <PairedClientAccessSummary
            connection={connections.find((c) => c.id === selected)!}
            grants={grantsLoaded ? grants : undefined}
            jobs={jobs}
          />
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
