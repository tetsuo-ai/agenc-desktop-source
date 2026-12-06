/**
 * On Linux, what the app's main process starts holds none of its descriptors.
 *
 * Node's spawn and node-pty hand a child every descriptor the parent holds
 * without close-on-exec. The app's main process holds many (Chromium's
 * DevTools socket and IPC channels, and the master side of every open
 * terminal), and the Core daemon it started kept them for its whole life. This
 * test process holds an open terminal the way the app does, then starts Core,
 * the local model server and a second terminal through the app's own code, and
 * reads which descriptors each started process holds. See
 * src/main/inheritedDescriptors.ts.
 */
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp/agenc-desktop-child-descriptors-test", getVersion: () => "test" },
  shell: { openExternal: async () => {} },
  BrowserWindow: { fromId: () => null },
  ipcMain: { handle: () => {} },
}));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => ({}), listProviderKeys: () => [] }));

import { DaemonBridge } from "../src/main/daemon.js";
import { startLocalRuntime } from "../src/main/localModels.js";
import { TerminalHost } from "../src/main/terminal.js";

// The stand-ins list their own descriptors from a subshell: $$ is still theirs
// there, and the redirection's saved copy of stdout stays out of the list.
/** Core's CLI stand-in: records the descriptors of the process the app started, then refuses. */
const AGENC = `#!/bin/sh
out="\${0%/*}/$1-$2"
(ls -l /proc/$$/fd > "$out.tmp") && mv "$out.tmp" "$out.fds"
echo "fixture refused $1 $2" >&2
exit 1
`;
/** The local model server's stand-in, in a bin folder under the same directory. */
const OLLAMA = `#!/bin/sh
out="\${0%/*}/../ollama-$1"
(ls -l /proc/$$/fd > "$out.tmp") && mv "$out.tmp" "$out.fds"
`;

/** "fd -> target" for each descriptor above 2 a recorded process held, other than its own script. */
async function heldBeyondStandardStreams(listing: string, script?: string): Promise<string[]> {
  const own = script === undefined ? undefined : realpathSync(script);
  return (await readFile(listing, "utf8")).split("\n").flatMap((line) => {
    const match = / (\d+) -> (.+)$/.exec(line);
    return match !== null && Number(match[1]) > 2 && match[2] !== own ? [`${match[1]} -> ${match[2]}`] : [];
  });
}

/** What this process holds without close-on-exec, which Node's spawn hands to a child. */
function inheritable(): string[] {
  return readdirSync("/proc/self/fd").flatMap((fd) => {
    if (Number(fd) <= 2) return [];
    try {
      const flags = /^flags:\s+(\d+)/m.exec(readFileSync(`/proc/self/fdinfo/${fd}`, "utf8"))?.[1];
      return flags !== undefined && (Number.parseInt(flags, 8) & 0o2000000) === 0 ? [readlinkSync(`/proc/self/fd/${fd}`)] : [];
    } catch {
      return [];
    }
  });
}

function executable(path: string, content: string): void {
  writeFileSync(path, content);
  chmodSync(path, 0o755);
}

describe.skipIf(process.platform !== "linux")("on Linux, what the app starts holds none of its descriptors", () => {
  const pty = process.platform === "linux" ? createRequire(import.meta.url)("node-pty") as typeof import("node-pty") : undefined;
  let dir = "";
  let agenc = "";
  let terminals: TerminalHost | undefined;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "agenc-child-descriptors-"));
    agenc = join(dir, "agenc");
    executable(agenc, AGENC);
    mkdirSync(join(dir, "bin"));
    executable(join(dir, "bin", "ollama"), OLLAMA);
    // A terminal open in the app: node-pty leaves its master without close-on-exec.
    terminals = new TerminalHost({ loadPty: () => pty! });
    expect(terminals.start(1, "open-terminal", dir, 80, 24, null, "sh")).toEqual({ ok: true });
    expect(inheritable()).toContainEqual(expect.stringMatching(/(^|\/)ptmx$/));
  });

  afterAll(() => {
    terminals?.kill("open-terminal");
    if (dir !== "") rmSync(dir, { recursive: true, force: true });
  });

  afterEach(() => vi.unstubAllEnvs());

  it("the Core daemon's autostart", async () => {
    vi.stubEnv("AGENC_BIN", agenc);
    vi.stubEnv("AGENC_HOME", join(dir, "home-start"));
    const bridge = new DaemonBridge();
    bridge.setPush(() => {});
    let detail: string | null = null;
    try {
      await bridge.start();
      detail = bridge.snapshot.statusDetail;
    } finally {
      await bridge.stop();
    }
    // The start failed in the fixture's own words: its standard error still reaches the app.
    expect(detail).toContain("fixture refused daemon start");
    expect(await heldBeyondStandardStreams(join(dir, "daemon-start.fds"), agenc)).toEqual([]);
  });

  it("the Core daemon's restart", async () => {
    vi.stubEnv("AGENC_BIN", agenc);
    vi.stubEnv("AGENC_HOME", join(dir, "home-restart"));
    const bridge = new DaemonBridge();
    bridge.setPush(() => {});
    try {
      await expect(bridge.restartDaemon()).rejects.toThrow("fixture refused daemon restart");
    } finally {
      await bridge.stop();
    }
    expect(await heldBeyondStandardStreams(join(dir, "daemon-restart.fds"), agenc)).toEqual([]);
  });

  it("the local model server", async () => {
    vi.stubEnv("PATH", `${join(dir, "bin")}:${process.env.PATH ?? "/usr/bin:/bin"}`);
    const listing = join(dir, "ollama-serve.fds");
    const status = await startLocalRuntime({
      exec: async () => "ollama version is 0.0.0",
      fetchJson: async () => {
        // It answers once the server started and recorded what it holds.
        await readFile(listing);
        return { version: "0.0.0" };
      },
    });
    expect(status).toEqual({ kind: "ready", version: "0.0.0" });
    expect(await heldBeyondStandardStreams(listing, join(dir, "bin", "ollama"))).toEqual([]);
  });

  it("a second terminal's shell", async () => {
    const listing = join(dir, "second-terminal.fds");
    expect(terminals!.start(1, "second-terminal", dir, 80, 24, null, "sh")).toEqual({ ok: true });
    try {
      terminals!.write("second-terminal", `(ls -l /proc/$$/fd > '${listing}.tmp') && mv '${listing}.tmp' '${listing}'\n`);
      await vi.waitFor(() => readFile(listing), { timeout: 10_000, interval: 100 });
      const own = /^.* 0 -> (.+)$/m.exec(await readFile(listing, "utf8"))?.[1];
      expect(own).toMatch(/^\/dev\/pts\/\d+$/);
      // Its own terminal only: not the open terminal's master, nothing else of the app's.
      expect((await heldBeyondStandardStreams(listing))
        .filter((held) => !held.endsWith(` -> ${own}`) && !held.endsWith(" -> /dev/tty"))).toEqual([]);
    } finally {
      terminals!.kill("second-terminal");
    }
  });
});
