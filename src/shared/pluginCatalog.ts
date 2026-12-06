/**
 * AgenC's own plugin catalog: the marketplace Core registers on its first
 * catalog read (`agenc plugin marketplace catalog`, from agenc.tech). Desktop
 * offers and installs plugins from it alone (product decision, 2026-11-22). They are
 * Core plugins: an install writes only into Core's own plugin store, never
 * into another agent's folders or settings.
 */
export const AGENC_PLUGIN_MARKETPLACE = "agenc-plugins";

/** A catalog id Desktop may install: `<plugin>@agenc-plugins`. */
export function isAgencCatalogPluginId(id: string): boolean {
  const at = id.lastIndexOf("@");
  return at > 0 && id.slice(at + 1) === AGENC_PLUGIN_MARKETPLACE;
}
