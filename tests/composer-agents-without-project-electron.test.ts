/**
 * The welcome composer's model picker with the chat look, in the real Composer and stylesheets, with real pointer
 * input in an offscreen window (product decision, 2026-11-22: "can't Desktop auto-detect the agents on the machine and let the
 * user use them automatically?"). Its Agent row lists the agents Desktop found, with or without a project, and
 * picking one asks the app for it with the welcome's folder: "" with no project, for which the main process makes
 * the chat a private folder of its own (privateChats.test.ts). A retired agent is not offered, and with the outside
 * agents switched off there is no Agent row.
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

async function run(): Promise<Record<string, any>> {
  const dir = await mkdtemp(join(tmpdir(), "agenc-agents-no-project-"));
  try {
    await build({
      stdin: {
        contents: String.raw`
          import React from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { Composer } from "./src/renderer/src/components/Composer.tsx";
          import { invalidateAgentList } from "./src/renderer/src/components/AgentPicker.tsx";
          import "./src/renderer/styles.css";
          import "./src/renderer/motion.css";
          import "./src/renderer/src/components/agent-picker.css";
          import "./src/renderer/src/look/tokens.css";
          import "./src/renderer/src/look/composer.css";
          import "./src/renderer/src/look/frame.css";

          let enabled = true;
          const picks = [];
          window.agenc = new Proxy({
            timeline: true, platform: "darwin",
            outsideAgents: async () => enabled ? { enabled: true, agents: [
              { id: "claude-code", label: "Claude Code", installed: true, version: "2.1.321" },
              { id: "codex", label: "Codex", installed: true, version: "0.162.1" },
              { id: "grok", label: "Grok Build", installed: false, version: null },
              { id: "gemini", label: "Gemini CLI", installed: true, version: "0.29.3" },
            ] } : { enabled: false, agents: [] },
            outsideAgentsSignIn: async () => ({ signedOut: [], signingIn: [] }),
            pluginStatus: async () => ({ schemaVersion: 1, capabilities: {}, plugins: [], catalog: [], marketplaces: [], mcpServers: [], apps: [], skills: [], errors: [] }),
          }, { get: (target, key) => key in target ? target[key] : (() => Promise.resolve(undefined)) });
          document.documentElement.className = "platform-mac theme-dark tl-motion tl-look";

          const chips = { modelLabel: "Grok 4.6", modelValue: "grok-4.6", providerId: "xai",
            modelOptions: [{ value: "grok-4.6", label: "Grok 4.6" }], onPickModel: () => {},
            permissionLabel: "Ask", permissionValue: "default", permissionOptions: [{ value: "default", label: "Ask" }], onPickPermission: () => {} };
          // As App passes them: the welcome's project ("" with none) is the Agent row's folder too.
          function Welcome({ label, value, options }) {
            const cwd = typeof value === "string" ? value : "";
            return React.createElement(Composer, {
              running: false, disabled: false, onSend: () => true, onStop: () => {}, chips,
              workspace: { label, value, options, onPick: () => {}, onBrowse: () => {}, onClear: () => {} },
              agentPicker: { cwd, active: "agenc", hasMessages: false, onPick: async agent => { picks.push([agent, cwd]); return null; } },
            });
          }
          const root = createRoot(document.getElementById("root"));
          let key = 0;
          const rect = el => { if (!el) return null; const b = el.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, x: b.left + b.width / 2, y: b.top + b.height / 2 }; };
          const text = el => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
          window.harness = {
            welcome: (label, value, options, on = true) => {
              // The app asks once per run; a harness that switches the agents off asks again.
              if (on !== enabled) { enabled = on; invalidateAgentList(); }
              flushSync(() => root.render(React.createElement(Welcome, { key: ++key, label, value, options })));
            },
            pill: () => rect(document.querySelector(".mep-pill")),
            menuRows: () => [...document.querySelectorAll(".mep-menu .mep-row-label")].map(text),
            row: label => rect([...document.querySelectorAll(".mep-menu .mep-row")].find(row => text(row.querySelector(".mep-row-label")) === label)),
            agents: () => [...document.querySelectorAll(".mep-submenu .mep-sub-item")].map(item => text(item.querySelector(".mep-sub-title")) + (item.disabled ? " (disabled)" : "")),
            agent: name => rect([...document.querySelectorAll(".mep-submenu .mep-sub-item")].find(item => text(item.querySelector(".mep-sub-title")) === name)),
            picks: () => picks,
            tabText: () => text(document.querySelector(".composer-ws")),
          };
        `,
        resolveDir: repoRoot, sourcefile: "agents-no-project-harness.jsx", loader: "jsx",
      },
      bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"),
      loader: { ".png": "dataurl", ".svg": "dataurl", ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" }, logLevel: "silent",
      plugins: [{ name: "unreachable-audio-worklet", setup(bundler) {
        bundler.onResolve({ filter: /whisper-capture\.worklet\.js\?worker&url$/ }, () => ({ path: "fixture-worklet", namespace: "fixture" }));
        bundler.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'export default "about:blank";', loader: "js" }));
      } }],
    });
    await writeFile(join(dir, "index.html"), `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="./renderer.css"></head><body><div class="app"><main class="main" style="position:fixed;inset:0;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;padding:10px 10px 30px"><div id="root" style="width:720px;height:auto;min-height:0;flex:none"></div></main></div><script src="./renderer.js"></script></body></html>`);
    await writeFile(join(dir, "main.cjs"), String.raw`
      const { app, BrowserWindow } = require("electron");
      app.setPath("userData", process.env.HARNESS_PROFILE);
      app.commandLine.appendSwitch("disable-gpu");
      app.whenReady().then(async () => {
        const out = {};
        try {
          const win = new BrowserWindow({ show: false, width: 1024, height: 760, useContentSize: true,
            webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true, backgroundThrottling: false } });
          win.webContents.session.webRequest.onBeforeRequest((request, callback) => callback({ cancel: /^(https?|wss?):/i.test(request.url) }));
          win.webContents.on("console-message", (_event, level, message) => { if (level >= 3) process.stderr.write("[page] " + message + "\n"); });
          const wc = win.webContents;
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          const h = expression => wc.executeJavaScript("(() => window.harness." + expression + ")()", true);
          const point = p => ({ x: Math.round(p.x), y: Math.round(p.y) });
          const move = async p => { wc.sendInputEvent({ type: "mouseMove", ...point(p) }); await sleep(350); };
          const click = async (p, wait = 500) => {
            wc.sendInputEvent({ type: "mouseMove", ...point(p) });
            wc.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...point(p) });
            wc.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...point(p) });
            await sleep(wait);
          };
          const escape = async () => { wc.focus(); wc.sendInputEvent({ type: "keyDown", keyCode: "Escape" }); wc.sendInputEvent({ type: "keyUp", keyCode: "Escape" }); await sleep(400); };
          // value: undefined (nothing chosen yet), null ("Don't work in a project") or the project's folder.
          const welcome = async (label, value, options, on = true) => {
            const args = [JSON.stringify(label), value === undefined ? "undefined" : JSON.stringify(value), JSON.stringify(options), String(on)];
            await wc.executeJavaScript("window.harness.welcome(" + args.join(",") + "); true");
            await sleep(400);
          };
          await win.loadFile(process.env.HARNESS_HTML);
          wc.debugger.attach("1.3");
          await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });

          // No project: the Agent row lists the agents found here; Claude Code is picked with no folder.
          await welcome("Choose workspace", undefined, []);
          out.noProjectTab = await h("tabText()");
          await click(await h("pill()"));
          out.noProjectRows = await h("menuRows()");
          if (out.noProjectRows.includes("Agent")) {
            await move(await h("row('Agent')"));
            out.noProjectAgents = await h("agents()");
            const claude = await h("agent('Claude Code')");
            await move({ x: claude.x + 40, y: (await h("row('Agent')")).y });
            await move(claude);
            await click(claude);
          }
          out.picks = await h("picks()");
          await escape();
          // "Don't work in a project" (value null): the same.
          await welcome("No project", null, []);
          await click(await h("pill()"));
          out.noneRows = await h("menuRows()");
          await escape();
          // A project: as before.
          await welcome("desktop", "/workspaces/desktop", [{ cwd: "/workspaces/desktop", name: "desktop" }]);
          await click(await h("pill()"));
          out.projectRows = await h("menuRows()");
          await escape();
          // The outside agents switched off: no Agent row.
          await welcome("Choose workspace", undefined, [], false);
          await click(await h("pill()"));
          out.offRows = await h("menuRows()");
          await escape();

          process.stdout.write("HARNESS_RESULT:" + JSON.stringify(out) + "\n");
          app.quit();
        } catch (error) { process.stderr.write(String(error && error.stack || error) + "\n"); app.exit(1); }
      });
    `);
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electronPath, ["--no-sandbox", "--use-mock-keychain", "--disable-gpu", `--user-data-dir=${join(dir, "profile")}`, join(dir, "main.cjs")], {
        cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", HARNESS_HTML: join(dir, "index.html"), HARNESS_PROFILE: join(dir, "profile") },
      });
      let stdout = ""; let stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); fail(new Error(`timed out\n${stderr}`)); }, 90_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk; });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk; });
      child.on("close", code => { clearTimeout(timer); if (code === 0) done(stdout); else fail(new Error(`exit ${String(code)}\n${stderr}`)); });
    });
    const line = output.split("\n").find(entry => entry.startsWith("HARNESS_RESULT:"));
    if (line === undefined) throw new Error(`no result\n${output}`);
    return JSON.parse(line.slice("HARNESS_RESULT:".length)) as Record<string, any>;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("the welcome composer's model picker with the chat look", () => {
  it("offers the person's agents with or without a project, and a pick with none carries no folder", async () => {
    const result = await run();

    // Nothing chosen yet: the Agent row lists what Desktop found (Gemini CLI is retired, Grok Build is not installed
    // here); the pick goes to the app with no folder.
    expect(result.noProjectTab).toBe("Choose workspace");
    expect(result.noProjectRows).toEqual(["Agent", "Model"]);
    expect(result.noProjectAgents).toEqual(["AgenC", "Claude Code", "Codex", "Grok Build (disabled)"]);
    expect(result.picks).toEqual([["claude-code", ""]]);
    // "Don't work in a project", and a project, as before.
    expect(result.noneRows).toEqual(["Agent", "Model"]);
    expect(result.projectRows).toEqual(["Agent", "Model"]);
    // The outside agents switched off: no Agent row.
    expect(result.offRows).toEqual(["Model"]);
  }, 120_000);
});
