/**
 * The outside-agent picker in the real Composer: absent while the switch is
 * off; with it on, the pill names the chat's agent (AgenC by default), and
 * picking Claude Code or Codex asks the app to make that the chat's agent.
 * In a chat with messages the menu says a pick starts a new chat.
 * AGENC_OUTSIDE_AGENT_CAPTURES=<folder> keeps a screenshot per theme.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;
const FORBIDDEN = /\b(escrow|lamports?|blockchain|on-chain|signature|transaction|rpc|pda|mainnet|devnet|keypair|private key|smart contract|token account)\b/i;

interface PickerResult {
  readonly off: { readonly picker: boolean };
  readonly on: {
    readonly pill: string;
    readonly rows: readonly { readonly text: string; readonly disabled: boolean; readonly checked: string | null; readonly title: string | null; readonly logo: boolean }[];
    readonly foot: string;
    readonly launches: readonly (readonly [string, string])[];
    readonly closedAfterLaunch: boolean;
    readonly menuText: string;
    readonly outsidePill: string;
    readonly outsideFoot: string;
    readonly terminalLaunches: number;
    readonly geminiRows: readonly string[];
  };
}

async function run(): Promise<PickerResult> {
  const dir = await mkdtemp(join(tmpdir(), "agenc-agent-picker-"));
  const captures = process.env.AGENC_OUTSIDE_AGENT_CAPTURES ?? "";
  try {
    await build({
      stdin: {
        contents: String.raw`
          import React from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { Composer } from "./src/renderer/src/components/Composer.tsx";
          import "./src/renderer/styles.css";

          const launches = [];
          let terminalLaunches = 0;
          let enabled = false;
          const stubs = {
            outsideAgents: async () => enabled
              ? { enabled: true, agents: [
                  { id: "claude-code", label: "Claude Code", installed: true, version: "2.1.321" },
                  { id: "codex", label: "Codex", installed: false, version: null },
                  { id: "antigravity", label: "Antigravity CLI", installed: true, version: "1.4.12" },
                  { id: "gemini", label: "Gemini CLI", installed: true, version: "0.29.3" },
                ] }
              : { enabled: false, agents: [] },
            launchOutsideAgent: async () => { terminalLaunches += 1; return { ok: true, terminalId: "t", confinement: "bubblewrap" }; },
          };
          window.agenc = new Proxy(stubs, { get: (target, key) => key in target ? target[key] : (() => Promise.resolve(undefined)) });
          const settle = (ms = 50) => new Promise((r) => setTimeout(r, ms));
          const text = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
          const picker = (active, hasMessages) => ({ cwd: "/workspaces/desktop", active, hasMessages,
            onPick: async (agent) => { launches.push([agent, "/workspaces/desktop"]); return null; } });
          const mount = (id, active = "agenc", hasMessages = false) => {
            const holder = document.createElement("div"); document.getElementById("root").appendChild(holder);
            const root = createRoot(holder);
            flushSync(() => root.render(React.createElement(Composer, { running: false, disabled: false, onSend: () => true, onStop: () => {}, agentPicker: picker(active, hasMessages) })));
            return { root, holder };
          };
          window.__PICKER = (async () => {
            const first = mount(); await settle();
            const off = { picker: first.holder.querySelector(".agent-picker") !== null };
            first.root.unmount(); first.holder.remove();
            enabled = true;
            const second = mount(); await settle();
            const pill = second.holder.querySelector(".agent-pill");
            pill.click(); await settle();
            const rows = [...second.holder.querySelectorAll(".agent-row")].map((row) => ({ text: text(row), disabled: row.disabled, checked: row.getAttribute("aria-checked"),
              title: row.getAttribute("title"), logo: row.querySelector(".agent-logo img, .agent-logo svg") !== null }));
            const foot = text(second.holder.querySelector(".agent-menu-foot"));
            const menuText = text(second.holder.querySelector(".agent-menu"));
            window.__OPEN = true;
            const third = mount("x", "claude-code", true); await settle();
            const outsidePill = text(third.holder.querySelector(".agent-pill"));
            third.holder.querySelector(".agent-pill").click(); await settle();
            const outsideFoot = text(third.holder.querySelector(".agent-menu-foot"));
            third.holder.querySelector(".agent-pill").click(); await settle();
            third.root.unmount(); third.holder.remove();
            // A chat that already uses Gemini CLI, retired from the lists, keeps its own row.
            const fourth = mount("y", "gemini", true); await settle();
            fourth.holder.querySelector(".agent-pill").click(); await settle();
            const geminiRows = [...fourth.holder.querySelectorAll(".agent-row")].map((row) => text(row) + (row.getAttribute("aria-checked") === "true" ? " (checked)" : ""));
            fourth.holder.querySelector(".agent-pill").click(); await settle();
            fourth.root.unmount(); fourth.holder.remove();
            return { off, on: { pill: text(pill), rows, foot, menuText, launches, closedAfterLaunch: false, outsidePill, outsideFoot, terminalLaunches: 0, geminiRows } };
          })();
          window.__LAUNCH = async () => {
            const row = [...document.querySelectorAll(".agent-row")].find((r) => text(r).startsWith("Claude Code"));
            row.click(); await settle(100);
            return { launches, closedAfterLaunch: document.querySelector(".agent-menu") === null, terminalLaunches };
          };
        `,
        resolveDir: repoRoot, sourcefile: "agent-picker-harness.jsx", loader: "jsx",
      },
      bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"),
      loader: { ".png": "dataurl", ".svg": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl" }, logLevel: "silent",
      plugins: [{ name: "unreachable-audio-worklet", setup(bundler) {
        bundler.onResolve({ filter: /whisper-capture\.worklet\.js\?worker&url$/ }, () => ({ path: "fixture-worklet", namespace: "fixture" }));
        bundler.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'export default "about:blank";', loader: "js" }));
      } }],
    });
    await writeFile(join(dir, "index.html"), `<!doctype html><html class="theme-dark"><head><link rel="stylesheet" href="./renderer.css"></head><body><div class="app"><main class="main" style="justify-content:flex-end;padding:340px 24px 24px"><div class="main-column"><div id="root"></div></div></main></div><script src="./renderer.js"></script></body></html>`);
    await writeFile(join(dir, "main.cjs"), String.raw`
      const { app, BrowserWindow } = require("electron");
      const { writeFileSync } = require("node:fs");
      const { join } = require("node:path");
      app.setPath("userData", process.env.PICKER_PROFILE);
      app.commandLine.appendSwitch("disable-gpu");
      app.whenReady().then(async () => {
        const window = new BrowserWindow({ show: false, width: 900, height: 640,
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true, backgroundThrottling: false } });
        window.webContents.session.webRequest.onBeforeRequest((request, callback) => callback({ cancel: /^(https?|wss?):/i.test(request.url) }));
        try {
          await window.loadFile(process.env.PICKER_HTML);
          const result = await window.webContents.executeJavaScript("window.__PICKER", true);
          const captures = process.env.PICKER_CAPTURES;
          if (captures) {
            for (const [name, classes] of [["dark", "theme-dark"], ["light", ""], ["glass-dark", "theme-glass theme-dark"]]) {
              await window.webContents.executeJavaScript("document.documentElement.className = " + JSON.stringify(classes));
              await new Promise((r) => setTimeout(r, 300));
              writeFileSync(join(captures, "agent-picker-" + name + ".png"), (await window.webContents.capturePage()).toPNG());
            }
          }
          const launched = await window.webContents.executeJavaScript("window.__LAUNCH()", true);
          result.on.launches = launched.launches; result.on.closedAfterLaunch = launched.closedAfterLaunch; result.on.terminalLaunches = launched.terminalLaunches;
          process.stdout.write("PICKER_RESULT:" + JSON.stringify(result) + "\n");
          app.quit();
        } catch (error) { process.stderr.write(String(error && error.stack || error) + "\n"); app.exit(1); }
      });
    `);
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${join(dir, "profile")}`, join(dir, "main.cjs")], {
        cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", PICKER_HTML: join(dir, "index.html"), PICKER_PROFILE: join(dir, "profile"), PICKER_CAPTURES: captures },
      });
      let stdout = ""; let stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); fail(new Error(`timed out\n${stderr}`)); }, 20_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk; });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk; });
      child.on("close", code => { clearTimeout(timer); if (code === 0) done(stdout); else fail(new Error(`exit ${String(code)}\n${stderr}`)); });
    });
    const line = output.split("\n").find(entry => entry.startsWith("PICKER_RESULT:"));
    if (line === undefined) throw new Error(`no result\n${output}`);
    return JSON.parse(line.slice("PICKER_RESULT:".length)) as PickerResult;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("outside agent picker", () => {
  it("is absent while the switch is off; with it on, it lists each agent with its own mark and no notes, and a pick changes it, with no terminal", async () => {
    const result = await run();
    expect(result.off.picker).toBe(false);
    expect(result.on.pill).toBe("AgenC");
    expect(result.on.rows).toEqual([
      { text: "AgenC", disabled: false, checked: "true", title: null, logo: true },
      { text: "Claude Code", disabled: false, checked: "false", title: null, logo: true },
      { text: "Codex", disabled: true, checked: "false", title: "Not installed on this computer", logo: true },
      { text: "Antigravity CLI", disabled: false, checked: "false", title: null, logo: true },
    ]);
    // Gemini CLI is retired (Google ended its sign-in for individuals): no new chat is offered it,
    // and a chat that already uses it keeps its row.
    expect(result.on.geminiRows).toEqual(["AgenC", "Claude Code", "Codex", "Antigravity CLI", "Gemini CLI (checked)"]);
    // No sentence under the list: only the agents.
    expect(result.on.foot).toBe("");
    expect(result.on.outsidePill).toBe("Claude Code");
    expect(result.on.outsideFoot).toBe("");
    expect(result.on.menuText).not.toMatch(FORBIDDEN);
    expect(result.on.menuText).not.toMatch(/[–—]/);
    expect(result.on.launches).toEqual([["claude-code", "/workspaces/desktop"]]);
    expect(result.on.closedAfterLaunch).toBe(true);
    // byoa1's terminal launch is kept as a fallback, but the picker no longer uses it.
    expect(result.on.terminalLaunches).toBe(0);
  }, 40_000);
});
