import { createHash, randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export type PictureOutput = { type: "picture_bytes"; origin: "made" | "opened"; mimeType: string; data: string };

const signatures = {
  "image/png": ["png", "89504e470d0a1a0a"],
  "image/jpeg": ["jpg", "ffd8ff"],
  "image/gif": ["gif", "47494638"],
  "image/webp": ["webp", "52494646"],
} as const;

export function generatedPicture(data: string): PictureOutput | null {
  if (!data || data.length > 12 * 1024 * 1024) return null;
  const magic = Buffer.from(data.slice(0, 24), "base64").toString("hex");
  const mimeType = Object.entries(signatures).find(([, [, prefix]]) => magic.startsWith(prefix))?.[0];
  return mimeType ? { type: "picture_bytes", origin: "made", mimeType, data } : null;
}

export function emitPictures(content: unknown, origin: PictureOutput["origin"], emit: (event: PictureOutput) => void): void {
  for (const entry of Array.isArray(content) ? content : [content]) {
    if (!isRecord(entry)) continue;
    const block = entry.type === "content" ? entry.content : entry;
    if (!isRecord(block) || block.type !== "image") continue;
    const source = isRecord(block.source) ? block.source : block;
    const mimeType = source.mimeType ?? source.media_type;
    if (typeof mimeType === "string" && Object.hasOwn(signatures, mimeType) && typeof source.data === "string"
      && source.data.length > 0 && source.data.length <= 12 * 1024 * 1024) {
      emit({ type: "picture_bytes", origin, mimeType, data: source.data });
    }
  }
}

/** The agent supplies bytes. Desktop chooses the directory, filename and extension. */
export function keepPicture(dir: string, picture: PictureOutput, prefix = ""): string | null {
  const type = signatures[picture.mimeType as keyof typeof signatures];
  if (!type || picture.data.length > 12 * 1024 * 1024) return null;
  const bytes = Buffer.from(picture.data, "base64");
  if (!bytes.subarray(0, type[1].length / 2).equals(Buffer.from(type[1], "hex"))) return null;
  if (type[0] === "webp" && bytes.toString("ascii", 8, 12) !== "WEBP") return null;
  const digest = createHash("sha256").update(bytes).digest("hex");
  const path = join(dir, `${prefix}picture-${digest}.${type[0]}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (existsSync(path)) return path;
  const temporary = join(dir, randomUUID());
  try {
    writeFileSync(temporary, bytes, { mode: 0o600, flag: "wx" });
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
  return path;
}

/** Decode verified raster formats from a Core tool's structured result. */
export function keepToolPictures(directory: string, result: unknown, prefix: string): string[] {
  const paths: string[] = [];
  const content = isRecord(result) && "content" in result ? result.content : result;
  emitPictures(content, "opened", picture => {
    if (paths.length >= 8) return;
    try {
      const path = keepPicture(directory, picture, prefix);
      if (path && !paths.includes(path)) paths.push(path);
    } catch { /* A picture that cannot be kept does not interrupt a turn. */ }
  });
  return paths;
}

const keyOf = (id: string) => createHash("sha256").update(id).digest("hex");

/** Core omits result bytes from its transcript. Index cached files by the session and turn that received them. */
export class CoreChatPictures {
  constructor(private readonly directory: string) {}

  keep(session: string, turn: string | undefined, result: unknown, toolName: string): string[] {
    if (!turn) return [];
    const origin = /screenshot|read|view_image/i.test(toolName) ? "opened" : "made";
    return keepToolPictures(join(this.directory, keyOf(session)), result, `${keyOf(turn)}-${origin}-`);
  }

  async list(session: string, turnIds: readonly string[]) {
    const dir = join(this.directory, keyOf(session));
    const turns = new Map(turnIds.map(id => [keyOf(id), id]));
    const records = new Map<string, { turnId: string; origin: "opened" | "made"; paths: string[] }>();
    for (const file of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (!file.isFile()) continue;
      const match = /^([a-f0-9]{64})-(opened|made)-picture-[a-f0-9]{64}\.(png|jpg|gif|webp)$/.exec(file.name);
      const turnId = match && turns.get(match[1]!);
      if (!match || !turnId) continue;
      const origin = match[2] === "opened" ? "opened" : "made";
      const key = file.name.slice(0, file.name.indexOf("-picture-"));
      const record = records.get(key) ?? { turnId, origin, paths: [] };
      record.paths.push(join(dir, file.name));
      records.set(key, record);
    }
    return [...records.values()];
  }
}
