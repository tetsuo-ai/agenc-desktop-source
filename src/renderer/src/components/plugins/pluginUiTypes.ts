import type {
  PluginCatalogEntry,
  PluginMcpEnvironmentEntry,
  PluginMcpCapabilities,
  PluginMcpOAuthConfig,
  PluginInfo,
  PluginStatusInfo,
  PluginSettingsResult,
  PluginSettingsSetParams,
} from "../../../../shared/types.js";
import { AGENC_PLUGIN_MARKETPLACE } from "../../../../shared/pluginCatalog.js";

export type PluginScope = "public" | "personal";
export type SkillScope = "personal" | "system" | "recommended";
export type PluginInstallScope = "user" | "project" | "local";
export type PluginIconKind =
  | "zeroday"
  | "iot"
  | "ledger"
  | "llm"
  | "github"
  | "figma"
  | "linear"
  | "notion"
  | "slack"
  | "openai"
  | "browser"
  | "code"
  | "docs"
  | "image"
  | "agenc";

export interface PluginUiComponentRow {
  readonly name: string;
  readonly displayName?: string;
  readonly description?: string;
  readonly argumentHint?: string;
}

export interface PluginUiPlugin {
  readonly id: string;
  /** Core's installed identifier, which may differ from the catalog identifier. */
  readonly installedId?: string;
  readonly name: string;
  readonly description: string;
  readonly source: string;
  readonly sourceKind?: PluginInfo["sourceKind"];
  readonly sourceLocation?: string;
  readonly sourcePath?: string;
  readonly sourceCommit?: string;
  readonly verificationState?: PluginInfo["verificationState"];
  readonly publisherKeyId?: string;
  readonly payloadDigest?: string;
  readonly lastRefreshTime?: string;
  readonly updateVerificationState?: PluginInfo["updateVerificationState"];
  readonly scope: PluginScope;
  readonly category: "Featured" | "Productivity" | "Creativity";
  readonly longDescription?: string;
  readonly developer?: string;
  readonly categoryLabel?: string;
  readonly capabilities?: readonly string[];
  readonly websiteUrl?: string;
  readonly privacyPolicyUrl?: string;
  readonly termsOfServiceUrl?: string;
  readonly prompts?: readonly string[];
  readonly skills?: readonly PluginUiComponentRow[];
  readonly commands?: readonly PluginUiComponentRow[];
  readonly icon: PluginIconKind;
  readonly accent?: string;
  /** Core-vetted local artwork served through the agenc-media protocol. */
  readonly logo?: string;
  readonly installed: boolean;
  readonly enabled: boolean;
  readonly installScope?: PluginInstallScope;
  readonly version?: string;
  readonly updateAvailable?: boolean;
  readonly needsSetup?: readonly string[];
}

export function pluginTrustLabel(plugin: PluginUiPlugin): string | undefined {
  if (plugin.verificationState === "verified") {
    return plugin.publisherKeyId === undefined
      ? "Verified signature"
      : `Verified, signed by ${plugin.publisherKeyId}`;
  }
  if (plugin.verificationState === "unsigned-local") return "Unsigned local plugin";
  if (plugin.verificationState === "failed") return "Verification failed";
  return undefined;
}

export function pluginUpdateLabel(plugin: PluginUiPlugin): string | undefined {
  if (plugin.updateVerificationState === "unavailable") return "Update check unavailable";
  if (plugin.updateVerificationState === "verified") {
    if (plugin.updateAvailable === true) return "Update available";
    if (plugin.updateAvailable === false) return "Up to date";
    return "Update check unavailable";
  }
  return undefined;
}

/** Catalog identity is retained for install; existing copies use Core's identity. */
export function pluginOperationId(plugin: Pick<PluginUiPlugin, "id" | "installedId">): string {
  return plugin.installedId ?? plugin.id;
}

export interface PluginUiSkill {
  readonly id: string;
  readonly path?: string;
  readonly whenToUse?: string;
  readonly argumentHint?: string;
  readonly pluginId?: string;
  readonly name: string;
  readonly description: string;
  readonly source: string;
  readonly scope: SkillScope;
  readonly icon?: PluginIconKind;
  readonly installed: boolean;
  readonly enabled: boolean;
}

export interface PluginUiApp {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly plugin: string;
  readonly icon: PluginIconKind;
  readonly enabled: boolean;
}

export type PluginMcpTransport = "stdio" | "http" | "sse";

export interface PluginUiMcp {
  readonly originalName?: string;
  readonly revision?: string;
  readonly name: string;
  readonly description: string;
  readonly plugin?: string;
  readonly transport: PluginMcpTransport;
  readonly target: string;
  readonly command?: string;
  readonly args: readonly string[];
  readonly env: readonly PluginMcpEnvironmentEntry[];
  readonly envPassthrough: readonly string[];
  readonly cwd?: string;
  readonly enabled: boolean;
  readonly authenticated?: boolean;
  readonly needsAuth?: boolean;
  readonly authenticationSupported?: boolean;
  readonly oauth?: PluginMcpOAuthConfig | null;
  readonly editable: boolean;
}

/** Keep the full Core identity for actions, but avoid repeating plugin prefixes in a row. */
export function mcpDisplayName(mcp: PluginUiMcp): string {
  return mcp.plugin !== undefined && /^plugin:[^:]+:[^:]+$/u.test(mcp.name)
    ? mcp.name.slice(mcp.name.lastIndexOf(":") + 1) : mcp.name;
}

export interface PluginUiMarketplace {
  readonly name: string;
  readonly source: string;
  readonly ref?: string;
  readonly sparse?: string;
  readonly pluginCount: number;
  readonly updateAvailable?: boolean;
  readonly builtIn?: boolean;
}

export interface PluginUiSnapshot {
  readonly settingsSupported?: boolean;
  readonly mcpCapabilities?: PluginMcpCapabilities;
  readonly plugins: readonly PluginUiPlugin[];
  readonly skills: readonly PluginUiSkill[];
  /** Core's reasons for skipping or degrading skills; absent when none. */
  readonly skillProblems?: readonly string[];
  readonly apps: readonly PluginUiApp[];
  readonly mcps: readonly PluginUiMcp[];
  readonly marketplaces: readonly PluginUiMarketplace[];
}

export interface PluginUiActions {
  readonly refresh: () => Promise<PluginUiSnapshot>;
  readonly settingsGet: (pluginId: string) => Promise<PluginSettingsResult>;
  readonly settingsSet: (pluginId: string, values: PluginSettingsSetParams["values"]) => Promise<PluginSettingsResult>;
  readonly settingsReset: (pluginId: string) => Promise<PluginSettingsResult>;
  readonly install: (pluginId: string) => Promise<void>;
  readonly uninstall: (
    pluginId: string,
    scope?: PluginInstallScope,
  ) => Promise<void>;
  readonly update: (
    pluginId: string,
    scope?: PluginInstallScope,
  ) => Promise<void>;
  readonly setEnabled: (pluginId: string, enabled: boolean) => Promise<void>;
  readonly removeMarketplace: (name: string) => Promise<void>;
  readonly upgradeMarketplace: (name?: string) => Promise<void>;
  readonly setMcpEnabled: (name: string, enabled: boolean) => Promise<void>;
  readonly saveMcp: (config: PluginUiMcp) => Promise<void>;
  readonly removeMcp: (name: string) => Promise<void>;
  readonly authenticateMcp: (name: string) => Promise<void>;
  readonly cancelMcpAuthentication?: (name: string) => Promise<void>;
  readonly logoutMcp?: (name: string) => Promise<void>;
}

/** What the surface shows before Core answers or when it answers nothing usable. */
export function emptyPluginUiSnapshot(): PluginUiSnapshot {
  return {
    settingsSupported: false,
    mcpCapabilities: { inventory: false, upsert: false, setEnabled: false, authenticate: false, logout: false, oauth: false },
    plugins: [],
    skills: [],
    apps: [],
    mcps: [],
    marketplaces: [],
  };
}

function isSnapshot(value: unknown): value is PluginUiSnapshot {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<PluginUiSnapshot>;
  return (
    Array.isArray(candidate.plugins) &&
    Array.isArray(candidate.skills) &&
    Array.isArray(candidate.apps) &&
    Array.isArray(candidate.mcps) &&
    Array.isArray(candidate.marketplaces)
  );
}

function isPluginStatus(value: unknown): value is PluginStatusInfo {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<PluginStatusInfo>;
  return (
    candidate.schemaVersion === 1 &&
    Array.isArray(candidate.plugins) &&
    Array.isArray(candidate.catalog) &&
    Array.isArray(candidate.marketplaces) &&
    Array.isArray(candidate.mcpServers) &&
    Array.isArray(candidate.apps) &&
    Array.isArray(candidate.skills)
  );
}

function displayCategory(category: string): PluginUiPlugin["category"] {
  const normalized = category.toLowerCase();
  if (
    normalized.includes("creative") ||
    normalized.includes("design") ||
    normalized.includes("media") ||
    normalized.includes("image")
  ) {
    return "Creativity";
  }
  if (
    normalized.includes("product") ||
    normalized.includes("business") ||
    normalized.includes("finance") ||
    normalized.includes("personal")
  ) {
    return "Productivity";
  }
  return "Featured";
}

function iconFor(entry: Pick<PluginCatalogEntry, "id" | "name" | "category">): PluginIconKind {
  const value = `${entry.id} ${entry.name} ${entry.category}`.toLowerCase();
  if (value.includes("zeroday") || value.includes("zero-day")) return "zeroday";
  if (value.includes("iot") || value.includes("hardware")) return "iot";
  if (value.includes("ledger") || value.includes("wallet")) return "ledger";
  if (value.includes("llm-checker") || value.includes("llm checker")) return "llm";
  if (value.includes("github")) return "github";
  if (value.includes("figma")) return "figma";
  if (value.includes("linear")) return "linear";
  if (value.includes("notion")) return "notion";
  if (value.includes("slack")) return "slack";
  if (value.includes("openai") || value.includes("chatgpt")) return "openai";
  // An unowned category glyph looks like a placeholder. Keep the official
  // AgenC mark until Core supplies a vetted local logo for the plugin.
  return "agenc";
}

function iconForSkill(entry: {
  readonly id: string;
  readonly name: string;
  readonly source: string;
}): PluginIconKind {
  const identity = `${entry.id} ${entry.name} ${entry.source}`.toLowerCase();
  if (identity.includes("github")) return "github";
  if (identity.includes("figma")) return "figma";
  if (identity.includes("linear")) return "linear";
  if (identity.includes("notion")) return "notion";
  if (identity.includes("slack")) return "slack";
  if (identity.includes("openai") || identity.includes("chatgpt")) return "openai";
  return "agenc";
}

function fromPluginStatus(status: PluginStatusInfo): PluginUiSnapshot {
  const catalogIds = new Set(status.catalog.map((entry) => entry.id));
  const entries: readonly (PluginCatalogEntry | PluginInfo)[] = status.catalog.length > 0
    ? [
        ...status.catalog,
        ...status.plugins.filter((plugin) => !catalogIds.has(plugin.id)),
      ]
    : status.plugins;
  const installedById = new Map(status.plugins.map((plugin) => [plugin.id, plugin]));
  const plugins = entries.map((entry): PluginUiPlugin => {
    const installed = installedById.get(entry.id);
    const availableCatalogEntry = installed === undefined && !entry.installed;
    const personal = "personal" in entry ? entry.personal === true : entry.scope !== undefined;
    return {
      id: entry.id,
      ...((installed?.installedId ?? entry.installedId) !== undefined
        ? { installedId: installed?.installedId ?? entry.installedId }
        : {}),
      name: entry.displayName || entry.name,
      description: entry.description || entry.detail,
      source: entry.developerName || entry.marketplace || entry.source,
      ...((installed?.sourceKind ?? (availableCatalogEntry ? entry.sourceKind : undefined)) !== undefined
        ? { sourceKind: installed?.sourceKind ?? entry.sourceKind } : {}),
      ...((installed?.sourceLocation ?? (availableCatalogEntry ? entry.sourceLocation : undefined)) !== undefined
        ? { sourceLocation: installed?.sourceLocation ?? entry.sourceLocation } : {}),
      ...((installed?.sourcePath ?? (availableCatalogEntry ? entry.sourcePath : undefined)) !== undefined
        ? { sourcePath: installed?.sourcePath ?? entry.sourcePath } : {}),
      ...((installed?.sourceCommit ?? (availableCatalogEntry ? entry.sourceCommit : undefined)) !== undefined
        ? { sourceCommit: installed?.sourceCommit ?? entry.sourceCommit } : {}),
      ...(installed?.verificationState !== undefined
        ? { verificationState: installed.verificationState } : {}),
      ...(installed?.publisherKeyId !== undefined
        ? { publisherKeyId: installed.publisherKeyId } : {}),
      ...(installed?.payloadDigest !== undefined
        ? { payloadDigest: installed.payloadDigest } : {}),
      ...(installed?.updateVerificationState !== undefined
        ? { updateVerificationState: installed.updateVerificationState } : {}),
      ...((installed?.lastRefreshTime ?? (availableCatalogEntry ? entry.lastRefreshTime : undefined)) !== undefined
        ? { lastRefreshTime: installed?.lastRefreshTime ?? entry.lastRefreshTime } : {}),
      scope: personal ? "personal" : "public",
      category: displayCategory(String(entry.category)),
      ...(entry.longDescription !== undefined
        ? { longDescription: entry.longDescription }
        : {}),
      ...(entry.developerName !== undefined
        ? { developer: entry.developerName }
        : {}),
      ...(entry.category !== undefined
        ? { categoryLabel: String(entry.category) }
        : {}),
      ...(entry.capabilities.length > 0
        ? { capabilities: entry.capabilities }
        : {}),
      ...(entry.websiteUrl !== undefined
        ? { websiteUrl: entry.websiteUrl }
        : {}),
      ...(entry.privacyPolicyUrl !== undefined
        ? { privacyPolicyUrl: entry.privacyPolicyUrl }
        : {}),
      ...(entry.termsOfServiceUrl !== undefined
        ? { termsOfServiceUrl: entry.termsOfServiceUrl }
        : {}),
      ...(entry.prompts !== undefined && entry.prompts.length > 0
        ? { prompts: entry.prompts }
        : {}),
      ...(entry.skills !== undefined && entry.skills.length > 0
        ? { skills: entry.skills }
        : {}),
      // An installed copy lists what Core registered. A plugin that is not
      // installed shows its catalog commands, as display text only.
      ...(installed?.commands !== undefined && installed.commands.length > 0
        ? { commands: installed.commands }
        : availableCatalogEntry && entry.commands !== undefined && entry.commands.length > 0
          ? { commands: entry.commands }
          : {}),
      icon: iconFor(entry),
      ...(entry.brandColor !== undefined ? { accent: entry.brandColor } : {}),
      ...(entry.logo?.startsWith("agenc-media://") === true
        ? { logo: entry.logo }
        : {}),
      installed: installed?.installed ?? entry.installed,
      enabled: installed?.enabled ?? entry.enabled,
      ...((installed?.scope ?? entry.scope) !== undefined
        ? { installScope: installed?.scope ?? entry.scope }
        : {}),
      ...(entry.version !== undefined ? { version: entry.version } : {}),
      ...((installed?.updateAvailable ?? (availableCatalogEntry ? entry.updateAvailable : undefined)) !== undefined
        ? { updateAvailable: installed?.updateAvailable ?? entry.updateAvailable } : {}),
      ...((installed?.needsSetup ?? entry.needsSetup) !== undefined
        ? { needsSetup: installed?.needsSetup ?? entry.needsSetup }
        : {}),
    };
  });

  return {
    plugins,
    ...(status.skillProblems !== undefined && status.skillProblems.length > 0
      ? { skillProblems: status.skillProblems }
      : {}),
    settingsSupported: status.capabilities.settings === true,
    mcpCapabilities: status.capabilities.mcp,
    apps: status.apps.map((app) => ({
      id: app.id,
      name: app.name,
      description: app.description,
      plugin: app.pluginId ?? "runtime",
      icon: iconFor({
        id: app.pluginId ?? app.id,
        name: app.name,
        category: "productivity",
      }),
      enabled: app.enabled,
    })),
    skills: status.skills.map((skill) => ({
      id: skill.id,
      ...(skill.path !== undefined ? { path: skill.path } : {}),
      ...(skill.whenToUse !== undefined ? { whenToUse: skill.whenToUse } : {}),
      ...(skill.argumentHint !== undefined
        ? { argumentHint: skill.argumentHint }
        : {}),
      pluginId: skill.pluginId,
      name: skill.name,
      description: skill.description,
      source: skill.source,
      scope:
        skill.source.toLowerCase().includes("system") ||
        skill.source.toLowerCase().includes("built-in") ||
        skill.source.toLowerCase().includes("managed")
          ? "system"
          : skill.source.toLowerCase().includes("personal") ||
              skill.source.toLowerCase().includes("project")
            ? "personal"
            : "recommended",
      icon: iconForSkill(skill),
      installed: skill.installed,
      enabled: skill.enabled,
    })),
    mcps: status.mcpServers.map((mcp) => ({
      originalName: mcp.name,
      ...(mcp.revision !== undefined ? { revision: mcp.revision } : {}),
      name: mcp.name,
      description: mcp.source,
      ...(mcp.pluginId !== undefined ? { plugin: mcp.pluginId } : {}),
      transport: mcp.transport === "unknown" ? "stdio" : mcp.transport,
      target: mcp.command ?? mcp.url ?? "",
      ...(mcp.command !== undefined ? { command: mcp.command } : {}),
      args: mcp.args,
      env: mcp.env,
      envPassthrough: mcp.envPassthrough,
      ...(mcp.cwd !== undefined ? { cwd: mcp.cwd } : {}),
      enabled: mcp.enabled,
      authenticated: mcp.authenticated,
      needsAuth: mcp.needsAuthentication,
      authenticationSupported: mcp.authenticationSupported === true,
      ...(mcp.oauth !== undefined ? { oauth: mcp.oauth } : {}),
      editable: mcp.editable && status.capabilities.mcp?.upsert === true,
    })),
    marketplaces: status.marketplaces.map((marketplace) => ({
      name: marketplace.name,
      source: marketplace.source,
      ...(marketplace.gitRef !== undefined ? { ref: marketplace.gitRef } : {}),
      ...(marketplace.sparsePath !== undefined ? { sparse: marketplace.sparsePath } : {}),
      pluginCount: marketplace.pluginCount,
      updateAvailable: marketplace.updateAvailable,
      // AgenC's own catalog is the only one offered: it cannot be removed.
      ...(marketplace.name === AGENC_PLUGIN_MARKETPLACE ? { builtIn: true } : {}),
    })),
  };
}

/** Accept the typed Core snapshot and gracefully enrich the legacy status. */
export function pluginUiSnapshotFrom(value: unknown): PluginUiSnapshot {
  if (isSnapshot(value)) return value;
  if (isPluginStatus(value)) return fromPluginStatus(value);
  if (typeof value === "object" && value !== null) {
    const nested = (value as { ui?: unknown; snapshot?: unknown }).ui ??
      (value as { snapshot?: unknown }).snapshot;
    if (isSnapshot(nested)) return nested;
  }

  // A legacy Core status carries only names and free text. The surface
  // shows exactly that: nothing is invented to fill the catalog.
  const fallback = emptyPluginUiSnapshot();
  if (typeof value !== "object" || value === null) return fallback;
  const legacy = value as {
    readonly plugins?: readonly { readonly name?: string; readonly detail?: string }[];
    readonly mcpServers?: readonly string[];
  };
  const plugins: PluginUiPlugin[] = [];
  const seen = new Set<string>();
  for (const plugin of legacy.plugins ?? []) {
    const name = plugin.name?.trim() ?? "";
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (name.length === 0 || id.length === 0 || seen.has(id)) continue;
    seen.add(id);
    plugins.push({
      id,
      name,
      description: plugin.detail?.trim() || "Configured in AgenC Core.",
      source: "Local configuration",
      scope: "personal",
      category: "Productivity",
      icon: "agenc",
      installed: true,
      enabled: true,
      installScope: "user",
    });
  }

  const mcps = legacy.mcpServers?.length
    ? legacy.mcpServers
        .filter((line) => !line.startsWith("No MCP servers"))
        .map((line): PluginUiMcp => {
          const name = line.split(/[\s:]/)[0]?.trim() || "mcp-server";
          const target = line.replace(/^\S+[:\s]*/, "").replace(/\s+\([^)]+\)\s*$/, "");
          const transport: PluginMcpTransport = line.includes("(stdio)")
            ? "stdio"
            : line.includes("(sse)")
              ? "sse"
              : "http";
          return {
            name,
            description: line,
            transport,
            target,
            ...(transport === "stdio" ? { command: target.split(/\s+/)[0] || target } : {}),
            args: [],
            env: [],
            envPassthrough: [],
            enabled: true,
            authenticated: true,
            editable: true,
          };
        })
    : [];
  return { ...fallback, plugins, mcps };
}

export function clonePluginUiSnapshot(snapshot: PluginUiSnapshot): PluginUiSnapshot {
  return {
    plugins: snapshot.plugins.map((plugin) => ({ ...plugin })),
    skills: snapshot.skills.map((skill) => ({ ...skill })),
    apps: snapshot.apps.map((app) => ({ ...app })),
    mcps: snapshot.mcps.map((mcp) => ({
      ...mcp,
      args: [...mcp.args],
      env: mcp.env.map((entry) => ({ ...entry })),
      envPassthrough: [...mcp.envPassthrough],
    })),
    marketplaces: snapshot.marketplaces.map((marketplace) => ({ ...marketplace })),
  };
}
