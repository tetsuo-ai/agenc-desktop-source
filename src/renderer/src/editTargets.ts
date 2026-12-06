import type { ToolItem } from "./sessionProjection.js";
import { extractPatchInput, parseApplyPatch } from "./components/DiffView.js";

/**
 * The chat look: what a reopened edit step can say about itself. Core's
 * transcript schema 3 keeps only a call's target (`inputDigest`): `path`, and
 * for an apply_patch call `paths`, every file its patch names, one per line
 * (agenc-core #3615). No patch text and no replacement text.
 */

/** The input fields a step's target comes from: Core's schema 3 digest, or a kept call cut to its target. */
const TARGET_FIELDS = new Set(["path", "paths", "file_path", "filename", "target_file", "command", "cmd", "url", "pattern", "query", "description"]);

function patchText(item: ToolItem): boolean {
  const patch = /patch/i.test(item.toolName) ? extractPatchInput(item.input) : null;
  return patch !== null && (parseApplyPatch(patch)?.length ?? 0) > 0;
}

/**
 * An edit step whose input names its files but holds no change: a reopened
 * turn's step from Core's digest, with no kept call to fill it. Its own input
 * cannot show what it changed.
 */
export function editNamesOnly(item: ToolItem): boolean {
  if (!/edit|patch|replace/i.test(item.toolName) || patchText(item)) return false;
  const input = item.input;
  if (typeof input !== "object" || input === null || Array.isArray(input)) return false;
  const keys = Object.keys(input);
  return keys.length > 0 && keys.every(key => TARGET_FIELDS.has(key));
}

/** The files such a step names: `paths` when Core lists them, else its one `path`. */
export function namedPaths(item: ToolItem): readonly string[] {
  const input = (item.input ?? {}) as Record<string, unknown>;
  const listed = typeof input.paths === "string" ? input.paths.split("\n").map(path => path.trim()).filter(Boolean) : [];
  if (listed.length > 0) return [...new Set(listed)];
  const path = [input.file_path, input.path].find((value): value is string => typeof value === "string" && value.length > 0);
  return path !== undefined ? [path] : [];
}
