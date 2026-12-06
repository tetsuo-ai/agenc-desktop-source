import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

it.skipIf(process.platform !== "win32")("Desktop CLI commands finish without opening a Windows console", async () => {
  const root = await mkdtemp(join(tmpdir(), "agenc-console-test-"));
  const entry = join(root, "main.cjs");
  const result = join(root, "result.json");
  const probe = [
    "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class ConsoleWindow { [DllImport(\"kernel32.dll\")] public static extern IntPtr GetConsoleWindow(); [DllImport(\"user32.dll\")] public static extern bool IsWindowVisible(IntPtr window); }'",
    "[ConsoleWindow]::IsWindowVisible([ConsoleWindow]::GetConsoleWindow())",
  ].join("; ");
  let child: ReturnType<typeof spawn> | undefined;
  try {
    await build({
      stdin: { contents: `
        const { app } = require('electron');
        const { writeFileSync } = require('node:fs');
        const { runCommand } = require('./src/main/daemon/cli.ts');
        app.setPath('userData', ${JSON.stringify(join(root, "profile"))});
        app.whenReady().then(async () => {
          try {
            const outputs = [];
            for (const fileBackedOutput of [false, true]) {
              outputs.push((await runCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ${JSON.stringify(probe)}], process.env, undefined, { fileBackedOutput, timeoutMs: 15000 })).trim());
            }
            writeFileSync(${JSON.stringify(result)}, JSON.stringify({ outputs }));
          } catch (error) {
            writeFileSync(${JSON.stringify(result)}, JSON.stringify({ error: String(error) }));
          } finally { app.quit(); }
        });
      `, resolveDir: resolve(".") },
      bundle: true, platform: "node", format: "cjs", external: ["electron"], outfile: entry,
    });
    // Electron is a GUI process: inherited test-runner consoles must not affect
    // whether a new console would appear when the real Desktop starts a CLI.
    const electron = createRequire(import.meta.url)("electron") as string;
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    child = spawn(electron, [entry], { env, stdio: ["ignore", "ignore", "pipe"], windowsHide: true, detached: true });
    let stderr = "";
    child.stderr!.on("data", chunk => { stderr = `${stderr}${chunk}`.slice(-4000); });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Windows console probe timed out")), 40000);
      child!.once("error", error => { clearTimeout(timer); reject(error); });
      child!.once("close", code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`Electron exited ${code}: ${stderr}`)); });
    });
    expect(JSON.parse(await readFile(result, "utf8"))).toEqual({ outputs: ["False", "False"] });
  } finally {
    if (child && child.exitCode === null) child.kill();
    await rm(root, { recursive: true, force: true });
  }
}, 45000);
