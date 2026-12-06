import type { PluginMcpCapabilities } from "../shared/types.js";

export const NO_MCP_CAPABILITIES: PluginMcpCapabilities = Object.freeze({
  inventory: false, upsert: false, setEnabled: false,
  authenticate: false, logout: false, oauth: false,
});

/** Fail closed: a readable inventory does not establish mutation support. */
export function parseMcpCapabilities(value: unknown): PluginMcpCapabilities {
  if (typeof value !== "object" || value === null) return NO_MCP_CAPABILITIES;
  const document = value as Record<string, unknown>;
  if (document.schemaVersion !== 1 || typeof document.capabilities !== "object" || document.capabilities === null) return NO_MCP_CAPABILITIES;
  const raw = document.capabilities as Record<string, unknown>;
  return {
    inventory: raw.inventory === true,
    upsert: raw.upsert === true,
    setEnabled: raw.setEnabled === true,
    authenticate: raw.authenticate === true,
    logout: raw.logout === true,
    oauth: raw.oauth === true,
  };
}
