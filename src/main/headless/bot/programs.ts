/** The files this program consists of, and the ones it looks for on the computer. In the archive they lie side by side, in a checkout the service is in vendor/. */
import { accessSync, constants, existsSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CHANGE_NOTE, currentVersion } from "./package/versions.js";

/** This program itself: what `agenc-market` runs. */
export function programFile(): string {
  return process.env.AGENC_MARKET_PROGRAM || fileURLToPath(import.meta.url);
}

/** The wallet service, or null when this build has none. */
export function serviceFile(): string | null {
  const beside = dirname(programFile());
  const files = process.env.AGENC_MARKET_SERVICE ? [process.env.AGENC_MARKET_SERVICE]
    : [join(beside, "service.mjs"), join(beside, "../../../../vendor/agenc-wallet-service.mjs")];
  return files.find(file => existsSync(file)) ?? null;
}

/**
 * Answers a question that can be asked at any time: has another version taken the place of this one on this computer? Only
 * the installed version that was in use when this program started can be replaced, and later its folder may be gone. While
 * a change still runs, and with a damaged link, nobody knows that, so the answer is no.
 */
export function replaced(): () => boolean | "removed" {
  const here = dirname(programFile()), programs = dirname(here), own = basename(here);
  const inUse = () => { try { return currentVersion({ programs, current: join(programs, "current") }); } catch { return null; } };
  if (inUse() !== own) return () => false;
  return () => {
    if (existsSync(join(programs, CHANGE_NOTE))) return false;
    const now = inUse();
    if (now !== null) return now !== own;
    // A damaged link on its own does not indicate a completed removal.
    return !existsSync(here) && !existsSync(join(programs, "current")) ? "removed" : false;
  };
}

/** Starts one of these files. They hold keys, so no signal opens the debugger of Node.js in them. */
export const nodeCommand = (file: string): string[] => [process.execPath, "--disable-sigusr1", file];

/** Grok can start a connector with an empty PATH, so the usual folder is always looked at. A test keeps this computer's own programs out with `usual`. */
export function findProgram(name: string, env: NodeJS.ProcessEnv, usual: readonly string[] = ["/usr/bin"]): string | null {
  for (const folder of [...(env.PATH ?? "").split(delimiter), ...usual]) {
    if (!isAbsolute(folder)) continue;
    try {
      accessSync(join(folder, name), constants.X_OK);
      return join(folder, name);
    } catch { /* Look in the next folder. */ }
  }
  return null;
}
