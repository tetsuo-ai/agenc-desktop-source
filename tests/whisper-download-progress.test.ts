import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, open, readFile, rename, rm, symlink, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WhisperBridge } from "../src/main/whisperBridge.js";
import { watchWhisperModelDownload } from "../src/main/whisperDownloadProgress.js";

// Core writes `<AGENC_HOME>/whisper/.download-<uuid>.partial` and renames it
// once verified (runtime/src/audio/whisper.ts). These tests use that shape.
const partialName = (): string => `.download-${randomUUID()}.partial`;
const homes: string[] = [];
async function home(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "agenc-whisper-progress-"));
  homes.push(path);
  return path;
}
afterEach(async () => {
  for (const path of homes.splice(0)) await rm(path, { recursive: true, force: true });
});

// The production scheduler uses a timer. A controlled scheduler gives each
// assertion one complete filesystem scan, including descriptor cleanup.
function watcher(directory: string, onBytes: (bytes: number) => void, openFile?: (path: string, flags: number) => Promise<FileHandle>) {
  let scheduled: (() => Promise<void>) | undefined;
  const stop = watchWhisperModelDownload(directory, onBytes, {
    openFile,
    schedule: run => {
      scheduled = run;
      return () => { if (scheduled === run) scheduled = undefined; };
    },
  });
  return {
    stop,
    hasNextScan: () => scheduled !== undefined,
    scan: async () => {
      const run = scheduled;
      expect(run).toBeDefined();
      scheduled = undefined;
      await run!();
    },
  };
}

function countedOpen() {
  let closes = 0;
  return {
    openFile: async (path: string, flags: number): Promise<FileHandle> => {
      const handle = await open(path, flags);
      const close = handle.close.bind(handle);
      handle.close = async () => { closes += 1; await close(); };
      return handle;
    },
    closes: () => closes,
  };
}

describe("Whisper model download watcher", () => {
  it("reports the size of the file Core writes, not a stale download or an installed model", async () => {
    const directory = join(await home(), "whisper");
    await mkdir(directory, { mode: 0o700 });
    await writeFile(join(directory, partialName()), Buffer.alloc(4096));
    await writeFile(join(directory, "ggml-small.bin"), Buffer.alloc(64));
    const seen: number[] = [];
    const watch = watcher(directory, bytes => seen.push(bytes));
    try {
      const partial = join(directory, partialName());
      await writeFile(partial, Buffer.alloc(1000));
      await watch.scan();
      expect(seen).toEqual([1000]);
      await appendFile(partial, Buffer.alloc(2000));
      await watch.scan();
      await watch.scan();
      expect(seen).toEqual([1000, 3000]);
    } finally { await watch.stop(); }
  });

  it("waits quietly until Core creates its directory and writes a nonempty chunk", async () => {
    const directory = join(await home(), "whisper");
    const seen: number[] = [];
    const watch = watcher(directory, bytes => seen.push(bytes));
    try {
      await watch.scan();
      expect(seen).toEqual([]);
      await mkdir(directory, { mode: 0o700 });
      const partial = join(directory, partialName());
      await writeFile(partial, Buffer.alloc(0));
      await watch.scan();
      expect(seen).toEqual([]);
      await appendFile(partial, Buffer.alloc(512));
      await watch.scan();
      expect(seen).toEqual([512]);
    } finally { await watch.stop(); }
  });

  it("stops reporting once stopped", async () => {
    const directory = join(await home(), "whisper");
    await mkdir(directory, { mode: 0o700 });
    const seen: number[] = [];
    const watch = watcher(directory, bytes => seen.push(bytes));
    const partial = join(directory, partialName());
    await writeFile(partial, Buffer.alloc(100));
    await watch.scan();
    expect(seen).toEqual([100]);
    await watch.stop();
    await appendFile(partial, Buffer.alloc(100));
    expect(watch.hasNextScan()).toBe(false);
    expect(seen).toEqual([100]);
  });

  it("closes the held file when a progress callback fails", async () => {
    const directory = join(await home(), "whisper");
    await mkdir(directory, { mode: 0o700 });
    const tracked = countedOpen();
    const watch = watcher(directory, () => { throw new Error("listener failed"); }, tracked.openFile);
    try {
      await writeFile(join(directory, partialName()), Buffer.alloc(100));
      await watch.scan();
      expect(watch.hasNextScan()).toBe(false);
      expect(tracked.closes()).toBe(1);
    } finally {
      await watch.stop();
    }
  });

  it("closes the held file on stop and after Core renames it", async () => {
    const directory = join(await home(), "whisper");
    await mkdir(directory, { mode: 0o700 });
    const tracked = countedOpen();
    const first = watcher(directory, () => {}, tracked.openFile);
    try {
      await writeFile(join(directory, partialName()), Buffer.alloc(100));
      await first.scan();
      await first.stop();
      expect(tracked.closes()).toBe(1);

      const second = watcher(directory, () => {}, tracked.openFile);
      try {
        const partial = join(directory, partialName());
        await writeFile(partial, Buffer.alloc(200));
        await second.scan();
        await rename(partial, join(directory, "ggml-base.bin"));
        await second.scan();
        expect(tracked.closes()).toBe(2);
      } finally { await second.stop(); }
    } finally {
      await first.stop();
    }
  });

  it("closes a newly opened file when stopped during binding", async () => {
    const directory = join(await home(), "whisper");
    await mkdir(directory, { mode: 0o700 });
    const tracked = countedOpen();
    let opened!: () => void, release!: () => void;
    const didOpen = new Promise<void>(resolve => { opened = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const watch = watcher(directory, () => {}, async (path, flags) => {
      const handle = await tracked.openFile(path, flags);
      opened();
      await gate;
      return handle;
    });
    await writeFile(join(directory, partialName()), Buffer.alloc(100));
    const scan = watch.scan();
    let stopping: Promise<void> | undefined;
    try {
      await didOpen;
      stopping = watch.stop();
      let settled = false;
      void stopping.then(() => { settled = true; });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled).toBe(false);
      expect(watch.stop()).toBe(stopping);
      expect(tracked.closes()).toBe(0);
    } finally {
      release();
      await scan;
      await stopping;
    }
    expect(tracked.closes()).toBe(1);
    expect(watch.hasNextScan()).toBe(false);
  });

  it("waits for an active bound-file scan before either stop resolves", async () => {
    const directory = join(await home(), "whisper");
    await mkdir(directory, { mode: 0o700 });
    let held: FileHandle | undefined;
    const watch = watcher(directory, () => {}, async (path, flags) => {
      held = await open(path, flags);
      return held;
    });
    await writeFile(join(directory, partialName()), Buffer.alloc(100));
    await watch.scan();
    let entered!: () => void, release!: () => void;
    const didEnter = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const realStat = held!.stat.bind(held);
    held!.stat = async (...args: Parameters<FileHandle["stat"]>) => {
      entered();
      await gate;
      return realStat(...args);
    };
    const scan = watch.scan();
    let stopping: Promise<void> | undefined;
    try {
      await didEnter;
      stopping = watch.stop();
      let settled = false;
      void stopping.then(() => { settled = true; });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled).toBe(false);
      expect(watch.stop()).toBe(stopping);
      expect(held!.fd).toBeGreaterThanOrEqual(0);
    } finally {
      release();
      await scan;
      await stopping;
    }
    expect(held!.fd).toBe(-1);
  });

  it("shares shutdown while closing the bound descriptor", async () => {
    const directory = join(await home(), "whisper");
    await mkdir(directory, { mode: 0o700 });
    let entered!: () => void, release!: () => void;
    const didEnter = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    let held: FileHandle | undefined;
    const watch = watcher(directory, () => {}, async (path, flags) => {
      held = await open(path, flags);
      const realClose = held.close.bind(held);
      held.close = async () => { entered(); await gate; await realClose(); };
      return held;
    });
    await writeFile(join(directory, partialName()), Buffer.alloc(100));
    await watch.scan();
    const first = watch.stop();
    try {
      await didEnter;
      const second = watch.stop();
      let settled = false;
      void second.then(() => { settled = true; });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled).toBe(false);
      expect(second).toBe(first);
      expect(held!.fd).toBeGreaterThanOrEqual(0);
    } finally {
      release();
      await first;
    }
    expect(held!.fd).toBe(-1);
  });

  it("uses the production timer to discover growth and cancels it on stop", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const directory = join(await home(), "whisper");
    const seen: number[] = [];
    const stop = watchWhisperModelDownload(directory, bytes => seen.push(bytes));
    const advanceScan = async () => {
      await vi.advanceTimersByTimeAsync(500);
      // The timer callback starts async filesystem work without returning its
      // promise. Let that work finish and queue the next production timer.
      for (let i = 0; i < 100 && vi.getTimerCount() === 0; i++) {
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      expect(vi.getTimerCount()).toBe(1);
    };
    try {
      await advanceScan();
      expect(seen).toEqual([]);
      await mkdir(directory, { mode: 0o700 });
      const partial = join(directory, partialName());
      await writeFile(partial, Buffer.alloc(100));
      await advanceScan();
      expect(seen).toEqual([100]);
      await appendFile(partial, Buffer.alloc(200));
      await advanceScan();
      expect(seen).toEqual([100, 300]);
      await stop();
      await appendFile(partial, Buffer.alloc(400));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(seen).toEqual([100, 300]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      await stop();
      vi.useRealTimers();
    }
  });

  it("does not follow a link or read a directory that wears Core's name", async () => {
    const root = await home(), directory = join(root, "whisper");
    await mkdir(directory, { mode: 0o700 });
    const outside = join(root, "outside.bin");
    await writeFile(outside, Buffer.alloc(2048));
    const seen: number[] = [];
    const watch = watcher(directory, bytes => seen.push(bytes));
    try {
      await symlink(outside, join(directory, partialName()));
      await mkdir(join(directory, partialName()));
      await watch.scan();
      expect(seen).toEqual([]);
    } finally { await watch.stop(); }
  });

  it("follows the first new download and ignores a second one, even with interleaved writes", async () => {
    const directory = join(await home(), "whisper");
    await mkdir(directory, { mode: 0o700 });
    const seen: number[] = [];
    const watch = watcher(directory, bytes => seen.push(bytes));
    try {
      const core = join(directory, partialName()), other = join(directory, partialName());
      await writeFile(core, Buffer.alloc(100));
      await watch.scan();
      await writeFile(other, Buffer.alloc(5_000));
      await watch.scan();
      await appendFile(core, Buffer.alloc(100));
      await watch.scan();
      await appendFile(other, Buffer.alloc(5_000));
      await watch.scan();
      await appendFile(core, Buffer.alloc(100));
      await watch.scan();
      await appendFile(other, Buffer.alloc(5_000));
      await watch.scan();
      expect(seen).toEqual([100, 200, 300]);
    } finally { await watch.stop(); }
  });

  it("drops the binding when that file goes away and binds nothing after it", async () => {
    const directory = join(await home(), "whisper");
    await mkdir(directory, { mode: 0o700 });
    const seen: number[] = [];
    const watch = watcher(directory, bytes => seen.push(bytes));
    try {
      const core = join(directory, partialName());
      await writeFile(core, Buffer.alloc(100));
      await watch.scan();
      expect(seen).toEqual([100]);
      // This rename must succeed while the watcher holds the file open, also on Windows.
      await rename(core, join(directory, "ggml-base.bin"));
      await watch.scan();
      expect(watch.hasNextScan()).toBe(false);
      const later = join(directory, partialName());
      await writeFile(later, Buffer.alloc(700));
      await appendFile(later, Buffer.alloc(700));
      expect(seen).toEqual([100]);
    } finally { await watch.stop(); }
  });

  it("follows the file itself, not whatever later takes its name", async () => {
    const directory = join(await home(), "whisper");
    await mkdir(directory, { mode: 0o700 });
    const seen: number[] = [];
    const watch = watcher(directory, bytes => seen.push(bytes));
    try {
      const core = join(directory, partialName());
      await writeFile(core, Buffer.alloc(100));
      await watch.scan();
      expect(seen).toEqual([100]);
      // Removal and recreation must work with the open handle on Windows.
      await rm(core);
      await writeFile(core, Buffer.alloc(900));
      await watch.scan();
      expect(seen).toEqual([100]);
      expect(watch.hasNextScan()).toBe(false);
    } finally { await watch.stop(); }
  });

  it("binds to neither of two downloads that appear together", async () => {
    const directory = join(await home(), "whisper");
    await mkdir(directory, { mode: 0o700 });
    const seen: number[] = [];
    const watch = watcher(directory, bytes => seen.push(bytes));
    try {
      const first = join(directory, partialName()), second = join(directory, partialName());
      writeFileSync(first, Buffer.alloc(300));
      writeFileSync(second, Buffer.alloc(600));
      await watch.scan();
      await appendFile(first, Buffer.alloc(300));
      expect(watch.hasNextScan()).toBe(false);
      expect(seen).toEqual([]);
    } finally { await watch.stop(); }
  });

  it("never reads a whisper directory that is a symbolic link", async () => {
    const root = await home(), outside = join(root, "outside"), directory = join(root, "whisper");
    await mkdir(outside, { mode: 0o700 });
    await symlink(outside, directory);
    const seen: number[] = [];
    const watch = watcher(directory, bytes => seen.push(bytes));
    try {
      await writeFile(join(outside, partialName()), Buffer.alloc(300));
      expect(watch.hasNextScan()).toBe(false);
      expect(seen).toEqual([]);
    } finally { await watch.stop(); }
  });

  it("stops for good when the directory is swapped for a link during the watch", async () => {
    const root = await home(), directory = join(root, "whisper"), outside = join(root, "outside");
    await mkdir(directory, { mode: 0o700 });
    const seen: number[] = [];
    const watch = watcher(directory, bytes => seen.push(bytes));
    try {
      const name = partialName();
      await writeFile(join(directory, name), Buffer.alloc(100));
      await watch.scan();
      await mkdir(outside, { mode: 0o700 });
      await writeFile(join(outside, name), Buffer.alloc(5_000));
      await writeFile(join(outside, partialName()), Buffer.alloc(7_000));
      await rename(directory, join(root, "whisper-before"));
      await symlink(outside, directory);
      await watch.scan();
      await appendFile(join(outside, name), Buffer.alloc(1_000));
      expect(watch.hasNextScan()).toBe(false);
      expect(seen).toEqual([100]);
    } finally { await watch.stop(); }
  });

  it("stops for good when the directory is replaced by another one", async () => {
    const root = await home(), directory = join(root, "whisper");
    await mkdir(directory, { mode: 0o700 });
    const seen: number[] = [];
    const watch = watcher(directory, bytes => seen.push(bytes));
    try {
      await writeFile(join(directory, partialName()), Buffer.alloc(100));
      await watch.scan();
      await rename(directory, join(root, "whisper-before"));
      await mkdir(directory, { mode: 0o700 });
      await writeFile(join(directory, partialName()), Buffer.alloc(800));
      await watch.scan();
      expect(watch.hasNextScan()).toBe(false);
      expect(seen).toEqual([100]);
    } finally { await watch.stop(); }
  });

  it("carries a Core-shaped download through the bridge to the caller, then stops", async () => {
    const directory = join(await home(), "whisper");
    const chunk = 1_000, chunks = 4;
    let watch: ReturnType<typeof watcher>;
    const request = vi.fn(async () => {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const partial = join(directory, partialName());
      await writeFile(partial, Buffer.alloc(0));
      await watch.scan();
      for (let written = 0; written < chunks; written += 1) {
        await appendFile(partial, Buffer.alloc(chunk));
        await watch.scan();
      }
      await rename(partial, join(directory, "ggml-base.bin"));
      await watch.scan();
      return { available: true, engine: "whisper.cpp", models: [{ id: "base", installed: true, bytes: chunk * chunks }] };
    });
    const bridge = new WhisperBridge(async () => ({ request, close: async () => {} }), {
      watchInstall: onBytes => {
        watch = watcher(directory, onBytes);
        return watch.stop;
      },
    });
    const seen: number[] = [];
    const status = await bridge.install({}, "base", receivedBytes => { seen.push(receivedBytes); });
    expect(status.models[0]?.installed).toBe(true);
    expect(request).toHaveBeenCalledExactlyOnceWith("audio.whisper.install", { model: "base" });
    expect(seen).toEqual([1000, 2000, 3000, 4000]);
    await writeFile(join(directory, partialName()), Buffer.alloc(7));
    expect(watch!.hasNextScan()).toBe(false);
    expect(seen).toHaveLength(chunks);
  });

  it("reads names and file metadata only, never file contents", async () => {
    const source = await readFile(new URL("../src/main/whisperDownloadProgress.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/\b(readFile|readFileSync|createReadStream|writeFile|appendFile|rm|unlink|rename|watch)\(/u);
    expect(source).not.toMatch(/\.read\(|child_process|fetch\(/u);
  });
});
