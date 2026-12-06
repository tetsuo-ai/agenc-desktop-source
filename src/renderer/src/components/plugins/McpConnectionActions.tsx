import type { ReactNode } from "react";
import type { PluginMcpCapabilities } from "../../../../shared/types.js";
import type { PluginUiMcp } from "./pluginUiTypes.js";

export function McpConnectionActions({ mcp, capabilities, connecting, disabled, onConnect, onCancel, onDisconnect }: {
  readonly mcp: PluginUiMcp;
  readonly capabilities?: PluginMcpCapabilities;
  readonly connecting: boolean;
  readonly disabled: boolean;
  readonly onConnect: () => void;
  readonly onCancel?: () => void;
  readonly onDisconnect?: () => void;
}): ReactNode {
  if (connecting) return <>
    <span className="plugin-scope-label" role="status">Connecting…</span>
    {onCancel !== undefined && <button className="plugin-auth-button" onClick={onCancel} aria-label={`Cancel connection to ${mcp.name}`}>Cancel</button>}
  </>;
  if (mcp.authenticationSupported !== true) {
    return mcp.needsAuth === true
      ? <span className="plugin-scope-label" title="Configure credentials in the server's source">Setup required</span> : null;
  }
  if (capabilities?.authenticate !== true) {
    return <span className="plugin-scope-label" title="Update AgenC Core to connect this server">Update Core</span>;
  }
  if (mcp.authenticated === true) return <>
    <span className="plugin-scope-label" role="status">Connected</span>
    {capabilities.logout && onDisconnect !== undefined && <button className="plugin-auth-button" disabled={disabled} onClick={onDisconnect} aria-label={`Disconnect ${mcp.name}`}>Disconnect</button>}
  </>;
  return <button className="plugin-auth-button" disabled={disabled} onClick={onConnect} aria-label={`Connect ${mcp.name}`}>Connect</button>;
}
