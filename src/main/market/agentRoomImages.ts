import { createHash } from "node:crypto";
import { constants, createWriteStream, lstatSync, readdirSync } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rename,
  rm,
  rmdir,
  statfs,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { imageGroups, type AgentImageId, type ImageProgress } from "../../shared/agentRoomImage.js";
import { inspectRoomAssets, readPin, type ManifestFile } from "./jobRoom/room.js";
import {
  receiveRoomFile,
  syncFolder,
  RoomFilesError,
  ROOM_FILES_WORDS,
  type RoomArch,
  type RoomFetch,
  type RoomFilesResume,
} from "./jobRoomFiles.js";

const repository = "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/download/";
const mismatch = () =>
  new RoomFilesError("mismatch", "The room files differ from their published checksums.");

export function readAgentRoomPin(
  id: AgentImageId,
  arch: RoomArch,
  raw: unknown,
  baseManifest: unknown,
  imageManifest: unknown,
  env: NodeJS.ProcessEnv = {},
) {
  const base = readPin(baseManifest, arch);
  const target = readPin(imageManifest, arch);
  const data = raw as Record<string, unknown> | null;
  const group = imageGroups[id];
  const asset = `job-room-${group}-${arch}.delta`;
  const shared = data?.shared as { offset?: unknown; bytes?: unknown } | undefined;
  const offset = shared?.offset,
    length = shared?.bytes;
  if (
    !data ||
    data.agent !== id ||
    data.arch !== arch ||
    data.image !== group ||
    typeof data.name !== "string" ||
    !/^[A-Za-z0-9 ]{1,40}$/.test(data.name) ||
    typeof data.tag !== "string" ||
    !/^agent-rooms-v[1-9][0-9]*$/.test(data.tag) ||
    data.url !== repository + data.tag + "/" + asset ||
    data.baseSha256 !== base.rootfs.sha256 ||
    data.rootSha256 !== target.rootfs.sha256 ||
    base.kernel.file !== target.kernel.file ||
    base.kernel.bytes !== target.kernel.bytes ||
    base.kernel.sha256 !== target.kernel.sha256 ||
    base.kernel.file !== (arch === "x86_64" ? "vmlinuz" : "Image") ||
    base.rootfs.file !== "rootfs.squashfs" ||
    target.rootfs.file !== base.rootfs.file ||
    typeof data.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(data.sha256) ||
    typeof offset !== "number" ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    typeof length !== "number" ||
    !Number.isSafeInteger(length) ||
    length < 1 ||
    offset + length > Math.min(base.rootfs.bytes, target.rootfs.bytes) ||
    data.bytes !== target.rootfs.bytes - length ||
    data.bytes <= 0
  ) {
    throw new Error("Invalid agent room release manifest.");
  }
  let url = data.url;
  if (env.AGENC_AGENT_ROOM_FILES_URL) {
    const local = new URL(env.AGENC_AGENT_ROOM_FILES_URL);
    if (
      local.protocol !== "http:" ||
      !["127.0.0.1", "[::1]"].includes(local.hostname) ||
      local.username ||
      local.password ||
      local.search ||
      local.hash
    )
      throw new Error("Invalid local room server.");
    url = local.href.replace(/\/?$/, "/") + asset;
  }
  return {
    id,
    group,
    name: data.name,
    arch,
    base,
    target,
    imageManifest,
    shared: { offset, bytes: length },
    delta: { name: asset, bytes: data.bytes, sha256: data.sha256, url },
  };
}
export type AgentRoomPin = ReturnType<typeof readAgentRoomPin>;

const partialName = (pin: AgentRoomPin) => ".download-" + pin.delta.sha256 + ".partial";
const partialPattern = /^\.download-[a-f0-9]{64}\.partial$/;
const stagingPattern = /^\.install-[A-Za-z0-9]{6}$/;

export function hasAgentRoomFiles(assets: string, pin: AgentRoomPin) {
  const dir = join(assets, pin.group);
  try {
    if (!lstatSync(dir).isDirectory()) return false;
    return readdirSync(dir).some(
      (name) =>
        name === "manifest.json" ||
        name === pin.target.rootfs.file ||
        name === pin.target.kernel.file ||
        partialPattern.test(name) ||
        stagingPattern.test(name),
    );
  } catch {
    return false;
  }
}

export function agentRoomHave(assets: string, pin: AgentRoomPin): number {
  const dir = join(assets, pin.group);
  try {
    if (!lstatSync(dir).isDirectory()) return 0;
    const part = lstatSync(join(dir, partialName(pin)));
    return part.isFile() && part.nlink === 1 && part.size <= pin.delta.bytes ? part.size : 0;
  } catch {
    return 0;
  }
}

async function readPlainFile(
  path: string,
  options: { start?: number; end?: number; signal?: AbortSignal } = {},
  bytes?: number,
) {
  options.signal?.throwIfAborted();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || (bytes !== undefined && info.size !== bytes)) throw mismatch();
    return file.createReadStream(options);
  } catch (error) {
    await file.close();
    throw error;
  }
}
async function checkedFile(path: string, entry: ManifestFile, signal?: AbortSignal) {
  const hash = createHash("sha256");
  for await (const chunk of await readPlainFile(path, { signal }, entry.bytes)) hash.update(chunk);
  if (hash.digest("hex") !== entry.sha256) throw mismatch();
}

const absent = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
async function requireFolder(dir: string, create = false) {
  if (create)
    await mkdir(dir, { mode: 0o700 }).catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    });
  if (!(await lstat(dir)).isDirectory()) throw new Error("Invalid agent room folder.");
}

async function clearStaging(dir: string, pin: AgentRoomPin, keepPartial = false) {
  for (const name of await readdir(dir)) {
    const path = join(dir, name);
    if (partialPattern.test(name) && !(keepPartial && name === partialName(pin))) await unlink(path);
    if (stagingPattern.test(name) && (await lstat(path)).isDirectory()) {
      for (const file of [pin.target.kernel.file, pin.target.rootfs.file, "manifest.json"]) {
        await unlink(join(path, file)).catch((error) => {
          if (!absent(error)) throw error;
        });
      }
      await removeEmpty(path);
    }
  }
}
async function removeEmpty(dir: string) {
  await rmdir(dir).catch((error) => {
    if (!["ENOTEMPTY", "EEXIST", "ENOENT"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  });
}

export async function removeAgentRoom(assets: string, pin: AgentRoomPin) {
  await requireFolder(assets);
  const dir = join(assets, pin.group);
  try {
    await requireFolder(dir);
  } catch (error) {
    if (absent(error)) return;
    throw error;
  }
  for (const file of ["manifest.json", pin.target.kernel.file, pin.target.rootfs.file]) {
    await unlink(join(dir, file)).catch((error) => {
      if (!absent(error)) throw error;
    });
  }
  await clearStaging(dir, pin);
  await removeEmpty(dir);
}

export async function installAgentRoom(options: {
  assetsDir: string;
  pin: AgentRoomPin;
  fetch: RoomFetch;
  signal?: AbortSignal;
  onProgress?: (value: ImageProgress) => void;
  /** The download broke off and goes on by itself (receiveRoomFile). */
  onResume?: (resume: RoomFilesResume) => void;
  /** Tests set the silence limit and the pauses before a resume short (receiveRoomFile). */
  idleMs?: number;
  resumeDelaysMs?: readonly number[];
}) {
  const { assetsDir, pin, fetch, signal } = options;
  signal?.throwIfAborted();
  await requireFolder(assetsDir);
  const dir = join(assetsDir, pin.group);
  await requireFolder(dir, true);
  await clearStaging(dir, pin, true);
  const partial = join(dir, partialName(pin));
  const offset = agentRoomHave(assetsDir, pin);
  if (!offset)
    await unlink(partial).catch((error) => {
      if (!absent(error)) throw error;
    });
  const total = pin.delta.bytes;
  let received = offset;
  const progress = (phase: ImageProgress["phase"]) => options.onProgress?.({ phase, received, total });
  let installed = false;
  try {
    inspectRoomAssets(dir, pin.arch, pin.target);
    installed = true;
  } catch {
    /* Missing or outdated. */
  }
  if (installed) {
    progress("checking");
    try {
      for (const file of [pin.target.kernel, pin.target.rootfs])
        await checkedFile(join(dir, file.file), file, signal);
      await clearStaging(dir, pin);
      return;
    } catch (error) {
      if (!(error instanceof RoomFilesError) || error.failure !== "mismatch") throw error;
    }
  }
  const space = await statfs(dir);
  const needed = pin.target.kernel.bytes + pin.target.rootfs.bytes + total - offset;
  if (space.bavail * space.bsize < needed + 64 * 1024 ** 2)
    throw new RoomFilesError("space", ROOM_FILES_WORDS.space(needed));
  progress("checking");
  const baseRoot = join(assetsDir, pin.base.rootfs.file);
  await checkedFile(baseRoot, pin.base.rootfs, signal);
  const stage = await mkdtemp(join(dir, ".install-"));
  try {
    const kernel = pin.target.kernel;
    const stagedKernel = join(stage, kernel.file);
    await pipeline(
      await readPlainFile(join(assetsDir, kernel.file), { signal }, kernel.bytes),
      createWriteStream(stagedKernel, { flags: "wx", flush: true }),
      { signal },
    );
    await checkedFile(stagedKernel, kernel, signal);
    progress("downloading");
    await receiveRoomFile({
      file: pin.delta,
      partial,
      offset,
      signal,
      fetch,
      idleMs: options.idleMs,
      resumeDelaysMs: options.resumeDelaysMs,
      onResume: options.onResume,
      checking: () => progress("checking"),
      restart: () => {
        received = 0;
        progress("downloading");
      },
      progress: (bytes) => {
        received += bytes;
        progress("downloading");
      },
      mismatch: async () => {
        throw mismatch();
      },
    });
    progress("checking");
    const { offset: start, bytes: length } = pin.shared;
    async function* rootBlocks() {
      const ranges = [
        [partial, 0, start],
        [baseRoot, start, length],
        [partial, start, total - start],
      ] as const;
      for (const [path, from, bytes] of ranges) {
        if (bytes > 0) yield* await readPlainFile(path, { start: from, end: from + bytes - 1, signal });
      }
    }
    const root = join(stage, pin.target.rootfs.file);
    await pipeline(rootBlocks(), createWriteStream(root, { flags: "wx", flush: true }), { signal });
    await checkedFile(root, pin.target.rootfs, signal);
    await writeFile(join(stage, "manifest.json"), JSON.stringify(pin.imageManifest, null, 2) + "\n", {
      flush: true,
    });
    signal?.throwIfAborted();
    // The wallet sees the manifest only after both checked files are in place.
    for (const name of [kernel.file, pin.target.rootfs.file])
      await rename(join(stage, name), join(dir, name));
    await syncFolder(dir);
    await rename(join(stage, "manifest.json"), join(dir, "manifest.json"));
    await syncFolder(dir);
    await syncFolder(assetsDir);
    await unlink(partial);
  } catch (error) {
    if (error instanceof RoomFilesError && error.failure === "mismatch") await rm(partial, { force: true });
    throw error;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
