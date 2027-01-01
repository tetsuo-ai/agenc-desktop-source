import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, readlink, rename, writeFile, realpath, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

export const isImagineTool = (name: string): boolean => /^(?:ImagineImage|ImagineVideo)$/i.test(name);
export const isOpenableMedia = (path: string): boolean => /\.(?:png|jpe?g|gif|webp|avif|mp4|webm|mov|m4v)$/i.test(path);
export const isScannableImagineMedia = (path: string): boolean => isOpenableMedia(path);

/** Recover older Desktop turns whose closing answer named an Imagine file. */
export function imagineMentions(text: string): readonly string[] {
  return [...text.matchAll(/(?:^|[\s`])((?:(?:[a-z]:)?[\\/][^\s`]+[\\/])?\.agenc[\\/]imagine[\\/][^\s`]+?\.(?:png|jpe?g|gif|webp|avif|mp4|webm|mov|m4v))(?=$|[\s`.,;:!?])/gi)]
    .map(match => match[1]!)
    .slice(0, 12);
}

export async function safeWorkspaceFile(cwd: string, candidate: string, imagineOnly = false): Promise<string | null> {
  if (!cwd || !candidate || candidate.includes("\0")) return null;
  try {
    const root = await realpath(cwd);
    const target = await realpath(isAbsolute(candidate) ? candidate : resolve(cwd, candidate));
    const base = imagineOnly ? join(root, ".agenc", "imagine") : root;
    const inside = relative(base, target);
    if (inside === "" || inside === ".." || inside.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) || isAbsolute(inside)) return null;
    if (!(await stat(target)).isFile()) return null;
    return target;
  } catch { return null; }
}

/**
 * A file the chat shows, to open in Desktop's own browser pane: a file an answer named, only inside
 * the chat's folder (`cwd`), or a file the person attached, by its absolute path. Its real path, or
 * null for anything that is not an existing regular file.
 */
export async function chatFileToShow(candidate: unknown, cwd: unknown): Promise<string | null> {
  if (typeof candidate !== "string" || candidate.length === 0 || candidate.length > 4096 || candidate.includes("\0")) return null;
  if (cwd !== undefined && cwd !== null) return typeof cwd === "string" ? safeWorkspaceFile(cwd, candidate) : null;
  if (!isAbsolute(candidate)) return null;
  try {
    const target = await realpath(candidate);
    return (await stat(target)).isFile() ? target : null;
  } catch { return null; }
}

/** Electron 33 on Linux downloads these lowercase suffixes. Its mixed-case variants open natively. */
const linuxTextDownload = /\.(?:sh|fish|csh|ps1|bat|sql|desktop|rb|pl|php|srt)$/;

/** Files the pane reads as text because Chromium would download them. */
export const isTextToShow = (path: string): boolean =>
  /\.(?:ya?ml|csv|tsv|toml)$/i.test(path) || (process.platform === "linux" && linuxTextDownload.test(path));

export const TEXT_TO_SHOW_BYTES = 2 * 1024 * 1024;

/**
 * Read up to 2 MB from a regular file at the approved real path. A chat supplies that path directly.
 * The address bar can also supply the spelling the person used to reach it.
 */
export async function readTextToShow(path: string, approvedPath = path): Promise<string | null> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    // Never waiting on a pipe put in its place either.
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const info = await handle.stat();
    if (!info.isFile()) return null;
    // A folder in a saved path may now be a link. Check the open file before reading any bytes.
    if (process.platform === "linux") {
      if (await readlink(`/proc/self/fd/${handle.fd}`) !== approvedPath) return null;
    } else {
      if (await realpath(path) !== approvedPath) return null;
      const named = await lstat(path);
      if (!named.isFile() || info.dev !== named.dev || info.ino !== named.ino) return null;
    }
    const buffer = Buffer.alloc(Math.min(info.size, TEXT_TO_SHOW_BYTES));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const bytes = buffer.subarray(0, bytesRead);
    if (bytes.includes(0)) return null;
    const text = new TextDecoder("utf-8").decode(bytes);
    return info.size > bytesRead ? `${text}\n…` : text;
  } catch { return null; } finally { await handle?.close().catch(() => {}); }
}

/** IPC uses a record; consumers must guard own keys after structured cloning. */
export async function resolveMessagePaths(cwd: string, candidates: readonly string[]): Promise<Record<string, { path: string; media: boolean }>> {
  const result: Record<string, { path: string; media: boolean }> = Object.create(null);
  if (typeof cwd !== "string" || !Array.isArray(candidates)) return result;
  for (const candidate of candidates.slice(0, 24)) {
    if (typeof candidate !== "string" || candidate.length > 2048) continue;
    const path = await safeWorkspaceFile(cwd, candidate);
    if (path !== null) result[candidate] = { path, media: isOpenableMedia(path) };
  }
  return result;
}

export async function messageFileAction(cwd: string, candidate: string, action: "reveal" | "open", shell: {
  showItemInFolder(path: string): void;
  openPath(path: string): Promise<string>;
}): Promise<boolean> {
  const path = await safeWorkspaceFile(cwd, candidate);
  if (path === null) return false;
  return verifiedFileAction(path, action, isOpenableMedia(path), shell);
}

/** Shared final action after a caller has proved the file's origin and media type. */
export async function verifiedFileAction(path: string, action: "reveal" | "open", openable: boolean, shell: {
  showItemInFolder(path: string): void;
  openPath(path: string): Promise<string>;
}): Promise<boolean> {
  if (action === "reveal") { shell.showItemInFolder(path); return true; }
  if (action === "open" && openable) return (await shell.openPath(path)) === "";
  return false;
}

export interface GeneratedMediaRecord { readonly turnId: string; readonly paths: readonly string[] }

/** Desktop-owned sidecar. Core's transcript.v2 intentionally omits tool results. */
export class GeneratedMediaStore {
  readonly #file: string;
  #write: Promise<void> = Promise.resolve();
  constructor(directory: string) { this.#file = join(directory, "generated-media.json"); }

  async list(sessionId: string, cwd: string): Promise<readonly GeneratedMediaRecord[]> {
    await this.#write.catch(() => {});
    const all = await this.#read();
    const records = all[sessionId] ?? [];
    const result: GeneratedMediaRecord[] = [];
    for (const record of records) {
      const paths = (await Promise.all(record.paths.map(path => safeWorkspaceFile(cwd, path, true)))).filter((path): path is string => path !== null && isOpenableMedia(path));
      if (paths.length) result.push({ turnId: record.turnId, paths });
    }
    return result;
  }

  async add(sessionId: string, turnId: string, cwd: string, candidates: readonly string[]): Promise<void> {
    const paths = (await Promise.all(candidates.map(path => safeWorkspaceFile(cwd, path, true)))).filter((path): path is string => path !== null && isOpenableMedia(path));
    if (!sessionId || !turnId || !paths.length) return;
    this.#write = this.#write.catch(() => {}).then(async () => {
      const all = await this.#read();
      const current = all[sessionId] ?? [];
      const previous = current.find(record => record.turnId === turnId);
      all[sessionId] = [...current.filter(record => record.turnId !== turnId), { turnId, paths: [...new Set([...(previous?.paths ?? []), ...paths])] }];
      await mkdir(dirname(this.#file), { recursive: true });
      const temporary = `${this.#file}.${randomUUID()}.tmp`;
      await writeFile(temporary, JSON.stringify(all), { mode: 0o600 });
      await rename(temporary, this.#file);
    });
    await this.#write;
  }

  async #read(): Promise<Record<string, GeneratedMediaRecord[]>> {
    try {
      const value: unknown = JSON.parse(await readFile(this.#file, "utf8"));
      if (typeof value !== "object" || value === null || Array.isArray(value)) return Object.create(null) as Record<string, GeneratedMediaRecord[]>;
      const result: Record<string, GeneratedMediaRecord[]> = Object.create(null) as Record<string, GeneratedMediaRecord[]>;
      for (const [key, rows] of Object.entries(value)) {
        if (!Array.isArray(rows)) continue;
        result[key] = rows.filter((row): row is GeneratedMediaRecord => typeof row === "object" && row !== null && typeof row.turnId === "string" && Array.isArray(row.paths) && row.paths.every((path: unknown) => typeof path === "string"));
      }
      return result;
    } catch { return Object.create(null) as Record<string, GeneratedMediaRecord[]>; }
  }
}
