import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

type Result = Record<string, unknown>;

let directory = "";

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "agenc-sidebar-resize-"));
  await build({
    stdin: {
      contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { Sidebar } from "./src/renderer/src/components/Sidebar.tsx";
        import "./src/renderer/styles.css";
        Object.defineProperty(window, "agenc", { value: { platform: "darwin", clipboardWrite: async () => {} } });
        const phase = new URLSearchParams(location.search).get("phase");
        const KEY = "agenc-desktop:sidebar-width";
        if (phase === "fresh" || phase === "clear") localStorage.clear();
        if (phase === "stored-wide") localStorage.setItem(KEY, "480");
        const noop = () => {};
        const sessions = [{ sessionId: "a", cwd: "/work/project", createdAt: new Date(Date.UTC(2026, 0, 1)).toISOString() }];
        const root = createRoot(document.getElementById("root"));
        function render(hidden) {
          flushSync(() => root.render(React.createElement("div", { className: "app" + (hidden ? " sidebar-hidden" : "") },
            React.createElement(Sidebar, {
              collapsed: hidden, status: "connected", activeSessionId: null, sessions,
              sessionMeta: { a: { title: "A chat" } }, knownWorkspaces: ["/work/project"],
              runningSessions: {}, attentionSessions: {}, avatarImage: "",
              onSelectSession: noop, onMetaChange: noop, onForkSession: noop,
              onOpenSettings: noop, onOpenPlugins: noop, pluginsActive: false, onOpenProfileSettings: noop,
              onTerminateSession: noop, onNewSession: noop, onNewSessionIn: noop, onProjectFocused: noop,
              onToggleSidebar: noop, searchActive: false, onOpenSearch: noop, onReconnect: noop,
            }),
            React.createElement("main", { className: "main" },
              React.createElement("div", { className: "main-column" },
                React.createElement("div", { className: "chat-probe", style: { minWidth: 0 } }, "A message in the chat"))),
          )));
        }
        // Settings shares the older .sidebar primitives; its width must not follow the drag.
        const settings = document.createElement("aside");
        settings.className = "sidebar settings-probe";
        document.body.append(settings);
        const wait = (ms) => new Promise((done) => setTimeout(done, ms));
        const settle = async () => { await wait(400); await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))); };
        const aside = () => document.querySelector(".app-sidebar");
        const handle = () => document.querySelector(".sidebar-resize-handle");
        const width = () => Math.round(aside().getBoundingClientRect().width);
        const state = () => {
          const h = handle();
          const main = document.querySelector(".main").getBoundingClientRect();
          return {
            width: width(), stored: localStorage.getItem(KEY), resized: aside().hasAttribute("data-resized"),
            styled: aside().style.cssText !== "", settings: Math.round(settings.getBoundingClientRect().width),
            handle: h === null ? null : {
              role: h.getAttribute("role"), label: h.getAttribute("aria-label"), tabIndex: h.tabIndex,
              orientation: h.getAttribute("aria-orientation"), now: Number(h.getAttribute("aria-valuenow")),
              min: Number(h.getAttribute("aria-valuemin")), max: Number(h.getAttribute("aria-valuemax")),
            },
            mainRight: Math.round(main.right), mainWidth: Math.round(main.width),
            pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            windowWidth: window.innerWidth,
          };
        };
        async function key(name) {
          handle().focus();
          handle().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
          await settle();
          return state();
        }
        async function drag(dx) {
          const h = handle();
          const box = h.getBoundingClientRect();
          const x = box.left + box.width / 2;
          const y = box.top + 200;
          const at = (type, clientX) => h.dispatchEvent(new PointerEvent(type, {
            pointerId: 7, isPrimary: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX, clientY: y, bubbles: true, cancelable: true,
          }));
          const frame = () => new Promise((done) => requestAnimationFrame(done));
          at("pointerdown", x);
          at("pointermove", x + dx / 2);
          await frame();
          // While dragging, the width follows the pointer with no animation.
          const draggingClass = aside().hasAttribute("data-resizing") && getComputedStyle(aside()).transitionDuration.split(",").every((d) => parseFloat(d) === 0);
          at("pointermove", x + dx);
          const before = localStorage.getItem(KEY);
          await frame();
          const live = width();
          at("pointerup", x + dx);
          await settle();
          return { ...state(), draggingClass, storedBeforeRelease: before, live };
        }
        async function hideAndShow() {
          render(true);
          await settle();
          const hidden = { width: width(), handle: handle() !== null };
          render(false);
          await settle();
          return { hidden, shown: state() };
        }
        window.__RESULT = (async () => {
          document.documentElement.className = "platform-mac";
          render(false);
          await settle();
          if (phase === "fresh") {
            const start = state();
            const right = await key("ArrowRight");
            await key("ArrowLeft");
            const left = await key("ArrowLeft");
            const home = await key("Home");
            const end = await key("End");
            const ignored = await key("ArrowUp");
            handle().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
            await settle();
            const reset = state();
            const click = await drag(0);
            const dragged = await drag(-76);
            const clamped = await drag(-400);
            const back = await drag(80);
            const cycle = await hideAndShow();
            return { start, right, left, home, end, ignored, reset, click, dragged, clamped, back, cycle };
          }
          if (phase === "restart") {
            return { restarted: state(), cycle: await hideAndShow() };
          }
          if (phase === "narrow") {
            const start = state();
            const end = await key("End");
            const dragged = await drag(300);
            return { start, end, dragged };
          }
          return { start: state() };
        })();
      `,
      resolveDir: repoRoot,
      sourcefile: "sidebar-resize-harness.jsx",
      loader: "jsx",
    },
    bundle: true,
    format: "iife",
    platform: "browser",
    outfile: join(directory, "renderer.js"),
    loader: { ".png": "dataurl", ".svg": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl" },
    logLevel: "silent",
  });
  await writeFile(join(directory, "index.html"),
    '<!doctype html><html><head><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
  await writeFile(join(directory, "main.cjs"), `
    const { app, BrowserWindow } = require("electron");
    const [phase, width] = process.argv.slice(-2);
    app.setPath("userData", ${JSON.stringify(join(directory, "profile"))});
    app.commandLine.appendSwitch("disable-gpu");
    app.whenReady().then(async () => {
      const window = new BrowserWindow({ show: false, width: Number(width), height: 900, useContentSize: true,
        webPreferences: { offscreen: true, backgroundThrottling: false, contextIsolation: true, nodeIntegration: false, sandbox: true } });
      window.webContents.session.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
        (_request, callback) => callback({ cancel: true }));
      try {
        await window.loadFile(${JSON.stringify(join(directory, "index.html"))}, { query: { phase } });
        const result = await window.webContents.executeJavaScript("window.__RESULT", true);
        process.stdout.write("SIDEBAR_RESIZE_RESULT:" + JSON.stringify(result) + "\\n");
        // Let the profile write its storage to disk before the next launch reads it.
        await window.webContents.session.flushStorageData();
        app.quit();
      } catch (error) {
        process.stderr.write(String(error.stack || error) + "\\n");
        app.exit(1);
      }
    });
  `);
}, 60_000);

afterAll(async () => {
  if (directory !== "") await rm(directory, { recursive: true, force: true });
});

/** One launch of the app's sidebar, in its own Electron process, on the shared profile. */
function launch(phase: string, windowWidth: number): Promise<Result> {
  return new Promise((resolveResult, reject) => {
    const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", join(directory, "main.cjs"), phase, String(windowWidth)], {
      cwd: directory,
      env: { PATH: process.env.PATH, TMPDIR: directory, ELECTRON_DISABLE_SECURITY_WARNINGS: "true" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Sidebar resize harness timed out.\n" + stderr));
    }, 30_000);
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    child.on("error", (error) => { clearTimeout(timeout); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timeout);
      const marker = "SIDEBAR_RESIZE_RESULT:";
      const line = stdout.split("\n").find((entry) => entry.startsWith(marker));
      if (code !== 0 || line === undefined) reject(new Error("Sidebar resize harness exited " + String(code) + "\n" + stderr + stdout));
      else resolveResult(JSON.parse(line.slice(marker.length)) as Result);
    });
  });
}

describe("Sidebar drag to resize", () => {
  it("resizes by keyboard and drag, resets on double-click, and keeps the width across a restart", async () => {
    const fresh = await launch("fresh", 1400) as Record<string, Record<string, unknown>>;
    // No saved width: the stylesheet's widths stand, the Settings sidebar included.
    expect(fresh.start).toMatchObject({
      width: 376, stored: null, resized: false, styled: false, settings: 292,
      handle: { role: "separator", label: "Resize sidebar", tabIndex: 0, orientation: "vertical", now: 376, min: 220, max: 480 },
    });
    expect(fresh.right).toMatchObject({ width: 392, stored: "392", handle: { now: 392 } });
    expect(fresh.left).toMatchObject({ width: 360, stored: "360" });
    expect(fresh.home).toMatchObject({ width: 220, stored: "220", handle: { now: 220 } });
    expect(fresh.end).toMatchObject({ width: 480, stored: "480", handle: { now: 480 } });
    expect(fresh.ignored).toMatchObject({ width: 480, stored: "480" });
    expect(fresh.reset).toMatchObject({ width: 376, stored: null, resized: false, styled: false, settings: 292 });
    // A press with no movement (half of a double-click) stores nothing.
    expect(fresh.click).toMatchObject({ width: 376, stored: null, resized: false });
    expect(fresh.dragged).toMatchObject({ width: 300, stored: "300", draggingClass: true, storedBeforeRelease: null, live: 300, settings: 292 });
    expect(fresh.clamped).toMatchObject({ width: 220, stored: "220" });
    expect(fresh.back).toMatchObject({ width: 300, stored: "300" });
    expect(fresh.cycle).toEqual({
      hidden: { width: 0, handle: false },
      shown: expect.objectContaining({ width: 300, stored: "300", handle: expect.objectContaining({ now: 300 }) }),
    });
    for (const step of Object.values(fresh)) {
      const shown = (step as { shown?: Result }).shown ?? step;
      expect(shown).toMatchObject({ pageOverflow: 0 });
    }

    const restart = await launch("restart", 1400) as Record<string, Record<string, unknown>>;
    expect(restart.restarted).toMatchObject({ width: 300, stored: "300", resized: true, handle: { now: 300 } });
    expect(restart.cycle).toMatchObject({ hidden: { width: 0, handle: false }, shown: { width: 300, stored: "300" } });
  }, 120_000);

  it("never lets the sidebar push the chat off a narrow window", async () => {
    const narrow = await launch("narrow", 960) as Record<string, Record<string, number>>;
    // The 300px stored by the first test still applies.
    expect(narrow.start).toMatchObject({ width: 300, windowWidth: 960 });
    expect(narrow.end).toMatchObject({ width: 440, handle: { now: 440, max: 440 } });
    expect(narrow.dragged).toMatchObject({ width: 440 });
    for (const step of Object.values(narrow)) {
      expect(step.pageOverflow).toBe(0);
      expect(step.mainRight).toBeLessThanOrEqual(960);
      expect(step.mainWidth).toBeGreaterThanOrEqual(520);
    }

    const stored = await launch("stored-wide", 960) as Record<string, Record<string, number>>;
    expect(stored.start).toMatchObject({ width: 440, pageOverflow: 0, mainWidth: 520 });

    // With nothing stored, a narrow window keeps the stylesheet's narrower width.
    const compact = await launch("clear", 1000) as Record<string, Record<string, unknown>>;
    expect(compact.start).toMatchObject({ width: 286, stored: null, resized: false, styled: false, pageOverflow: 0, handle: { now: 286 } });
  }, 120_000);
});
