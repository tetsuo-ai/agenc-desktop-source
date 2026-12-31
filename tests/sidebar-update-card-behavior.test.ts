/**
 * The sidebar's update card, rendered in Electron: where it sits, what it
 * says in each update state, that a click and the keyboard reach the right
 * action exactly once, that it waits while work runs, that it never shows on
 * a phone, and that its text and glyph hold contrast in every theme.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

interface CardSnapshot {
  readonly present: boolean;
  readonly text: string;
  readonly title: string;
  readonly detail: string;
  readonly ariaDisabled: string | null;
  readonly ariaBusy: string | null;
  readonly hasArrow: boolean;
  readonly external: boolean;
  readonly aboveAccountRow: boolean;
  readonly profileIndicator: boolean;
}

interface Appearance {
  readonly theme: string;
  readonly title: { readonly color: string; readonly background: string; readonly weight: string; readonly size: string };
  readonly detail: { readonly color: string; readonly background: string; readonly size: string };
  readonly glyphColor: string;
  readonly arrowColor: string;
  readonly cardHeight: number;
  readonly cardWidth: number;
  readonly footerWidth: number;
  readonly radius: string;
  readonly borderWidth: string;
  readonly focusOutline: string;
}

interface HarnessResult {
  readonly downloaded: CardSnapshot;
  readonly clickCalls: { readonly relaunch: number; readonly page: number };
  readonly keyboardCalls: { readonly relaunch: number; readonly page: number };
  readonly blocked: CardSnapshot & { readonly focusable: boolean; readonly callsAfterClick: { readonly relaunch: number; readonly page: number } };
  readonly refused: CardSnapshot;
  readonly installing: CardSnapshot & { readonly callsAfterClick: { readonly relaunch: number; readonly page: number } };
  readonly downloadPage: CardSnapshot & { readonly callsAfterClick: { readonly relaunch: number; readonly page: number } };
  readonly hiddenStates: Readonly<Record<string, { readonly card: boolean; readonly profileIndicator: boolean }>>;
  readonly menu: {
    readonly before: number[];
    readonly blocked: number[];
    readonly after: number[];
    readonly reason: string;
    readonly blockedClick: boolean;
    readonly percentWidths: number[];
    readonly quiet: boolean;
    readonly sessionReads: number;
    readonly longVersionFits: boolean;
  };
  readonly appearances: readonly Appearance[];
  readonly captureDirectory: string;
}

async function runHarness(): Promise<HarnessResult> {
  const directory = await mkdtemp(join(tmpdir(), "agenc-update-card-"));
  const captureDirectory = await mkdtemp(join(tmpdir(), "agenc-update-card-captures-"));
  const rendererPath = join(directory, "renderer.js");
  const htmlPath = join(directory, "index.html");
  const mainPath = join(directory, "main.cjs");
  const profilePath = join(directory, "profile");
  try {
    await build({
      stdin: {
        contents: String.raw`
          import React from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { Sidebar, SidebarUpdates } from "./src/renderer/src/components/Sidebar.tsx";
          Object.defineProperty(window, "agenc", { value: { platform: "darwin", revealFolder: async () => {}, clipboardWrite: async () => {} } });
          window.localStorage.clear();
          const calls = { relaunch: 0, page: 0 };
          const noop = () => {};
          const base = { revision: 1, status: "idle", currentVersion: "0.1.6", availableVersion: null, releaseNotes: null,
            releaseDate: null, checkedAt: null, progress: null, message: null, canCheck: true, canDownload: false,
            canInstall: false, installMode: "in-app", automaticChecks: true, downloadsAutomatically: true };
          const downloaded = { ...base, revision: 2, status: "downloaded", availableVersion: "0.1.7", canCheck: false, canInstall: true };
          let sessionReads = 0;
          const props = {
            collapsed: false, status: "connected", sessions: [{ get sessionId() { sessionReads++; return "alpha"; }, cwd: "/work/alpha", createdAt: "2026-09-01" }],
            activeSessionId: "alpha", avatarImage: "",
            sessionMeta: { alpha: { title: "Alpha task", group: "alpha" } }, runningSessions: {}, attentionSessions: {},
            knownWorkspaces: ["/work/alpha"], onMetaChange: noop, onForkSession: noop, onOpenSettings: noop,
            onOpenPlugins: noop, pluginsActive: false,
            onSelectSession: noop, onTerminateSession: noop, onNewSession: noop,
            onNewSessionIn: noop, onProjectFocused: noop, onToggleSidebar: noop, showWindowNavigation: false,
            canGoBack: false, canGoForward: false, onGoBack: noop, onGoForward: noop, searchActive: false,
            onOpenSearch: noop, onReconnect: noop,
          };
          const actions = { check: noop, install: () => { calls.relaunch++; }, download: () => { calls.page++; } };
          const root = createRoot(document.getElementById("root"));
          const render = (appUpdate, extra = {}) => flushSync(() => root.render(
            <div className="app">
              <SidebarUpdates.Provider value={{ ...actions, state: appUpdate, busy: null, error: null }}>
                <Sidebar {...props} {...extra} />
              </SidebarUpdates.Provider>
            </div>));
          const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const card = () => document.querySelector(".sidebar-update-card");
          const snapshot = () => {
            const element = card();
            const footer = document.querySelector(".side-bottom");
            const accountRow = document.querySelector(".profile-trigger-row");
            return {
              present: element !== null,
              text: element?.textContent ?? "",
              title: element?.querySelector(".sidebar-update-card-title")?.textContent ?? "",
              detail: element?.querySelector(".sidebar-update-card-detail")?.textContent ?? "",
              ariaDisabled: element?.getAttribute("aria-disabled") ?? null,
              ariaBusy: element?.getAttribute("aria-busy") ?? null,
              hasArrow: element?.querySelector(".sidebar-update-card-arrow") !== null && element !== null,
              external: element?.classList.contains("is-download-page") ?? false,
              aboveAccountRow: element !== null && accountRow !== null && footer?.contains(element) === true &&
                element.getBoundingClientRect().bottom <= accountRow.getBoundingClientRect().top + 1 &&
                (element.compareDocumentPosition(accountRow) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
              profileIndicator: document.querySelector(".profile-update-trigger") !== null,
              light: element?.querySelector(".sidebar-update-card-light") !== null && element !== null,
            };
          };
          // Computed colours come as rgb()/rgba() with 0-255 channels, or, for
          // color-mix(), as color(srgb r g b / a) with 0-1 channels. Anything
          // else fails the run instead of being misread.
          const rgba = (text) => {
            const srgb = /^color\(srgb ([-\d.e]+) ([-\d.e]+) ([-\d.e]+)(?: \/ ([-\d.e]+))?\)$/.exec(text);
            if (srgb) return [...srgb.slice(1, 4).map(value => Math.min(255, Math.max(0, Number(value) * 255))), srgb[4] === undefined ? 1 : Number(srgb[4])];
            const rgb = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(text);
            if (rgb) return [...rgb.slice(1, 4).map(Number), rgb[4] === undefined ? 1 : Number(rgb[4])];
            throw new Error("Unexpected computed colour: " + text);
          };
          const asRgb = (text) => "rgb(" + rgba(text).slice(0, 3).map(Math.round).join(", ") + ")";
          // Resolve translucent layers against their real ancestors, as the eye sees
          // them where nothing shows through the window (Linux, Windows).
          const painted = (element) => {
            const layers = [];
            for (let node = element; node; node = node.parentElement) layers.push(rgba(getComputedStyle(node).backgroundColor));
            let result = [255, 255, 255];
            for (const [r, g, b, alpha] of layers.reverse()) result = [r, g, b].map((c, i) => c * alpha + result[i] * (1 - alpha));
            return "rgb(" + result.map(Math.round).join(", ") + ")";
          };
          window.__CARD = {
            downloaded: async () => { render(downloaded); await settle(); return snapshot(); },
            click: async () => { card().click(); await settle(); return { ...calls }; },
            focusCard: async () => { card().focus(); await settle(); return document.activeElement === card(); },
            calls: () => ({ ...calls }),
            blocked: async () => {
              render(downloaded, { hasActiveWork: true });
              await settle();
              card().focus();
              const focusable = document.activeElement === card();
              card().click();
              await settle();
              return { ...snapshot(), focusable, callsAfterClick: { ...calls } };
            },
            refused: async () => {
              render({ ...downloaded, revision: 3, message: "Close terminal tabs before restarting so their processes are not interrupted." });
              await settle();
              return snapshot();
            },
            installing: async () => {
              render({ ...downloaded, revision: 4, status: "installing", canInstall: false });
              await settle();
              card().click();
              await settle();
              return { ...snapshot(), callsAfterClick: { ...calls } };
            },
            downloadPage: async () => {
              render({ ...base, revision: 5, status: "available", availableVersion: "0.1.7", canDownload: true,
                installMode: "download-page", downloadsAutomatically: false });
              await settle();
              const before = snapshot();
              card().click();
              await settle();
              return { ...before, callsAfterClick: { ...calls } };
            },
            hiddenStates: async () => {
              const result = {};
              for (const status of ["idle", "checking", "current", "available", "downloading", "error"]) {
                render({ ...base, revision: 10, status, availableVersion: status === "idle" || status === "current" ? null : "0.1.7",
                  canDownload: status === "available" || status === "error",
                  progress: status === "downloading" ? { percent: 40, transferred: 40, total: 100, bytesPerSecond: 5 } : null });
                await settle();
                result[status] = { card: card() !== null, profileIndicator: document.querySelector(".profile-update-trigger") !== null };
              }
              return result;
            },
            menu: async () => {
              render(downloaded);
              document.querySelector(".profile-trigger").click();
              await settle();
              await document.fonts.ready;
              const item = () => document.querySelector(".profile-menu-update");
              const edges = () => [...document.querySelectorAll(".profile-menu-item")].map(el => el.getBoundingClientRect().top);
              const before = edges();
              render(downloaded, { hasActiveWork: true });
              const blocked = edges();
              const reason = item().querySelector(".profile-update-reason").textContent;
              const installs = calls.relaunch;
              item().focus();
              item().click();
              await settle();
              const blockedClick = calls.relaunch === installs && item() === document.activeElement &&
                item().matches("[aria-disabled=true]:not(:disabled)");
              render(downloaded);
              const after = edges();
              const progress = percent => {
                render({ ...base, status: "downloading", progress: { percent } });
                const detail = item().querySelector(".profile-update-detail");
                if (detail.textContent !== percent + "%" || detail.scrollWidth > detail.clientWidth) throw Error("Missing progress");
                return detail.getBoundingClientRect().width;
              };
              const initial = progress(1);
              const live = document.querySelector(".profile-menu-wrap > [role=status][aria-live=polite]");
              const observer = new MutationObserver(() => {});
              observer.observe(live, { childList: true, characterData: true, subtree: true });
              sessionReads = 0;
              const percentWidths = [initial, progress(43), progress(100)];
              const reads = sessionReads;
              const quiet = live.textContent === "Downloading update" && !observer.takeRecords().length;
              observer.disconnect();
              render({ ...base, status: "available", availableVersion: "0.1.7-" + "long".repeat(50),
                installMode: "download-page", canDownload: true });
              const label = item().querySelector(".profile-update-line > span");
              const detail = item().querySelector(".profile-update-detail");
              const longVersionFits = label.textContent === "Download from agenc.ag" &&
                label.getBoundingClientRect().right <= detail.getBoundingClientRect().left &&
                detail.scrollWidth > detail.clientWidth && item().scrollWidth <= item().clientWidth;
              document.querySelector(".profile-trigger").click();
              await settle();
              return { before, blocked, after, reason, blockedClick, percentWidths, quiet, sessionReads: reads, longVersionFits };
            },
            appearance: async (theme) => {
              document.documentElement.className = theme;
              render(downloaded);
              await settle();
              await new Promise(resolve => setTimeout(resolve, 250));
              const element = card();
              const title = element.querySelector(".sidebar-update-card-title");
              const detail = element.querySelector(".sidebar-update-card-detail");
              const style = getComputedStyle(element);
              element.focus();
              const focusOutline = getComputedStyle(element).outlineWidth;
              element.blur();
              const background = painted(element);
              return { theme,
                title: { color: asRgb(getComputedStyle(title).color), background, weight: getComputedStyle(title).fontWeight,
                  size: getComputedStyle(title).fontSize },
                detail: { color: asRgb(getComputedStyle(detail).color), background, size: getComputedStyle(detail).fontSize },
                glyphColor: asRgb(getComputedStyle(element.querySelector(".sidebar-update-card-mark")).color),
                arrowColor: asRgb(getComputedStyle(element.querySelector(".sidebar-update-card-arrow")).color),
                cardHeight: element.getBoundingClientRect().height, cardWidth: element.getBoundingClientRect().width,
                cardLeft: element.getBoundingClientRect().left,
                sidebarWidth: document.querySelector(".app-sidebar").getBoundingClientRect().width,
                sidebarLeft: document.querySelector(".app-sidebar").getBoundingClientRect().left,
                radius: style.borderRadius, edge: style.boxShadow, focusOutline };
            },
          };
        `,
        resolveDir: repoRoot, sourcefile: "sidebar-update-card-harness.jsx", loader: "jsx",
      },
      bundle: true, format: "iife", platform: "browser", outfile: rendererPath, logLevel: "silent",
      loader: { ".png": "dataurl", ".svg": "dataurl", ".webp": "dataurl", ".woff": "dataurl", ".woff2": "dataurl" },
    });
    await copyFile(join(repoRoot, "src/renderer/styles.css"), join(directory, "styles.css"));
    await writeFile(htmlPath, `<!doctype html><html><head><link rel="stylesheet" href="styles.css">
      <style>body { margin: 0; } #root { height: 100vh; display: flex; } .app { box-sizing: border-box; height: 100vh; width: 100%; }
      .app-sidebar { height: 100%; } *, *::before, *::after { transition: none !important; animation: none !important; }</style></head>
      <body><div id="root"></div><script src="${rendererPath}"></script></body></html>`);
    await writeFile(mainPath, String.raw`
      const { app, BrowserWindow } = require("electron");
      const { writeFile } = require("node:fs/promises");
      const { join } = require("node:path");
      app.setPath("userData", process.env.CARD_PROFILE);
      app.commandLine.appendSwitch("disable-gpu");
      app.whenReady().then(async () => {
        const win = new BrowserWindow({ width: 900, height: 640, show: false,
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
        const run = (name, arg) => win.webContents.executeJavaScript("(async () => window.__CARD." + name + "(" + (arg === undefined ? "" : JSON.stringify(arg)) + "))()", true);
        const capture = async (name) => {
          await new Promise(resolve => setTimeout(resolve, 300));
          await writeFile(join(process.env.CARD_CAPTURES, name + ".png"), (await win.webContents.capturePage()).toPNG());
        };
        const press = (keyCode) => {
          win.webContents.sendInputEvent({ type: "keyDown", keyCode });
          win.webContents.sendInputEvent({ type: "char", keyCode: keyCode === "Space" ? " " : "\r" });
          win.webContents.sendInputEvent({ type: "keyUp", keyCode });
        };
        try {
          await win.loadFile(process.env.CARD_HTML);
          const downloaded = await run("downloaded");
          await capture("card-downloaded-light");
          const clickCalls = await run("click");
          win.webContents.focus();
          if (!(await run("focusCard"))) throw new Error("The card did not take focus");
          press("Return");
          await new Promise(resolve => setTimeout(resolve, 200));
          if (!(await run("focusCard"))) throw new Error("The card lost focus");
          press("Space");
          await new Promise(resolve => setTimeout(resolve, 200));
          const keyboardCalls = await run("calls");
          const blocked = await run("blocked");
          await capture("card-blocked-light");
          const refused = await run("refused");
          const installing = await run("installing");
          await capture("card-installing-light");
          const downloadPage = await run("downloadPage");
          await capture("card-download-page-light");
          const hiddenStates = await run("hiddenStates");
          const menu = await run("menu");
          const appearances = [];
          // Windows paints the page itself; Linux paints the app shell over a
          // transparent window. Neither has anything showing through.
          for (const platform of ["platform-win32", "platform-linux"]) {
            for (const theme of ["", "theme-dark", "theme-glass", "theme-glass theme-dark"]) {
              appearances.push(await run("appearance", (platform + " " + theme).trim()));
              await capture("card-" + platform + "-" + (theme || "light").replaceAll(" ", "-"));
            }
          }
          process.stdout.write("CARD_RESULT:" + JSON.stringify({ downloaded, clickCalls, keyboardCalls, blocked, refused, installing,
            downloadPage, hiddenStates, menu, appearances, captureDirectory: process.env.CARD_CAPTURES }) + "\n");
          app.quit();
        } catch (error) { process.stderr.write(String(error && error.stack ? error.stack : error)); app.exit(1); }
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profilePath}`, mainPath], {
        cwd: repoRoot,
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", CARD_PROFILE: profilePath, CARD_HTML: htmlPath,
          CARD_CAPTURES: captureDirectory },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Update card harness timed out.\n${stderr}`)); }, 45_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", code => {
        clearTimeout(timeout);
        if (code !== 0) reject(new Error(`Update card harness exited with ${String(code)}.\n${stderr}`));
        else resolveOutput(stdout);
      });
    });
    const line = output.split("\n").find(entry => entry.startsWith("CARD_RESULT:"));
    if (line === undefined) throw new Error(`Missing update card result.\n${output}`);
    return JSON.parse(line.slice("CARD_RESULT:".length)) as HarnessResult;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function contrast(foreground: string, background: string): number {
  const luminance = (color: string): number => {
    const channels = color.match(/[\d.]+/g)?.slice(0, 3).map(Number) ?? [];
    const linear = channels.map(channel => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return (linear[0] ?? 0) * 0.2126 + (linear[1] ?? 0) * 0.7152 + (linear[2] ?? 0) * 0.0722;
  };
  const a = luminance(foreground), b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe("sidebar update card", () => {
  it("relaunches from the card above the account row, by click and keyboard, and only when it can", async () => {
    const result = await runHarness();
    expect(result.downloaded).toMatchObject({
      present: true, title: "Relaunch to update", detail: "v0.1.7", ariaDisabled: null, ariaBusy: null,
      hasArrow: true, external: false, aboveAccountRow: true, profileIndicator: false, light: true,
    });
    expect(result.clickCalls).toEqual({ relaunch: 1, page: 0 });
    // Enter and Space on the focused card each relaunch once more.
    expect(result.keyboardCalls).toEqual({ relaunch: 3, page: 0 });
    expect(result.blocked).toMatchObject({
      present: true, title: "Relaunch to update", detail: "Finish active tasks first", ariaDisabled: "true", focusable: true,
      callsAfterClick: { relaunch: 3, page: 0 }, light: false,
    });
    expect(result.refused).toMatchObject({ present: true, detail: "Close terminal tabs before restarting so their processes are not interrupted." });
    expect(result.installing).toMatchObject({
      present: true, title: "Relaunching…", ariaBusy: "true", ariaDisabled: "true", hasArrow: false, callsAfterClick: { relaunch: 3, page: 0 },
      light: false,
    });
    expect(result.downloadPage).toMatchObject({
      present: true, title: "Download from agenc.ag", detail: "v0.1.7", external: true, aboveAccountRow: true, profileIndicator: false,
      callsAfterClick: { relaunch: 3, page: 1 }, light: false,
    });
    expect(result.hiddenStates).toEqual({
      idle: { card: false, profileIndicator: false },
      checking: { card: false, profileIndicator: false },
      current: { card: false, profileIndicator: false },
      available: { card: false, profileIndicator: true },
      downloading: { card: false, profileIndicator: true },
      error: { card: false, profileIndicator: true },
    });
    const emDash = String.fromCodePoint(0x2014);
    for (const snapshot of [result.downloaded, result.blocked, result.refused, result.installing, result.downloadPage]) {
      expect(snapshot.text).not.toContain(emDash);
    }
    const { menu } = result;
    expect(menu.before).toHaveLength(4);
    expect(menu.blocked[0]).toBeLessThan(menu.before[0]);
    expect(menu.blocked.slice(1)).toEqual(menu.before.slice(1));
    expect(menu.after).toEqual(menu.before);
    expect(menu.reason).toBe("Finish active tasks first");
    expect(menu.blockedClick).toBe(true);
    expect(new Set(menu.percentWidths).size).toBe(1);
    expect(menu.quiet).toBe(true);
    expect(menu.sessionReads).toBe(0);
    expect(menu.longVersionFits).toBe(true);
    expect(result.appearances).toHaveLength(8);
    for (const appearance of result.appearances) {
      expect(contrast(appearance.title.color, appearance.title.background), appearance.theme).toBeGreaterThanOrEqual(4.5);
      expect(contrast(appearance.detail.color, appearance.detail.background), appearance.theme).toBeGreaterThanOrEqual(4.5);
      expect(contrast(appearance.glyphColor, appearance.title.background), appearance.theme).toBeGreaterThanOrEqual(3);
      expect(contrast(appearance.arrowColor, appearance.title.background), appearance.theme).toBeGreaterThanOrEqual(3);
      expect(Number(appearance.title.weight)).toBeGreaterThanOrEqual(500);
      expect(parseFloat(appearance.detail.size)).toBeLessThan(parseFloat(appearance.title.size));
      expect(appearance.cardHeight).toBeGreaterThanOrEqual(44);
      expect(appearance.cardHeight).toBeLessThanOrEqual(56);
      // Edge to edge across the rail, like a selected session row, with a 1px edge drawn inside.
      expect(Math.abs(appearance.cardWidth - appearance.sidebarWidth)).toBeLessThanOrEqual(1);
      expect(Math.abs(appearance.cardLeft - appearance.sidebarLeft)).toBeLessThanOrEqual(1);
      expect(appearance.radius).toBe("0px");
      expect(appearance.edge).toContain("0px 0px 0px 1px inset");
      expect(parseFloat(appearance.focusOutline)).toBeGreaterThan(0);
    }
    process.stdout.write(`Update card captures: ${result.captureDirectory}\n`);
  }, 60_000);
});
