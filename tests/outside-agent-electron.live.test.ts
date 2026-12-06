/**
 * Live, off by default: the whole chain inside Electron's main process.
 * OutsideAgentLauncher -> TerminalHost.startProgram (node-pty) -> bubblewrap
 * -> the person's real `claude` (their login) -> the bridge, run by this
 * Electron binary as Node -> the market-only binding -> a STUB wallet.
 * The launcher's detect step points at a wrapper that adds `-p` and a prompt,
 * so the CLI ends by itself. No real wallet, no money.
 *
 *   AGENC_OUTSIDE_AGENT_LIVE=claude-code ELECTRON_DISABLE_SANDBOX=1 ELECTRON_OZONE_PLATFORM_HINT=headless \
 *     npx vitest run tests/outside-agent-electron.live.test.ts
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;
const wanted = (process.env.AGENC_OUTSIDE_AGENT_LIVE ?? "").includes("claude-code") && process.platform === "linux";

describe.skipIf(!wanted)("outside agent through Electron, node-pty and bubblewrap", () => {
  it("Claude Code in a program tab calls market_find on the stub wallet", async () => {
    const dir = mkdtempSync(join(repoRoot, "tmp", "electron-live-"));
    try {
      const project = join(dir, "project");
      const wrapper = join(dir, "claude-oneshot");
      const prompt = "Call the market_find tool exactly once with the query \"poems\". Then reply with only the name of the first service it returned.";
      writeFileSync(wrapper, `#!/bin/sh\nexec ${join(homedir(), ".local", "bin", "claude")} -p --allowedTools mcp__agenc_market__market_find "$@" ${JSON.stringify(prompt)}\n`);
      chmodSync(wrapper, 0o755);
      await build({
        entryPoints: [join(import.meta.dirname, "fixtures", "outside-agent-electron-main.ts")],
        bundle: true, platform: "node", format: "cjs", outfile: join(dir, "main.cjs"),
        external: ["electron", "node-pty"], logLevel: "silent",
      });
      const output = await new Promise<string>((done, fail) => {
        const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${join(dir, "profile")}`, join(dir, "main.cjs")], {
          cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"],
          env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", LIVE_DIR: dir, LIVE_PROJECT: project, LIVE_WRAPPER: wrapper,
            LIVE_BRIDGE: join(repoRoot, "src", "main", "outsideAgents", "market-bridge.mjs"), NODE_PATH: join(repoRoot, "node_modules") },
        });
        let stdout = ""; let stderr = "";
        const timer = setTimeout(() => { child.kill("SIGKILL"); fail(new Error(`timed out\n${stdout}\n${stderr}`)); }, 200_000);
        child.stdout.on("data", (chunk: Buffer) => { stdout += chunk; });
        child.stderr.on("data", (chunk: Buffer) => { stderr += chunk; });
        child.on("close", code => { clearTimeout(timer); if (code === 0) done(stdout); else fail(new Error(`exit ${String(code)}\n${stdout}\n${stderr}`)); });
      });
      const line = output.split("\n").find(entry => entry.startsWith("LIVE_RESULT:"));
      if (line === undefined) throw new Error(`no result\n${output}`);
      const result = JSON.parse(line.slice("LIVE_RESULT:".length)) as { calls: string[]; text: string; confinement: string;
        argvHasToken: boolean; configGone: boolean; revoked: boolean; seconds: number };
      console.log(`[electron live] ${JSON.stringify({ ...result, text: result.text.slice(-400) })}`);
      expect(result.confinement).toBe("bubblewrap");
      expect(result.calls).toContain("market.find");
      expect(result.text).toContain("Stub Lighthouse Poems");
      expect(result.argvHasToken).toBe(false);
      expect(result.configGone).toBe(true);
      expect(result.revoked).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 240_000);
});
