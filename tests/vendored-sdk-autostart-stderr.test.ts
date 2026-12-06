import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  type AgencSpawnFn,
  connect,
  describeDaemonStartStderr,
} from "../src/vendor/agenc-sdk/socket";

// Mirrors the agenc-core SDK change: a failed `agenc daemon start` carries the
// CLI's last stderr lines, so the bridge's "disconnected" detail says why
// instead of only "exited with code 1".

// Windows verifies native executable headers before invoking the injected
// spawner. Use the current Node executable as a portable, never-launched target.
const fakeCommand = process.execPath;

function fakeSpawner(
  stderrText: string | null,
  code: number,
): { readonly spawn: AgencSpawnFn; readonly stdio: unknown[] } {
  const stdio: unknown[] = [];
  const spawn: AgencSpawnFn = (_command, _args, options) => {
    stdio.push(options.stdio);
    const child = new EventEmitter() as EventEmitter & {
      stderr: EventEmitter | null;
    };
    child.stderr = stderrText === null ? null : new EventEmitter();
    setImmediate(() => {
      if (stderrText !== null) child.stderr?.emit("data", Buffer.from(stderrText));
      child.emit("exit", code);
    });
    return child;
  };
  return { spawn, stdio };
}

describe("vendored SDK: daemon autostart failure carries the CLI's stderr", () => {
  let home = "";
  afterEach(() => {
    if (home !== "") rmSync(home, { recursive: true, force: true });
  });

  it("appends the last stderr lines to the exit error", async () => {
    home = mkdtempSync(join(tmpdir(), "agenc-desktop-autostart-"));
    const { spawn, stdio } = fakeSpawner(
      "agenc: an unbound daemon cannot be signalled on this platform\n",
      1,
    );
    await expect(
      connect({
        env: { AGENC_HOME: home },
        autostart: true,
        agencCommand: fakeCommand,
        spawn,
        readyTimeoutMs: 500,
      }),
    ).rejects.toThrow(
      `AgenC daemon start exited with code 1 (command: ${fakeCommand}): ` +
        "agenc: an unbound daemon cannot be signalled on this platform",
    );
    expect(stdio).toEqual([["ignore", "ignore", "pipe"]]);
  });

  it("keeps the bare exit message when no stderr is piped", async () => {
    home = mkdtempSync(join(tmpdir(), "agenc-desktop-autostart-"));
    const { spawn } = fakeSpawner(null, 2);
    await expect(
      connect({
        env: { AGENC_HOME: home },
        autostart: true,
        agencCommand: fakeCommand,
        spawn,
        readyTimeoutMs: 500,
      }),
    ).rejects.toEqual(new Error(`AgenC daemon start exited with code 2 (command: ${fakeCommand})`));
  });

  it("renders at most the last three non-empty lines", () => {
    expect(describeDaemonStartStderr([])).toBe("");
    expect(describeDaemonStartStderr(["a\n", "b\n", "c\n", "d\n"])).toBe(": b | c | d");
  });
});
