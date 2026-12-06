/** Pure readers of a person's Hermes settings by name (shared by Desktop's chats and its paid-job room). */
import { HERMES_PROVIDER_ALIASES, HERMES_PROVIDERS } from "./hermesProviders.js";

/** The provider and the model a person's Hermes settings name (`model.provider`, `model.default`). */
export interface HermesModel {
  readonly provider: string;
  readonly model: string;
}

/** The provider Hermes runs for a config's `model.provider`, by Hermes's own name for it, or undefined if Hermes has none. */
export function hermesProviderId(name: string): string | undefined {
  const lower = name.trim().toLowerCase();
  const id = Object.hasOwn(HERMES_PROVIDER_ALIASES, lower) ? HERMES_PROVIDER_ALIASES[lower]! : lower;
  return Object.hasOwn(HERMES_PROVIDERS, id) ? id : undefined;
}

/** What the row, the chat and the Agent list say when config.yaml names no `model.provider`: Hermes then chooses for itself. */
export const HERMES_NO_PROVIDER_LINE = "Choose a provider with hermes model.";

/** A provider or model name as written into the home's config: one plain token, nothing YAML could read otherwise. */
export const HERMES_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;

/**
 * The provider and the model from the top-level `model:` block of a Hermes config.yaml, and nothing else of it: only
 * `provider` and `default` at the block's first level are read. Null when either is missing or not one plain name.
 */
export function readHermesModel(configText: string): HermesModel | null {
  const { provider, default: model } = readModelBlock(configText);
  return provider !== undefined && model !== undefined && HERMES_NAME.test(provider) && HERMES_NAME.test(model) ? { provider, model } : null;
}

/** Whether the top-level `model:` block names a provider at all (any value): false is "Choose a provider with hermes model.". */
export function namesHermesProvider(configText: string): boolean {
  const { provider } = readModelBlock(configText);
  // `auto` is no provider: Hermes treats it exactly like none named (resolve_requested_provider).
  return provider !== undefined && provider.trim() !== "" && provider.trim().toLowerCase() !== "auto";
}

function readModelBlock(configText: string): Record<string, string> {
  const found: Record<string, string> = {};
  let inside = false;
  let indent: number | null = null;
  for (const line of configText.split(/\r?\n/)) {
    if (!inside) {
      if (/^model:\s*(#.*)?$/.test(line)) inside = true;
      continue;
    }
    if (/^\s*(#.*)?$/.test(line)) continue;
    const depth = /^(\s*)/.exec(line)![1]!.length;
    if (depth === 0) break;
    indent ??= depth;
    if (depth !== indent) continue;
    const match = /^\s+(provider|default):\s*(.*?)\s*$/.exec(line);
    if (match === null) continue;
    // A trailing comment goes first; a plain name has no space for one to hide in.
    const raw = match[2]!.replace(/\s+#.*$/, "");
    const quoted = /^"([^"\\]*)"$/.exec(raw) ?? /^'([^']*)'$/.exec(raw);
    const value = quoted !== null ? quoted[1]! : raw;
    found[match[1]!] = value;
  }
  return found;
}

