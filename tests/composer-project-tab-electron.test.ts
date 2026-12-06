/**
 * The welcome composer's project tab with the chat look, in the real Composer and stylesheets, with real pointer
 * input in an offscreen window (product decision, 2026-11-22: "choose project should expand from the size of the tab it comes
 * out of"). Its menu grows out of the tab: right above it, left edges in line, at the tab's own width when its rows
 * fit, wider only when a row needs it (a long project name is never cut), as far as the composer's right edge, and
 * the tab stretches to the open menu's width and back, as the model picker's trigger does.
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

const LONG_NAME = "marketing-site-redesign-with-the-new-brand-colors";
const LONGER_THAN_THE_COMPOSER = `${"a-very-long-project-folder-name-".repeat(5)}end`;

async function run(): Promise<Record<string, any>> {
  const dir = await mkdtemp(join(tmpdir(), "agenc-project-tab-"));
  try {
    await build({
      stdin: {
        contents: String.raw`
          import React from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { Composer } from "./src/renderer/src/components/Composer.tsx";
          import "./src/renderer/styles.css";
          import "./src/renderer/motion.css";
          import "./src/renderer/src/look/tokens.css";
          import "./src/renderer/src/look/composer.css";
          import "./src/renderer/src/look/frame.css";

          window.agenc = new Proxy({
            timeline: true, platform: "darwin",
            pluginStatus: async () => ({ schemaVersion: 1, capabilities: {}, plugins: [], catalog: [], marketplaces: [], mcpServers: [], apps: [], skills: [], errors: [] }),
          }, { get: (target, key) => key in target ? target[key] : (() => Promise.resolve(undefined)) });
          document.documentElement.className = "platform-mac theme-dark tl-motion tl-look";

          const chips = { modelLabel: "Grok 4.6", modelValue: "grok-4.6", providerId: "xai",
            modelOptions: [{ value: "grok-4.6", label: "Grok 4.6" }], onPickModel: () => {},
            permissionLabel: "Ask", permissionValue: "default", permissionOptions: [{ value: "default", label: "Ask" }], onPickPermission: () => {} };
          function Welcome({ label, value, options }) {
            return React.createElement(Composer, {
              running: false, disabled: false, onSend: () => true, onStop: () => {}, chips,
              workspace: { label, value, options, onPick: () => {}, onBrowse: () => {}, onClear: () => {} },
            });
          }
          const root = createRoot(document.getElementById("root"));
          let key = 0;
          const rect = el => { if (!el) return null; const b = el.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, x: b.left + b.width / 2, y: b.top + b.height / 2 }; };
          const text = el => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
          window.harness = {
            welcome: (label, value, options) => { flushSync(() => root.render(React.createElement(Welcome, { key: ++key, label, value, options }))); },
            tab: () => rect(document.querySelector(".composer-ws")),
            wsMenu: () => rect(document.querySelector(".ws-menu")),
            composer: () => rect(document.querySelector("[data-chat-composer]")),
            // Every row's words (projects, then New project and Don't work in a project), and whether they are cut.
            names: () => [...document.querySelectorAll(".ws-menu .ws-name")].map(name => ({ text: text(name), cut: name.scrollWidth > name.clientWidth + 0.5 })),
            // The tab's width on every frame for a while, starting now.
            sample: ms => new Promise(done => {
              const out = []; const start = performance.now();
              const tick = () => { out.push(Math.round(document.querySelector(".composer-ws").getBoundingClientRect().width * 10) / 10);
                if (performance.now() - start < ms) requestAnimationFrame(tick); else done(out); };
              requestAnimationFrame(tick);
            }),
          };
        `,
        resolveDir: repoRoot, sourcefile: "project-tab-harness.jsx", loader: "jsx",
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
          wc.setFrameRate(60);
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          const h = expression => wc.executeJavaScript("(() => window.harness." + expression + ")()", true);
          const point = p => ({ x: Math.round(p.x), y: Math.round(p.y) });
          const click = async (p, wait = 500) => {
            wc.sendInputEvent({ type: "mouseMove", ...point(p) });
            wc.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...point(p) });
            wc.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...point(p) });
            await sleep(wait);
          };
          // value: undefined (nothing chosen yet), null ("Don't work in a project") or the project's folder.
          const welcome = async (label, value, options) => {
            const args = [JSON.stringify(label), value === undefined ? "undefined" : JSON.stringify(value), JSON.stringify(options)];
            await wc.executeJavaScript("window.harness.welcome(" + args.join(",") + "); true");
            await sleep(400);
          };
          await win.loadFile(process.env.HARNESS_HTML);
          wc.debugger.attach("1.3");
          await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });

          // The project tab and its menu.
          const tabCase = async (name, label, value, options) => {
            await welcome(label, value, options);
            const r = { closed: await h("tab()"), composer: await h("composer()") };
            // Opening: the tab's stretch, frame by frame.
            const sampled = h("sample(600)");
            await click(r.closed, 0);
            r.openFrames = await sampled;
            await sleep(200);
            r.open = await h("tab()");
            r.menu = await h("wsMenu()");
            r.names = await h("names()");
            await click(r.open, 700);
            r.closedAgain = { tab: await h("tab()"), menu: await h("wsMenu()") };
            out[name] = r;
          };
          await tabCase("empty", "Choose workspace", undefined, []);
          // A tab wider than every row (its words are not a row here): the rule's other side.
          await tabCase("wideTab", "customer-portal-redesign-2027-q1-final-review", undefined,
            [{ cwd: "/w/site", name: "site" }, { cwd: "/w/docs", name: "docs" }]);
          await tabCase("longName", "demo", "/w/demo", [{ cwd: "/w/demo", name: "demo" }, { cwd: "/w/long", name: ${JSON.stringify(LONG_NAME)} }]);
          await tabCase("tooLong", "demo", "/w/demo", [{ cwd: "/w/demo", name: "demo" }, { cwd: "/w/huge", name: ${JSON.stringify(LONGER_THAN_THE_COMPOSER)} }]);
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

interface Box { readonly l: number; readonly r: number; readonly t: number; readonly b: number; readonly w: number }
const near = (a: number, b: number, within = 0.6) => Math.abs(a - b) <= within;

describe("the welcome composer's project tab with the chat look", () => {
  it("opens its menu out of the tab, at the tab's width, wider only for a row that needs it", async () => {
    const result = await run();
    for (const name of ["empty", "wideTab", "longName", "tooLong"]) {
      const r = result[name];
      const closed = r.closed as Box;
      const open = r.open as Box;
      const menu = r.menu as Box;
      const where = `${name} ${JSON.stringify({ closed, open, menu })}`;
      // Right above the tab, left edges in line, one width with the open tab, never narrower than the tab was.
      expect(near(menu.l, open.l) && near(open.l, closed.l), where).toBe(true);
      expect(near(menu.w, open.w), where).toBe(true);
      expect(menu.w, where).toBeGreaterThanOrEqual(closed.w - 0.6);
      expect(near(menu.b + 10, open.t, 1), where).toBe(true);
      // Never past the composer's right edge.
      expect(menu.r, where).toBeLessThanOrEqual(r.composer.r + 0.6);
      // Closed again: the menu is gone and the tab is back to its own width.
      expect(r.closedAgain.menu, where).toBeNull();
      expect(near(r.closedAgain.tab.w, closed.w), where).toBe(true);
    }
    // A tab wide enough for its rows: the menu opens at exactly the tab's own width, and the tab does not move.
    expect(near(result.wideTab.menu.w, result.wideTab.closed.w), "wide tab").toBe(true);
    expect(near(result.wideTab.open.w, result.wideTab.closed.w), "wide tab").toBe(true);
    expect(result.wideTab.names.every((name: { cut: boolean }) => !name.cut)).toBe(true);
    // A short tab whose rows need more ("Don't work in a project"): the menu is as wide as they need, and the tab
    // grows to it over several frames on the motion clock, from its own width, then holds.
    expect(result.empty.menu.w).toBeGreaterThan(result.empty.closed.w + 10);
    const frames = result.empty.openFrames as number[];
    const between = frames.filter(width => width > result.empty.closed.w + 1 && width < result.empty.open.w - 1);
    expect(between.length, `frames ${frames.join(",")}`).toBeGreaterThanOrEqual(2);
    expect(frames.at(-1)).toBeCloseTo(result.empty.open.w, 0);
    // A long project name is shown whole: the menu grows for it, the tab follows.
    expect(result.longName.names).toEqual([{ text: "demo", cut: false }, { text: LONG_NAME, cut: false },
      { text: "New project", cut: false }, { text: "Don't work in a project", cut: false }]);
    expect(result.empty.names.every((name: { cut: boolean }) => !name.cut)).toBe(true);
    expect(result.longName.menu.w).toBeGreaterThan(result.empty.menu.w + 60);
    // Longer than the composer: the menu stops at the composer's right edge.
    expect(near(result.tooLong.menu.r, result.tooLong.composer.r, 1)).toBe(true);
  }, 120_000);
});
