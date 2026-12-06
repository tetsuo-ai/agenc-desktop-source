/**
 * The chat's model trigger and its menu with the timeline switch on, in the
 * real components and stylesheets, with real pointer input in an offscreen
 * window (product decision, 2026-11-18):
 *
 * - open, the trigger and the menu are one width and line up on both edges;
 *   the menu keeps the width its rows need, and follows a pick that widens it;
 * - the trigger stretches on the motion clock and back on close, and snaps
 *   when the person asks for reduced motion;
 * - the trigger is an oval with a grey hairline that strengthens under the
 *   pointer, and shows no focus ring while its menu is open;
 * - the composer row's other controls stay where they are;
 * - the permission chip wears the same oval and line, and keeps its own
 *   width, menu and motion.
 * The Core picker and an outside agent's behave the same.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

import { triggerOwnWidth } from "../src/renderer/src/components/pickerSideList.js";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

async function run(): Promise<Record<string, unknown>> {
  const dir = await mkdtemp(join(tmpdir(), "agenc-picker-width-"));
  try {
    await build({
      stdin: {
        contents: String.raw`
          import React, { useState } from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { ModelEffortPill } from "./src/renderer/src/components/ModelEffortPill.tsx";
          import { OutsideModelPill } from "./src/renderer/src/components/OutsideChatControls.tsx";
          import { PermissionSelector } from "./src/renderer/src/components/PermissionSelector.tsx";
          import "./src/renderer/styles.css";
          import "./src/renderer/motion.css";
          import "./src/renderer/src/components/agent-picker.css";
          import "./src/renderer/src/look/tokens.css";
          import "./src/renderer/src/look/composer.css";
          import "./src/renderer/src/look/lead.css";

          const catalog = { harness: "codex", source: "cli", offersDefault: false, models: [
            { id: "gpt-6-astra", label: "gpt 6 astra", efforts: ["low", "medium", "high"], defaultEffort: "medium" },
            { id: "gpt-long", label: "gpt 6 astra with a much longer name for its row", efforts: ["low"], defaultEffort: "low" } ] };
          let setOutside = () => {};
          window.agenc = new Proxy({
            timeline: true, platform: "darwin",
            outsideChatModels: async () => ({ ok: true, catalog }),
            outsideChatPick: async (sessionId, choice) => {
              setTimeout(() => setOutside(state => ({ ...state, pick: choice, pickPending: true })), 20);
              return { ok: true };
            },
          }, { get: (target, key) => key in target ? target[key] : (() => Promise.resolve(undefined)) });
          document.documentElement.className = "platform-mac tl-motion tl-look";

          const coreOptions = [["claude-sonnet-5", "Claude Sonnet 5"], ["claude-long-name", "Claude Model With A Much Longer Name For Its Row"]]
            .map(([value, label]) => ({ value, label }));
          function Core() {
            const [model, setModel] = useState("claude-sonnet-5");
            return React.createElement(ModelEffortPill, {
              onMenuChange: () => {}, modelLabel: coreOptions.find(option => option.value === model).label, modelValue: model, providerId: "anthropic",
              modelOptions: coreOptions, effortValue: "high", onPickModel: setModel, onPickEffort: () => {}, onBrowseAll: () => {},
            });
          }
          function Outside() {
            const [state, setState] = useState({ reportedModel: "gpt-6-astra", reportedEffort: "high", pick: null, pickPending: false, hasConversation: true, openInCli: false });
            setOutside = setState;
            return React.createElement(OutsideModelPill, { sessionId: "oa-codex", harness: "codex", state, running: false });
          }
          function Chip() {
            const [value, setValue] = useState("default");
            const options = [["default", "Ask for every tool"], ["plan", "Plan without changes"], ["acceptEdits", "Approve edits automatically"]].map(([value, label]) => ({ value, label }));
            return React.createElement(PermissionSelector, { label: "Permissions", value, options, onPick: setValue });
          }
          function Shell({ which }) {
            return React.createElement("div", { className: "app" },
              React.createElement("main", { className: "main", style: { position: "fixed", inset: 0, display: "flex", flexDirection: "column",
                justifyContent: "flex-end", alignItems: "center", padding: "10px" } },
                React.createElement("div", { className: "composer", "data-chat-composer": true, style: { width: "720px" } },
                  React.createElement("div", { className: "composer-inner" },
                    React.createElement("div", { className: "composer-row" },
                      React.createElement("div", { className: "composer-icons" },
                        React.createElement("button", { type: "button", className: "add-btn", "aria-label": "Add" }, "+"),
                        React.createElement(Chip)),
                      React.createElement("div", { className: "composer-icons" },
                        React.createElement("span", { className: "composer-model-controls" },
                          which === "core" ? React.createElement(Core) : React.createElement(Outside)),
                        React.createElement("button", { type: "button", className: "send-btn", "aria-label": "Send" }, "↑")))))));
          }
          const root = createRoot(document.getElementById("root"));
          const rect = el => { if (!el) return null; const b = el.getBoundingClientRect(); return { l: b.left, r: b.right, w: b.width, x: b.left + b.width / 2, y: b.top + b.height / 2 }; };
          const pill = () => document.querySelector("[data-chat-composer] .mep-pill");
          const menu = () => document.querySelector("[data-chat-composer] .mep-menu:not(.closing)");
          const rowOf = label => [...document.querySelectorAll(".mep-menu .mep-row")].find(r => r.querySelector(".mep-row-label")?.textContent === label);
          window.harness = {
            mount: which => { flushSync(() => root.render(React.createElement(Shell, { which, key: which }))); },
            pill: () => rect(pill()),
            menu: () => rect(menu()),
            add: () => rect(document.querySelector(".add-btn")),
            send: () => rect(document.querySelector(".send-btn")),
            chip: () => rect(document.querySelector(".permission-trigger")),
            chipMenu: () => rect(document.querySelector(".composer-permission.is-open .permission-menu")),
            row: label => rect(rowOf(label)),
            item: text => rect([...document.querySelectorAll(".mep-submenu .mep-sub-item")].find(e => e.querySelector(".mep-sub-title")?.textContent === text)),
            style: selector => { const e = document.querySelector(selector); const s = getComputedStyle(e);
              return { radius: s.borderTopLeftRadius, shadow: s.boxShadow, outline: s.outlineStyle, height: s.height, bg: s.backgroundColor }; },
            // The trigger's width on every frame for a while, starting now.
            sample: ms => new Promise(done => {
              const out = []; const start = performance.now();
              const tick = () => { out.push(Math.round(pill().getBoundingClientRect().width * 10) / 10);
                if (performance.now() - start < ms) requestAnimationFrame(tick); else done(out); };
              requestAnimationFrame(tick);
            }),
          };
        `,
        resolveDir: repoRoot, sourcefile: "picker-width-harness.jsx", loader: "jsx",
      },
      bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"),
      loader: { ".png": "dataurl", ".svg": "dataurl", ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" }, logLevel: "silent",
    });
    await writeFile(join(dir, "index.html"), `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="./renderer.css"></head><body><div id="root"></div><script src="./renderer.js"></script></body></html>`);
    await writeFile(join(dir, "main.cjs"), String.raw`
      const { app, BrowserWindow } = require("electron");
      app.setPath("userData", process.env.WIDTH_PROFILE);
      app.commandLine.appendSwitch("disable-gpu");
      app.whenReady().then(async () => {
        const out = {};
        try {
          const win = new BrowserWindow({ show: false, width: 1024, height: 760, useContentSize: true,
            webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true, backgroundThrottling: false } });
          win.webContents.session.webRequest.onBeforeRequest((request, callback) => callback({ cancel: /^(https?|wss?):/i.test(request.url) }));
          const wc = win.webContents;
          wc.setFrameRate(60);
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          const h = expression => wc.executeJavaScript("(() => window.harness." + expression + ")()", true);
          const point = p => ({ x: Math.round(p.x), y: Math.round(p.y) });
          const move = async p => { wc.sendInputEvent({ type: "mouseMove", ...point(p) }); await sleep(300); };
          const click = async (p, wait = 400) => {
            wc.sendInputEvent({ type: "mouseMove", ...point(p) });
            wc.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...point(p) });
            wc.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...point(p) });
            await sleep(wait);
          };
          const away = () => move({ x: 4, y: 4 });
          await win.loadFile(process.env.WIDTH_HTML);
          wc.debugger.attach("1.3");
          await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
          const media = reduce => wc.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: reduce ? "reduce" : "no-preference" }] });
          for (const theme of ["light", "dark"]) {
            await wc.executeJavaScript("document.documentElement.classList.toggle('theme-dark', " + (theme === "dark") + "); true");
            for (const which of ["core", "outside"]) {
              const r = {};
              await media(false);
              await wc.executeJavaScript("window.harness.mount(" + JSON.stringify(which) + "); true");
              await away();
              await sleep(300);
              r.closed = { pill: await h("pill()"), add: await h("add()"), send: await h("send()"), chip: await h("chip()"),
                style: await h("style('[data-chat-composer] .mep-pill')") };
              await move(r.closed.pill);
              r.hover = await h("style('[data-chat-composer] .mep-pill')");
              await away();
              // Open with the pointer: sample the stretch frame by frame.
              const sampled = h("sample(700)");
              await click(r.closed.pill, 0);
              r.openFrames = await sampled;
              await away();
              r.open = { pill: await h("pill()"), menu: await h("menu()"), add: await h("add()"), send: await h("send()"), chip: await h("chip()"),
                style: await h("style('[data-chat-composer] .mep-pill')") };
              // A pick that widens a row: the menu grows and the trigger follows.
              await move(await h("row('Model')"));
              const longer = which === "core" ? "Claude Model With A Much Longer Name For Its Row" : "gpt 6 astra with a much longer name for its row";
              const item = await h("item(" + JSON.stringify(longer) + ")");
              if (item) { await click(item, 700); }
              await away();
              r.afterPick = { pill: await h("pill()"), menu: await h("menu()") };
              // Escape closes the whole picker, including its side list. Sample that first press.
              const escape = () => { wc.focus(); wc.sendInputEvent({ type: "keyDown", keyCode: "Escape" }); wc.sendInputEvent({ type: "keyUp", keyCode: "Escape" }); };
              const closing = h("sample(700)");
              escape();
              r.closeFrames = await closing;
              await sleep(200);
              r.closedAgain = await h("pill()");
              // Reduced motion: the stretch is immediate.
              await media(true);
              await wc.executeJavaScript("window.harness.mount(" + JSON.stringify(which) + "); true");
              await sleep(500);
              const reduced = h("sample(300)");
              await click(await h("pill()"), 0);
              r.reducedFrames = await reduced;
              await wc.executeJavaScript("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true");
              await sleep(300);
              await media(false);
              out[which + "-" + theme] = r;
            }
            // The permission chip: the same oval and line; its own width and menu as before.
            const c = {};
            c.style = await h("style('[data-chat-composer] .permission-trigger')");
            c.closed = await h("chip()");
            await click(c.closed, 500);
            await away();
            c.open = { chip: await h("chip()"), menu: await h("chipMenu()") };
            out["chip-" + theme] = c;
          }
          process.stdout.write("WIDTH_RESULT:" + JSON.stringify(out) + "\n");
          app.quit();
        } catch (error) { process.stderr.write(String(error && error.stack || error) + "\n"); app.exit(1); }
      });
    `);
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electronPath, ["--no-sandbox", "--use-mock-keychain", "--disable-gpu", `--user-data-dir=${join(dir, "profile")}`, join(dir, "main.cjs")], {
        cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", WIDTH_HTML: join(dir, "index.html"), WIDTH_PROFILE: join(dir, "profile") },
      });
      let stdout = ""; let stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); fail(new Error(`timed out\n${stderr}`)); }, 110_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk; });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk; });
      child.on("close", code => { clearTimeout(timer); if (code === 0) done(stdout); else fail(new Error(`exit ${String(code)}\n${stderr}`)); });
    });
    const line = output.split("\n").find(entry => entry.startsWith("WIDTH_RESULT:"));
    if (line === undefined) throw new Error(`no result\n${output}`);
    return JSON.parse(line.slice("WIDTH_RESULT:".length)) as Record<string, unknown>;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

interface Box { readonly l: number; readonly r: number; readonly w: number }
const near = (a: number, b: number, within = 0.6) => Math.abs(a - b) <= within;

describe("the trigger's own width", () => {
  it("is its visible items, the gaps between them and its frame, whatever min-width stretches", () => {
    expect(triggerOwnWidth([14, 63.2, 30.1], 6, 20)).toBe(140);
    // A hidden chevron (width 0) adds no gap.
    expect(triggerOwnWidth([14, 63.2, 0, 30.1], 6, 20)).toBe(140);
    expect(triggerOwnWidth([], 6, 20)).toBe(20);
  });
});

describe("chat picker with the switch on: one width for the trigger and its menu", () => {
  it("lines the open menu up with the stretched trigger, animates the stretch, and keeps the row still", async () => {
    const result = await run() as Record<string, any>;
    for (const theme of ["light", "dark"]) {
      for (const which of ["core", "outside"]) {
        const r = result[`${which}-${theme}`];
        const where = `${which} ${theme}`;
        const closed = r.closed.pill as Box;
        const open = r.open.pill as Box;
        const menu = r.open.menu as Box;
        // Open: one width, both edges in line, at least the picker's least width.
        expect(near(open.l, menu.l) && near(open.r, menu.r), `${where} edges ${JSON.stringify({ open, menu })}`).toBe(true);
        expect(menu.w, where).toBeGreaterThanOrEqual(220);
        expect(open.w, where).toBeGreaterThan(closed.w);
        // It grows to the left: its right edge, the send button, "+" and the chip stay put.
        expect(near(open.r, closed.r), where).toBe(true);
        for (const key of ["add", "send", "chip"]) expect(near(r.open[key].l, r.closed[key].l), `${where} ${key}`).toBe(true);
        // The stretch runs over several frames from its own width (no jump, no dead start), then holds.
        const frames = r.openFrames as number[];
        const between = frames.filter(width => width > closed.w + 1 && width < open.w - 1);
        expect(between.length, `${where} frames ${frames.join(",")}`).toBeGreaterThanOrEqual(3);
        expect(frames.at(-1), where).toBeCloseTo(open.w, 0);
        // A pick that widens the menu: the trigger follows it, edges still in line.
        expect(r.afterPick.menu.w, where).toBeGreaterThan(menu.w);
        expect(near(r.afterPick.pill.l, r.afterPick.menu.l) && near(r.afterPick.pill.r, r.afterPick.menu.r), `${where} after pick`).toBe(true);
        // Closing goes back over several frames.
        const back = (r.closeFrames as number[]).filter(width => width < r.afterPick.pill.w - 1 && width > r.closedAgain.w + 1);
        expect(back.length, `${where} close ${(r.closeFrames as number[]).join(",")}`).toBeGreaterThanOrEqual(2);
        expect(r.closedAgain.w, where).toBeLessThan(r.afterPick.pill.w);
        // Reduced motion: no frame between the two widths.
        const reduced = r.reducedFrames as number[];
        const reducedBetween = reduced.filter(width => width > reduced[0]! + 1 && width < reduced.at(-1)! - 1);
        expect(reducedBetween, `${where} reduced ${reduced.join(",")}`).toEqual([]);
        expect(reduced.at(-1)!, where).toBeGreaterThan(reduced[0]! + 20);
        // An oval with a grey hairline; stronger under the pointer; no ring while open.
        expect(r.closed.style.radius, where).toBe("999px");
        expect(r.closed.style.shadow, where).toMatch(/ 0px 0px 0px 1px inset$/);
        expect(r.closed.style.height, where).toBe("26px");
        expect(r.hover.shadow, where).not.toBe(r.closed.style.shadow);
        expect(r.open.style.outline, where).toBe("none");
      }
      const chip = result[`chip-${theme}`];
      expect(chip.style.radius, theme).toBe("999px");
      expect(chip.style.shadow, theme).toMatch(/ 0px 0px 0px 1px inset$/);
      expect(chip.style.height, theme).toBe("26px");
      // Its own behaviour: open, it is as wide as its menu, which sits on its left edge.
      expect(near(chip.open.chip.l, chip.open.menu.l) && near(chip.open.chip.w, chip.open.menu.w), `chip ${theme}`).toBe(true);
      expect(chip.open.chip.w, theme).toBeGreaterThan(chip.closed.w);
    }
  }, 150_000);
});
