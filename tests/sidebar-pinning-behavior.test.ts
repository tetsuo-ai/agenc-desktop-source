import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

interface SidebarLocationSnapshot {
  readonly pinned: readonly string[];
  readonly projects: Readonly<Record<string, readonly string[]>>;
  readonly projectOrder: readonly string[];
  readonly pinnedListIsNested: boolean;
}

interface HarnessResult {
  readonly initial: SidebarLocationSnapshot;
  readonly menuActionBeforePin: MenuPinActionSnapshot;
  readonly afterSessionPin: SidebarLocationSnapshot & {
    readonly targetOccurrences: number;
    readonly pinMarkCount: number;
    readonly focusedSession: string;
    readonly focusedControl: string;
  };
  readonly menuActionBeforeUnpin: MenuPinActionSnapshot;
  readonly afterMenuUnpin: SidebarLocationSnapshot & {
    readonly targetOccurrences: number;
    readonly pinMarkCount: number;
    readonly focusedSession: string;
    readonly focusedControl: string;
  };
  readonly selectionCalls: readonly string[];
  readonly metaPatches: readonly {
    readonly sessionId: string;
    readonly patch: Readonly<Record<string, unknown>>;
  }[];
  readonly restoredTargetMeta: Readonly<Record<string, unknown>>;
  readonly unpinAnimations: readonly LayoutAnimationSnapshot[];
  readonly reducedMotionUnpinAnimationCount: number;
}

interface PinGlyphSnapshot {
  readonly fill: string | null;
  readonly hasOutlineTail: boolean;
  readonly path: string;
}

interface MenuPinActionSnapshot extends PinGlyphSnapshot {
  readonly tagName: string;
  readonly type: string | null;
  readonly role: string | null;
  readonly ariaChecked: string | null;
  readonly label: string;
  readonly menuAriaLabel: string | null;
}

interface LayoutAnimationSnapshot {
  readonly label: string;
  readonly keyframes: readonly Readonly<Record<string, unknown>>[];
  readonly options: Readonly<Record<string, unknown>> | number;
}

const repoRoot = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const electronPath = require("electron") as string;

async function runRenderedHarness(): Promise<HarnessResult> {
  const harnessDir = await mkdtemp(join(tmpdir(), "agenc-sidebar-pinning-"));
  const rendererPath = join(harnessDir, "renderer.js");
  const stylesPath = join(harnessDir, "styles.css");
  const htmlPath = join(harnessDir, "index.html");
  const mainPath = join(harnessDir, "main.cjs");
  const profilePath = join(harnessDir, "profile");

  try {
    await build({
      stdin: {
        contents: [
          'import React from "react";',
          'import { createRoot } from "react-dom/client";',
          'import { Sidebar } from "./src/renderer/src/components/Sidebar.tsx";',
          "",
          'Object.defineProperty(window, "agenc", { value: {',
          '  platform: "darwin", revealFolder: async () => {}, clipboardWrite: async () => {},',
          '} });',
          "window.localStorage.clear();",
          'let reduceMotion = false;',
          'Object.defineProperty(window, "matchMedia", { configurable: true, value: (query) => ({',
          '  matches: reduceMotion && query.includes("prefers-reduced-motion"), media: query, onchange: null,',
          '  addListener: () => {}, removeListener: () => {}, addEventListener: () => {},',
          '  removeEventListener: () => {}, dispatchEvent: () => true,',
          '}) });',
          'const compactText = (element) => (element?.textContent ?? "").replace(/\\s+/g, " ").trim();',
          'const recordedAnimations = [];',
          'const nativeAnimate = Element.prototype.animate;',
          'Element.prototype.animate = function (keyframes, options) {',
          '  const row = this.matches?.(".session-item") ? this : this.closest?.(".session-item");',
          '  const frames = Array.isArray(keyframes) ? keyframes : [keyframes];',
          '  recordedAnimations.push({',
          '    label: compactText(row?.querySelector(".label")),',
          '    keyframes: frames.map((frame) => Object.fromEntries(Object.entries(frame))),',
          '    options: typeof options === "number" ? options : Object.fromEntries(Object.entries(options ?? {})),',
          '  });',
          '  return nativeAnimate.call(this, keyframes, options);',
          '};',
          'const sessions = [',
          '  { sessionId: "alpha-task", cwd: "/work/beta", createdAt: "2026-01-03" },',
          '  { sessionId: "beta-task", cwd: "/work/beta", createdAt: "2026-01-02" },',
          '  { sessionId: "gamma-task", cwd: "/work/beta", createdAt: "2026-01-01" },',
          '];',
          'const initialMeta = {',
          '  "alpha-task": { title: "Alpha task", group: "beta", order: 10 },',
          '  "beta-task": { title: "Beta task", group: "beta", order: 20 },',
          '  "gamma-task": { title: "Gamma task", group: "beta", order: 30 },',
          '};',
          'const selectionCalls = [];',
          'const metaPatches = [];',
          'let latestMeta = initialMeta;',
          'const noop = () => {};',
          'const baseProps = {',
          '  status: "connected", sessions, activeSessionId: "alpha-task",',
          '  avatarImage: "",',
          '  runningSessions: {}, attentionSessions: {},',
          '  knownWorkspaces: ["/work/beta"],',
          '  onForkSession: noop, onOpenSettings: noop, onOpenPlugins: noop,',
          '  pluginsActive: false, onOpenProfileSettings: noop,',
          '  onSelectSession: (session) => selectionCalls.push(session.sessionId), onTerminateSession: noop,',
          '  onNewSession: noop, onNewSessionIn: noop, onToggleSidebar: noop,',
          '  onProjectFocused: noop, showWindowNavigation: false, canGoBack: false, canGoForward: false,',
          '  onGoBack: noop, onGoForward: noop,',
          '  searchActive: false, onOpenSearch: noop, onReconnect: noop,',
          '};',
          '',
          'function Harness() {',
          '  const [sessionMeta, setSessionMeta] = React.useState(initialMeta);',
          '  const onMetaChange = (sessionId, patch) => {',
          '    metaPatches.push({ sessionId, patch });',
          '    setSessionMeta((current) => {',
          '      latestMeta = { ...current, [sessionId]: { ...current[sessionId], ...patch } };',
          '      return latestMeta;',
          '    });',
          '  };',
          '  return React.createElement(Sidebar, { ...baseProps, sessionMeta, onMetaChange });',
          '}',
          '',
          'createRoot(document.getElementById("root")).render(React.createElement(Harness));',
          'const settle = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));',
          'const finishAnimation = () => new Promise((resolve) => setTimeout(resolve, 340));',
          'const labels = (root) => Array.from(root?.querySelectorAll(".session-item .label") ?? []).map(compactText);',
          'const sessionRow = (label) => Array.from(document.querySelectorAll(".session-item")).find(',
          '  (row) => compactText(row.querySelector(".label")) === label,',
          ');',
          'const occurrencesOf = (label) => Array.from(document.querySelectorAll(".session-item .label"))',
          '  .map(compactText).filter((candidate) => candidate === label).length;',
          'const snapshot = () => {',
          '  const projects = {};',
          '  for (const entry of document.querySelectorAll(".project-entry")) {',
          '    projects[compactText(entry.querySelector(".project-name"))] = labels(entry);',
          '  }',
          '  const pinnedList = document.querySelector(".pinned-section .sidebar-session-list");',
          '  return {',
          '    pinned: labels(document.querySelector(".pinned-section")),',
          '    projects,',
          '    projectOrder: Array.from(document.querySelectorAll(".project-name")).map(compactText),',
          '    pinnedListIsNested: pinnedList?.classList.contains("nested") ?? false,',
          '  };',
          '};',
          'const pinGlyph = (root) => {',
          '  const svg = root?.querySelector("svg");',
          '  const path = svg?.querySelector("path")?.getAttribute("d") ?? "";',
          '  return { fill: svg?.getAttribute("fill") ?? null, hasOutlineTail: path.includes("m.122 2.112"), path };',
          '};',
          'const menuActionSnapshot = (action) => ({',
          '  ...pinGlyph(action),',
          '  tagName: action?.tagName ?? "",',
          '  type: action?.getAttribute("type") ?? null,',
          '  role: action?.getAttribute("role") ?? null,',
          '  ariaChecked: action?.getAttribute("aria-checked") ?? null,',
          '  label: compactText(action),',
          '  menuAriaLabel: action?.closest("[role=menu]")?.getAttribute("aria-label") ?? null,',
          '});',
          'const openBetaMenu = async () => {',
          '  const row = sessionRow("Beta task");',
          '  const trigger = row?.querySelector(".session-menu-btn");',
          '  if (!(trigger instanceof HTMLElement)) throw new Error("Missing Beta session menu trigger");',
          '  trigger.click();',
          '  await settle();',
          '  const action = document.querySelector("#session-options-menu [role=menuitemcheckbox]");',
          '  if (!(action instanceof HTMLElement)) throw new Error("Missing session pin menu action");',
          '  return action;',
          '};',
          '',
          'window.__SIDEBAR_PINNING_RESULT = (async () => {',
          '  await settle();',
          '  const initial = snapshot();',
          '  const menuPinAction = await openBetaMenu();',
          '  const menuActionBeforePin = menuActionSnapshot(menuPinAction);',
          '  menuPinAction.click();',
          '  await settle();',
          '  const afterSessionPin = {',
          '    ...snapshot(),',
          '    targetOccurrences: occurrencesOf("Beta task"),',
          '    pinMarkCount: document.querySelectorAll(".session-pin-mark").length,',
          '    focusedSession: compactText(document.activeElement?.closest(".session-item")?.querySelector(".label")),',
          '    focusedControl: document.activeElement?.className ?? "",',
          '  };',
          '  await finishAnimation();',
          '  const animationStart = recordedAnimations.length;',
          '  const menuUnpinAction = await openBetaMenu();',
          '  const menuActionBeforeUnpin = menuActionSnapshot(menuUnpinAction);',
          '  menuUnpinAction.click();',
          '  await settle();',
          '  const afterMenuUnpin = {',
          '    ...snapshot(),',
          '    targetOccurrences: occurrencesOf("Beta task"),',
          '    pinMarkCount: document.querySelectorAll(".session-pin-mark").length,',
          '    focusedSession: compactText(document.activeElement?.closest(".session-item")?.querySelector(".label")),',
          '    focusedControl: document.activeElement?.className ?? "",',
          '  };',
          '  const unpinAnimations = recordedAnimations.slice(animationStart)',
          '    .filter((animation) => animation.label === "Beta task");',
          '  await finishAnimation();',
          '  const repinAction = await openBetaMenu();',
          '  repinAction.click();',
          '  await settle();',
          '  await finishAnimation();',
          '  reduceMotion = true;',
          '  const reducedStart = recordedAnimations.length;',
          '  const reducedUnpinAction = await openBetaMenu();',
          '  reducedUnpinAction.click();',
          '  await settle();',
          '  return {',
          '    initial, menuActionBeforePin, afterSessionPin, menuActionBeforeUnpin, afterMenuUnpin,',
          '    selectionCalls, metaPatches, restoredTargetMeta: latestMeta["beta-task"],',
          '    unpinAnimations,',
          '    reducedMotionUnpinAnimationCount: recordedAnimations.slice(reducedStart)',
          '      .filter((animation) => animation.label === "Beta task").length,',
          '  };',
          '})();',
        ].join("\n"),
        resolveDir: repoRoot,
        sourcefile: "sidebar-pinning-harness.jsx",
        loader: "jsx",
      },
      bundle: true,
      format: "iife",
      platform: "browser",
      outfile: rendererPath,
      loader: { ".png": "dataurl", ".svg": "dataurl" },
      logLevel: "silent",
    });

    await copyFile(join(repoRoot, "src/renderer/styles.css"), stylesPath);
    await writeFile(
      htmlPath,
      '<!doctype html><html class="theme-dark"><head><link rel="stylesheet" href="styles.css"></head><body><div id="root"></div><script src="' +
        rendererPath +
        '"></script></body></html>',
      "utf8",
    );
    await writeFile(
      mainPath,
      [
        'const { app, BrowserWindow } = require("electron");',
        'const htmlPath = process.env.SIDEBAR_PINNING_HARNESS_HTML;',
        'app.commandLine.appendSwitch("disable-gpu");',
        'app.whenReady().then(async () => {',
        '  const window = new BrowserWindow({ show: false, webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false, sandbox: true } });',
        '  try {',
        '    await window.loadFile(htmlPath);',
        '    const result = await window.webContents.executeJavaScript("window.__SIDEBAR_PINNING_RESULT", true);',
        '    process.stdout.write("SIDEBAR_PINNING_RESULT:" + JSON.stringify(result) + "\\n");',
        '    app.quit();',
        '  } catch (error) {',
        '    process.stderr.write(String(error && error.stack ? error.stack : error) + "\\n");',
        '    app.exit(1);',
        '  }',
        '});',
      ].join("\n"),
      "utf8",
    );

    const output = await new Promise<{ stdout: string; stderr: string }>(
      (resolveOutput, reject) => {
        const child = spawn(
          electronPath,
          [
            process.platform === "linux" ? "--ozone-platform=headless" : "--headless",
            "--no-sandbox",
            "--disable-gpu",
            "--user-data-dir=" + profilePath,
            mainPath,
          ],
          {
            cwd: repoRoot,
            env: {
              ...process.env,
              ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
              SIDEBAR_PINNING_HARNESS_HTML: htmlPath,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let stdout = "";
        let stderr = "";
        // A run takes 13.5 to 14.5 s on the Linux test host, so 15 s timed out
        // under load. Other Electron harnesses get 30 to 45 s.
        const timeout = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error("Electron pinning harness timed out.\n" + stderr));
        }, 45_000);
        child.stdout.on("data", (chunk: Buffer) => {
          stdout += chunk.toString();
        });
        child.stderr.on("data", (chunk: Buffer) => {
          stderr += chunk.toString();
        });
        child.on("error", (error) => {
          clearTimeout(timeout);
          reject(error);
        });
        child.on("close", (code) => {
          clearTimeout(timeout);
          if (code !== 0) {
            reject(new Error(`Electron pinning harness exited with ${String(code)}.\n${stderr}`));
            return;
          }
          resolveOutput({ stdout, stderr });
        });
      },
    );

    const marker = "SIDEBAR_PINNING_RESULT:";
    const resultLine = output.stdout
      .split("\n")
      .find((line) => line.startsWith(marker));
    if (resultLine === undefined) {
      throw new Error(
        `Electron pinning harness returned no result.\n${output.stdout}\n${output.stderr}`,
      );
    }
    return JSON.parse(resultLine.slice(marker.length)) as HarnessResult;
  } finally {
    await rm(harnessDir, { recursive: true, force: true });
  }
}

describe("Sidebar pinning rendered behavior", () => {
  it("pins and unpins only through the three-dot menu, restores the original order, and animates the move", async () => {
    const result = await runRenderedHarness();

    expect(result.initial).toEqual({
      pinned: [],
      projects: {
        beta: ["Alpha task", "Beta task", "Gamma task"],
      },
      projectOrder: ["beta"],
      pinnedListIsNested: false,
    });
    expect(result.afterSessionPin).toEqual({
      pinned: ["Beta task"],
      projects: {
        beta: ["Alpha task", "Gamma task"],
      },
      projectOrder: ["beta"],
      pinnedListIsNested: false,
      targetOccurrences: 1,
      pinMarkCount: 0,
      focusedSession: "Beta task",
      focusedControl: "session-menu-btn",
    });
    expect(result.afterMenuUnpin).toEqual({
      pinned: [],
      projects: {
        beta: ["Alpha task", "Beta task", "Gamma task"],
      },
      projectOrder: ["beta"],
      pinnedListIsNested: false,
      targetOccurrences: 1,
      pinMarkCount: 0,
      focusedSession: "Beta task",
      focusedControl: "session-menu-btn",
    });
    expect(result.menuActionBeforePin).toMatchObject({
      tagName: "BUTTON",
      type: "button",
      role: "menuitemcheckbox",
      ariaChecked: "false",
      label: "Pin session",
      menuAriaLabel: "Session options for Beta task",
      fill: "currentColor",
      hasOutlineTail: true,
    });
    expect(result.menuActionBeforeUnpin).toMatchObject({
      tagName: "BUTTON",
      type: "button",
      role: "menuitemcheckbox",
      ariaChecked: "true",
      label: "Unpin session",
      menuAriaLabel: "Session options for Beta task",
      fill: "currentColor",
      hasOutlineTail: false,
    });
    expect(result.menuActionBeforeUnpin.path).not.toBe(
      result.menuActionBeforePin.path,
    );

    expect(result.selectionCalls).toEqual([]);
    expect(result.metaPatches).toEqual([
      { sessionId: "beta-task", patch: { pinned: true } },
      { sessionId: "beta-task", patch: { pinned: false } },
      { sessionId: "beta-task", patch: { pinned: true } },
      { sessionId: "beta-task", patch: { pinned: false } },
    ]);
    expect(result.restoredTargetMeta).toMatchObject({
      title: "Beta task",
      group: "beta",
      order: 20,
      pinned: false,
    });

    const layoutAnimation = result.unpinAnimations.find((animation) => {
      const transforms = animation.keyframes
        .map((frame) => frame.transform)
        .filter((value): value is string => typeof value === "string");
      return transforms.length >= 2 && transforms[0]?.includes("translate");
    });
    expect(layoutAnimation).toBeDefined();
    const transforms = layoutAnimation?.keyframes
      .map((frame) => frame.transform)
      .filter((value): value is string => typeof value === "string") ?? [];
    expect(transforms[0]).toMatch(/translate(?:3d)?\(/);
    expect(transforms[0]).not.toMatch(
      /translate(?:3d)?\(\s*0(?:px)?\s*,\s*0(?:px)?(?:\s*,\s*0(?:px)?)?\s*\)/,
    );
    expect(transforms.at(-1)).toMatch(
      /translate(?:3d)?\(\s*0(?:px)?\s*,\s*0(?:px)?(?:\s*,\s*0(?:px)?)?\s*\)/,
    );
    expect(typeof layoutAnimation?.options).toBe("object");
    const animationOptions = layoutAnimation?.options as Readonly<
      Record<string, unknown>
    >;
    expect(animationOptions.duration).toEqual(expect.any(Number));
    expect(animationOptions.duration as number).toBeGreaterThanOrEqual(260);
    expect(animationOptions.duration as number).toBeLessThanOrEqual(300);
    expect(animationOptions.easing).toBe("cubic-bezier(0.23, 1, 0.32, 1)");
    expect(result.reducedMotionUnpinAnimationCount).toBe(0);
  }, 60_000);
});
