/**
 * Local copies of display attachment files, for "Show in folder".
 *
 * A tool, possibly a remote MCP server, chooses an attachment's title, so the
 * title never decides how the operating system treats the copy: the extension
 * comes from the MIME type Core validated, and the copy carries the platform's
 * download quarantine, exactly like a file a browser downloads.
 */

import { ownValue } from "../shared/ownValue.js";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** One extension per display MIME type (display-attachments.md). Nothing else is written. */
const EXTENSION: Readonly<Record<string, string>> = {
  "application/octet-stream": ".bin",
  "text/plain": ".txt",
  "text/csv": ".csv",
  "text/calendar": ".ics",
  "application/pdf": ".pdf",
  "application/zip": ".zip",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

const ID = /^[a-f0-9]{64}$/u;

/** Internet zone: Windows asks before running the file and opens documents in Protected View. */
const ZONE_IDENTIFIER = "[ZoneTransfer]\r\nZoneId=3\r\n";

/** The operating system calls a copy needs, separate so tests can stand in for them. */
export interface DisplayFilePlatform {
  readonly platform: NodeJS.Platform;
  /** Runs a fixed system tool without a shell. */
  execFile(file: string, args: readonly string[]): Promise<void>;
  writeFile(path: string, data: string): Promise<void>;
  now(): number;
}

const systemPlatform: DisplayFilePlatform = {
  platform: process.platform,
  execFile: (file, args) => new Promise((resolve, reject) => {
    execFile(file, [...args], error => { if (error) reject(error); else resolve(); });
  }),
  writeFile: (path, data) => writeFile(path, data, "utf8"),
  now: () => Date.now(),
};

/** The copy's name: the title's own name without its extension, then the MIME type's extension. */
export function displayArtifactFileName(title: string, mimeType: string): string | null {
  const extension = ownValue(EXTENSION, mimeType);
  if (extension === undefined) return null;
  const stem = (title.split(/[\\/]/u).at(-1) ?? "")
    .replace(/[^a-zA-Z0-9._ -]/gu, "_")
    .replace(/\.[^.]*$/u, "")
    .replace(/^[. ]+|[. ]+$/gu, "")
    .slice(0, 100);
  return `${stem || "Attachment"}${extension}`;
}

/**
 * Mark a copy the way the platform marks a download. macOS reads the
 * com.apple.quarantine attribute, which Node cannot write, so the system's
 * xattr tool writes it. Windows reads the Zone.Identifier stream, which Node
 * writes directly. Linux has no platform quarantine.
 */
export async function quarantine(path: string, platform: DisplayFilePlatform = systemPlatform): Promise<void> {
  if (platform.platform === "darwin") {
    const stamp = Math.floor(platform.now() / 1000).toString(16);
    await platform.execFile("/usr/bin/xattr", ["-w", "com.apple.quarantine", `0081;${stamp};AgenC;`, path]);
  } else if (platform.platform === "win32") {
    await platform.writeFile(`${path}:Zone.Identifier`, ZONE_IDENTIFIER);
  }
}

async function holds(path: string, bytes: Buffer): Promise<boolean> {
  try { return (await readFile(path)).equals(bytes); } catch { return false; }
}

/** One private folder per app run; one quarantined copy per artifact and name. */
export class DisplayArtifactFiles {
  readonly #tempRoot: () => string;
  readonly #platform: DisplayFilePlatform;
  #root: Promise<string> | undefined;
  #created: string | undefined;
  readonly #saving = new Map<string, Promise<string>>();

  constructor(tempRoot: () => string, platform: DisplayFilePlatform = systemPlatform) {
    this.#tempRoot = tempRoot;
    this.#platform = platform;
  }

  /** The verified bytes' copy, written once and reused while the app runs. */
  async save(artifact: { readonly id: string; readonly data: string; readonly mimeType: string; readonly title: string }): Promise<string> {
    const name = displayArtifactFileName(artifact.title, artifact.mimeType);
    if (!ID.test(artifact.id) || name === null) throw new Error("Display artifact cannot be saved");
    const bytes = Buffer.from(artifact.data, "base64");
    if (createHash("sha256").update(bytes).digest("hex") !== artifact.id) throw new Error("Display artifact bytes are invalid");
    const directory = join(await this.#folder(), artifact.id);
    const path = join(directory, name);
    const pending = this.#saving.get(path);
    if (pending !== undefined) return pending;
    const saving = (async () => {
      if (await holds(path, bytes)) return path;
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await rm(path, { force: true });
      await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
      try {
        await quarantine(path, this.#platform);
      } catch (error) {
        await rm(path, { force: true });
        throw error;
      }
      return path;
    })();
    this.#saving.set(path, saving);
    try { return await saving; } finally { this.#saving.delete(path); }
  }

  /** Remove this run's copies; a file the OS still holds may stay. */
  dispose(): void {
    if (this.#created === undefined) return;
    try { rmSync(this.#created, { recursive: true, force: true }); } catch { /* Best effort for a file the OS still holds. */ }
  }

  #folder(): Promise<string> {
    this.#root ??= mkdtemp(join(this.#tempRoot(), "agenc-display-")).then(
      path => { this.#created = path; return path; },
      error => { this.#root = undefined; throw error; },
    );
    return this.#root;
  }
}
