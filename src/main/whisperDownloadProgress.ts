import { constants, lstatSync, readdirSync, type BigIntStats } from "node:fs";
import { lstat, open, readdir, type FileHandle } from "node:fs/promises";
import { join } from "node:path";

/**
 * Core's `audio.whisper.install` answers once, after the whole model is
 * downloaded and verified, and reports nothing on the way. While it runs, Core
 * writes the bytes to `<AGENC_HOME>/whisper/.download-<uuid>.partial` and
 * renames that file only when the hash matches (runtime/src/audio/whisper.ts).
 * The size of that file is therefore the one live measure of the download.
 *
 * Core runs one install at a time and refuses another with WHISPER_BUSY, so
 * while an install runs, its partial file is the only new one. Another new
 * file there, or a directory swapped under the watch, could only come from a
 * second writer in the user's own AgenC home. This watcher does not defend
 * against that: the worst it could cause is a wrong count on the bar.
 *
 * This reads directory names and file metadata, never contents, and hands back
 * only a byte count: no name or path leaves this module.
 */
const CORE_PARTIAL_DOWNLOAD = /^\.download-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.partial$/u;
const DEFAULT_INTERVAL_MS = 500;
type Schedule = (run: () => Promise<void>) => () => void;

interface Identity { readonly dev: bigint; readonly ino: bigint }

const identity = (stat: BigIntStats): Identity => ({ dev: stat.dev, ino: stat.ino });
const sameIdentity = (a: Identity, b: Identity): boolean => a.dev === b.dev && a.ino === b.ino;
const missing = (error: unknown): boolean =>
  typeof error === "object" && error !== null && (error as NodeJS.ErrnoException).code === "ENOENT";

/**
 * Report the size of the one download Core starts after this call, every time
 * it changes. Returns `stop`, which can be awaited for descriptor cleanup.
 *
 * - The directory must be a real directory, never a link. It is pinned by
 *   identity the first time it is seen and checked again before and after
 *   every look inside, so a directory swapped for a link or for another
 *   directory ends the watch instead of being read.
 * - Partial files already there belong to an interrupted run and are ignored.
 *   That listing is synchronous because it has to finish before the install
 *   request is sent.
 * - The first new partial file is held open; every other file is
 *   ignored. Two new ones seen at once cannot be told apart, so neither is
 *   bound. When the bound file goes away (Core renames it once verified, or
 *   deletes it on failure) or something else takes its name, the watch ends.
 * - An empty partial file is bound but not reported: Core creates it before
 *   writing the first chunk, and zero is not download progress.
 *
 * Anything it cannot establish reports nothing: the caller then shows no count.
 */
export function watchWhisperModelDownload(
  directory: string,
  onBytes: (receivedBytes: number) => void,
  options: { readonly intervalMs?: number; readonly schedule?: Schedule; readonly openFile?: (path: string, flags: number) => Promise<FileHandle> } = {},
): () => Promise<void> {
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const openFile = options.openFile ?? open;
  const schedule = options.schedule ?? ((run: () => Promise<void>): (() => void) => {
    const timer = setTimeout(() => { void run(); }, intervalMs);
    return () => clearTimeout(timer);
  });
  const stale = new Set<string>();
  let anchor: Identity | null = null;
  let bound: { readonly name: string; readonly identity: Identity; readonly handle: FileHandle } | null = null;
  let finished = false;
  let stopped = false;
  let reported = -1;
  let cancelScheduled: (() => void) | undefined;
  let activeScan: Promise<void> | null = null;
  let shutdown: Promise<void> | null = null;

  const closeBound = async (): Promise<void> => {
    const current = bound;
    bound = null;
    if (current !== null) await current.handle.close();
  };

  try {
    const before = lstatSync(directory, { bigint: true });
    if (!before.isDirectory()) {
      finished = true;
    } else {
      anchor = identity(before);
      for (const name of readdirSync(directory)) if (CORE_PARTIAL_DOWNLOAD.test(name)) stale.add(name);
      const after = lstatSync(directory, { bigint: true });
      if (!after.isDirectory() || !sameIdentity(anchor, identity(after))) finished = true;
    }
  } catch (error) {
    // Core creates the directory during the install on a fresh profile.
    if (!missing(error)) finished = true;
  }

  /** True while the path is still the directory being watched; false ends the watch or waits for it. */
  const directoryHolds = async (): Promise<boolean> => {
    let stat: BigIntStats;
    try { stat = await lstat(directory, { bigint: true }); }
    catch (error) {
      if (anchor !== null || !missing(error)) finished = true;
      return false;
    }
    if (!stat.isDirectory()) { finished = true; return false; }
    if (anchor === null) { anchor = identity(stat); return true; }
    if (!sameIdentity(anchor, identity(stat))) { finished = true; return false; }
    return true;
  };

  const report = (size: bigint): void => {
    const bytes = Number(size);
    if (stopped || finished || bytes === 0 || bytes === reported) return;
    reported = bytes;
    onBytes(bytes);
  };

  const sample = async (): Promise<void> => {
    if (!(await directoryHolds())) return;
    if (bound !== null) {
      let stat: BigIntStats;
      try { stat = await lstat(join(directory, bound.name), { bigint: true }); }
      catch { finished = true; return; }
      if (!stat.isFile() || !sameIdentity(bound.identity, identity(stat))) { finished = true; return; }
      // The descriptor pins the original file even when a removed name gets
      // the same inode number on a later Linux allocation.
      const held = await bound.handle.stat({ bigint: true });
      if (!(await directoryHolds())) return;
      report(held.size);
      return;
    }
    const fresh = (await readdir(directory)).filter(name => CORE_PARTIAL_DOWNLOAD.test(name) && !stale.has(name));
    const files: { readonly name: string; readonly stat: BigIntStats }[] = [];
    for (const name of fresh) {
      try {
        // lstat: a link or a directory under Core's name is never Core's download.
        const stat = await lstat(join(directory, name), { bigint: true });
        if (stat.isFile()) files.push({ name, stat });
        else stale.add(name);
      } catch { /* gone between the listing and the stat */ }
    }
    if (!(await directoryHolds())) return;
    const [file, another] = files;
    if (file === undefined) return;
    if (another !== undefined) { finished = true; return; }
    // libuv opens Node file handles with delete sharing on Windows, so Core
    // can still rename or remove the partial file while this handle is held.
    // O_NOFOLLOW closes the lstat/open race on platforms that provide it.
    let candidate: FileHandle | undefined;
    try {
      candidate = await openFile(join(directory, file.name), constants.O_RDONLY | (process.platform === "win32" ? 0 : (constants.O_NOFOLLOW ?? 0)));
      const held = await candidate.stat({ bigint: true });
      const named = await lstat(join(directory, file.name), { bigint: true });
      if (!held.isFile() || !named.isFile() ||
          !sameIdentity(identity(held), identity(file.stat)) ||
          !sameIdentity(identity(held), identity(named))) { finished = true; return; }
      if (!(await directoryHolds()) || stopped || finished) return;
      bound = { name: file.name, identity: identity(held), handle: candidate };
      candidate = undefined;
      report(held.size);
    } finally {
      if (candidate !== undefined) await candidate.close();
    }
  };

  const tick = (): Promise<void> => {
    const scan = (async (): Promise<void> => {
      cancelScheduled = undefined;
      try { await sample(); }
      catch { finished = true; }
      finally {
        if (stopped || finished) {
          try { await closeBound(); } catch { /* no further progress is possible */ }
        }
        else {
          try { cancelScheduled = schedule(tick); }
          catch {
            finished = true;
            try { await closeBound(); } catch { /* no further progress is possible */ }
          }
        }
      }
    })();
    activeScan = scan;
    void scan.then(() => { if (activeScan === scan) activeScan = null; });
    return scan;
  };
  if (!finished) cancelScheduled = schedule(tick);
  return () => {
    if (shutdown !== null) return shutdown;
    stopped = true;
    try { cancelScheduled?.(); } catch { /* still close the file */ }
    cancelScheduled = undefined;
    shutdown = (async () => {
      if (activeScan !== null) await activeScan;
      try { await closeBound(); } catch { /* already stopping */ }
    })();
    return shutdown;
  };
}
