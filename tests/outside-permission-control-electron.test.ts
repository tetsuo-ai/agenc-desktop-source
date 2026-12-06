/**
 * An outside chat's permission control in the real Composer, per agent, in
 * Electron (both switches on). Claude Code and Codex keep Desktop's own
 * choices. Grok Build and Antigravity CLI offer Ask and Bypass, the one setting
 * each one's ACP mode documents. OpenCode and Pi offer Ask, Edits and Bypass
 * (OpenCode's own permission settings, Desktop's extension in Pi), and
 * OpenCode's own Build and Plan go to the "+". Hermes Agent shows its own modes
 * as the control, the one in use on it, from what its engine answered on its
 * recorded session answer (src/main/outsideAgents/chat/modeReplay.ts), and the
 * "+" no longer lists them; a pick there is said in the chat's notice line, as
 * Desktop's own choices are.
 * No chat says "agent permissions". With the switch off the composer draws
 * exactly what it drew before this work (tests/fixtures/outside-permission/,
 * recorded at 879938f9 with AGENC_RECORD_SWITCH_OFF=1).
 * AGENC_OUTSIDE_PERMISSION_CAPTURES=<folder> keeps a screenshot of the open controls per theme.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

import { recordedModes } from "../src/main/outsideAgents/chat/modeReplay.js";
import { agentModeNotice } from "../src/renderer/src/components/OutsideChatControls.js";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;
const switchOffFixture = join(repoRoot, "tests", "fixtures", "outside-permission", "switch-off.html");

type ControlResult = Record<string, unknown>;

/**
 * The markup as compared: without React's own ids, which depend on how many came before, and without what the
 * caret layer measures on its next frame (its size, the caret's place, whether it is drawn yet).
 */
const stable = (html: string): string => html.replace(/[:«_]r[0-9a-z]+[:»_]/g, "ID")
  .replace(/<div class="composer-caret-layer"[^>]*>(?:(?!<\/div>)[\s\S])*<\/div>/g, '<div class="composer-caret-layer"></div>');

async function run(): Promise<ControlResult> {
  const dir = await mkdtemp(join(tmpdir(), "agenc-permission-control-"));
  try {
    const modes = await recordedModes();
    await build({
      stdin: {
        contents: String.raw`
          import React from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { Composer } from "./src/renderer/src/components/Composer.tsx";
          import "./src/renderer/styles.css";

          const answers = ${JSON.stringify(modes)};
          const state = {};
          for (const harness of Object.keys(answers)) state["oa-" + harness] = answers[harness];
          const calls = [];
          const stubs = {
            timeline: false,
            pluginStatus: async () => ({ schemaVersion: 1, capabilities: {}, plugins: [], catalog: [], marketplaces: [], mcpServers: [], apps: [], skills: [], errors: [] }),
            outsideChatModes: async (sessionId) => { calls.push(["modes", sessionId]); return { ok: true, modes: state[sessionId] }; },
            outsideChatMode: async (sessionId, mode) => {
              calls.push(["mode", sessionId, mode]);
              state[sessionId] = { ...state[sessionId], current: mode };
              return { ok: true };
            },
          };
          window.agenc = new Proxy(stubs, { get: (target, key) => key in target ? target[key] : (() => Promise.resolve(undefined)) });
          const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms));
          const text = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
          const picks = [];
          const agentModes = [];
          // What the app hands the composer of an outside chat: before this work, mode false with the switch off.
          const mount = ({ harness, mode }) => {
            const holder = document.createElement("div"); document.getElementById("root").appendChild(holder);
            const root = createRoot(holder);
            const draw = (running) => flushSync(() => root.render(React.createElement(Composer, {
              running, disabled: false, onStop: () => {}, onSend: () => true,
              projectSessionId: "oa-" + harness, modelSeesImages: true,
              outsideControls: { mode: false, lead: React.createElement("span", { className: "lead-stand-in" }),
                trail: React.createElement("span", { className: "trail-stand-in" }),
                permission: { harness, ...(mode !== undefined ? { mode } : {}), onPick: (value) => picks.push([harness, value]),
                  onAgentMode: (label) => agentModes.push([harness, label]) } },
            })));
            draw(false);
            return { root, holder, draw };
          };
          const unmount = ({ root, holder }) => { root.unmount(); holder.remove(); };
          const control = (holder) => {
            const chip = holder.querySelector(".composer-permission");
            if (chip === null) return null;
            return {
              label: text(chip.querySelector(".permission-trigger")),
              name: chip.querySelector(".permission-trigger").getAttribute("aria-label"),
              menu: chip.querySelector(".permission-menu").getAttribute("aria-label"),
              options: [...chip.querySelectorAll("[role=menuitemradio]")].map((item) => text(item) + (item.getAttribute("aria-checked") === "true" ? " (on)" : "")),
            };
          };
          const pick = async (holder, label) => {
            holder.querySelector(".permission-trigger").click(); await settle();
            [...holder.querySelectorAll("[role=menuitemradio]")].find((item) => text(item) === label).click(); await settle(200);
          };
          const plusMenu = async (holder) => {
            const plus = holder.querySelector(".add-btn");
            if (plus === null) return null;
            plus.click(); await settle();
            const sheet = document.querySelector(".composer-add-menu");
            const rows = sheet === null ? [] : [...sheet.children].map((child) => child.classList.contains("add-head") ? "# " + text(child)
              : text(child.querySelector(".add-label")) + (child.querySelector(".add-check") ? " (on)" : ""));
            plus.click(); await settle();
            return rows;
          };
          const agents = [
            ["claude-code", "acceptEdits"], ["codex", undefined], ["grok", "bypassPermissions"], ["antigravity", undefined],
            ["hermes", undefined], ["opencode", undefined], ["pi", undefined],
          ];

          const out = { switchOff: {}, on: {}, plus: {}, words: [] };
          window.__CONTROL = (async () => {
            await settle(200);
            // Switch off first, on a fresh page: what each outside chat's composer draws.
            for (const [harness, mode] of agents) {
              const mounted = mount({ harness, mode });
              await settle(150);
              out.switchOff[harness] = mounted.holder.innerHTML;
              unmount(mounted);
            }
            out.askedOff = calls.length;

            stubs.timeline = true;
            for (const [harness, mode] of agents) {
              const mounted = mount({ harness, mode });
              await settle(200);
              out.on[harness] = control(mounted.holder);
              out.plus[harness] = await plusMenu(mounted.holder);
              out.words.push(text(mounted.holder));
              if (window.__CAPTURES === true && out.on[harness] !== null) {
                mounted.holder.querySelector(".permission-trigger").click(); await settle(300);
                await new Promise((resolve) => { window.__RESOLVE = resolve; window.__WANT = harness; });
                mounted.holder.querySelector(".permission-trigger").click(); await settle();
              }
              if (harness === "grok") { await pick(mounted.holder, "Ask for every tool"); }
              if (harness === "antigravity") { await pick(mounted.holder, "Bypass permissions"); }
              if (harness === "hermes" && out.on.hermes !== null) { await pick(mounted.holder, "Don't Ask"); out.hermesAfter = control(mounted.holder); }
              if (harness === "opencode") { await pick(mounted.holder, "Bypass permissions"); }
              if (harness === "pi") { await pick(mounted.holder, "Approve edits automatically"); }
              unmount(mounted);
            }
            out.picks = picks;
            out.agentModes = agentModes;
            out.modeCalls = calls.filter((call) => call[0] === "mode");
            return out;
          })().catch((error) => ({ ...out, error: String(error && error.stack || error) }));
        `,
        resolveDir: repoRoot, sourcefile: "permission-control-harness.jsx", loader: "jsx",
      },
      bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"),
      loader: { ".jsonl": "text", ".png": "dataurl", ".svg": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl" }, logLevel: "silent",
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
      app.setPath("userData", process.env.CONTROL_PROFILE);
      app.commandLine.appendSwitch("disable-gpu");
      app.whenReady().then(async () => {
        const window = new BrowserWindow({ show: false, width: 900, height: 640,
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true, backgroundThrottling: false } });
        window.webContents.session.webRequest.onBeforeRequest((request, callback) => callback({ cancel: /^(https?|wss?):/i.test(request.url) }));
        window.webContents.on("console-message", (_event, level, message) => { if (level >= 2) process.stderr.write("[page] " + message + "\n"); });
        try {
          await window.loadFile(process.env.CONTROL_HTML);
          const captures = process.env.CONTROL_CAPTURES;
          if (captures) {
            // The page waits at each open control until it is captured in each theme.
            await window.webContents.executeJavaScript("window.__CAPTURES = true; true");
            let busy = false;
            setInterval(async () => {
              if (busy) return;
              busy = true;
              const name = await window.webContents.executeJavaScript("window.__WANT || null").catch(() => null);
              if (name) {
                for (const [theme, classes] of [["dark", "theme-dark"], ["light", ""], ["glass", "theme-glass theme-dark"]]) {
                  await window.webContents.executeJavaScript("document.documentElement.className = " + JSON.stringify(classes) + "; true");
                  await new Promise((r) => setTimeout(r, 250));
                  writeFileSync(join(captures, "permission-" + name + "-" + theme + ".png"), (await window.webContents.capturePage()).toPNG());
                }
                await window.webContents.executeJavaScript("document.documentElement.className = 'theme-dark'; window.__WANT = null; window.__RESOLVE(); true");
              }
              busy = false;
            }, 100);
          }
          const result = await window.webContents.executeJavaScript("window.__CONTROL", true);
          process.stdout.write("CONTROL_RESULT:" + JSON.stringify(result) + "\n");
          app.quit();
        } catch (error) { process.stderr.write(String(error && error.stack || error) + "\n"); app.exit(1); }
      });
    `);
    const output = await new Promise<string>((done, fail) => {
      // The voice wave's canvas takes its pixel size from the screen's scale, and the switch-off markup was
      // recorded at scale 2: the same scale on every computer, so a screen at 1 does not change the markup.
      const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", "--force-device-scale-factor=2", `--user-data-dir=${join(dir, "profile")}`, join(dir, "main.cjs")], {
        cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", CONTROL_HTML: join(dir, "index.html"), CONTROL_PROFILE: join(dir, "profile"),
          CONTROL_CAPTURES: process.env.AGENC_OUTSIDE_PERMISSION_CAPTURES ?? "" },
      });
      let stdout = ""; let stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); fail(new Error(`timed out\n${stderr}`)); }, 60_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk; });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk; });
      child.on("close", code => { clearTimeout(timer); if (code === 0) done(stdout + stderr.split("\n").filter(entry => entry.startsWith("[page]")).map(entry => "\n" + entry).join("")); else fail(new Error(`exit ${String(code)}\n${stderr}`)); });
    });
    const line = output.split("\n").find(entry => entry.startsWith("CONTROL_RESULT:"));
    if (line === undefined) throw new Error(`no result\n${output}`);
    return JSON.parse(line.slice("CONTROL_RESULT:".length)) as ControlResult;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("an outside chat's permission control, per agent", () => {
  it("is what the app hands the composer: the chat's agent and mode, with the switch on, and never a label", async () => {
    const app = await readFile(join(repoRoot, "src", "renderer", "src", "App.tsx"), "utf8");
    expect(app).not.toMatch(/agent permissions|Permissions are set in/);
    expect(app).toMatch(/\.\.\.\(timelineEnabled\(\) \? \{ permission: \{ harness: activeSession\.outsideAgent,/);
    // An agent's own mode picked there is said in the notice line, in its name, as Desktop's own choices are.
    expect(app).toContain('onAgentMode: (label: string) => setSessionNotice({ tone: "info", text: agentModeNotice(label) })');
    expect([agentModeNotice("Don't Ask"), agentModeNotice("Plan")]).toEqual(["Mode: Don't Ask.", "Mode: Plan."]);
  });

  it("offers what each agent can change, in the composer, and nothing where nothing can be changed", async () => {
    const result = await run();
    const switchOff = result.switchOff as Record<string, string>;
    const recorded = Object.entries(switchOff).map(([harness, html]) => `<!-- ${harness} -->\n${stable(html)}`).join("\n") + "\n";
    if (process.env.AGENC_RECORD_SWITCH_OFF === "1") {
      const { mkdir } = await import("node:fs/promises");
      await mkdir(join(repoRoot, "tests", "fixtures", "outside-permission"), { recursive: true });
      await writeFile(switchOffFixture, recorded);
    }
    // Switch off: exactly as before, and nobody asks an agent for its modes.
    expect(recorded).toBe(await readFile(switchOffFixture, "utf8"));
    expect(result.askedOff).toBe(0);
    expect(result.error).toBeUndefined();

    const on = result.on as Record<string, unknown>;
    // Claude Code and Codex: Desktop's own choices, as before (Codex plans through its own preset in the "+").
    expect(on["claude-code"]).toEqual({ label: "Edits", name: "Permissions, Edits", menu: "Permissions",
      options: ["Ask for every tool", "Plan without changes", "Approve edits automatically (on)", "Bypass permissions"] });
    expect(on.codex).toEqual({ label: "Ask", name: "Permissions, Ask", menu: "Permissions",
      options: ["Ask for every tool (on)", "Approve edits automatically", "Bypass permissions"] });
    // Grok Build and Antigravity CLI: Ask, and Bypass through the one option their ACP mode documents.
    expect(on.grok).toEqual({ label: "Bypass", name: "Permissions, Bypass", menu: "Permissions",
      options: ["Ask for every tool", "Bypass permissions (on)"] });
    expect(on.antigravity).toEqual({ label: "Ask", name: "Permissions, Ask", menu: "Permissions",
      options: ["Ask for every tool (on)", "Bypass permissions"] });
    // Hermes Agent: its own modes, in its own words, the one in use on the control.
    expect(on.hermes).toEqual({ label: "Default", name: "Mode, Default", menu: "Mode",
      options: ["Default (on)", "Accept Edits", "Don't Ask"] });
    expect(result.hermesAfter).toMatchObject({ label: "Don't Ask", options: ["Default", "Accept Edits", "Don't Ask (on)"] });
    // OpenCode and Pi: Desktop's own choices, the ones each really enforces (no Plan), in the same words.
    for (const harness of ["opencode", "pi"]) {
      expect(on[harness]).toEqual({ label: "Ask", name: "Permissions, Ask", menu: "Permissions",
        options: ["Ask for every tool (on)", "Approve edits automatically", "Bypass permissions"] });
    }
    for (const words of result.words as string[]) expect(words).not.toMatch(/agent permissions/i);

    // The "+" keeps what the agent takes and its switches; a set of modes is the control's alone.
    expect(result.plus).toEqual({
      "claude-code": ["# Add", "Files and pictures", "Plan mode"], codex: ["# Add", "Files and pictures", "Plan"],
      grok: ["# Add", "Files and pictures"], antigravity: ["# Add", "Files and pictures"],
      hermes: ["# Add", "Files and pictures"], opencode: ["# Add", "Files and pictures", "# Mode", "Build (on)", "Plan"], pi: ["# Add", "Files and pictures"],
    });
    // Desktop's choices go to the app, which asks the chat host; an agent's own mode to the host by the agent's own id.
    expect(result.picks).toEqual([["grok", "default"], ["antigravity", "bypassPermissions"], ["opencode", "bypassPermissions"], ["pi", "acceptEdits"]]);
    expect(result.modeCalls).toEqual([["mode", "oa-hermes", "session"]]);
    // Each pick the agent took is handed to the app by the mode's own name, for the notice line.
    expect(result.agentModes).toEqual([["hermes", "Don't Ask"]]);
  }, 90_000);
});
