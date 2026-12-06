/**
 * A small append-only log for the updater, kept in the app's user data
 * directory so a failed update can be diagnosed from the user's machine.
 * electron-updater's own messages and the app's verification decisions go
 * here; nothing sensitive is logged (feed URLs carry no credentials).
 */
import { appendFile, readFile, stat, writeFile } from "node:fs/promises";

const MAX_BYTES = 2 * 1024 * 1024;
const KEEP_BYTES = 512 * 1024;
const LINE_MAX = 2000;

export interface UpdaterLog {
  readonly info: (message: string) => void;
  readonly warn: (message: string) => void;
  readonly error: (message: string) => void;
  readonly debug: (message: string) => void;
  /** Resolves when everything written so far is on disk (tests). */
  readonly flush: () => Promise<void>;
}

export async function trimUpdaterLog(file: string): Promise<void> {
  try {
    const info = await stat(file);
    if (info.size <= MAX_BYTES) return;
    const content = await readFile(file, "utf8");
    const tail = content.slice(-KEEP_BYTES);
    await writeFile(file, tail.slice(tail.indexOf("\n") + 1));
  } catch {
    // A missing or unreadable log is not worth failing an update over.
  }
}

export function createUpdaterLog(file: string, now: () => Date = () => new Date()): UpdaterLog {
  let chain: Promise<void> = trimUpdaterLog(file);
  const write = (level: string, message: string): void => {
    const line = `${now().toISOString()} ${level} ${String(message).replace(/\s+/g, " ").slice(0, LINE_MAX)}\n`;
    chain = chain.then(() => appendFile(file, line)).catch(() => undefined);
  };
  return {
    info: message => write("info", message),
    warn: message => write("warn", message),
    error: message => write("error", message),
    debug: message => write("debug", message),
    flush: () => chain,
  };
}
