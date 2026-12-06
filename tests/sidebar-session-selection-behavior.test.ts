import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

interface SelectionSnapshot {
  readonly order: readonly string[];
  readonly activeLabel: string;
  readonly rowLeftRadius: string;
  readonly mainLeftRadius: string;
  readonly rowLeft: number;
  readonly rowRight: number;
  readonly projectLeft: number;
  readonly projectRight: number;
  readonly railLeft: number;
  readonly railRight: number;
  readonly labelInset: number;
  readonly navToProjectGap: number;
}

interface DisclosureSnapshot {
  readonly open: boolean;
  readonly ariaExpanded: string | null;
  readonly ariaHidden: string | null;
  readonly order: readonly string[];
  readonly activeLabel: string | null;
}

interface TitleRevealSnapshot {
  readonly overflow: number;
  readonly labelMenuOverlap: number;
  readonly menuTargetWidth: number;
  readonly menuBackgroundColor: string;
  readonly menuBackdropFilter: string;
  readonly pulseBeforeLabel: boolean;
  readonly duringHover: number;
  readonly revealingDuringHover: boolean;
  readonly afterLeave: number;
  readonly revealingAfterLeave: boolean;
  readonly shortDuringHover: number;
  readonly shortRevealing: boolean;
  readonly nativeTooltipPresent: boolean;
  readonly reducedMotionTooltip: string | null;
  readonly reducedMotionScroll: number;
  readonly reducedMotionTooltipAfterLeave: string | null;
}

interface NavigationSnapshot {
  readonly activeLabel: string | null;
  readonly backDisabled: boolean;
  readonly forwardDisabled: boolean;
  readonly focusedControl: string | null;
}

interface HarnessResult {
  readonly initial: SelectionSnapshot;
  readonly afterSecond: SelectionSnapshot;
  readonly afterThird: SelectionSnapshot;
  readonly afterNewSession: DisclosureSnapshot;
  readonly titleReveal: TitleRevealSnapshot;
  readonly navigation: {
    readonly initial: NavigationSnapshot;
    readonly afterBack: NavigationSnapshot;
    readonly afterForward: NavigationSnapshot;
    readonly afterBranch: NavigationSnapshot;
  };
}

const repoRoot = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const electronPath = require("electron") as string;

async function runRenderedHarness(): Promise<HarnessResult> {
  const harnessDir = await mkdtemp(join(tmpdir(), "agenc-sidebar-selection-"));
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
          'import { canGoBackSessionNavigation, canGoForwardSessionNavigation, createSessionNavigationHistory, goBackSessionNavigation, goForwardSessionNavigation, visitSessionNavigation } from "./src/renderer/src/sessionNavigation.ts";',
          "",
          'Object.defineProperty(window, "agenc", { value: {',
          '  platform: "darwin", revealFolder: async () => {}, clipboardWrite: async () => {},',
          '} });',
          "window.localStorage.clear();",
          'const sessions = [',
          '  { sessionId: "session-hi", cwd: "/work/music", createdAt: "2026-01-03T00:00:00.000Z" },',
          '  { sessionId: "session-poem", cwd: "/work/music", createdAt: "2026-01-02T00:00:00.000Z" },',
          '  { sessionId: "session-joke", cwd: "/work/music", createdAt: "2026-01-01T00:00:00.000Z" },',
          '  { sessionId: "session-long", cwd: "/work/music", createdAt: "2025-12-31T00:00:00.000Z" },',
          '];',
          'const initialMeta = {',
          '  "session-hi": { title: "hi", group: "music" },',
          '  "session-poem": { title: "give a dark poem", group: "music" },',
          '  "session-joke": { title: "tell me a joke", group: "music" },',
          '  "session-long": { title: "create a repository in github from this desktop session and publish every verified change", group: "music" },',
          '};',
          'const openedAt = {',
          '  "session-poem": "2026-08-27T15:06:35.000Z",',
          '  "session-joke": "2026-08-27T15:06:36.000Z",',
          '};',
          'const noop = () => {};',
          'const baseProps = {',
          '  status: "connected", sessions,',
          '  avatarImage: "",',
          '  runningSessions: { "session-long": true }, attentionSessions: {}, knownWorkspaces: ["/work/music"],',
          '  onForkSession: noop, onOpenSettings: noop, onOpenPlugins: noop,',
          '  pluginsActive: false, onOpenProfileSettings: noop,',
          '  onTerminateSession: noop,',
          '  onNewSessionIn: noop, onToggleSidebar: noop, searchActive: false,',
          '  showWindowNavigation: true,',
          '  onOpenSearch: noop, onReconnect: noop,',
          '};',
          "",
          'function Harness() {',
          '  const [activeSessionId, setActiveSessionId] = React.useState("session-hi");',
          '  const [navigation, setNavigation] = React.useState(() => createSessionNavigationHistory("session-hi"));',
          '  const [sessionMeta, setSessionMeta] = React.useState(initialMeta);',
          '  const onMetaChange = (sessionId, patch) => setSessionMeta((current) => ({',
          '    ...current, [sessionId]: { ...current[sessionId], ...patch },',
          '  }));',
          '  const onSelectSession = (session) => {',
          '    onMetaChange(session.sessionId, {',
          '      lastOpenedAt: openedAt[session.sessionId] ?? "2026-08-27T15:06:37.000Z",',
          '    });',
          '    setActiveSessionId(session.sessionId);',
          '    setNavigation((current) => visitSessionNavigation(current, session.sessionId));',
          '  };',
          '  const onNewSession = () => {',
          '    setActiveSessionId(null);',
          '    setNavigation((current) => visitSessionNavigation(current, null));',
          '  };',
          '  const navigate = (direction) => setNavigation((current) => {',
          '    const next = direction === "back"',
          '      ? goBackSessionNavigation(current, new Set(sessions.map((session) => session.sessionId)))',
          '      : goForwardSessionNavigation(current, new Set(sessions.map((session) => session.sessionId)));',
          '    setActiveSessionId(next.current);',
          '    return next;',
          '  });',
          '  return React.createElement(Sidebar, {',
          '    ...baseProps, activeSessionId, sessionMeta, onMetaChange, onSelectSession, onNewSession,',
          '    canGoBack: canGoBackSessionNavigation(navigation, new Set(sessions.map((session) => session.sessionId))),',
          '    canGoForward: canGoForwardSessionNavigation(navigation, new Set(sessions.map((session) => session.sessionId))),',
          '    onGoBack: () => navigate("back"), onGoForward: () => navigate("forward"),',
          '  });',
          '}',
          "",
          'createRoot(document.getElementById("root")).render(React.createElement(Harness));',
          'const settle = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));',
          'const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));',
          'const waitFor = async (predicate, timeout = 3000) => {',
          '  const deadline = performance.now() + timeout;',
          '  while (!predicate()) {',
          '    if (performance.now() >= deadline) throw new Error("Timed out waiting for rendered state");',
          '    await wait(25);',
          '  }',
          '};',
          'const compactText = (element) => (element?.textContent ?? "").replace(/\\s+/g, " ").trim();',
          'const musicProject = () => Array.from(document.querySelectorAll(".project-entry")).find(',
          '  (entry) => compactText(entry.querySelector(".project-name")) === "music",',
          ');',
          'const rows = () => Array.from(',
          '  musicProject()?.querySelectorAll(".sidebar-session-list.nested .session-item") ?? [],',
          ');',
          'const rowByLabel = (label) => rows().find(',
          '  (row) => compactText(row.querySelector(".label")) === label,',
          ');',
          'const clickSession = async (label) => {',
          '  const button = rowByLabel(label)?.querySelector(".session-item-main");',
          '  if (!(button instanceof HTMLButtonElement)) throw new Error("Missing session row: " + label);',
          '  button.click();',
          '  await settle();',
          '};',
          'const clickNewSession = async () => {',
          '  const button = Array.from(document.querySelectorAll(".side-primary .side-primary-item")).find(',
          '    (candidate) => compactText(candidate) === "New session",',
          '  );',
          '  if (!(button instanceof HTMLButtonElement)) throw new Error("Missing New session button");',
          '  button.click();',
          '  await settle();',
          '};',
          'const navigationButton = (label) => document.querySelector(`[aria-label="${label}"]`);',
          'const clickNavigation = async (label) => {',
          '  const button = navigationButton(label);',
          '  if (!(button instanceof HTMLButtonElement)) throw new Error("Missing navigation control: " + label);',
          '  button.focus();',
          '  button.click();',
          '  await settle();',
          '};',
          'const navigationSnapshot = () => {',
          '  const back = navigationButton("Go back");',
          '  const forward = navigationButton("Go forward");',
          '  if (!(back instanceof HTMLButtonElement) || !(forward instanceof HTMLButtonElement)) {',
          '    throw new Error("Missing chat navigation controls");',
          '  }',
          '  const active = document.querySelector(".session-item-main[aria-current=page] .label");',
          '  return {',
          '    activeLabel: active === null ? null : compactText(active),',
          '    backDisabled: back.disabled,',
          '    forwardDisabled: forward.disabled,',
          '    focusedControl: document.activeElement?.getAttribute("aria-label") ?? null,',
          '  };',
          '};',
          'const snapshot = () => {',
          '  const project = musicProject();',
          '  const projectRow = project?.querySelector(".project-row");',
          '  const active = project?.querySelector(".session-item.active");',
          '  const main = active?.querySelector(".session-item-main");',
          '  const label = main?.querySelector(".label");',
          '  const lastPrimaryItem = document.querySelector(".side-primary-item:last-child");',
          '  if (!(projectRow instanceof HTMLElement) || !(active instanceof HTMLElement)',
          '      || !(main instanceof HTMLElement) || !(label instanceof HTMLElement)',
          '      || !(lastPrimaryItem instanceof HTMLElement)) {',
          '    throw new Error("Missing active session row");',
          '  }',
          '  const projectRect = projectRow.getBoundingClientRect();',
          '  const primaryRect = lastPrimaryItem.getBoundingClientRect();',
          '  const rowRect = active.getBoundingClientRect();',
          '  const labelRect = label.getBoundingClientRect();',
          '  const railRect = document.querySelector(".side-scroll").getBoundingClientRect();',
          '  return {',
          '    order: rows().map((row) => compactText(row.querySelector(".label"))),',
          '    activeLabel: compactText(active.querySelector(".label")),',
          '    rowLeftRadius: getComputedStyle(active).borderTopLeftRadius,',
          '    mainLeftRadius: getComputedStyle(main).borderTopLeftRadius,',
          '    rowLeft: rowRect.left, rowRight: rowRect.right,',
          '    projectLeft: projectRect.left, projectRight: projectRect.right,',
          '    railLeft: railRect.left, railRight: railRect.right,',
          '    labelInset: labelRect.left - projectRect.left,',
          '    navToProjectGap: projectRect.top - primaryRect.bottom,',
          '  };',
          '};',
          'const disclosureSnapshot = () => {',
          '  const project = musicProject();',
          '  const toggle = project?.querySelector(".project-toggle");',
          '  const panel = project?.querySelector(".project-sessions");',
          '  if (!(toggle instanceof HTMLButtonElement) || !(panel instanceof HTMLElement)) {',
          '    throw new Error("Missing music project disclosure");',
          '  }',
          '  const active = project.querySelector(".session-item.active .label");',
          '  return {',
          '    open: panel.classList.contains("open"),',
          '    ariaExpanded: toggle.getAttribute("aria-expanded"),',
          '    ariaHidden: panel.getAttribute("aria-hidden"),',
          '    order: rows().map((row) => compactText(row.querySelector(".label"))),',
          '    activeLabel: active === null ? null : compactText(active),',
          '  };',
          '};',
          'const inspectTitleReveal = async () => {',
          '  const longTitle = "create a repository in github from this desktop session and publish every verified change";',
          '  const longRow = rowByLabel(longTitle);',
          '  const shortRow = rowByLabel("hi");',
          '  const longMain = longRow?.querySelector(".session-item-main");',
          '  const longLabel = longMain?.querySelector(".label");',
          '  const menu = longRow?.querySelector(".session-menu-btn");',
          '  const pulse = longMain?.querySelector(".session-status");',
          '  const shortLabel = shortRow?.querySelector(".label");',
          '  if (!(longRow instanceof HTMLElement) || !(shortRow instanceof HTMLElement)',
          '      || !(longMain instanceof HTMLButtonElement) || !(longLabel instanceof HTMLElement)',
          '      || !(menu instanceof HTMLButtonElement) || !(pulse instanceof HTMLElement)',
          '      || !(shortLabel instanceof HTMLElement)) {',
          '    throw new Error("Missing title reveal fixtures");',
          '  }',
          '  const children = Array.from(longMain.children);',
          '  const pulseBeforeLabel = children.indexOf(pulse) < children.indexOf(longLabel);',
          '  const overflow = longLabel.scrollWidth - longLabel.clientWidth;',
          '  const labelMenuOverlap = longLabel.getBoundingClientRect().right - menu.getBoundingClientRect().left;',
          '  const menuTargetWidth = menu.getBoundingClientRect().width;',
          '  const menuStyle = getComputedStyle(menu, "::before");',
          '  const menuBackgroundColor = menuStyle.backgroundColor;',
          '  const menuBackdropFilter = menuStyle.backdropFilter;',
          '  const originalMatchMedia = window.matchMedia;',
          '  window.matchMedia = () => ({ matches: false });',
          '  longRow.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));',
          '  await waitFor(() => longLabel.scrollLeft > 0 && longRow.classList.contains("title-revealing"));',
          '  const duringHover = longLabel.scrollLeft;',
          '  const revealingDuringHover = longRow.classList.contains("title-revealing");',
          '  const nativeTooltipPresent = longMain.hasAttribute("title");',
          '  longRow.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));',
          '  await waitFor(() => longLabel.scrollLeft <= 0.5 && !longRow.classList.contains("title-revealing"));',
          '  const afterLeave = longLabel.scrollLeft;',
          '  const revealingAfterLeave = longRow.classList.contains("title-revealing");',
          '  shortRow.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));',
          '  await wait(50);',
          '  const shortDuringHover = shortLabel.scrollLeft;',
          '  const shortRevealing = shortRow.classList.contains("title-revealing");',
          '  shortRow.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));',
          '  window.matchMedia = () => ({ matches: true });',
          '  longRow.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));',
          '  await wait(50);',
          '  const reducedMotionTooltip = longMain.getAttribute("title");',
          '  const reducedMotionScroll = longLabel.scrollLeft;',
          '  longRow.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));',
          '  await wait(50);',
          '  const reducedMotionTooltipAfterLeave = longMain.getAttribute("title");',
          '  window.matchMedia = originalMatchMedia;',
          '  return {',
          '    overflow, labelMenuOverlap, menuTargetWidth, menuBackgroundColor, menuBackdropFilter,',
          '    pulseBeforeLabel, duringHover, revealingDuringHover, afterLeave,',
          '    revealingAfterLeave, shortDuringHover, shortRevealing,',
          '    nativeTooltipPresent,',
          '    reducedMotionTooltip, reducedMotionScroll, reducedMotionTooltipAfterLeave,',
          '  };',
          '};',
          "",
          'window.__SIDEBAR_SELECTION_RESULT = (async () => {',
          '  await settle();',
          '  const initial = snapshot();',
          '  const navigationInitial = navigationSnapshot();',
          '  const titleReveal = await inspectTitleReveal();',
          '  await clickSession("give a dark poem");',
          '  const afterSecond = snapshot();',
          '  await clickSession("tell me a joke");',
          '  const afterThird = snapshot();',
          '  await clickNavigation("Go back");',
          '  const navigationAfterBack = navigationSnapshot();',
          '  await clickNavigation("Go forward");',
          '  const navigationAfterForward = navigationSnapshot();',
          '  await clickNavigation("Go back");',
          '  await clickSession("hi");',
          '  const navigationAfterBranch = navigationSnapshot();',
          '  await clickNewSession();',
          '  const afterNewSession = disclosureSnapshot();',
          '  return {',
          '    initial, afterSecond, afterThird, afterNewSession, titleReveal,',
          '    navigation: {',
          '      initial: navigationInitial, afterBack: navigationAfterBack,',
          '      afterForward: navigationAfterForward, afterBranch: navigationAfterBranch,',
          '    },',
          '  };',
          '})();',
        ].join("\n"),
        resolveDir: repoRoot,
        sourcefile: "sidebar-session-selection-harness.jsx",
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
      [
        "<!doctype html><html><head>",
        '<link rel="stylesheet" href="styles.css">',
        '</head><body><div id="root"></div><script src="renderer.js"></script></body></html>',
      ].join(""),
      "utf8",
    );
    await writeFile(
      mainPath,
      [
        'const { app, BrowserWindow } = require("electron");',
        'const htmlPath = process.env.SIDEBAR_SELECTION_HARNESS_HTML;',
        'app.commandLine.appendSwitch("disable-gpu");',
        'app.whenReady().then(async () => {',
        '  const window = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false, sandbox: true } });',
        '  try {',
        '    await window.loadFile(htmlPath);',
        '    const result = await window.webContents.executeJavaScript("window.__SIDEBAR_SELECTION_RESULT", true);',
        '    process.stdout.write("SIDEBAR_SELECTION_RESULT:" + JSON.stringify(result) + "\\n");',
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
            "--headless",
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
              SIDEBAR_SELECTION_HARNESS_HTML: htmlPath,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let stdout = "";
        let stderr = "";
        const timeout = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error("Electron selection harness timed out.\n" + stderr));
        }, 15_000);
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
            reject(
              new Error(
                `Electron selection harness exited with ${String(code)}.\n${stderr}`,
              ),
            );
            return;
          }
          resolveOutput({ stdout, stderr });
        });
      },
    );

    const marker = "SIDEBAR_SELECTION_RESULT:";
    const resultLine = output.stdout
      .split("\n")
      .find((line) => line.startsWith(marker));
    if (resultLine === undefined) {
      throw new Error(
        `Electron selection harness returned no result.\n${output.stdout}\n${output.stderr}`,
      );
    }
    return JSON.parse(resultLine.slice(marker.length)) as HarnessResult;
  } finally {
    await rm(harnessDir, { recursive: true, force: true });
  }
}

// The harness drives a real Electron window with synthesized mouse/keyboard
// input, which headless Linux Electron does not deliver (no :hover/:focus
// side effects). The suite runs where input synthesis works (macOS).
describe.skipIf(process.platform === "linux")("Sidebar session selection rendered behavior", () => {
  it("keeps project rows stable and expanded across selection and New session", async () => {
    const result = await runRenderedHarness();
    const expectedOrder = ["hi", "give a dark poem", "tell me a joke"];
    const expectedOrderWithLongTitle = [
      ...expectedOrder,
      "create a repository in github from this desktop session and publish every verified change",
    ];

    expect(result.initial.order).toEqual(expectedOrderWithLongTitle);
    expect(result.initial.activeLabel).toBe("hi");
    expect(result.afterSecond.order).toEqual(expectedOrderWithLongTitle);
    expect(result.afterSecond.activeLabel).toBe("give a dark poem");
    expect(result.afterThird.order).toEqual(expectedOrderWithLongTitle);
    expect(result.afterThird.activeLabel).toBe("tell me a joke");
    expect(result.afterNewSession).toEqual({
      open: true,
      ariaExpanded: "true",
      ariaHidden: "false",
      order: expectedOrderWithLongTitle,
      activeLabel: null,
    });
    expect(result.navigation.initial).toEqual({
      activeLabel: "hi",
      backDisabled: true,
      forwardDisabled: true,
      focusedControl: null,
    });
    expect(result.navigation.afterBack).toEqual({
      activeLabel: "give a dark poem",
      backDisabled: false,
      forwardDisabled: false,
      focusedControl: "Go back",
    });
    expect(result.navigation.afterForward).toEqual({
      activeLabel: "tell me a joke",
      backDisabled: false,
      forwardDisabled: true,
      focusedControl: null,
    });
    expect(result.navigation.afterBranch).toEqual({
      activeLabel: "hi",
      backDisabled: false,
      forwardDisabled: true,
      focusedControl: "Go back",
    });

    expect(result.titleReveal.overflow).toBeGreaterThan(2);
    expect(result.titleReveal.labelMenuOverlap).toBeGreaterThan(16);
    expect(result.titleReveal.menuTargetWidth).toBe(28);
    expect(result.titleReveal.menuBackgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    expect(result.titleReveal.menuBackdropFilter).toContain("blur(10px)");
    expect(result.titleReveal.pulseBeforeLabel).toBe(true);
    expect(result.titleReveal.duringHover).toBeGreaterThan(0);
    expect(result.titleReveal.revealingDuringHover).toBe(true);
    expect(result.titleReveal.afterLeave).toBeLessThanOrEqual(0.5);
    expect(result.titleReveal.revealingAfterLeave).toBe(false);
    expect(result.titleReveal.shortDuringHover).toBe(0);
    expect(result.titleReveal.shortRevealing).toBe(false);
    expect(result.titleReveal.nativeTooltipPresent).toBe(false);
    expect(result.titleReveal.reducedMotionTooltip).toBe(
      "create a repository in github from this desktop session and publish every verified change",
    );
    expect(result.titleReveal.reducedMotionScroll).toBe(0);
    expect(result.titleReveal.reducedMotionTooltipAfterLeave).toBeNull();

    for (const snapshot of [
      result.initial,
      result.afterSecond,
      result.afterThird,
    ]) {
      // A selected row is a rectangle across the whole rail (#289), and the
      // project row keeps its 14 px inset on both sides.
      expect(snapshot.rowLeftRadius).toBe("0px");
      expect(snapshot.mainLeftRadius).toBe("0px");
      expect(Math.abs(snapshot.rowLeft - snapshot.railLeft)).toBeLessThan(0.5);
      expect(Math.abs(snapshot.rowRight - snapshot.railRight)).toBeLessThan(0.5);
      expect(Math.abs(snapshot.projectLeft - snapshot.rowLeft - 14)).toBeLessThan(0.5);
      expect(Math.abs(snapshot.rowRight - snapshot.projectRight - 14)).toBeLessThan(0.5);
      expect(snapshot.navToProjectGap).toBeGreaterThanOrEqual(28.5);
      expect(snapshot.navToProjectGap).toBeLessThanOrEqual(29.5);
      // From the project row's edge: row padding (8) + status ring (8) +
      // gap (10). The glyph column is the only indent a title gets.
      expect(snapshot.labelInset).toBeGreaterThanOrEqual(25.5);
      expect(snapshot.labelInset).toBeLessThan(31);
    }
  }, 20_000);
});
