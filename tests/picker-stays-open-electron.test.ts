/**
 * The chat picker with the timeline switch on, in the real components, with
 * real pointer and key input and the app's page zoom (UI size 13 and 14):
 *
 * - a side list opens beside its row, at the menu's edge, its checked item
 *   level with the row and inside the window;
 * - picking an Effort or a Model applies it and keeps the picker open, the
 *   row's value and the check following in place;
 * - a click outside (the message field) and Escape close it;
 * - the keyboard opens the menu, a row's list and picks in it;
 * - the Core picker and an outside agent's behave the same.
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

async function run(): Promise<Record<string, unknown>> {
  const dir = await mkdtemp(join(tmpdir(), "agenc-picker-open-"));
  try {
    await build({
      stdin: {
        contents: String.raw`
          import React, { useState } from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { ModelEffortPill } from "./src/renderer/src/components/ModelEffortPill.tsx";
          import { OutsideModelPill } from "./src/renderer/src/components/OutsideChatControls.tsx";
          import { AgentList, RecipientMarks } from "./src/renderer/src/components/AgentPicker.tsx";
          import "./src/renderer/styles.css";
          import "./src/renderer/motion.css";
          import "./src/renderer/src/components/agent-picker.css";
          import "./src/renderer/src/look/tokens.css";
          import "./src/renderer/src/look/composer.css";

          const calls = { picks: [], agents: [] };
          const catalog = { harness: "codex", source: "cli", offersDefault: false, models: [
            { id: "gpt-6.1-sol", label: "gpt 6.1 sol", efforts: ["low", "medium", "high", "xhigh", "max", "ultra"], defaultEffort: "low" },
            { id: "gpt-6-astra", label: "gpt 6 astra", efforts: ["low", "medium", "high", "xhigh", "max", "ultra"], defaultEffort: "medium" },
            { id: "gpt-6-luna", label: "gpt 6 luna", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium" } ] };
          let setOutside = () => {};
          window.agenc = new Proxy({
            timeline: true, platform: "darwin",
            outsideAgents: async () => ({ enabled: true, agents: [
              { id: "claude-code", label: "Claude Code", installed: true, version: "2.1.321" },
              { id: "codex", label: "Codex", installed: true, version: "0.162.1" } ] }),
            outsideChatModels: async () => ({ ok: true, catalog }),
            outsideChatPick: async (sessionId, choice) => {
              calls.picks.push(choice);
              // The host answers with the chat's new state.
              setTimeout(() => setOutside(state => ({ ...state, pick: choice, pickPending: true })), 20);
              return { ok: true };
            },
          }, { get: (target, key) => key in target ? target[key] : (() => Promise.resolve(undefined)) });
          document.documentElement.className = "platform-mac theme-dark tl-motion tl-look";

          function agentRow(active, recipients) {
            return { mark: React.createElement(RecipientMarks, { agent: active }), label: active === "agenc" ? "AgenC" : "Codex", rows: 3,
              list: close => React.createElement(AgentList, { active, recipients, onDone: close,
                onPick: async agent => { calls.agents.push(agent); return null; } }) };
          }
          function Core() {
            const [model, setModel] = useState("claude-sonnet-5");
            const [effort, setEffort] = useState("high");
            return React.createElement(ModelEffortPill, {
              onMenuChange: () => {}, modelLabel: "Claude Sonnet 5", modelValue: model, providerId: "anthropic",
              modelOptions: [["claude-opus-5-5", "Claude Opus 5.5"], ["claude-sonnet-5-5", "Claude Sonnet 5.5"], ["claude-sonnet-5", "Claude Sonnet 5"],
                ["claude-haiku-5-5", "Claude Haiku 5.5"]].map(([value, label]) => ({ value, label })),
              effortValue: effort, onPickModel: setModel, onPickEffort: setEffort, onBrowseAll: () => {},
              agent: agentRow("agenc"),
            });
          }
          function Outside() {
            const [state, setState] = useState({ reportedModel: "gpt-6-astra", reportedEffort: "high", pick: null, pickPending: false,
              hasConversation: true, openInCli: false });
            setOutside = setState;
            return React.createElement(OutsideModelPill, { sessionId: "oa-codex", harness: "codex", state, running: false,
              agent: agentRow("codex") });
          }
          function Shell({ which }) {
            return React.createElement("div", { className: "app" },
              React.createElement("main", { className: "main", style: { position: "fixed", inset: 0, display: "flex", flexDirection: "column",
                justifyContent: "flex-end", alignItems: "center", padding: "10px", gap: "10px" } },
                React.createElement("textarea", { id: "elsewhere", "aria-label": "Elsewhere", style: { width: "720px", height: "120px" } }),
                React.createElement("div", { className: "composer", "data-chat-composer": true },
                  React.createElement("div", { className: "composer-inner" },
                    React.createElement("div", { className: "composer-row" },
                      React.createElement("div", { className: "composer-icons" }),
                      React.createElement("div", { className: "composer-icons" },
                        React.createElement("span", { className: "composer-model-controls" },
                          which === "core" ? React.createElement(Core) : React.createElement(Outside))))))));
          }
          const root = createRoot(document.getElementById("root"));
          const box = el => { const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, top: b.top, bottom: b.bottom, left: b.left, right: b.right, h: b.height }; };
          const list = () => [...document.querySelectorAll(".mep-submenu")].find(el => el.dataset.state !== "exiting") ?? null;
          const rowOf = label => [...document.querySelectorAll(".mep-menu .mep-row")].find(r => r.querySelector(".mep-row-label")?.textContent === label);
          window.harness = {
            calls,
            mount: which => { flushSync(() => root.render(React.createElement(Shell, { which, key: which }))); },
            trigger: () => box(document.querySelector(".mep-pill")),
            open: () => !!document.querySelector(".mep-menu"),
            row: label => box(rowOf(label)),
            rowValue: label => rowOf(label)?.querySelector(".mep-row-value")?.textContent ?? null,
            item: text => { const el = [...(list()?.querySelectorAll(".mep-sub-item") ?? [])].find(e => e.querySelector(".mep-sub-title")?.textContent === text); return el ? box(el) : null; },
            checked: () => list()?.querySelector('[aria-checked="true"] .mep-sub-title')?.textContent ?? null,
            elsewhere: () => box(document.getElementById("elsewhere")),
            focused: () => { const e = document.activeElement; return e?.querySelector?.(".mep-sub-title, .mep-row-label")?.textContent ?? e?.className ?? null; },
            geometry: label => {
              const l = list(), m = document.querySelector(".mep-menu"), r = rowOf(label);
              if (!l || !m || !r) return null;
              const lb = l.getBoundingClientRect(), mb = m.getBoundingClientRect(), rb = r.getBoundingClientRect();
              const a = (l.querySelector('[aria-checked="true"]') ?? l.querySelector('[role^="menuitem"]')).getBoundingClientRect();
              return { gap: Math.round((mb.left - lb.right) * 10) / 10, level: Math.round(((a.top + a.height / 2) - (rb.top + rb.height / 2)) * 10) / 10,
                inside: lb.left >= 0 && lb.top >= 0 && lb.right <= innerWidth && lb.bottom <= innerHeight,
                bottomClamped: Math.abs(lb.bottom - (innerHeight - 8)) < 1 };
            },
          };
        `,
        resolveDir: repoRoot, sourcefile: "picker-harness.jsx", loader: "jsx",
      },
      bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"),
      loader: { ".png": "dataurl", ".svg": "dataurl", ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" }, logLevel: "silent",
    });
    await writeFile(join(dir, "index.html"), `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="./renderer.css"></head><body><div id="root"></div><script src="./renderer.js"></script></body></html>`);
    await writeFile(join(dir, "main.cjs"), String.raw`
      const { app, BrowserWindow } = require("electron");
      app.setPath("userData", process.env.PICKER_PROFILE);
      app.commandLine.appendSwitch("disable-gpu");
      app.whenReady().then(async () => {
        const out = {};
        let win;
        try {
          win = new BrowserWindow({ show: false, width: 1440, height: 900, useContentSize: true,
            webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true, backgroundThrottling: false } });
          win.webContents.session.webRequest.onBeforeRequest((request, callback) => callback({ cancel: /^(https?|wss?):/i.test(request.url) }));
          const wc = win.webContents;
          const step = name => process.stderr.write("step: " + name + "\n");
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          const js = source => wc.executeJavaScript("(() => { " + source + " })()", true);
          let zoom = 1;
          const at = p => ({ x: Math.round(p.x * zoom), y: Math.round(p.y * zoom) });
          const move = async p => { wc.sendInputEvent({ type: "mouseMove", ...at(p) }); await sleep(300); };
          const click = async p => {
            wc.sendInputEvent({ type: "mouseMove", ...at(p) });
            wc.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...at(p) });
            wc.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...at(p) });
            await sleep(350);
          };
          const key = async (keyCode) => {
            wc.focus();
            wc.sendInputEvent({ type: "keyDown", keyCode });
            // A button acts on Enter's character event, as from a real keyboard.
            if (keyCode === "Enter") wc.sendInputEvent({ type: "char", keyCode: "\r" });
            wc.sendInputEvent({ type: "keyUp", keyCode });
            await sleep(250);
          };
          await win.loadFile(process.env.PICKER_HTML);
          // Offscreen windows never have OS focus; emulate it so focus and :focus-visible behave as in the app.
          wc.debugger.attach("1.3");
          await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
          for (const factor of [13 / 14, 1]) {
            wc.setZoomFactor(factor);
            zoom = factor;
            await sleep(300);
            const tag = factor === 1 ? "ui14" : "ui13";
            for (const which of ["core", "outside"]) {
              step(which + " " + tag);
              await js("window.harness.mount(" + JSON.stringify(which) + "); return true;");
              await sleep(400);
              const r = {};
              // Pointer: open, Effort list beside its row, pick, still open.
              await click(await js("return window.harness.trigger();"));
              r.opened = await js("return window.harness.open();");
              await move(await js("return window.harness.row('Effort');"));
              r.effortGeometry = await js("return window.harness.geometry('Effort');");
              const effortPick = which === "core" ? "Low" : "low";
              await click(await js("return window.harness.item(" + JSON.stringify(effortPick) + ");"));
              await sleep(200);
              r.effortAfterPick = { open: await js("return window.harness.open();"), value: await js("return window.harness.rowValue('Effort');"),
                checked: await js("return window.harness.checked();") };
              // The Model list, a pick, still open.
              await move(await js("return window.harness.row('Model');"));
              r.modelGeometry = await js("return window.harness.geometry('Model');");
              const modelPick = which === "core" ? "Claude Opus 5.5" : "gpt 6 luna";
              await click(await js("return window.harness.item(" + JSON.stringify(modelPick) + ");"));
              await sleep(200);
              r.modelAfterPick = { open: await js("return window.harness.open();"), value: await js("return window.harness.rowValue('Model');"),
                checked: await js("return window.harness.checked();") };
              step("agent list");
              // The Agent list beside its row too.
              await move(await js("return window.harness.row('Agent');"));
              r.agentGeometry = await js("return window.harness.geometry('Agent');");
              // A click outside closes it.
              await click(await js("return window.harness.elsewhere();"));
              r.closedByOutsideClick = !(await js("return window.harness.open();"));
              // Escape closes it.
              await click(await js("return window.harness.trigger();"));
              r.reopened = await js("return window.harness.open();");
              await key("Escape");
              r.closedByEscape = !(await js("return window.harness.open();"));
              step("keyboard");
              // Keyboard: open from the trigger, a row's list, a pick, back, close.
              await js("document.querySelector('.mep-pill').focus(); return true;");
              await key("Enter");
              r.keyOpenFocus = await js("return window.harness.focused();");
              await key("Down");
              r.keyRowFocus = await js("return window.harness.focused();");
              await key("Left");
              r.keyListFocus = await js("return window.harness.focused();");
              await key("Down");
              await key("Enter");
              r.keyAfterPick = { open: await js("return window.harness.open();"), checked: await js("return window.harness.checked();") };
              await key("Right");
              r.keyBackToRow = { open: await js("return window.harness.open();"), list: await js("return !!document.querySelector('.mep-submenu:not([data-state=exiting])');"),
                focus: await js("return window.harness.focused();") };
              await key("Enter");
              await key("Escape");
              r.keyClosed = { open: await js("return window.harness.open();"), triggerFocused: await js("return document.activeElement?.classList.contains('mep-pill') === true;") };
              out[which + "-" + tag] = r;
            }
          }
          out.calls = await js("return window.harness.calls;");
          process.stdout.write("PICKER_RESULT:" + JSON.stringify(out) + "\n");
          app.quit();
        } catch (error) { process.stderr.write(String(error && error.stack || error) + "\n"); app.exit(1); }
      });
    `);
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electronPath, ["--no-sandbox", "--disable-gpu", "--use-mock-keychain", `--user-data-dir=${join(dir, "profile")}`, join(dir, "main.cjs")], {
        cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", PICKER_HTML: join(dir, "index.html"), PICKER_PROFILE: join(dir, "profile") },
      });
      let stdout = ""; let stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); fail(new Error(`timed out\n${stderr}`)); }, 90_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk; });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk; });
      child.on("close", code => { clearTimeout(timer); if (code === 0) done(stdout); else fail(new Error(`exit ${String(code)}\n${stderr}`)); });
    });
    const line = output.split("\n").find(entry => entry.startsWith("PICKER_RESULT:"));
    if (line === undefined) throw new Error(`no result\n${output}`);
    return JSON.parse(line.slice("PICKER_RESULT:".length)) as Record<string, unknown>;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

interface Geometry { readonly gap: number; readonly level: number; readonly inside: boolean; readonly bottomClamped: boolean }
interface Run {
  readonly opened: boolean; readonly effortGeometry: Geometry; readonly modelGeometry: Geometry; readonly agentGeometry: Geometry;
  readonly effortAfterPick: { open: boolean; value: string; checked: string };
  readonly modelAfterPick: { open: boolean; value: string; checked: string };
  readonly closedByOutsideClick: boolean; readonly reopened: boolean; readonly closedByEscape: boolean;
  readonly keyOpenFocus: string; readonly keyRowFocus: string; readonly keyListFocus: string;
  readonly keyAfterPick: { open: boolean; checked: string }; readonly keyBackToRow: { open: boolean; list: boolean; focus: string };
  readonly keyClosed: { open: boolean; triggerFocused: boolean };
}

describe("chat picker with the switch on", () => {
  it("opens side lists beside their rows, stays open after a pick, and closes on an outside click or Escape", async () => {
    const result = await run();
    for (const tag of ["ui13", "ui14"]) {
      for (const which of ["core", "outside"]) {
        const r = result[`${which}-${tag}`] as Run;
        const where = `${which} ${tag}`;
        expect(r.opened, where).toBe(true);
        for (const geometry of [r.effortGeometry, r.modelGeometry, r.agentGeometry]) {
          expect(geometry.gap, where).toBeCloseTo(6, 0);
          expect(geometry.inside, where).toBe(true);
          // Level with the row unless the window's bottom had to move it up.
          if (!geometry.bottomClamped) expect(Math.abs(geometry.level), where).toBeLessThanOrEqual(1.5);
        }
        expect(r.effortAfterPick, where).toEqual({ open: true, value: which === "core" ? "Low" : "low", checked: which === "core" ? "Low" : "low" });
        expect(r.modelAfterPick.open, where).toBe(true);
        expect(r.modelAfterPick.checked, where).toBe(which === "core" ? "Claude Opus 5.5" : "gpt 6 luna");
        expect(r.modelAfterPick.value, where).toBe(which === "core" ? "Claude Opus 5.5" : "gpt 6 luna");
        expect(r.closedByOutsideClick, where).toBe(true);
        expect(r.reopened, where).toBe(true);
        expect(r.closedByEscape, where).toBe(true);
        // Keyboard.
        expect(r.keyOpenFocus, where).toBe("Agent");
        expect(r.keyRowFocus, where).toBe("Model");
        expect(r.keyListFocus, where).toBe(r.modelAfterPick.checked);
        expect(r.keyAfterPick.open, where).toBe(true);
        expect(r.keyAfterPick.checked, where).not.toBe(r.modelAfterPick.checked);
        expect(r.keyBackToRow, where).toEqual({ open: true, list: false, focus: "Model" });
        expect(r.keyClosed, where).toEqual({ open: false, triggerFocused: true });
      }
    }
    const calls = result.calls as { picks: unknown[]; agents: string[] };
    expect(calls.agents).toEqual([]);
    expect(calls.picks.length).toBeGreaterThanOrEqual(4);
  }, 120_000);
});
