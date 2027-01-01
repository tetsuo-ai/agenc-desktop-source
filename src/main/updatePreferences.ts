/**
 * The one Desktop update preference the person controls: whether AgenC
 * checks for updates on its own (at launch and every six hours). It lives in
 * the main process's user data directory because the schedule starts before
 * any window has loaded. Anything missing or unreadable means the default,
 * which is to check.
 */
import { replaceFile } from "./replaceFile.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface UpdatePreferences {
  readonly automaticChecks: boolean;
}

export const DEFAULT_UPDATE_PREFERENCES: UpdatePreferences = Object.freeze({ automaticChecks: true });

export async function readUpdatePreferences(file: string): Promise<UpdatePreferences> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) &&
      typeof (parsed as { automaticChecks?: unknown }).automaticChecks === "boolean") {
      return { automaticChecks: (parsed as { automaticChecks: boolean }).automaticChecks };
    }
  } catch {
    // Missing or unreadable: fall back to the default below.
  }
  return DEFAULT_UPDATE_PREFERENCES;
}

/** Replaces the file atomically so a crash never leaves half a preference. */
export async function writeUpdatePreferences(file: string, preferences: UpdatePreferences, platform = process.platform): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify({ automaticChecks: preferences.automaticChecks })}\n`, { mode: 0o600 });
  await replaceFile(temporary, file, platform);
}
