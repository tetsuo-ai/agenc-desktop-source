import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CLEAN_START_SCRIPT, spawnDaemonStart, startWithoutInheritedDescriptors } from "../src/main/inheritedDescriptors.js";

const everything = (): boolean => true;
const only = (...paths: string[]) => (path: string): boolean => paths.includes(path);

describe("startWithoutInheritedDescriptors", () => {
  it("leaves macOS and Windows starts as they are", () => {
    for (const platform of ["darwin", "win32"] as const) {
      expect(startWithoutInheritedDescriptors("/opt/agenc/bin/agenc", ["daemon", "start"], {}, { platform, isExecutable: everything }))
        .toEqual({ command: "/opt/agenc/bin/agenc", args: ["daemon", "start"] });
    }
  });

  it("on Linux, starts the command through bash, which closes every descriptor but 0, 1 and 2 and runs it", () => {
    expect(startWithoutInheritedDescriptors("/opt/agenc/bin/agenc", ["daemon", "start"], {}, { platform: "linux", isExecutable: everything }))
      .toEqual({ command: "/bin/bash", args: ["--posix", "-c", CLEAN_START_SCRIPT, "agenc", "/opt/agenc/bin/agenc", "daemon", "start"] });
  });

  it("finds a bare command on the child's PATH, where a direct start would", () => {
    const isExecutable = only("/bin/bash", "/usr/local/bin/ollama", "/usr/bin/ollama");
    expect(startWithoutInheritedDescriptors("ollama", ["serve"], { PATH: "relative:/usr/local/bin:/usr/bin" }, { platform: "linux", isExecutable }).args.slice(3))
      .toEqual(["ollama", "/usr/local/bin/ollama", "serve"]);
    // No PATH at all: libuv's default, /usr/bin:/bin.
    expect(startWithoutInheritedDescriptors("ollama", [], {}, { platform: "linux", isExecutable }).args.slice(3))
      .toEqual(["ollama", "/usr/bin/ollama"]);
  });

  it("starts directly what bash could not start the same way", () => {
    const direct = (command: string, isExecutable: (path: string) => boolean) =>
      startWithoutInheritedDescriptors(command, ["x"], { PATH: "/usr/bin" }, { platform: "linux", isExecutable });
    // Not found: the direct start fails with ENOENT, as it always did.
    expect(direct("/opt/agenc/bin/agenc", only("/bin/bash"))).toEqual({ command: "/opt/agenc/bin/agenc", args: ["x"] });
    expect(direct("agenc", only("/bin/bash"))).toEqual({ command: "agenc", args: ["x"] });
    // A relative path is resolved against the child's working directory, which only the direct start knows.
    expect(direct("./agenc", everything)).toEqual({ command: "./agenc", args: ["x"] });
    // No bash.
    expect(direct("/usr/bin/ollama", only("/usr/bin/ollama"))).toEqual({ command: "/usr/bin/ollama", args: ["x"] });
  });
});

describe.skipIf(process.platform !== "linux" || !existsSync("/bin/bash"))("the clean start, run for real on Linux", () => {
  let dir = "";
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "agenc-clean-start-")); });
  afterAll(() => { if (dir !== "") rmSync(dir, { recursive: true, force: true }); });

  async function run(command: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<{
    pid: number | undefined; stdout: string; stderr: string; code: number | null;
  }> {
    const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
    return { pid: child.pid, stdout, stderr, code };
  }

  it("runs the program as the same process, with its exact arguments, output and exit status, and no BASH_ENV", async () => {
    const args = ["plain", "two words", "", `it's "quoted"`, "$HOME * ?", "line\nbreak", "-c", "--posix"];
    const report = "process.stdout.write(JSON.stringify({ pid: process.pid, args: process.argv.slice(1) }));" +
      "process.stderr.write('to stderr'); process.exitCode = 7;";
    const bashEnv = join(dir, "bash-env");
    writeFileSync(bashEnv, "echo BASH_ENV ran\n");
    const start = startWithoutInheritedDescriptors(process.execPath, ["-e", report, ...args]);
    expect(start.command).toBe("/bin/bash");
    const result = await run(start.command, start.args, { ...process.env, BASH_ENV: bashEnv });
    // A sourced BASH_ENV would have written before the JSON.
    expect(JSON.parse(result.stdout)).toEqual({ pid: result.pid, args });
    expect(result.stderr).toBe("to stderr");
    expect(result.code).toBe(7);
  });

  it("closes a descriptor the parent holds without close-on-exec, which a direct start passes on", async () => {
    // A terminal's master, as the app's main process holds one per open terminal.
    const pty = createRequire(import.meta.url)("node-pty") as typeof import("node-pty");
    const terminal = pty.spawn("/bin/sh", ["-c", "sleep 30"], { cols: 80, rows: 24 });
    try {
      const list = "const fs = require('node:fs'); process.stdout.write(JSON.stringify(fs.readdirSync('/proc/self/fd')" +
        ".flatMap((fd) => { try { return [fs.readlinkSync('/proc/self/fd/' + fd)]; } catch { return []; } })));";
      const master = expect.stringMatching(/(^|\/)ptmx$/);
      expect(JSON.parse((await run(process.execPath, ["-e", list])).stdout)).toContainEqual(master);
      const clean = startWithoutInheritedDescriptors(process.execPath, ["-e", list]);
      expect(JSON.parse((await run(clean.command, clean.args)).stdout)).not.toContainEqual(master);
    } finally {
      terminal.kill();
    }
  });

  it("a Core command that is missing still fails to spawn with ENOENT, as the SDK's own start does", async () => {
    const child = spawnDaemonStart(join(dir, "missing-agenc"), ["daemon", "start"], {
      env: process.env, stdio: ["ignore", "ignore", "pipe"],
    });
    await expect(new Promise<Error>((resolve) => { child.once("error", resolve); })).resolves.toMatchObject({ code: "ENOENT" });
  });
});
