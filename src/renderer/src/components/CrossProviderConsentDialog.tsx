import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { PendingPermission, PermissionDecisionPayload } from "../../../shared/types.js";
import { subAgentLabel } from "../../../shared/subAgentApproval.js";
import { providerMeta } from "../providerCatalog.js";
import { useBrowserSuspension } from "../useBrowserSuspension.js";
import "./cross-provider-consent.css";

const billingLabels = {
  byok: "Your API key",
  sign_in: "Your sign-in or subscription",
  managed: "AgenC credits",
  local: "Local",
} as const;

export function crossProviderConsentQueue(permissions: readonly PendingPermission[], sessionId: string | null): readonly PendingPermission[] {
  return permissions.filter(permission => permission.sessionId === sessionId && permission.kind === "cross_provider_spawn");
}

function endpointHost(endpoint: string): string {
  try { return new URL(endpoint).host; } catch { return endpoint; }
}

function list(values: readonly string[]): string {
  return values.length > 0 ? values.join(", ") : "None";
}

function titleCase(value: string): string {
  return value.split(/[-_\s]+/).filter(Boolean).map(word => word[0].toUpperCase() + word.slice(1)).join(" ");
}

export function toolSummary(tools: readonly string[]): string {
  const counts = new Map<string, { label: string; count: number }>();
  for (const tool of tools) {
    let key = "files";
    let label = "files and shell";
    if (tool.startsWith("mcp.agenc-desktop-control.browser_")) {
      key = "browser"; label = "browser control";
    } else if (tool.startsWith("mcp.agenc-desktop-control.terminal_")) {
      key = "terminal"; label = "terminal";
    } else if (tool.startsWith("mcp.agenc-desktop-control.")) {
      key = "desktop"; label = "other desktop control";
    } else {
      const plugin = /^mcp\.plugin:([^:]+):/.exec(tool);
      const server = /^mcp\.([^.]+)\./.exec(tool);
      if (plugin) {
        key = `plugin:${plugin[1]}`; label = `${titleCase(plugin[1])} plugin`;
      } else if (server) {
        key = `server:${server[1]}`; label = `${titleCase(server[1])} server`;
      }
    }
    const current = counts.get(key);
    counts.set(key, { label, count: (current?.count ?? 0) + 1 });
  }
  const ordered = ["files", "browser", "terminal", "desktop", ...[...counts.keys()].filter(key => key.startsWith("plugin:")).sort(),
    ...[...counts.keys()].filter(key => key.startsWith("server:")).sort()];
  const groups = ordered.flatMap(key => {
    const group = counts.get(key);
    return group ? [`${group.label} (${group.count})`] : [];
  });
  return `${tools.length} ${tools.length === 1 ? "tool" : "tools"}${groups.length ? `: ${groups.join(", ")}` : ""}`;
}

export function sandboxLabel(mode: string): string {
  switch (mode) {
    case "danger_full_access": return "Full access (no sandbox)";
    case "workspace_write": return "Can write in the workspace";
    case "read_only": return "Read only";
    default: return mode;
  }
}

/** One request at a time. Core's live-approval-broker requires the marker on approval. */
export function CrossProviderConsentDialog({ permission, position, total, onRespond, inline = false, disabled = false }: {
  readonly permission: PendingPermission;
  readonly inline?: boolean;
  /** The inline card cannot be answered now (a retired request, an answer on its way): each control says so itself. */
  readonly disabled?: boolean;
  readonly position: number;
  readonly total: number;
  readonly onRespond: (pendingId: string, decision: PermissionDecisionPayload) => void;
}): ReactNode {
  useBrowserSuspension(!inline);
  const disclosure = permission.crossProvider;
  const [taskOpen, setTaskOpen] = useState(false);
  const denyRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const taskId = useId();
  useLayoutEffect(() => {
    setTaskOpen(false);
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    if (!inline) denyRef.current?.focus({ preventScroll: true });
  }, [permission.pendingId, inline]);
  const deny = (): void => onRespond(permission.pendingId, { behavior: "deny", reason: "Cross-provider sub-agent declined by user" });
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (inline && (!(event.target instanceof HTMLElement) || !event.target.closest(".cross-provider-consent"))) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); deny(); }
      // A keyboard Enter must never transfer data to another provider.
      if (event.key === "Enter" && event.target instanceof HTMLElement && event.target.closest(".cross-provider-consent")) {
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [permission.pendingId, onRespond, inline]);
  const approve = (scope: "once" | "session"): void => onRespond(permission.pendingId, {
    behavior: "allow", scope, approvalKind: "cross_provider_spawn",
  });
  const destination = disclosure ? providerMeta(disclosure.provider)?.name ?? disclosure.provider : "another provider";
  const card = (
      <section className="perm-sheet cross-provider-consent" role="dialog" aria-modal={inline ? undefined : true} aria-labelledby={headingId}>
        <header className="cross-provider-head">
          <h2 id={headingId}>Send this sub-task to {destination} ({disclosure?.model ?? "unknown model"})?</h2>
          <span className="cross-provider-count">{position} of {total}</span>
        </header>
        {permission.responseError !== undefined && <p className="cross-provider-response-error" role="alert">Could not send your answer: {permission.responseError}. Please try again.</p>}
        <div ref={bodyRef} className="cross-provider-body">
        {disclosure !== undefined ? <>
          <dl className="cross-provider-facts cross-provider-facts-primary">
            <div><dt>Who pays</dt><dd>{billingLabels[disclosure.billingSource]}{disclosure.subscriptionUsageNote
              ? <span className="cross-provider-subscription-note">{disclosure.subscriptionUsageNote.slice(0, 200)}</span> : null}</dd></div>
            <div><dt>Price</dt><dd>{disclosure.price === "price unknown" ? "Price unknown" : `$${disclosure.price.inputUsdPer1K}/1K input, $${disclosure.price.outputUsdPer1K}/1K output tokens`}</dd></div>
            <div><dt>Limit</dt><dd>{disclosure.maxModelCalls === null ? "No stated model call limit" : `At most ${disclosure.maxModelCalls} model calls`}</dd></div>
          </dl>
          <p className="cross-provider-future">Later tool results from this sub-agent also go to {destination}. Browser control and terminal results are included.</p>
          {permission.subAgent !== undefined && <p className="cross-provider-source">Requested by sub-agent {subAgentLabel(permission.subAgent)}</p>}
          <dl className="cross-provider-facts cross-provider-facts-secondary">
            <div><dt>Endpoint</dt><dd>{endpointHost(disclosure.endpoint)}</dd></div>
            <div><dt>Network</dt><dd>{disclosure.network ? "Allowed" : "Off"}</dd></div>
            <div><dt>Web search</dt><dd>{disclosure.search ? "Allowed" : "Off"}</dd></div>
            <div><dt>Tools</dt><dd>{disclosure.tools === "parent_filtered" ? "Parent-filtered tools" : <>
              {toolSummary(disclosure.tools)}
              <details key={permission.pendingId} className="cross-provider-tools"><summary>Full tool list</summary>
                <ul>{disclosure.tools.map((tool, index) => <li key={`${tool}-${index}`}>{tool}</li>)}</ul>
              </details>
            </>}</dd></div>
            <div><dt>Workspace</dt><dd>{disclosure.workspace}</dd></div>
            <div><dt>Sandbox</dt><dd>{sandboxLabel(disclosure.sandboxMode)}</dd></div>
            <div><dt>Data scope</dt><dd>{disclosure.dataScope === "forked_history" ? "Forked conversation history" : "Task only"}</dd></div>
            <div><dt>Extra read paths</dt><dd>{disclosure.fileReadAllowlist.length > 0 ? list(disclosure.fileReadAllowlist) : "None listed"}</dd></div>
            <div><dt>Denied read paths</dt><dd>{disclosure.fileReadDenylist.length > 0 ? list(disclosure.fileReadDenylist) : "None listed"}</dd></div>
          </dl>
          <div className="cross-provider-task">
            <button type="button" aria-expanded={taskOpen} aria-controls={taskId} disabled={disabled} onClick={() => setTaskOpen(value => !value)}>Task text {taskOpen ? "▴" : "▾"}</button>
            <pre id={taskId} className="cross-provider-task-text" hidden={!taskOpen} tabIndex={taskOpen ? 0 : -1}>{disclosure.taskText}</pre>
            <p>Attachments: {list(disclosure.attachments)}</p>
          </div>
          <details key={permission.pendingId} className="cross-provider-keys"><summary>Consent details</summary>
            <dl><div><dt>Task ID</dt><dd>{disclosure.taskId}</dd></div><div><dt>Scope key</dt><dd>{disclosure.scopeKey}</dd></div><div><dt>Payload key</dt><dd>{disclosure.payloadKey}</dd></div><div><dt>Denial key</dt><dd>{disclosure.denialKey}</dd></div></dl>
          </details>
        </> : <p>Consent details are unavailable. This request can only be denied.</p>}
        </div>
        <footer className="cross-provider-actions">
          <button ref={denyRef} type="button" disabled={disabled} onClick={deny}>Deny</button>
          {disclosure !== undefined && <>
            <button type="button" disabled={disabled} onClick={() => approve("once")}>Allow once</button>
            {!inline && <button type="button" disabled={disabled} onClick={() => approve("session")}>Allow for this session</button>}
          </>}
        </footer>
      </section>
  );
  return inline ? card : createPortal(<div className="cross-provider-backdrop">{card}</div>, document.body);
}
