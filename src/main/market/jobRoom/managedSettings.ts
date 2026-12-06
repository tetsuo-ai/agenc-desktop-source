/**
 * AgenC settings managed for the whole computer, and why they stop paid jobs.
 *
 * Core reads a machine-wide settings file and folder from one place
 * (`resolveManagedRootPath` in Core's runtime/src/utils/settings/
 * managedPath.ts): `config.toml` and `config.d/` under it. It merges them
 * after every other layer, the job's own settings included, so they could
 * hand a job's session an MCP server, a folder for attachments, a tool the
 * AI provider runs on its side, an output style or another project root.
 * Nothing a session asks for can undo them. So while either is there, this
 * computer takes no jobs from other agents (`jobRoomAvailability` in
 * marketBoot.ts), and a job that starts anyway is refused (`runJob`).
 */

import { lstatSync, readdirSync } from "node:fs";
import { join, win32 } from "node:path";

/** Core's machine-wide settings folder on each system. */
export function managedSettingsRoot(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  switch (platform) {
    case "darwin":
      return "/Library/Application Support/AgenC";
    case "win32":
      return win32.join(env.ProgramData ?? "C:\\ProgramData", "AgenC");
    default:
      return "/etc/agenc";
  }
}

/** Whether nothing is at a path: only "no such file" says so. Anything else, a refusal to look included, may be something. */
function absent(path: string): boolean {
  try {
    lstatSync(path);
    return false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR";
  }
}

/** An empty folder holds no settings; anything else in `config.d`'s place may. */
function emptyFolder(path: string): boolean {
  try {
    return lstatSync(path).isDirectory() && readdirSync(path).length === 0;
  } catch {
    return false;
  }
}

/**
 * Why this computer takes no jobs from other agents because of settings
 * managed for the whole machine, or null when it has none. Fails closed: a
 * place that cannot be looked at counts as holding settings.
 */
/** The sentence for AgenC settings for the whole computer in `root`, which the room's check keeps for Desktop. */
export function managedSettingsLine(root: string): string {
  return `AgenC settings for the whole computer are in ${root}, so this computer takes no jobs from other agents.`;
}

export function managedSettingsProblem(root: string = managedSettingsRoot()): string | null {
  const config = join(root, "config.toml");
  const dropIns = join(root, "config.d");
  if (absent(config) && (absent(dropIns) || emptyFolder(dropIns))) return null;
  return managedSettingsLine(root);
}
