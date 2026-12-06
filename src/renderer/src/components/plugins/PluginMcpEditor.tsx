import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";

import { PluginTabs } from "./PluginTabs.js";
import type { PluginMcpTransport, PluginUiMcp } from "./pluginUiTypes.js";
import "./mcp-editor.css";

const transportOptions: readonly { value: PluginMcpTransport; label: string }[] = [
  { value: "stdio", label: "STDIO" },
  { value: "http", label: "Streamable HTTP" },
  { value: "sse", label: "SSE" },
];

export interface McpEnvironmentRow {
  readonly name: string;
  readonly value: string;
  readonly originalName?: string;
  readonly valueEdited?: boolean;
}

/** A blank, untouched secret means keep it; removing its row is an explicit delete. */
export function mcpEnvironmentRowsToPatch(
  rows: readonly McpEnvironmentRow[],
  existing: PluginUiMcp["env"],
): PluginUiMcp["env"] {
  const prior = new Map(existing.map((entry) => [entry.name, entry]));
  const values: PluginUiMcp["env"][number][] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const name = row.name.trim();
    if (name.length === 0 && row.value.length === 0) continue;
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) throw new Error("Use a valid environment variable name.");
    if (seen.has(name)) throw new Error(`Environment variable ${name} is listed twice.`);
    const previous = prior.get(name);
    const sensitive = previous?.sensitive === true ||
      (row.originalName !== undefined && prior.get(row.originalName)?.sensitive === true);
    const preserve = row.value.length === 0 && row.valueEdited !== true &&
      row.originalName === name && previous !== undefined;
    if (row.originalName !== undefined && row.originalName !== name &&
      prior.get(row.originalName)?.sensitive === true && row.value.length === 0) {
      throw new Error("Enter a value for the renamed secret.");
    }
    seen.add(name);
    values.push({
      name, configured: preserve ? previous.configured : true,
      ...(preserve ? {} : { value: row.value }),
      ...(sensitive ? { sensitive: true } : {}),
    });
  }
  for (const previous of existing) {
    if (seen.has(previous.name)) continue;
    values.push({ name: previous.name, configured: false, ...(previous.sensitive === true ? { sensitive: true } : {}) });
  }
  return values;
}

/** Retained for callers that still supply a line-based configuration. */
export function parseMcpEnvironmentPatch(text: string, existing: PluginUiMcp["env"]): PluginUiMcp["env"] {
  return mcpEnvironmentRowsToPatch(text.split("\n").flatMap((line) => {
    const separator = line.indexOf("=");
    if (separator < 1 || line.trim().length === 0) return [];
    const name = line.slice(0, separator).trim();
    return [{ name, originalName: name, value: line.slice(separator + 1) }];
  }), existing);
}

interface ValueRow { readonly id: string; readonly value: string; readonly existing?: boolean }
interface EnvironmentRow extends McpEnvironmentRow { readonly id: string }
let nextRowId = 0;
function rowId(): string { return `mcp-row-${nextRowId++}`; }
function valueRows(values: readonly string[]): ValueRow[] {
  return values.length > 0 ? values.map((value) => ({ id: rowId(), value, existing: true })) : [{ id: rowId(), value: "" }];
}

function TrashIcon(): ReactNode {
  return <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M3.5 5.5h13M8 5.5v-2h4v2M5.5 5.5l.7 11h7.6l.7-11M8.5 8.5v5M11.5 8.5v5" /></svg>;
}
function PlusIcon(): ReactNode {
  return <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>;
}

function useRowFocus(): { refs: RefObject<Map<string, HTMLInputElement | HTMLButtonElement>>; focus: (id: string) => void } {
  const refs = useRef(new Map<string, HTMLInputElement | HTMLButtonElement>());
  const [pending, focus] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (pending !== null) { refs.current.get(pending)?.focus(); focus(null); }
  }, [pending]);
  return { refs, focus };
}

function ValueRows({ title, label, addLabel, rows, disabled, className, onChange }: {
  readonly title: string;
  readonly label: string;
  readonly addLabel: string;
  readonly rows: readonly ValueRow[];
  readonly disabled: boolean;
  readonly className: string;
  readonly onChange: (rows: ValueRow[]) => void;
}): ReactNode {
  const titleId = useId();
  const { refs, focus } = useRowFocus();
  return <section className={`plugin-editor-card mcp-editor-repeatable ${className}`} aria-labelledby={titleId}>
    <h3 id={titleId}>{title}</h3>
    <div className="mcp-editor-rows">
      {rows.map((row, index) => <div className="mcp-editor-row" key={row.id}>
        <input
          ref={(node) => { if (node === null) refs.current.delete(row.id); else refs.current.set(row.id, node); }}
          type="text" value={row.value} aria-label={`${label} ${index + 1}`}
          autoComplete="off" spellCheck={false} disabled={disabled}
          onChange={(event) => onChange(rows.map((entry) => entry.id === row.id ? { ...entry, value: event.target.value, existing: true } : entry))}
        />
        <button type="button" className="mcp-editor-remove" aria-label={`Remove ${label.toLowerCase()} ${index + 1}`} title={`Remove ${label.toLowerCase()}`} disabled={disabled}
          onClick={() => { const next = rows.filter((entry) => entry.id !== row.id); onChange(next); focus(next[index]?.id ?? next[index - 1]?.id ?? "add"); }}><TrashIcon /></button>
      </div>)}
    </div>
    <button type="button" className="mcp-editor-add" disabled={disabled}
      ref={(node) => { if (node === null) refs.current.delete("add"); else refs.current.set("add", node); }}
      onClick={() => { const row = { id: rowId(), value: "", existing: true }; onChange([...rows, row]); focus(row.id); }}><PlusIcon />{addLabel}</button>
  </section>;
}

function EnvironmentRows({ rows, existing, disabled, onChange }: {
  readonly rows: readonly EnvironmentRow[];
  readonly existing: PluginUiMcp["env"];
  readonly disabled: boolean;
  readonly onChange: (rows: EnvironmentRow[]) => void;
}): ReactNode {
  const titleId = useId();
  const { refs, focus } = useRowFocus();
  return <section className="plugin-editor-card mcp-editor-repeatable mcp-editor-environment" aria-labelledby={titleId}>
    <h3 id={titleId}>Environment variables</h3>
    <div className="mcp-editor-rows">
      {rows.map((row, index) => {
        const prior = existing.find((entry) => entry.name === row.originalName);
        const sensitive = prior?.sensitive === true;
        return <div className="mcp-editor-row mcp-editor-env-row" key={row.id}>
          <input
            ref={(node) => { if (node === null) refs.current.delete(row.id); else refs.current.set(row.id, node); }}
            type="text" value={row.name} placeholder="Key" aria-label={`Environment variable ${index + 1} name`}
            autoComplete="off" spellCheck={false} disabled={disabled}
            onChange={(event) => onChange(rows.map((entry) => entry.id === row.id ? { ...entry, name: event.target.value } : entry))}
          />
          <input type={sensitive ? "password" : "text"} value={row.value}
            placeholder={sensitive && prior.configured && row.valueEdited !== true ? "Saved value" : "Value"}
            aria-label={`Environment variable ${index + 1} value`} autoComplete="off" spellCheck={false} disabled={disabled}
            onChange={(event) => onChange(rows.map((entry) => entry.id === row.id ? { ...entry, value: event.target.value, valueEdited: true } : entry))}
          />
          <button type="button" className="mcp-editor-remove" aria-label={`Remove environment variable ${index + 1}`} title="Remove environment variable" disabled={disabled}
            onClick={() => { const next = rows.filter((entry) => entry.id !== row.id); onChange(next); focus(next[index]?.id ?? next[index - 1]?.id ?? "add"); }}><TrashIcon /></button>
        </div>;
      })}
    </div>
    <button type="button" className="mcp-editor-add" disabled={disabled}
      ref={(node) => { if (node === null) refs.current.delete("add"); else refs.current.set("add", node); }}
      onClick={() => { const row = { id: rowId(), name: "", value: "" }; onChange([...rows, row]); focus(row.id); }}><PlusIcon />Add environment variable</button>
  </section>;
}

export function PluginMcpEditor({ mcp, onBack, onSave, onRemove, oauthSupported = false }: {
  readonly mcp: PluginUiMcp | null;
  readonly onBack: () => void;
  readonly onSave: (config: PluginUiMcp) => Promise<void>;
  readonly onRemove: (name: string) => Promise<void>;
  readonly oauthSupported?: boolean;
}): ReactNode {
  const initial = useMemo<PluginUiMcp>(() => mcp ?? {
    name: "", description: "Custom MCP server", transport: "stdio", target: "", command: "",
    args: [], env: [], envPassthrough: [], enabled: true, authenticated: true, editable: true,
  }, [mcp]);
  const [name, setName] = useState(initial.name);
  const [transport, setTransport] = useState(initial.transport);
  const [target, setTarget] = useState(initial.transport === "stdio" ? "" : initial.target);
  const [command, setCommand] = useState(initial.transport === "stdio" ? initial.command ?? initial.target : "");
  const [args, setArgs] = useState(() => valueRows(initial.args));
  const [env, setEnv] = useState<EnvironmentRow[]>(() => initial.env.length > 0
    ? initial.env.map((entry) => ({ id: rowId(), name: entry.name, originalName: entry.name, value: entry.sensitive === true ? "" : entry.value ?? "" }))
    : [{ id: rowId(), name: "", value: "" }]);
  const [passthrough, setPassthrough] = useState(() => valueRows(initial.envPassthrough));
  const [cwd, setCwd] = useState(initial.cwd ?? "");
  const [oauthEnabled, setOauthEnabled] = useState(initial.oauth != null);
  const [oauthChanged, setOauthChanged] = useState(false);
  const [clientId, setClientId] = useState(initial.oauth?.clientId ?? "");
  const [scopes, setScopes] = useState(initial.oauth?.scopes?.join(" ") ?? "");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const editable = initial.editable;
  const disabled = busy || !editable;
  const cleanedName = name.trim();
  const executable = transport === "stdio" ? command.trim() : target.trim();
  const save = async (): Promise<void> => {
    if (busyRef.current || !editable || cleanedName.length === 0 || executable.length === 0) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await onSave({
        ...initial, name: cleanedName, transport, target: executable,
        command: transport === "stdio" ? executable : undefined,
        args: args.filter((row) => row.existing || row.value.length > 0).map((row) => row.value),
        env: mcpEnvironmentRowsToPatch(env, initial.env),
        envPassthrough: passthrough.map((row) => row.value.trim()).filter(Boolean),
        cwd: cwd.trim().length > 0 ? cwd.trim() : undefined,
        ...(transport === "stdio" ? (initial.oauth != null || oauthChanged ? { oauth: null } : {}) : oauthChanged ? { oauth: !oauthEnabled ? null : {
          ...(initial.oauth?.authServerMetadataUrl !== undefined ? { authServerMetadataUrl: initial.oauth.authServerMetadataUrl } : {}),
          ...(initial.oauth?.callbackPort !== undefined ? { callbackPort: initial.oauth.callbackPort } : {}),
          ...(clientId.trim() ? { clientId: clientId.trim() } : {}),
          ...(scopes.trim() ? { scopes: [...new Set(scopes.trim().split(/\s+/u))] } : {}),
        } } : {}),
      });
      onBack();
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const remove = async (): Promise<void> => {
    if (mcp === null || busyRef.current || !editable) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try { await onRemove(mcp.name); onBack(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { busyRef.current = false; setBusy(false); }
  };

  return <div id="plugin-manager-panel-mcps" className="plugin-mcp-editor mcp-editor-redesign" role="tabpanel" aria-labelledby="plugin-manager-tab-mcps" aria-busy={busy}>
    <div className="plugin-editor-toolbar"><button type="button" className="plugin-back-button" onClick={onBack} disabled={busy}>
      <svg viewBox="0 0 18 18" width="16" height="16" aria-hidden="true"><path d="m7.5 4-5 5 5 5M3 9h12" /></svg>Back
    </button></div>
    <div className="plugin-editor-heading">
      <div className="mcp-editor-title-row"><h2>{mcp === null ? "Connect to a custom MCP" : `Update ${mcp.name} MCP`}</h2>
        {mcp !== null && editable && <button type="button" className="plugin-danger-button" disabled={busy} onClick={() => void remove()}><TrashIcon />Uninstall</button>}
      </div>
      <p>{mcp === null ? "Connect a local or remote MCP server." : "Changes apply to new sessions."}</p>
    </div>
    {!editable && <div className="plugin-editor-readonly" role="status">This configuration is read-only. Edit it in its source.</div>}
    <form className="plugin-editor-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <section className="plugin-editor-card plugin-editor-basics">
        {mcp === null && <label className="plugin-field mcp-editor-name"><span>Name</span>
          <input type="text" value={name} placeholder="MCP server name" disabled={disabled} autoComplete="off" spellCheck={false} onChange={(event) => setName(event.target.value)} />
        </label>}
        <div className="mcp-editor-type"><span>Type</span>
          <PluginTabs className="plugin-segmented plugin-transport-options" ariaLabel="MCP transport" mode="filters" value={transport} options={transportOptions} disabled={disabled} onChange={setTransport} />
        </div>
      </section>
      <div className="mcp-editor-settings">
        <section className="plugin-editor-card plugin-editor-connection"><label className="plugin-field"><span>{transport === "stdio" ? "Command to launch" : "Server URL"}</span>
          <input type="text" value={transport === "stdio" ? command : target} placeholder={transport === "stdio" ? "npx" : "https://example.com/mcp"}
            disabled={disabled} autoComplete="off" spellCheck={false} onChange={(event) => transport === "stdio" ? setCommand(event.target.value) : setTarget(event.target.value)} />
        </label></section>
        {transport !== "stdio" && (oauthSupported || initial.oauth != null) && <section className="plugin-editor-card mcp-editor-auth">
          <div className="mcp-editor-type"><span>Authentication</span>
            <PluginTabs className="plugin-segmented" ariaLabel="MCP authentication" mode="filters" value={oauthEnabled ? "oauth" : "none"}
              options={[{ value: "none", label: "None" }, { value: "oauth", label: "OAuth" }]} disabled={disabled || !oauthSupported}
              onChange={(value) => { setOauthEnabled(value === "oauth"); setOauthChanged(true); }} />
          </div>
          {oauthEnabled && <details className="mcp-editor-oauth-options"><summary>OAuth options</summary>
            <label className="plugin-field"><span>Client ID</span><input type="text" value={clientId} placeholder="Automatic registration" autoComplete="off" spellCheck={false} disabled={disabled || !oauthSupported}
              onChange={(event) => { setClientId(event.target.value); setOauthChanged(true); }} /></label>
            <label className="plugin-field"><span>Scopes</span><input type="text" value={scopes} placeholder="Provider defaults" autoComplete="off" spellCheck={false} disabled={disabled || !oauthSupported}
              onChange={(event) => { setScopes(event.target.value); setOauthChanged(true); }} /></label>
          </details>}
        </section>}
        {transport === "stdio" && <ValueRows title="Arguments" label="Argument" addLabel="Add argument" className="mcp-editor-arguments" rows={args} disabled={disabled} onChange={setArgs} />}
        <EnvironmentRows rows={env} existing={initial.env} disabled={disabled} onChange={setEnv} />
        <ValueRows title="Environment variable passthrough" label="Passthrough variable" addLabel="Add variable" className="mcp-editor-passthrough" rows={passthrough} disabled={disabled} onChange={setPassthrough} />
        <section className="plugin-editor-card plugin-editor-working-directory"><label className="plugin-field"><span>Working directory</span>
          <input type="text" value={cwd} placeholder="~/code" disabled={disabled} autoComplete="off" spellCheck={false} onChange={(event) => setCwd(event.target.value)} />
        </label></section>
      </div>
      {error !== null && <div className="plugin-form-error" role="alert">{error}</div>}
      <div className="plugin-editor-save"><button type="submit" className="plugin-primary-button" disabled={disabled || cleanedName.length === 0 || executable.length === 0} title="Changes apply to new sessions after the plugin configuration reloads.">{busy ? "Saving…" : "Save"}</button></div>
    </form>
  </div>;
}
