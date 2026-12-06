/**
 * Trusted transport for plugin artwork. Core reports, per catalog entry,
 * the absolute path of a logo it materialized and verified inside the
 * plugin's own root; this module turns that into an opaque
 * `agenc-media://plugin-logo/<id>` URL the renderer will accept.
 *
 * Nothing else is ever served: raw file paths, file://, http(s), data:,
 * traversal out of the reported root, and unregistered ids all fail
 * closed. Registration survives only for the process lifetime — every
 * pluginStatus refresh re-registers what Core currently vouches for.
 */

import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";

export const PLUGIN_LOGO_URL_PREFIX = "agenc-media://plugin-logo/";

const LOGO_EXTENSIONS = /\.(png|jpe?g|webp|svg)$/i;
const MAX_LOGO_BYTES = 4 * 1024 * 1024;

const registry = new Map<string, string>();

/** Test hook: forget every registered logo. */
export function clearPluginLogoRegistry(): void {
  registry.clear();
}

function realpathOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/**
 * Register one verified logo and return its opaque URL, or undefined when
 * the path cannot be trusted. `root` is the plugin's materialized
 * directory as reported by Core; the logo must live inside it after
 * symlink resolution.
 */
export function registerPluginLogo(
  logoPath: unknown,
  root: unknown,
): string | undefined {
  if (typeof logoPath !== "string" || typeof root !== "string") {
    return undefined;
  }
  if (!isAbsolute(logoPath) || !isAbsolute(root)) return undefined;
  if (!LOGO_EXTENSIONS.test(logoPath)) return undefined;
  const realRoot = realpathOrNull(root);
  const realLogo = realpathOrNull(logoPath);
  if (realRoot === null || realLogo === null) return undefined;
  const rootWithSep = realRoot.endsWith(sep) ? realRoot : realRoot + sep;
  if (!realLogo.startsWith(rootWithSep)) return undefined;
  try {
    const stats = statSync(realLogo);
    if (!stats.isFile() || stats.size === 0 || stats.size > MAX_LOGO_BYTES) {
      return undefined;
    }
  } catch {
    return undefined;
  }
  const id = createHash("sha256").update(realLogo).digest("hex").slice(0, 32);
  registry.set(id, realLogo);
  return `${PLUGIN_LOGO_URL_PREFIX}${id}`;
}

/** Resolve an opaque logo id back to its registered file, if any. */
export function resolvePluginLogo(id: string): string | undefined {
  if (!/^[a-f0-9]{32}$/.test(id)) return undefined;
  return registry.get(id);
}

/**
 * Rewrite a raw Core catalog document in place-ish (returns a copy):
 * every plugin row that carries a trusted `logoPath` + `root` gets its
 * interface.logo replaced by the opaque URL; untrusted logo values are
 * dropped so the renderer's agenc-media gate never sees them.
 */
export function translateCatalogLogos(catalog: unknown): unknown {
  if (typeof catalog !== "object" || catalog === null) return catalog;
  const root = catalog as Record<string, unknown>;
  const mapPlugin = (plugin: unknown): unknown => {
    if (typeof plugin !== "object" || plugin === null) return plugin;
    const row = { ...(plugin as Record<string, unknown>) };
    const ui =
      typeof row.interface === "object" && row.interface !== null
        ? { ...(row.interface as Record<string, unknown>) }
        : undefined;
    const manifest =
      typeof row.manifest === "object" && row.manifest !== null
        ? { ...(row.manifest as Record<string, unknown>) }
        : undefined;
    const manifestUi =
      manifest !== undefined &&
      typeof manifest.interface === "object" &&
      manifest.interface !== null
        ? { ...(manifest.interface as Record<string, unknown>) }
        : undefined;
    // Prefetched catalog artwork is cached outside the marketplace root,
    // so Core reports the directory it vouches for per row.
    const trusted = registerPluginLogo(
      row.logoPath,
      row.logoRoot ?? row.root,
    );
    for (const target of [ui, manifestUi]) {
      if (target === undefined) continue;
      if (trusted !== undefined) target.logo = trusted;
      else if (
        typeof target.logo === "string" &&
        !target.logo.startsWith(PLUGIN_LOGO_URL_PREFIX)
      ) {
        delete target.logo;
      }
    }
    // A marketplace row carries no interface block of its own; the
    // verified logo is still the plugin's own artwork, so surface it
    // where the renderer looks for it.
    if (trusted !== undefined && ui === undefined) {
      row.interface = { logo: trusted };
    } else if (ui !== undefined) {
      row.interface = ui;
    }
    if (manifestUi !== undefined && manifest !== undefined) {
      manifest.interface = manifestUi;
      row.manifest = manifest;
    }
    return row;
  };
  const out: Record<string, unknown> = { ...root };
  if (Array.isArray(root.plugins)) {
    out.plugins = root.plugins.map(mapPlugin);
  }
  if (Array.isArray(root.marketplaces)) {
    out.marketplaces = root.marketplaces.map((marketplace) => {
      if (typeof marketplace !== "object" || marketplace === null) {
        return marketplace;
      }
      const market = { ...(marketplace as Record<string, unknown>) };
      if (Array.isArray(market.plugins)) {
        market.plugins = market.plugins.map(mapPlugin);
      }
      return market;
    });
  }
  return out;
}
