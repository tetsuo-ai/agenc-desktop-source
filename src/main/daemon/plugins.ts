/**
 * Plugin, skill and marketplace operations for DaemonBridge: the versioned
 * inventory assembled from Core's JSON commands, the skill paths Core
 * vouched for, and the install, update, enable, marketplace and MCP
 * commands.
 *
 * Bodies moved out of src/main/daemon.ts unchanged. Every function takes the
 * bridge fields it touches explicitly as `bridge` (PluginBridgeFields): the
 * `agenc` runner and the vouched skill paths.
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { shell } from "electron";

import {
  agencCatalogOnly,
  buildPluginStatus,
  isCoreConfigNotice,
  pluginSettingsCapability,
  listPersonalSkills,
  skillProblemsFromInventory,
  skillsFromInventory,
} from "../pluginInventory.js";
import { translateCatalogLogos } from "../pluginLogos.js";
import { parseMcpCapabilities } from "../mcpCapabilities.js";
import { resolveAgencHome } from "../../vendor/agenc-sdk/index.js";
import { isAgencCatalogPluginId } from "../../shared/pluginCatalog.js";
import type { runAgencCli } from "./cli.js";
import type {
  PluginInstallScope,
  PluginStatusInfo,
  SavePluginMcpServerRequest,
  PluginMcpCapabilities,
} from "../../shared/types.js";

/** Bridge fields the plugin, skill and MCP operations read and write. */
export interface PluginBridgeFields {
  /** The `agenc <args>` runner; every command below goes through it. */
  readonly runAgencCli: typeof runAgencCli;
  /** Skill dirs Core vouched for in the last status; the only paths the
   *  renderer may read, open, reveal, or trash. */
  skillPaths: Set<string>;
  readonly mcpAuthRuns: Map<string, AbortController>;
  readonly daemonCapabilities: () => unknown;
  /**
   * False once this Core refused `plugin list --no-refresh` (a Core from
   * before agenc-core #3636): plain `plugin list` is read then.
   */
  localListing?: boolean;
}

export function createPluginBridgeFields(
  runner: PluginBridgeFields["runAgencCli"],
  daemonCapabilities: () => unknown = () => undefined,
): PluginBridgeFields {
  return { runAgencCli: runner, daemonCapabilities, skillPaths: new Set<string>(), mcpAuthRuns: new Map() };
}

export interface PluginStatusOptions {
  /**
   * Read AgenC's plugin catalog too. Core registers AgenC's marketplace and
   * fetches it and every plugin's logo on that read (2.7 MB into a fresh
   * home in 0.1.13's first run), and refreshes it after an hour, so only the
   * Plugins page asks for it (product decision, 2026-11-22). Setup, startup, the
   * composer and the "+" menu read what is on this computer.
   */
  readonly catalog?: boolean;
}

/** Older Core answers `plugin list --no-refresh` with this refusal. */
const NO_LOCAL_LISTING = /does not accept argument '--no-refresh'/u;

async function mcpCapabilityDocument(bridge: PluginBridgeFields): Promise<unknown> {
  try {
    return JSON.parse(await bridge.runAgencCli(["mcp", "capabilities", "--json"], { timeoutMs: 15_000 }));
  } catch {
    return undefined;
  }
}

async function requireMcpCapability(bridge: PluginBridgeFields, capability: keyof PluginMcpCapabilities): Promise<void> {
  if (!parseMcpCapabilities(await mcpCapabilityDocument(bridge))[capability]) {
    throw new Error("Update AgenC Core to use this MCP action.");
  }
}

/**
 * Versioned plugin inventory assembled exclusively from Core JSON APIs.
 * Without `options.catalog` nothing is fetched: no catalog, no marketplace
 * refresh, no update check (`plugin list --no-refresh`).
 */
export async function pluginStatus(
  bridge: PluginBridgeFields,
  options: PluginStatusOptions = {},
): Promise<PluginStatusInfo> {
  const diagnostics: string[] = [];
  const read = async (args: readonly string[]): Promise<unknown> => JSON.parse(
    await bridge.runAgencCli(args, {
      // Core JSON commands can exceed an OS pipe buffer. Some Core
      // releases exit immediately after writing, which truncates piped
      // stdout before Desktop can parse it.
      fileBackedOutput: true,
    }),
  ) as unknown;
  const json = async (
    label: string,
    args: readonly string[] | (() => Promise<unknown>),
  ): Promise<unknown | undefined> => {
    try {
      return typeof args === "function" ? await args() : await read(args);
    } catch (error) {
      // A failed CLI may include config warnings alongside its actual error.
      // A JSON parse error may also quote arbitrary Core output.
      const detail = error instanceof SyntaxError ? "Core returned invalid JSON" :
        (error instanceof Error ? error.message : String(error))
          .split(/\r?\n/u).filter(line => !isCoreConfigNotice(line)).join("\n").trim();
      // A read that timed out (Core still starting) is not a version problem.
      const named = /\btimed out$/u.test(detail)
        ? label.replace(/ requires a newer AgenC Core$/u, " did not load in time")
        : label;
      diagnostics.push(detail ? `${named}: ${detail}` : named);
      return undefined;
    }
  };
  const capabilitiesPromise = mcpCapabilityDocument(bridge);
  // Core refreshes the marketplace on catalog read. List after that so its
  // digest comparison uses the same cached marketplace revision.
  const catalog = options.catalog === true
    ? await json("Plugin catalog requires a newer AgenC Core", [
      "plugin", "marketplace", "catalog", "--product", "desktop", "--json",
    ])
    : undefined;
  const [installed, marketplaces, mcp, skillsInventory, mcpCapabilities] =
    await Promise.all([
    json("Installed plugins unavailable", options.catalog === true
      // The Plugins page: the update check refreshes what is stale.
      ? ["plugin", "list", "--json"]
      : () => localPluginList(bridge, read)),
    json("Plugin marketplaces unavailable", [
      "plugin",
      "marketplace",
      "list",
      "--json",
    ]),
    // `doctor --config-only --json` is the readonly inventory document
    // this pane parses (servers[].serverName/definitions/liveCheck);
    // `mcp list` is the human health-check listing and takes no flags.
    capabilitiesPromise.then((document) => json("MCP inventory unavailable", parseMcpCapabilities(document).inventory
      ? ["mcp", "inventory", "--json"] : [
      "mcp",
      "doctor",
      "--config-only",
      "--json",
    ])),
    json("Skill inventory requires a newer AgenC Core", [
      "skills",
      "list",
      "--json",
    ]),
    capabilitiesPromise,
  ]);
  return buildPluginStatus({
    // Core reports verified absolute logo paths; the renderer only
    // accepts opaque agenc-media URLs, so register and rewrite here.
    installed: translateCatalogLogos(installed),
    marketplaces,
    // AgenC's own catalog only: nothing from another marketplace is offered.
    catalog: catalog === undefined ? undefined : translateCatalogLogos(agencCatalogOnly(catalog)),
    mcp,
    mcpCapabilities,
    settingsSupported: pluginSettingsCapability(bridge.daemonCapabilities()),
    // Skills are their own concept, not a plugin alias. The runtime's
    // own inventory (built-in, personal, project) comes first; the
    // directory scan stays as a fallback for older Cores.
    skills: registerSkillPaths(bridge, [
      ...skillsFromInventory(skillsInventory),
      ...listPersonalSkills(resolveAgencHome(process.env)),
    ]),
    skillProblems: skillProblemsFromInventory(skillsInventory),
    diagnostics,
  });
}

/**
 * What is installed, read from this computer only. Core's plain listing also
 * refreshes a marketplace older than an hour and checks for updates, which
 * belongs to the Plugins page. A Core without the local listing refuses its
 * flag once, and is read the old way from then on.
 */
async function localPluginList(
  bridge: PluginBridgeFields,
  read: (args: readonly string[]) => Promise<unknown>,
): Promise<unknown> {
  if (bridge.localListing !== false) {
    try {
      const listed = await read(["plugin", "list", "--json", "--no-refresh"]);
      bridge.localListing = true;
      return listed;
    } catch (error) {
      if (!(error instanceof Error && NO_LOCAL_LISTING.test(error.message))) throw error;
      bridge.localListing = false;
    }
  }
  return read(["plugin", "list", "--json"]);
}

export function registerSkillPaths(
  bridge: PluginBridgeFields,
  rows: readonly unknown[],
): readonly unknown[] {
  bridge.skillPaths = new Set<string>();
  return rows.map((row) => {
    const record = row as { path?: unknown };
    const path = record.path;
    if (typeof path !== "string" || path.length === 0) return row;
    // Only vouch for a dir that really holds a SKILL.md; a naming
    // mismatch degrades the row to metadata-only instead of failing
    // file operations later.
    if (!existsSync(join(path, "SKILL.md"))) {
      const { path: _dropped, ...rest } = record as Record<string, unknown>;
      return rest;
    }
    bridge.skillPaths.add(path);
    return row;
  });
}

export function assertSkillPath(
  bridge: PluginBridgeFields,
  path: string,
): string {
  if (!bridge.skillPaths.has(path)) {
    throw new Error("unknown skill path");
  }
  return path;
}

export async function skillMarkdown(
  bridge: PluginBridgeFields,
  path: string,
): Promise<string> {
  const root = assertSkillPath(bridge, path);
  const file = join(root, "SKILL.md");
  const raw = await readFile(file, "utf8");
  return raw.length > 128 * 1024 ? raw.slice(0, 128 * 1024) : raw;
}

export function skillMarkdownPath(
  bridge: PluginBridgeFields,
  path: string,
): string {
  return join(assertSkillPath(bridge, path), "SKILL.md");
}

export async function skillTrash(
  bridge: PluginBridgeFields,
  path: string,
): Promise<void> {
  const root = assertSkillPath(bridge, path);
  await shell.trashItem(root);
  bridge.skillPaths.delete(root);
}

/**
 * Install one plugin the person picked on the Plugins page. Only AgenC's own
 * catalog is offered, so only its plugins install; Core writes them into its
 * own plugin store (user scope, under AGENC_HOME).
 */
export async function pluginInstall(
  bridge: PluginBridgeFields,
  pluginId: string,
): Promise<void> {
  if (!isAgencCatalogPluginId(pluginId)) {
    throw new Error("Only plugins from AgenC's own catalog can be installed.");
  }
  await bridge.runAgencCli(
    [
      "plugin",
      "marketplace",
      "install",
      pluginId,
      "--product",
      "desktop",
    ],
    { timeoutMs: 5 * 60_000 },
  );
}

export async function pluginUninstall(
  bridge: PluginBridgeFields,
  pluginId: string,
  installScope?: PluginInstallScope,
): Promise<void> {
  await bridge.runAgencCli([
    "plugin",
    "uninstall",
    pluginId,
    ...(installScope !== undefined ? ["--scope", installScope] : []),
  ]);
}

export async function pluginUpdate(
  bridge: PluginBridgeFields,
  pluginId: string,
  installScope?: PluginInstallScope,
): Promise<void> {
  await bridge.runAgencCli(
    [
      "plugin",
      "update",
      pluginId,
      ...(installScope !== undefined ? ["--scope", installScope] : []),
    ],
    { timeoutMs: 5 * 60_000 },
  );
}

export async function pluginSetEnabled(
  bridge: PluginBridgeFields,
  pluginId: string,
  enabled: boolean,
): Promise<void> {
  await bridge.runAgencCli([
    "plugin",
    enabled ? "enable" : "disable",
    pluginId,
  ]);
}

export async function pluginMarketplaceRemove(
  bridge: PluginBridgeFields,
  name: string,
): Promise<void> {
  await bridge.runAgencCli(["plugin", "marketplace", "remove", name]);
}

export async function pluginMarketplaceUpgrade(
  bridge: PluginBridgeFields,
  name?: string,
): Promise<void> {
  await bridge.runAgencCli(
    [
      "plugin",
      "marketplace",
      "upgrade",
      ...(name !== undefined ? [name] : []),
    ],
    { timeoutMs: 5 * 60_000 },
  );
}

export async function pluginMcpSetEnabled(
  bridge: PluginBridgeFields,
  name: string,
  enabled: boolean,
): Promise<void> {
  await requireMcpCapability(bridge, "setEnabled");
  await bridge.runAgencCli(["mcp", enabled ? "enable" : "disable", name]);
}

export async function pluginMcpSave(
  bridge: PluginBridgeFields,
  request: SavePluginMcpServerRequest,
): Promise<void> {
  await requireMcpCapability(bridge, "upsert");
  await bridge.runAgencCli(
    ["mcp", "upsert", "--json"],
    {
      // Core owns the schema-aware merge. Passing the renderer's validated
      // PATCH intact preserves opaque secrets and fields introduced by a
      // newer Core instead of reconstructing a lossy replacement here.
      stdin: `${JSON.stringify(request)}\n`,
    },
  );
}

export async function pluginMcpAuthenticate(
  bridge: PluginBridgeFields,
  name: string,
): Promise<void> {
  if (bridge.mcpAuthRuns.size > 0) throw new Error("Finish or cancel the current MCP connection first.");
  const controller = new AbortController();
  bridge.mcpAuthRuns.set(name, controller);
  try {
    await requireMcpCapability(bridge, "authenticate");
    controller.signal.throwIfAborted();
    const output = await bridge.runAgencCli(["mcp", "authenticate", name, "--json"], {
      timeoutMs: 5 * 60_000, signal: controller.signal, structuredJsonError: true,
    });
    controller.signal.throwIfAborted();
    requireMcpAuthenticationConfirmation(output, name, true);
  } catch (error) {
    if (controller.signal.aborted) throw new Error("Connection cancelled.");
    throw error;
  } finally {
    bridge.mcpAuthRuns.delete(name);
  }
}

export function pluginMcpCancelAuthentication(bridge: PluginBridgeFields, name: string): void {
  bridge.mcpAuthRuns.get(name)?.abort();
}

export async function pluginMcpLogout(bridge: PluginBridgeFields, name: string): Promise<void> {
  if (bridge.mcpAuthRuns.has(name)) throw new Error("Cancel the connection before disconnecting.");
  await requireMcpCapability(bridge, "logout");
  const output = await bridge.runAgencCli(["mcp", "logout", name, "--json"], { structuredJsonError: true });
  requireMcpAuthenticationConfirmation(output, name, false);
}

function requireMcpAuthenticationConfirmation(output: string, name: string, authenticated: boolean): void {
  // Malformed CLI output may contain private provider diagnostics. Never echo
  // JSON parser excerpts into the renderer or infer success from exit code alone.
  try {
    const result: unknown = JSON.parse(output);
    if (result && typeof result === "object" && !Array.isArray(result)) {
      const value = result as Record<string, unknown>;
      if (value.schemaVersion === 1 && value.name === name && value.authenticated === authenticated) return;
    }
  } catch { /* Report only the safe contract error below. */ }
  throw new Error(`Core did not confirm the MCP ${authenticated ? "connection" : "disconnection"}.`);
}
