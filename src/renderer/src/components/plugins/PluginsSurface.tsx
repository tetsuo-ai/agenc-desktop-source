import type { ReactNode } from "react";
import "./plugin-polish.css";

import { setPluginStatus, settingsCache } from "../../settingsData.js";
import { PluginsPane } from "./PluginsPane.js";
import type { PluginStatusInfo } from "../../../../shared/types.js";
import {
  pluginUiSnapshotFrom,
  type PluginInstallScope,
  type PluginUiActions,
  type PluginUiMcp,
  type PluginUiSnapshot,
} from "./pluginUiTypes.js";

/**
 * The last status read with AgenC's catalog: other screens keep
 * `settingsCache.plugins` fresh with what is installed only, so the catalog
 * the Plugins page opens on is kept here.
 */
let catalogStatus: PluginStatusInfo | null = null;

/** For tests: forget the catalog read before the Plugins page was opened. */
export function forgetPluginCatalog(): void {
  catalogStatus = null;
}

async function readCatalog(): Promise<PluginStatusInfo> {
  const status = await window.agenc.pluginStatus({ catalog: true });
  catalogStatus = status;
  setPluginStatus(status);
  settingsCache.pluginsError = null;
  return status;
}

async function refreshPluginUi(): Promise<PluginUiSnapshot> {
  // AgenC's plugin catalog is read here and, once the app is idle after it
  // opened, by `warmPluginCatalog` (product decision, 2026-11-25: Plugins ready before
  // it is clicked). Setup itself still installs and fetches nothing.
  return pluginUiSnapshotFrom(await readCatalog());
}

/**
 * Read the Plugins page's catalog before it is opened, so it opens on it and
 * reads it again in place. Only reads; a failure leaves nothing behind.
 */
export async function warmPluginCatalog(): Promise<boolean> {
  if (catalogStatus !== null) return true;
  try {
    const status = await window.agenc.pluginStatus({ catalog: true });
    // On a first launch Core may still be starting and the catalog read
    // times out. That read is not kept: the page opens on its loading line
    // and reads again, and the warm-up tries again later.
    if (!status.capabilities.catalog) return false;
    catalogStatus = status;
    setPluginStatus(status);
    settingsCache.pluginsError = null;
    return true;
  } catch {
    return false;
  }
}

async function mutateRuntimeConfig(
  operation: () => Promise<void>,
): Promise<void> {
  await operation();
  await window.agenc.reloadDaemon();
}

const pluginActions: PluginUiActions = {
  refresh: refreshPluginUi,
  settingsGet: (pluginId) => window.agenc.pluginSettingsGet(pluginId),
  settingsSet: (pluginId, values) => window.agenc.pluginSettingsSet(pluginId, values),
  settingsReset: (pluginId) => window.agenc.pluginSettingsReset(pluginId),
  install: (pluginId: string): Promise<void> =>
    mutateRuntimeConfig(() => window.agenc.pluginInstall(pluginId)),
  uninstall: (
    pluginId: string,
    scope?: PluginInstallScope,
  ): Promise<void> =>
    mutateRuntimeConfig(() => window.agenc.pluginUninstall(pluginId, scope)),
  update: (
    pluginId: string,
    scope?: PluginInstallScope,
  ): Promise<void> =>
    mutateRuntimeConfig(() => window.agenc.pluginUpdate(pluginId, scope)),
  setEnabled: (pluginId: string, enabled: boolean): Promise<void> =>
    mutateRuntimeConfig(() => window.agenc.pluginSetEnabled(pluginId, enabled)),
  removeMarketplace: (name: string): Promise<void> =>
    mutateRuntimeConfig(() => window.agenc.pluginMarketplaceRemove(name)),
  upgradeMarketplace: (name?: string): Promise<void> =>
    mutateRuntimeConfig(() => window.agenc.pluginMarketplaceUpgrade(name)),
  setMcpEnabled: (name: string, enabled: boolean): Promise<void> =>
    mutateRuntimeConfig(() => window.agenc.pluginMcpSetEnabled(name, enabled)),
  saveMcp: async (config: PluginUiMcp): Promise<void> => {
    await mutateRuntimeConfig(() =>
      window.agenc.pluginMcpSave({
        ...(config.revision !== undefined ? { revision: config.revision } : {}),
        ...(config.originalName !== undefined
          ? { originalName: config.originalName }
          : {}),
        name: config.name,
        transport: config.transport,
        ...(config.transport === "stdio"
          ? { command: config.command ?? config.target }
          : { url: config.target }),
        args: config.args,
        env: config.env,
        envPassthrough: config.envPassthrough,
        ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
        ...(config.oauth !== undefined ? { oauth: config.oauth } : {}),
      }),
    );
  },
  removeMcp: (name: string): Promise<void> =>
    mutateRuntimeConfig(() => window.agenc.mcpRemove(name)),
  authenticateMcp: (name: string): Promise<void> =>
    mutateRuntimeConfig(() => window.agenc.pluginMcpAuthenticate(name)),
  cancelMcpAuthentication: (name: string): Promise<void> =>
    window.agenc.pluginMcpCancelAuthentication(name),
  logoutMcp: (name: string): Promise<void> =>
    mutateRuntimeConfig(() => window.agenc.pluginMcpLogout(name)),
};

/**
 * Stateful Plugins/Skills catalog for the main app workspace. It owns the
 * renderer-to-Core actions without duplicating runtime mutation behavior.
 */
export function PluginsSurface({ initialManagerTab = null, homeDir = "" }: { readonly initialManagerTab?: "plugins" | "mcps" | null; readonly homeDir?: string }): ReactNode {
  const plugins = catalogStatus ?? settingsCache.plugins;
  return (
    <PluginsPane
      initialManagerTab={initialManagerTab}
      homeDir={homeDir}
      initialSnapshot={plugins === null ? null : pluginUiSnapshotFrom(plugins)}
      // The page reads the catalog as it opens, so it shows its loading
      // line, not an earlier read's failure (a read that timed out while
      // Core was starting). Only a read that brought the catalog is shown.
      initialError={
        catalogStatus?.errors[0] ??
        catalogStatus?.capabilities.reason ??
        null
      }
      actions={pluginActions}
    />
  );
}
