/**
 * The composer's "+" in the real Composer, per agent, in Electron (timeline
 * switch on): Core keeps its own entries; an outside agent's chat lists files
 * and pictures only when that agent takes them, then the modes the agent
 * itself offers as switches, in its own words, from what its engine answered
 * (src/main/outsideAgents/chat/modeReplay.ts: Claude Code's plan permission
 * mode, Codex's presets; Pi none). OpenCode's recorded set of modes, one always
 * on, is the composer's control instead (outside-permission-control-electron).
 * A pick asks the host for that mode, and nothing of Core's mode wording rides
 * on a message to an outside agent. With the switch off an outside chat keeps
 * the menu it had. Clicking "+" while its menu is open closes it.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

import { recordedModes } from "../src/main/outsideAgents/chat/modeReplay.js";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

type MenuResult = Record<string, unknown>;

async function run(): Promise<MenuResult> {
  const dir = await mkdtemp(join(tmpdir(), "agenc-agent-menu-"));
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
          const state = { "oa-claude": answers["claude-code"], "oa-codex": answers.codex, "oa-opencode": answers.opencode, "oa-pi": answers.pi, "oa-pi-wait": answers.pi };
          const calls = [];
          const stubs = {
            timeline: true,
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
          const sent = [];
          const mount = ({ sessionId, sees, outside = true }) => {
            const holder = document.createElement("div"); document.getElementById("root").appendChild(holder);
            const root = createRoot(holder);
            flushSync(() => root.render(React.createElement(Composer, {
              running: false, disabled: false, onStop: () => {},
              onSend: (content) => { sent.push([sessionId ?? "core", content]); return true; },
              ...(sessionId !== undefined ? { projectSessionId: sessionId } : {}),
              ...(sees !== undefined ? { modelSeesImages: sees } : {}),
              ...(outside ? { outsideControls: { lead: null, trail: null } } : {}),
            })));
            return { root, holder };
          };
          const menu = () => {
            const sheet = document.querySelector(".composer-add-menu");
            return sheet === null ? null : [...sheet.children].map((child) => child.classList.contains("add-head") ? "# " + text(child)
              : text(child.querySelector(".add-label")) + (child.querySelector(".add-check") ? " (on)" : "") + (child.disabled ? " (waiting)" : ""));
          };
          const toggle = async (holder) => { holder.querySelector(".add-btn").click(); await settle(); };
          const row = (label) => [...document.querySelectorAll(".composer-add-menu .add-item")].find((item) => text(item.querySelector(".add-label")) === label);
          const typeAndSend = async (holder, value) => {
            const field = holder.querySelector("textarea");
            field.focus();
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, value);
            field.dispatchEvent(new InputEvent("input", { bubbles: true, data: value, inputType: "insertText" }));
            await settle();
            field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
            await settle();
          };
          const unmount = ({ root, holder }) => { root.unmount(); holder.remove(); };

          const out = {};
          window.__MENU = (async () => {
            await settle(200);
            // Core: its own entries.
            const core = mount({ outside: false });
            await toggle(core.holder);
            out.core = menu();
            // "+" again closes it (a press on it no longer closes then reopens it).
            core.holder.querySelector(".add-btn").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
            await toggle(core.holder);
            out.coreClosedByPlus = menu();
            await typeAndSend(core.holder, "plan the release");
            unmount(core);

            // Claude Code: files and pictures, its plan mode; a pick asks for it, and switching it off asks for none.
            const claude = mount({ sessionId: "oa-claude", sees: true });
            await settle();
            await toggle(claude.holder);
            out.claude = menu();
            row("Plan mode").click(); await settle();
            await toggle(claude.holder);
            out.claudeAfter = menu();
            row("Plan mode").click(); await settle();
            out.claudeChips = claude.holder.querySelectorAll(".mode-chip").length;
            await typeAndSend(claude.holder, "plan the release");
            unmount(claude);

            // Codex: its Plan preset; once on, a chip beside the permission chip takes it off again.
            const codex = mount({ sessionId: "oa-codex", sees: true });
            await settle();
            await toggle(codex.holder);
            out.codex = menu();
            row("Plan").click(); await settle(200);
            out.codexChip = [...codex.holder.querySelectorAll(".mode-chip")].map((chip) => chip.getAttribute("aria-label"));
            codex.holder.querySelector(".mode-chip").click(); await settle(200);
            out.codexChipAfter = codex.holder.querySelectorAll(".mode-chip").length;
            unmount(codex);
            // Codex on a model that does not see pictures: no files row.
            const codexBlind = mount({ sessionId: "oa-codex", sees: false });
            await settle();
            await toggle(codexBlind.holder);
            out.codexBlind = menu();
            unmount(codexBlind);

            // An ACP agent with no Desktop choice (here OpenCode's recorded set, mounted without one): its set of modes,
            // one always on, is the composer's control; the "+" keeps files and pictures.
            const opencode = mount({ sessionId: "oa-opencode", sees: true });
            await settle();
            await toggle(opencode.holder);
            out.opencode = menu();
            await toggle(opencode.holder);
            out.opencodeControl = text(opencode.holder.querySelector(".composer-permission .permission-trigger"));
            unmount(opencode);

            // Pi on a model that reads text only: nothing to add, no "+".
            const pi = mount({ sessionId: "oa-pi", sees: false });
            await settle();
            out.piPlus = pi.holder.querySelectorAll(".add-btn").length;
            unmount(pi);
            // While the agent is still asked about pictures: the "+" stays and its files row waits.
            const piWaiting = mount({ sessionId: "oa-pi-wait", sees: null });
            await settle();
            await toggle(piWaiting.holder);
            out.piWaiting = menu();
            await toggle(piWaiting.holder);
            unmount(piWaiting);

            // Switch off: an outside chat keeps the menu it had, and nobody asks for modes.
            stubs.timeline = false;
            const before = calls.length;
            const legacy = mount({ sessionId: "oa-claude", sees: true });
            await settle();
            await toggle(legacy.holder);
            out.legacy = menu();
            await toggle(legacy.holder);
            out.legacyAsked = calls.slice(before).length;
            unmount(legacy);

            out.calls = calls.filter((call) => call[0] === "mode");
            out.sent = sent;
            return out;
          })().catch((error) => ({ ...out, error: String(error && error.stack || error) }));
        `,
        resolveDir: repoRoot, sourcefile: "agent-menu-harness.jsx", loader: "jsx",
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
      app.setPath("userData", process.env.MENU_PROFILE);
      app.commandLine.appendSwitch("disable-gpu");
      app.whenReady().then(async () => {
        const window = new BrowserWindow({ show: false, width: 900, height: 640,
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true, backgroundThrottling: false } });
        window.webContents.session.webRequest.onBeforeRequest((request, callback) => callback({ cancel: /^(https?|wss?):/i.test(request.url) }));
        window.webContents.on("console-message", (_event, level, message) => { if (level >= 2) process.stderr.write("[page] " + message + "\n"); });
        try {
          await window.loadFile(process.env.MENU_HTML);
          const result = await window.webContents.executeJavaScript("window.__MENU", true);
          process.stdout.write("MENU_RESULT:" + JSON.stringify(result) + "\n");
          app.quit();
        } catch (error) { process.stderr.write(String(error && error.stack || error) + "\n"); app.exit(1); }
      });
    `);
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${join(dir, "profile")}`, join(dir, "main.cjs")], {
        cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", MENU_HTML: join(dir, "index.html"), MENU_PROFILE: join(dir, "profile") },
      });
      let stdout = ""; let stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); fail(new Error(`timed out\n${stderr}`)); }, 30_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk; });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk; });
      child.on("close", code => { clearTimeout(timer); if (code === 0) done(stdout + stderr.split("\n").filter(entry => entry.startsWith("[page]")).map(entry => "\n" + entry).join("")); else fail(new Error(`exit ${String(code)}\n${stderr}`)); });
    });
    const page = output.split("\n").filter(entry => entry.startsWith("[page]"));
    if (page.length > 0 && process.env.MENU_DEBUG) console.log(page.join("\n"));
    const line = output.split("\n").find(entry => entry.startsWith("MENU_RESULT:"));
    if (line === undefined) throw new Error(`no result\n${output}`);
    return JSON.parse(line.slice("MENU_RESULT:".length)) as MenuResult;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("the composer's + per agent", () => {
  it("lists only what each agent does, in its own words, and asks the host for the mode picked", async () => {
    const result = await run();
    expect(result.error).toBeUndefined();
    // Core keeps its own.
    expect(result.core).toEqual(["# Add", "Files and folders", "Goal", "Swarm", "Plan mode"]);
    expect(result.coreClosedByPlus).toBeNull();
    // Claude Code: its plan permission mode.
    expect(result.claude).toEqual(["# Add", "Files and pictures", "Plan mode"]);
    expect(result.claudeAfter).toEqual(["# Add", "Files and pictures", "Plan mode (on)"]);
    // Its permission chip shows plan mode: no second chip for it.
    expect(result.claudeChips).toBe(0);
    // Codex: its Plan preset, a chip while it is on, the chip takes it off.
    expect(result.codex).toEqual(["# Add", "Files and pictures", "Plan"]);
    expect(result.codexChip).toEqual(["Plan, remove"]);
    expect(result.codexChipAfter).toBe(0);
    expect(result.codexBlind).toEqual(["# Add", "Plan"]);
    // An ACP agent with no Desktop choice: its own modes are its control, the one in use on it; the "+" lists none of them.
    expect(result.opencode).toEqual(["# Add", "Files and pictures"]);
    expect(result.opencodeControl).toBe("Build");
    // Pi: nothing to add on a text model; a waiting files row while it is asked.
    expect(result.piPlus).toBe(0);
    expect(result.piWaiting).toEqual(["# Add", "Files and pictures (waiting)"]);
    // Switch off: the old menu, and no mode is asked for.
    expect(result.legacy).toEqual(["# Add", "Files and folders", "Goal", "Swarm", "Plan mode"]);
    expect(result.legacyAsked).toBe(0);
    // The picks, each through the host, by the agent's own id; the one already on asks nothing.
    expect(result.calls).toEqual([
      ["mode", "oa-claude", "plan"], ["mode", "oa-claude", null],
      ["mode", "oa-codex", "plan"], ["mode", "oa-codex", null],
    ]);
    // Core's plan wording rides on a Core message only; an outside agent gets the person's words.
    const sent = result.sent as [string, string][];
    expect(sent.find(([chat]) => chat === "core")?.[1]).toMatch(/^Plan mode is on\./);
    expect(sent.find(([chat]) => chat === "oa-claude")?.[1]).toBe("plan the release");
  }, 60_000);
});
