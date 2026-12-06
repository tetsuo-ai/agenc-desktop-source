import { ownValue } from "../shared/ownValue.js";
import { slugName } from "../shared/slugName.js";
import { closeSync, openSync, readSync, readdirSync, type Dirent } from "node:fs";
import { join } from "node:path";
import type {
  PluginComponentRowInfo,
  PluginCatalogEntry,
  PluginComponentSummary,
  PluginInfo,
  PluginMarketplaceInfo,
  PluginMcpServerInfo,
  PluginStatusInfo,
} from "../shared/types.js";
import { AGENC_PLUGIN_MARKETPLACE, isAgencCatalogPluginId } from "../shared/pluginCatalog.js";
import { parseMcpCapabilities } from "./mcpCapabilities.js";
import { mcpOAuthSchema } from "./pluginRequests.js";

type JsonRecord = Record<string, unknown>;

export interface PluginInventorySources {
  readonly installed?: unknown;
  readonly catalog?: unknown;
  readonly marketplaces?: unknown;
  readonly mcp?: unknown;
  readonly mcpCapabilities?: unknown;
  readonly settingsSupported?: boolean;
  /** Standalone skill rows (personal skills), independent of plugins. */
  readonly skills?: readonly unknown[];
  /** Core's skill loader warnings, from skillProblemsFromInventory. */
  readonly skillProblems?: readonly string[];
  readonly diagnostics?: readonly string[];
}

const EMPTY_COUNTS = { apps: 0, skills: 0, mcpServers: 0 } as const;

/** Core 0.19.38 emitted the account notice before config warnings had a consistent tag. */
export function isCoreConfigNotice(message: string): boolean {
  return message.startsWith("[agenc:config] ") ||
    message === "AgenC accounts no longer provide models. Use your own provider credentials or a local server.";
}

/**
 * Keep only AgenC's own marketplace in a catalog document from Core, in
 * either of its shapes (marketplaces with nested rows, or flat rows that name
 * their marketplace). Desktop offers nothing from another marketplace, even
 * one the person added before (product decision, 2026-11-22), so neither its rows nor
 * its load errors reach the Plugins page.
 */
export function agencCatalogOnly(document: unknown): unknown {
  const root = record(document);
  if (root === undefined) return document;
  // The enveloped shape normalizeCliDocument also reads.
  if ("ok" in root && "result" in root) return { ...root, result: agencCatalogOnly(root.result) };
  const ours = (name: string | undefined): boolean => name === AGENC_PLUGIN_MARKETPLACE;
  const ownRow = (row: unknown): boolean => {
    const raw = record(row);
    const marketplace = string(raw?.marketplace) ?? string(raw?.marketplaceName);
    if (marketplace !== undefined) return ours(marketplace);
    const id = string(raw?.id) ?? string(raw?.pluginId);
    return id !== undefined && isAgencCatalogPluginId(id);
  };
  const ownError = (entry: unknown): boolean => {
    const marketplace = string(record(entry)?.marketplace);
    return marketplace === undefined || ours(marketplace);
  };
  return {
    ...root,
    ...(Array.isArray(root.marketplaces)
      ? { marketplaces: root.marketplaces.filter((entry) => ours(string(record(entry)?.name))) }
      : {}),
    ...(Array.isArray(root.plugins) ? { plugins: root.plugins.filter(ownRow) } : {}),
    ...(Array.isArray(root.errors) ? { errors: root.errors.filter(ownError) } : {}),
  };
}

/** Settings exist only when this daemon connection negotiated every operation. */
export function pluginSettingsCapability(capabilities: unknown): boolean {
  if (capabilities === null || typeof capabilities !== "object") return false;
  const methods = (capabilities as Record<string, unknown>)["daemon.methods"];
  if (methods === null || typeof methods !== "object" || Array.isArray(methods)) return false;
  const entries = methods as Record<string, unknown>;
  return entries["plugin.settings.get"] === true && entries["plugin.settings.set"] === true && entries["plugin.settings.reset"] === true;
}

export function buildPluginStatus(
  sources: PluginInventorySources,
): PluginStatusInfo {
  const diagnostics = [...(sources.diagnostics ?? [])];
  const installedResult = normalizeCliDocument(
    sources.installed,
    "installed plugins",
    diagnostics,
  );
  const catalogResult = normalizeCliDocument(
    sources.catalog,
    "plugin catalog",
    diagnostics,
  );
  const marketplaceResult = normalizeCliDocument(
    sources.marketplaces,
    "plugin marketplaces",
    diagnostics,
  );
  const mcpResult = normalizeCliDocument(
    sources.mcp,
    "MCP inventory",
    diagnostics,
  );

  const installed = parseInstalled(installedResult, diagnostics);
  const marketplaces = parseMarketplaces(
    marketplaceResult,
    catalogResult,
    diagnostics,
  );
  const catalog = parseCatalog(catalogResult, installed, diagnostics);
  const installedWithCatalog = mergeInstalledMetadata(installed, catalog);
  const mcpServers = parseMcpServers(mcpResult, diagnostics);
  const components = parseComponents(
    catalogResult,
    installedWithCatalog,
    catalog,
    sources.skills,
  );

  return {
    schemaVersion: 1,
    capabilities: {
      catalog: catalogResult !== undefined,
      marketplaceInstall:
        catalogResult !== undefined,
      structuredMcp: mcpResult !== undefined,
      settings: sources.settingsSupported === true,
      mcp: parseMcpCapabilities(sources.mcpCapabilities),
      ...(diagnostics.length > 0
        ? { reason: diagnostics.join(" · ") }
        : {}),
    },
    plugins: installedWithCatalog,
    catalog,
    marketplaces,
    mcpServers,
    apps: components.apps,
    skills: components.skills,
    ...(sources.skillProblems !== undefined && sources.skillProblems.length > 0
      ? { skillProblems: sources.skillProblems }
      : {}),
    errors: uniqueStrings([
      ...diagnostics,
      // Older Cores mixed config warnings into a successful installed listing.
      ...readErrors(installedResult).filter(message => !isCoreConfigNotice(message)),
      ...readErrors(catalogResult),
      ...readErrors(mcpResult),
    ]),
  };
}

function mergeInstalledMetadata(
  installed: readonly PluginInfo[],
  catalog: readonly PluginCatalogEntry[],
): PluginInfo[] {
  const byId = new Map(catalog.map((entry) => [entry.id, entry]));
  const byName = uniquePluginNames(catalog);
  const installedByName = uniquePluginNames(installed);
  return installed.map((plugin) => {
    const metadata =
      byId.get(plugin.id) ??
      byId.get(plugin.source) ??
      (installedByName.get(plugin.name.toLowerCase()) === plugin
        ? byName.get(plugin.name.toLowerCase())
        : undefined);
    if (!metadata || !catalogMatchesInstalledIdentity(plugin, metadata.id, metadata.marketplace)) return plugin;
    return {
      ...plugin,
      id: metadata.id,
      displayName: metadata.displayName,
      description: metadata.description,
      ...(metadata.developerName ? { developerName: metadata.developerName } : {}),
      ...(metadata.marketplace ? { marketplace: metadata.marketplace } : {}),
      category: metadata.category,
      capabilities: plugin.capabilities.length > 0
        ? plugin.capabilities
        : metadata.capabilities,
      components: metadata.components,
      ...(plugin.updateAvailable !== undefined
        ? { updateAvailable: plugin.updateAvailable } : {}),
      ...(plugin.lastRefreshTime !== undefined
        ? { lastRefreshTime: plugin.lastRefreshTime } : {}),
      ...(metadata.brandColor ? { brandColor: metadata.brandColor } : {}),
      ...(metadata.logo ? { logo: metadata.logo } : {}),
      ...((plugin.longDescription ?? metadata.longDescription) !== undefined
        ? { longDescription: plugin.longDescription ?? metadata.longDescription }
        : {}),
      ...((plugin.websiteUrl ?? metadata.websiteUrl) !== undefined
        ? { websiteUrl: plugin.websiteUrl ?? metadata.websiteUrl }
        : {}),
      ...((plugin.privacyPolicyUrl ?? metadata.privacyPolicyUrl) !== undefined
        ? { privacyPolicyUrl: plugin.privacyPolicyUrl ?? metadata.privacyPolicyUrl }
        : {}),
      ...((plugin.termsOfServiceUrl ?? metadata.termsOfServiceUrl) !== undefined
        ? {
            termsOfServiceUrl:
              plugin.termsOfServiceUrl ?? metadata.termsOfServiceUrl,
          }
        : {}),
      ...((plugin.prompts ?? metadata.prompts) !== undefined
        ? { prompts: plugin.prompts ?? metadata.prompts }
        : {}),
      ...((plugin.skills ?? metadata.skills) !== undefined
        ? { skills: plugin.skills ?? metadata.skills }
        : {}),
      ...(plugin.commands !== undefined ? { commands: plugin.commands } : {}),
      ...(plugin.needsSetup !== undefined ? { needsSetup: plugin.needsSetup } : {}),
    };
  });
}

function parseInstalled(
  value: unknown,
  diagnostics: string[],
): PluginInfo[] {
  const root = record(value);
  const rows = array(root?.plugins);
  if (value !== undefined && root === undefined) {
    diagnostics.push("Core returned an invalid installed-plugin document");
  }
  return rows
    .map((raw) => installedPlugin(raw))
    .filter((entry): entry is PluginInfo => entry !== undefined)
    .sort((left, right) => left.displayName.localeCompare(right.displayName));
}

const SKILL_ORIGIN_LABELS: Record<string, string> = {
  "built-in": "Built-in",
  personal: "Personal skill",
  project: "Project skill",
  managed: "Managed skill",
};

/**
 * Rows from `agenc skills list --json` — the runtime's own inventory.
 * Plugin-shipped skills are skipped here: they arrive through plugin
 * metadata with install semantics and richer provenance labels.
 */
export function skillsFromInventory(value: unknown): readonly unknown[] {
  const root = record(value);
  const rows = array(root?.skills);
  const out: Record<string, unknown>[] = [];
  for (const entry of rows) {
    const raw = record(entry);
    const name = string(raw?.name);
    const origin = string(raw?.origin);
    if (!raw || !name || origin === undefined) continue;
    const label = ownValue(SKILL_ORIGIN_LABELS, origin);
    if (label === undefined) continue;
    if (boolean(raw.userInvocable, true) === false) continue;
    // Core reports the discovery root; the skill itself lives in the
    // conventionally named child folder. The daemon verifies SKILL.md
    // exists there before trusting the path for file operations.
    const root = string(raw.root);
    out.push({
      id: `${origin}:skill:${name}`,
      name: string(raw.displayName) ?? slugName(name),
      ...(string(raw.description) !== undefined
        ? { description: string(raw.description) }
        : {}),
      source: label,
      ...(string(raw.whenToUse) !== undefined
        ? { whenToUse: string(raw.whenToUse) }
        : {}),
      ...(string(raw.argumentHint) !== undefined
        ? { argumentHint: string(raw.argumentHint) }
        : {}),
      ...(root !== undefined && root !== ""
        ? { path: join(root, name) }
        : {}),
      installed: true,
      enabled: true,
    });
  }
  return out;
}

/** Warnings shown individually; past this the list ends with a count. */
const SKILL_PROBLEMS_SHOWN = 100;
const SKILL_PROBLEM_MAX_LENGTH = 500;
const SKILL_PROBLEM_TRUNCATION_MARKER = "...";

/**
 * Core's reasons for skipping or degrading skills, from the `errors` array
 * of `agenc skills list --json`: a folder with no SKILL.md, a skill that
 * lost its name to another root, frontmatter that did not parse, a missing
 * description. Without them a skill that never loaded simply is not in the
 * list, and nothing says why.
 */
export function skillProblemsFromInventory(value: unknown): readonly string[] {
  const problems = uniqueStrings(
    array(record(value)?.errors).flatMap((entry) =>
      typeof entry === "string" && entry.trim().length > 0 ? [entry.trim()] : [],
    ),
  );
  const shown = problems.slice(0, SKILL_PROBLEMS_SHOWN).map((problem) =>
    problem.length > SKILL_PROBLEM_MAX_LENGTH
      ? `${problem.slice(0, SKILL_PROBLEM_MAX_LENGTH - SKILL_PROBLEM_TRUNCATION_MARKER.length)}${SKILL_PROBLEM_TRUNCATION_MARKER}`
      : problem,
  );
  if (problems.length <= SKILL_PROBLEMS_SHOWN) return shown;
  const hidden = problems.length - SKILL_PROBLEMS_SHOWN;
  return [
    ...shown,
    `${hidden} more warning${hidden === 1 ? "" : "s"} not shown`,
  ];
}

/** Bounded frontmatter read: listing skills must never slurp documents. */
const SKILL_FRONTMATTER_MAX_BYTES = 8 * 1024;

/**
 * Standalone personal skills: every `<agencHome>/skills/<name>/SKILL.md`
 * folder is a skill in its own right — loaded into sessions by Core with
 * no plugin involved. Reported with a `personal` source so the UI files
 * it under the personal scope.
 */
export function listPersonalSkills(agencHome: string): readonly unknown[] {
  const rows: Record<string, unknown>[] = [];
  const skillsRoot = join(agencHome, "skills");
  let entries: Dirent[];
  try {
    entries = readdirSync(skillsRoot, { withFileTypes: true });
  } catch {
    return rows;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const name = entry.name;
    let description: string | undefined;
    try {
      const fd = openSync(join(skillsRoot, name, "SKILL.md"), "r");
      try {
        const buffer = Buffer.alloc(SKILL_FRONTMATTER_MAX_BYTES);
        const bytes = readSync(fd, buffer, 0, buffer.length, 0);
        const head = buffer.subarray(0, bytes).toString("utf8");
        const match = /^description:\s*(.+)$/mu.exec(head);
        if (match?.[1] !== undefined) {
          description = match[1].trim().slice(0, 280);
        }
      } finally {
        closeSync(fd);
      }
    } catch {
      continue;
    }
    rows.push({
      id: `personal:skill:${name}`,
      name: slugName(name),
      ...(description !== undefined ? { description } : {}),
      path: join(skillsRoot, name),
      pluginId: "personal",
      source: "Personal skill",
      installed: true,
      enabled: true,
    });
  }
  return rows;
}

function componentRows(
  value: unknown,
): readonly PluginComponentRowInfo[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows = value.flatMap((entry): PluginComponentRowInfo[] => {
    const raw = record(entry);
    const name = string(raw?.name);
    if (!raw || !name) return [];
    const description = string(raw.description);
    const displayName = string(raw.displayName);
    const argumentHint = string(raw.argumentHint);
    return [{
      name,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(argumentHint !== undefined ? { argumentHint } : {}),
    }];
  });
  return rows.length > 0 ? rows : undefined;
}

function installedPlugin(value: unknown): PluginInfo | undefined {
  const raw = record(value);
  const name = string(raw?.name);
  if (!raw || !name) return undefined;
  const ui = record(raw.interface);
  const source = string(raw.source) ?? string(raw.root) ?? "local";
  const id = string(raw.id) ?? name;
  const skills = componentRows(raw.skills);
  const commands = componentRows(raw.commands);
  const developerName = string(ui?.developerName) ?? string(raw.developerName);
  const brandColor = string(ui?.brandColor) ?? string(raw.brandColor);
  return {
    id,
    installedId: id,
    ...(strings(raw.needsSetup).length > 0 ? { needsSetup: strings(raw.needsSetup) } : {}),
    name,
    displayName:
      string(ui?.displayName) ?? string(raw.displayName) ?? slugName(name),
    description:
      string(ui?.shortDescription) ??
      string(raw.description) ??
      "Installed AgenC plugin",
    detail: boolean(raw.enabled, true) ? "enabled" : "disabled",
    ...(string(raw.version) !== undefined
      ? { version: string(raw.version) }
      : {}),
    ...(developerName !== undefined ? { developerName } : {}),
    source,
    ...(["marketplace", "git", "local"].includes(string(raw.sourceKind) ?? "")
      ? { sourceKind: string(raw.sourceKind) as PluginInfo["sourceKind"] } : {}),
    ...(string(raw.sourceLocation) !== undefined ? { sourceLocation: string(raw.sourceLocation) } : {}),
    ...(string(raw.sourcePath) !== undefined ? { sourcePath: string(raw.sourcePath) } : {}),
    ...(string(raw.sourceCommit) !== undefined ? { sourceCommit: string(raw.sourceCommit) } : {}),
    ...(["verified", "unsigned-local", "failed"].includes(string(raw.verificationState) ?? "")
      ? { verificationState: string(raw.verificationState) as PluginInfo["verificationState"] } : {}),
    ...(string(raw.publisherKeyId) !== undefined ? { publisherKeyId: string(raw.publisherKeyId) } : {}),
    ...(string(raw.payloadDigest) !== undefined ? { payloadDigest: string(raw.payloadDigest) } : {}),
    ...(string(raw.lastRefreshTime) !== undefined ? { lastRefreshTime: string(raw.lastRefreshTime) } : {}),
    ...(string(raw.updateVerificationState) === "verified" ||
      string(raw.updateVerificationState) === "unavailable"
      ? { updateVerificationState: string(raw.updateVerificationState) as PluginInfo["updateVerificationState"] }
      : string(raw.updateVerificationState) !== undefined
        ? { updateVerificationState: "unavailable" as const } : {}),
    ...(string(raw.marketplace) !== undefined
      ? { marketplace: string(raw.marketplace) }
      : {}),
    ...(scope(raw.scope) !== undefined ? { scope: scope(raw.scope) } : {}),
    category: string(ui?.category) ?? string(raw.category) ?? "personal",
    capabilities: strings(ui?.capabilities ?? raw.capabilities),
    components: componentCounts(
      raw.components ?? {
        apps: 0,
        skills: componentLength(raw.skills),
        mcpServers: 0,
      },
    ),
    ...(brandColor !== undefined ? { brandColor } : {}),
    ...(localArtwork(string(raw.logo)) !== undefined
      ? { logo: localArtwork(string(raw.logo)) }
      : {}),
    ...(string(ui?.longDescription) !== undefined
      ? { longDescription: string(ui?.longDescription) }
      : {}),
    ...(string(ui?.websiteUrl) !== undefined
      ? { websiteUrl: string(ui?.websiteUrl) }
      : {}),
    ...(string(ui?.privacyPolicyUrl) !== undefined
      ? { privacyPolicyUrl: string(ui?.privacyPolicyUrl) }
      : {}),
    ...(string(ui?.termsOfServiceUrl) !== undefined
      ? { termsOfServiceUrl: string(ui?.termsOfServiceUrl) }
      : {}),
    ...(strings(ui?.defaultPrompt).length > 0
      ? { prompts: strings(ui?.defaultPrompt) }
      : {}),
    ...(skills !== undefined ? { skills } : {}),
    ...(commands !== undefined ? { commands } : {}),
    installed: true,
    enabled: boolean(raw.enabled, true),
    ...(typeof raw.updateAvailable === "boolean"
      ? { updateAvailable: raw.updateAvailable } : {}),
  };
}

function parseCatalog(
  value: unknown,
  installed: readonly PluginInfo[],
  diagnostics: string[],
): PluginCatalogEntry[] {
  const root = record(value);
  if (value !== undefined && root === undefined) {
    diagnostics.push("Core returned an invalid plugin catalog document");
    return [];
  }
  const directRows = array(root?.plugins);
  const nestedRows = array(root?.marketplaces).flatMap((marketplace) => {
    const market = record(marketplace);
    const marketplaceName = string(market?.name) ?? "marketplace";
    return array(market?.plugins).map((plugin) => ({
      marketplaceName,
      plugin,
    }));
  });
  const rows: readonly { marketplaceName?: string; plugin: unknown }[] =
    directRows.length > 0
      ? directRows.map((plugin) => ({ plugin }))
      : nestedRows;
  const installedById = new Map(installed.map((plugin) => [plugin.id, plugin]));
  const installedByName = uniquePluginNames(installed);
  const installedBySource = new Map(
    installed.map((plugin) => [plugin.source, plugin]),
  );
  const catalogNameCounts = new Map<string, number>();
  for (const { plugin } of rows) {
    const raw = record(plugin);
    const name = string(raw?.name) ?? string(raw?.pluginName);
    if (!name) continue;
    const key = name.toLowerCase();
    catalogNameCounts.set(key, (catalogNameCounts.get(key) ?? 0) + 1);
  }
  return rows
    .map(({ marketplaceName, plugin }) => {
      const raw = record(plugin);
      if (!raw) return undefined;
      const manifest = record(raw.manifest);
      const ui = record(raw.interface) ?? record(manifest?.interface);
      const name = string(raw.name) ?? string(raw.pluginName);
      if (!name) return undefined;
      const marketplace =
        string(raw.marketplace) ??
        string(raw.marketplaceName) ??
        marketplaceName ??
        "marketplace";
      const id = string(raw.id) ?? string(raw.pluginId) ?? `${name}@${marketplace}`;
      const nameKey = name.toLowerCase();
      const installedCandidate =
        installedById.get(id) ??
        installedBySource.get(id) ??
        (catalogNameCounts.get(nameKey) === 1
          ? installedByName.get(nameKey)
          : undefined);
      const installedEntry = installedCandidate !== undefined &&
        catalogMatchesInstalledIdentity(installedCandidate, id, marketplace)
        ? installedCandidate
        : undefined;
      const source = catalogSource(raw.source) ?? marketplace;
      const description =
        string(ui?.shortDescription) ??
        string(manifest?.description) ??
        string(raw.description) ??
        "Extend AgenC with this plugin.";
      const policy = record(raw.policy);
      const capabilities = strings(ui?.capabilities);
      const components = componentCounts(
        raw.components ?? {
          apps: componentLength(manifest?.apps),
          skills: componentLength(raw.skills ?? manifest?.skills),
          mcpServers: componentLength(manifest?.mcpServers),
        },
      );
      const entry: PluginCatalogEntry = {
        id,
        ...(installedEntry?.installedId !== undefined
          ? { installedId: installedEntry.installedId }
          : {}),
        ...(installedEntry?.needsSetup !== undefined ? { needsSetup: installedEntry.needsSetup } : {}),
        name,
        displayName: string(ui?.displayName) ?? slugName(name),
        description,
        detail: installedEntry?.detail ?? "available",
        ...(string(manifest?.version) !== undefined
          ? { version: string(manifest?.version) }
          : string(raw.version) !== undefined
            ? { version: string(raw.version) }
            : {}),
        ...(string(ui?.developerName) !== undefined
          ? { developerName: string(ui?.developerName) }
          : {}),
        source,
        ...(string(raw.payloadDigest) !== undefined ? { payloadDigest: string(raw.payloadDigest) } : {}),
        ...(string(raw.sourceCommit) !== undefined ? { sourceCommit: string(raw.sourceCommit) } : {}),
        ...(string(raw.lastRefreshTime) !== undefined ? { lastRefreshTime: string(raw.lastRefreshTime) } : {}),
        marketplace,
        ...(installedEntry?.scope !== undefined
          ? { scope: installedEntry.scope }
          : {}),
        category: string(ui?.category) ?? string(raw.category) ?? "featured",
        capabilities,
        components,
        ...(string(ui?.brandColor) !== undefined
          ? { brandColor: string(ui?.brandColor) }
          : {}),
        ...(localArtwork(string(ui?.logo)) !== undefined
          ? { logo: localArtwork(string(ui?.logo)) }
          : {}),
        installed: installedEntry !== undefined,
        enabled: installedEntry?.enabled ?? false,
        ...(installedEntry?.updateAvailable !== undefined
          ? { updateAvailable: installedEntry.updateAvailable } : {}),
        ...(installedEntry?.updateVerificationState !== undefined
          ? { updateVerificationState: installedEntry.updateVerificationState } : {}),
        ...(string(ui?.longDescription) !== undefined
          ? { longDescription: string(ui?.longDescription) }
          : {}),
        ...(string(ui?.websiteUrl) !== undefined
          ? { websiteUrl: string(ui?.websiteUrl) }
          : {}),
        ...(string(ui?.privacyPolicyUrl) !== undefined
          ? { privacyPolicyUrl: string(ui?.privacyPolicyUrl) }
          : {}),
        ...(string(ui?.termsOfServiceUrl) !== undefined
          ? { termsOfServiceUrl: string(ui?.termsOfServiceUrl) }
          : {}),
        ...(strings(ui?.defaultPrompt).length > 0
          ? { prompts: strings(ui?.defaultPrompt) }
          : {}),
        ...(componentRows(raw.skills) !== undefined
          ? { skills: componentRows(raw.skills) }
          : {}),
        ...(componentRows(raw.commands) !== undefined
          ? { commands: componentRows(raw.commands) }
          : {}),
        installation:
          string(policy?.installation)?.toUpperCase() === "NOT_AVAILABLE"
            ? "not-available"
            : "available",
        authentication: authenticationPolicy(policy?.authentication),
        personal: marketplace === "personal" || string(raw.origin) === "local",
      };
      return entry;
    })
    .filter((entry): entry is PluginCatalogEntry => entry !== undefined)
    .sort((left, right) => left.displayName.localeCompare(right.displayName));
}

function parseMarketplaces(
  value: unknown,
  catalogValue: unknown,
  diagnostics: string[],
): PluginMarketplaceInfo[] {
  const root = record(value);
  if (value !== undefined && root === undefined) {
    diagnostics.push("Core returned an invalid marketplace document");
  }
  const catalogRoot = record(catalogValue);
  const catalogMarkets = array(catalogRoot?.marketplaces);
  const counts = new Map<string, number>();
  for (const raw of catalogMarkets) {
    const market = record(raw);
    const name = string(market?.name);
    if (name) counts.set(name, array(market?.plugins).length);
  }
  const rows = array(root?.marketplaces);
  return rows
    .map((entry) => {
      const raw = record(entry);
      const name = string(raw?.name);
      if (!raw || !name) return undefined;
      const sourceDescriptor = record(raw.sourceDescriptor);
      const source =
        string(raw.source) ??
        string(sourceDescriptor?.url) ??
        string(sourceDescriptor?.path) ??
        string(sourceDescriptor?.repository) ??
        "configured marketplace";
      const marketplace: PluginMarketplaceInfo = {
        name,
        displayName: string(raw.displayName) ?? slugName(name),
        source,
        sourceType: marketplaceSourceType(
          string(raw.sourceType) ?? string(sourceDescriptor?.source),
        ),
        ...(string(raw.ref) !== undefined ? { gitRef: string(raw.ref) } : {}),
        ...(string(raw.sparse) !== undefined
          ? { sparsePath: string(raw.sparse) }
          : {}),
        ...(string(raw.installedPath) !== undefined
          ? { installedPath: string(raw.installedPath) }
          : {}),
        pluginCount: number(raw.pluginCount) ?? counts.get(name) ?? 0,
        updateAvailable: boolean(raw.updateAvailable, false),
      };
      return marketplace;
    })
    .filter((entry): entry is PluginMarketplaceInfo => entry !== undefined)
    .sort((left, right) => left.displayName.localeCompare(right.displayName));
}

function parseMcpServers(
  value: unknown,
  diagnostics: string[],
): PluginMcpServerInfo[] {
  const root = record(value);
  if (value !== undefined && root === undefined) {
    diagnostics.push("Core returned an invalid MCP document");
    return [];
  }
  const rows = array(root?.servers ?? root?.mcpServers);
  return rows
    .map((entry) => {
      const raw = record(entry);
      const name = string(raw?.serverName) ?? string(raw?.name);
      if (!raw || !name) return undefined;
      const definitions = array(raw.definitions)
        .map(record)
        .filter((item): item is JsonRecord => item !== undefined);
      const active =
        definitions.find((definition) => boolean(definition.runtimeActive, false)) ??
        definitions[0];
      const live = record(raw.liveCheck);
      const state = string(raw.state) ?? string(live?.result);
      const source =
        string(raw.source) ?? string(active?.sourcePath) ?? "AgenC configuration";
      const pluginId =
        string(raw.pluginId) ??
        (string(active?.sourceType) === "plugin"
          ? string(active?.sourcePath)?.replace(/^plugin:/u, "")
          : undefined);
      const transport = mcpTransport(
        string(raw.transport) ?? string(active?.transport),
      );
      const oauth = mcpOAuthSchema.safeParse(raw.oauth);
      const server: PluginMcpServerInfo = {
        name,
        source,
        ...(pluginId ? { pluginId } : {}),
        transport,
        ...(string(raw.command) !== undefined
          ? { command: string(raw.command) }
          : {}),
        args: strings(raw.args),
        ...(string(raw.url) !== undefined ? { url: string(raw.url) } : {}),
        env: parseEnvironment(raw.env),
        envPassthrough: strings(raw.envPassthrough),
        ...(string(raw.cwd) !== undefined ? { cwd: string(raw.cwd) } : {}),
        enabled:
          boolean(
            raw.enabled,
            !boolean(raw.disabled, boolean(active?.disabled, false)),
          ) && state !== "disabled",
        authenticated: boolean(raw.authenticated, false),
        needsAuthentication:
          state === "needs-auth" || boolean(raw.needsAuthentication, false),
        authenticationSupported: raw.authenticationSupported === true,
        ...(oauth.success ? { oauth: oauth.data } : {}),
        editable:
          transport !== "unknown" &&
          boolean(raw.editable, string(active?.sourceType) !== "plugin"),
        ...(string(raw.revision) !== undefined
          ? { revision: string(raw.revision) }
          : {}),
      };
      return server;
    })
    .filter((entry): entry is PluginMcpServerInfo => entry !== undefined)
    .sort((left, right) => left.name.localeCompare(right.name));
}

function parseComponents(
  value: unknown,
  installed: readonly PluginInfo[],
  catalog: readonly PluginCatalogEntry[],
  extraSkills?: readonly unknown[],
): {
  readonly apps: PluginComponentSummary[];
  readonly skills: PluginComponentSummary[];
} {
  const root = record(value);
  const installedById = new Map(installed.map((plugin) => [plugin.id, plugin]));
  const parse = (rows: readonly unknown[]): PluginComponentSummary[] =>
    rows.flatMap((rawValue) => {
      const raw = record(rawValue);
      const id = string(raw?.id);
      const name = string(raw?.displayName) ?? string(raw?.name);
      const pluginId = string(raw?.pluginId);
      if (!raw || !id || !name) return [];
      return [{
        id,
        name,
        description: string(raw.description) ?? "Plugin component",
        ...(string(raw.path) !== undefined ? { path: string(raw.path) } : {}),
        ...(string(raw.whenToUse) !== undefined
          ? { whenToUse: string(raw.whenToUse) }
          : {}),
        ...(string(raw.argumentHint) !== undefined
          ? { argumentHint: string(raw.argumentHint) }
          : {}),
        ...(pluginId !== undefined ? { pluginId } : {}),
        source: string(raw.source) ?? pluginId ?? "runtime",
        installed: boolean(
          raw.installed,
          pluginId !== undefined && installedById.has(pluginId),
        ),
        enabled: boolean(
          raw.enabled,
          (pluginId !== undefined &&
            installedById.get(pluginId)?.enabled) ?? false,
        ),
      }];
    });
  const explicitApps = parse(array(root?.apps));
  const explicitById = new Map<string, PluginComponentSummary>();
  for (const skill of [
    ...parse(array(root?.skills)),
    ...parse(extraSkills ?? []),
  ]) {
    if (!explicitById.has(skill.id)) explicitById.set(skill.id, skill);
  }
  const explicitSkills = [...explicitById.values()];
  // Plugins declare their skills per row (installed summaries and pinned
  // catalog manifests); surface every declared skill as a first-class
  // entry so the Skills tab lists what the agent can actually use.
  const synthesized: PluginComponentSummary[] = [];
  const seen = new Set(explicitSkills.map((component) => component.id));
  const pushRows = (plugin: PluginInfo): void => {
    for (const row of plugin.skills ?? []) {
      const id = `${plugin.id}:skill:${row.name}`;
      if (explicitById.has(id)) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      synthesized.push({
        id,
        name: row.displayName ?? slugName(row.name),
        description: row.description ?? plugin.description,
        pluginId: plugin.id,
        // Skills are their own concept; a plugin-shipped one is labeled
        // by provenance rather than pretending to be the plugin itself.
        source: `Provided by ${plugin.displayName}`,
        installed: plugin.installed,
        enabled: plugin.enabled,
      });
    }
  };
  for (const plugin of installed) pushRows(plugin);
  return {
    apps: componentPacks(explicitApps, catalog, installedById, "apps"),
    skills: componentPacks(
      [...explicitSkills, ...synthesized],
      catalog,
      installedById,
      "skills",
    ),
  };
}

function componentPacks(
  explicit: readonly PluginComponentSummary[],
  catalog: readonly PluginCatalogEntry[],
  installed: ReadonlyMap<string, PluginInfo>,
  kind: "apps" | "skills",
): PluginComponentSummary[] {
  const represented = new Set(explicit.map((component) => component.pluginId));
  const derived = catalog.flatMap((plugin) => {
    if (represented.has(plugin.id) || plugin.components[kind] === 0) return [];
    const installedPlugin = installed.get(plugin.id);
    const singular = kind === "apps" ? "app" : "skill";
    return [{
      id: `${plugin.id}:${kind}`,
      name: `${plugin.displayName} ${singular} pack`,
      description: plugin.description,
      pluginId: plugin.id,
      source: plugin.marketplace ?? plugin.source,
      // Catalog components are discoverable metadata, not proof that Core
      // loaded them. Installation and enablement remain fail-closed and are
      // derived only from the authoritative installed-plugin inventory.
      installed: installedPlugin !== undefined,
      enabled: installedPlugin?.enabled === true,
    }];
  });
  return [...explicit, ...derived].sort((left, right) =>
    left.name.localeCompare(right.name),
  );
}

function normalizeCliDocument(
  value: unknown,
  label: string,
  diagnostics: string[],
): unknown {
  if (value === undefined) return undefined;
  const raw = record(value);
  if (raw && "ok" in raw) {
    if (raw.schemaVersion !== 1) {
      diagnostics.push(`${label}: unsupported schema version`);
      return undefined;
    }
    if (raw.ok !== true) {
      const error = record(raw.error);
      diagnostics.push(
        `${label}: ${string(error?.message) ?? "Core rejected the request"}`,
      );
      return undefined;
    }
    if (!("result" in raw)) {
      diagnostics.push(`${label}: successful envelope has no result`);
      return undefined;
    }
    return raw.result;
  }
  if (
    raw &&
    raw.schemaVersion !== undefined &&
    raw.schemaVersion !== 1
  ) {
    diagnostics.push(`${label}: unsupported schema version`);
    return undefined;
  }
  // Current Core list commands predate the envelope. Keep their documented
  // direct JSON shape as a bounded compatibility bridge.
  return value;
}

function record(value: unknown): JsonRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : undefined;
}

function array(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function string(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

function strings(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === "string");
  }
  if (value !== null && typeof value === "object") {
    return Object.keys(value);
  }
  return typeof value === "string" && value.length > 0 ? [value] : [];
}

function boolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readErrors(value: unknown): string[] {
  const raw = record(value);
  return array(raw?.errors).flatMap((entry) => {
    if (typeof entry === "string" && entry.trim().length > 0) {
      return [entry.trim()];
    }
    const error = record(entry);
    if (!error) return [];
    const message = string(error.message);
    if (!message) return [];
    const context = [string(error.marketplace), string(error.path)]
      .filter((part): part is string => part !== undefined)
      .join(" · ");
    return [context.length > 0 ? `${context}: ${message}` : message];
  });
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))];
}

/** Metadata may enrich a legacy name, but cannot change an explicit origin. */
function catalogMatchesInstalledIdentity(
  plugin: PluginInfo,
  catalogId: string,
  marketplace: string | undefined,
): boolean {
  const qualified = /^(?:@[\w.-]+\/)?[\w.-]+@[\w.-]+$/u;
  for (const identity of [plugin.installedId ?? plugin.id, plugin.source]) {
    if (qualified.test(identity) && identity !== catalogId) return false;
  }
  return plugin.marketplace === undefined || marketplace === undefined ||
    plugin.marketplace.toLowerCase() === marketplace.toLowerCase();
}

function uniquePluginNames<T extends PluginInfo>(
  plugins: readonly T[],
): ReadonlyMap<string, T> {
  const unique = new Map<string, T>();
  const duplicates = new Set<string>();
  for (const entry of plugins) {
    const key = entry.name.toLowerCase();
    if (unique.has(key)) {
      duplicates.add(key);
      unique.delete(key);
    } else if (!duplicates.has(key)) {
      unique.set(key, entry);
    }
  }
  return unique;
}


function componentCounts(value: unknown): {
  readonly apps: number;
  readonly skills: number;
  readonly mcpServers: number;
} {
  if (Array.isArray(value)) {
    const kinds = value.flatMap((entry) => {
      if (typeof entry === "string") return [entry.toLowerCase()];
      const raw = record(entry);
      const kind = string(raw?.kind) ?? string(raw?.type);
      return kind ? [kind.toLowerCase()] : [];
    });
    return {
      apps: kinds.filter((kind) => kind === "app" || kind === "apps").length,
      skills: kinds.filter((kind) => kind === "skill" || kind === "skills").length,
      mcpServers: kinds.filter((kind) =>
        kind === "mcp" ||
        kind === "mcps" ||
        kind === "mcp-server" ||
        kind === "mcp-servers" ||
        kind === "mcpserver" ||
        kind === "mcpservers"
      ).length,
    };
  }
  const raw = record(value);
  if (!raw) return EMPTY_COUNTS;
  return {
    apps: componentLength(raw.apps),
    skills: componentLength(raw.skills),
    mcpServers: componentLength(raw.mcpServers),
  };
}

function componentLength(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.floor(value));
  }
  if (Array.isArray(value)) return value.length;
  if (typeof value === "string") return value.length > 0 ? 1 : 0;
  if (value !== null && typeof value === "object") return Object.keys(value).length;
  return 0;
}

function catalogSource(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  const raw = record(value);
  return (
    string(raw?.path) ??
    string(raw?.url) ??
    string(raw?.repository) ??
    string(raw?.type)
  );
}

function localArtwork(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return value.startsWith("agenc-media://") ? value : undefined;
}

function authenticationPolicy(
  value: unknown,
): "on-install" | "on-use" | "none" {
  switch (string(value)?.toUpperCase()) {
    case "ON_INSTALL":
      return "on-install";
    case "ON_USE":
      return "on-use";
    case "NONE":
      return "none";
    default:
      return "on-install";
  }
}

function marketplaceSourceType(
  value: string | undefined,
): PluginMarketplaceInfo["sourceType"] {
  switch (value?.toLowerCase()) {
    case "github":
      return "github";
    case "git":
      return "git";
    case "url":
      return "url";
    case "local":
    case "directory":
    case "file":
      return "local";
    default:
      return "unknown";
  }
}

function mcpTransport(value: string | undefined): PluginMcpServerInfo["transport"] {
  switch (value?.toLowerCase()) {
    case "stdio":
      return "stdio";
    case "http":
      return "http";
    case "sse":
      return "sse";
    default:
      return "unknown";
  }
}

function parseEnvironment(value: unknown): PluginMcpServerInfo["env"] {
  if (Array.isArray(value)) {
    return value.flatMap((entry) => {
      const raw = record(entry);
      const name = string(raw?.name);
      if (!name) return [];
      const sensitive = boolean(raw?.sensitive, false);
      const rawValue = string(raw?.value);
      return [{
        name,
        configured: boolean(raw?.configured, rawValue !== undefined),
        ...(!sensitive && rawValue !== undefined ? { value: rawValue } : {}),
        ...(sensitive ? { sensitive: true } : {}),
      }];
    });
  }
  const raw = record(value);
  if (!raw) return [];
  return Object.entries(raw).map(([name]) => ({
    name,
    configured: true,
    sensitive: true,
  }));
}

function scope(value: unknown): PluginInfo["scope"] | undefined {
  return value === "user" || value === "project" || value === "local"
    ? value
    : undefined;
}
