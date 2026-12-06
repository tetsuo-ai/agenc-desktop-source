import { accessSync, constants, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/**
 * Whether this Windows machine has a shell Core will accept.
 *
 * Core needs a Posix shell to run anything, and on Windows it only looks in
 * the places Git for Windows installs one, plus an explicit AGENC_SHELL. A
 * machine without Git therefore has no shell at all, and every session fails
 * the moment it starts. Nothing about that is visible before then: the runtime
 * reports itself ready, because it is, and the first prompt comes back with a
 * transport error about a shell the reader has never heard of.
 *
 * This mirrors Core's rule rather than reimplementing discovery. It looks in
 * the same fixed places and accepts the same override, and it never searches
 * PATH, which Core deliberately does not treat as executable authority. It
 * exists to say, early and in words, what is missing and how to supply it.
 */

/** Where Git for Windows puts its shell, machine wide and per user. */
function shellDirectories(environment: NodeJS.ProcessEnv): readonly string[] {
  const localAppData = environment.LOCALAPPDATA;
  return [
    "C:\\Program Files\\Git\\bin",
    "C:\\Program Files (x86)\\Git\\bin",
    ...(typeof localAppData === "string" && isAbsolute(localAppData)
      ? [join(localAppData, "Programs", "Git", "bin")]
      : []),
  ];
}

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The shell Core would use here, or nothing when there is none. */
export function findWindowsShell(
  environment: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const override = environment.AGENC_SHELL?.trim();
  if (override !== undefined && override.length > 0) {
    return isExecutableFile(override) ? override : undefined;
  }
  for (const directory of shellDirectories(environment)) {
    for (const shell of ["bash.exe", "zsh.exe"]) {
      const candidate = join(directory, shell);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return undefined;
}

/** Where to send someone who has no shell. */
export const WINDOWS_SHELL_DOWNLOAD = "https://gitforwindows.org/";

/**
 * What to tell them. It names the one thing to install, where to get it, and
 * the way out for an installation somewhere unusual.
 */
export const WINDOWS_SHELL_MISSING_MESSAGE =
  "AgenC needs Git Bash to run sessions on Windows, and it is not installed. " +
  `Install Git for Windows from ${WINDOWS_SHELL_DOWNLOAD} in its default ` +
  "location, then restart AgenC. If Git is already installed somewhere else, " +
  "set AGENC_SHELL to the full path of its bash.exe and restart AgenC.";

/**
 * The message for a machine that cannot start sessions, or nothing when it
 * can. Only Windows is checked: every other platform ships a shell.
 */
export function windowsShellPrerequisite(
  platform: NodeJS.Platform = process.platform,
  environment: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (platform !== "win32") return undefined;
  return findWindowsShell(environment) === undefined
    ? WINDOWS_SHELL_MISSING_MESSAGE
    : undefined;
}
