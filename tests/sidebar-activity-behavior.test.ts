import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

interface HarnessResult {
  readonly initial: {
    readonly disabled: boolean;
    readonly expanded: string | null;
    readonly panelPresent: boolean;
  };
  readonly empty: {
    readonly expanded: string | null;
    readonly panelLabel: string | null;
    readonly text: string;
  };
  readonly layeredEscape: {
    readonly prevented: boolean;
    readonly menuClosed: boolean;
    readonly activityStayedOpen: boolean;
    readonly profileFocusRestored: boolean;
  };
  readonly toggleClosed: boolean;
  readonly keyboard: {
    readonly prevented: boolean;
    readonly closed: boolean;
    readonly focusRestored: boolean;
  };
  readonly populated: {
    readonly headings: readonly string[];
    readonly labels: readonly string[];
    readonly searchGlyphWidth: number;
    readonly activityGlyphWidth: number;
  };
  readonly searchSelection: {
    readonly searchActive: boolean;
    readonly searchPressed: string | null;
    readonly activityActive: boolean;
    readonly activityPressed: string | null;
    readonly activityPanelPresent: boolean;
  };
  readonly selected: readonly string[];
  readonly closedAfterSelection: boolean;
}

const repoRoot = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const electronPath = require("electron") as string;

async function runRenderedHarness(): Promise<HarnessResult> {
  const harnessDir = await mkdtemp(join(tmpdir(), "agenc-sidebar-activity-"));
  const rendererPath = join(harnessDir, "renderer.js");
  const htmlPath = join(harnessDir, "index.html");
  const mainPath = join(harnessDir, "main.cjs");
  const profilePath = join(harnessDir, "profile");

  try {
    await build({
      stdin: {
        contents: [
          'import React from "react";',
          'import { createRoot } from "react-dom/client";',
          'import { flushSync } from "react-dom";',
          'import { Sidebar } from "./src/renderer/src/components/Sidebar.tsx";',
          "",
          'Object.defineProperty(window, "agenc", { value: { platform: "darwin" } });',
          "const selected = [];",
          'const sessions = [',
          '  { sessionId: "input", cwd: "/work/input", createdAt: "2026-01-03" },',
          '  { sessionId: "running", cwd: "/work/running", createdAt: "2026-01-02" },',
          '  { sessionId: "done", cwd: "/work/done", createdAt: "2026-01-01" },',
          '  { sessionId: "today", cwd: "/work/today", lastActiveAt: new Date().toISOString() },',
          '  { sessionId: "yesterday", cwd: "/managed/scratch", lastActiveAt: (() => { const date = new Date(); date.setDate(date.getDate() - 1); return date.toISOString(); })() },',
          '];',
          'const sessionMeta = {',
          '  input: { title: "Needs review" },',
          '  running: { title: "Building release" },',
          '  done: { title: "Finished task" },',
          '  today: { title: "Today task" },',
          '  yesterday: { title: "Yesterday chat", projectless: true },',
          '};',
          'const noop = () => {};',
          'const baseProps = {',
          '  status: "connected", activeSessionId: null,',
          '  avatarImage: "",',
          '  knownWorkspaces: [], onMetaChange: noop, onForkSession: noop,',
          '  onOpenSettings: noop, onOpenPlugins: noop, pluginsActive: false,',
          '  onOpenProfileSettings: noop,',
          '  onTerminateSession: noop, onNewSession: noop, onNewSessionIn: noop,',
          '  onToggleSidebar: noop, searchActive: false, onOpenSearch: noop, onReconnect: noop,',
          '  onSelectSession: (session) => selected.push(session.sessionId),',
          '};',
          'const root = createRoot(document.getElementById("root"));',
          'const renderSidebar = (overrides) => flushSync(() => root.render(',
          '  React.createElement(Sidebar, { ...baseProps, ...overrides })',
          '));',
          'const settle = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));',
          'const activityButton = () => document.querySelector(".activity-button");',
          'const searchButton = () => document.querySelector(".search-button");',
          'const activityPanel = () => document.getElementById("sidebar-activity-panel");',
          'const compactText = (element) => (element?.textContent ?? "").replace(/\\s+/g, " ").trim();',
          '',
          'window.__SIDEBAR_ACTIVITY_RESULT = (async () => {',
          '  renderSidebar({ sessions: [], sessionMeta: {}, runningSessions: {}, attentionSessions: {} });',
          '  const initial = {',
          '    disabled: activityButton().disabled,',
          '    expanded: activityButton().getAttribute("aria-expanded"),',
          '    panelPresent: activityPanel() !== null,',
          '  };',
          '  activityButton().click();',
          '  await settle();',
          '  const empty = {',
          '    expanded: activityButton().getAttribute("aria-expanded"),',
          '    panelLabel: activityPanel()?.getAttribute("aria-label") ?? null,',
          '    text: compactText(activityPanel()),',
          '  };',
          '  const profileTrigger = document.querySelector(".profile-trigger");',
          '  profileTrigger.click();',
          '  await settle();',
          '  const layeredEvent = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });',
          '  window.dispatchEvent(layeredEvent);',
          '  await settle();',
          '  const layeredEscape = {',
          '    prevented: layeredEvent.defaultPrevented,',
          '    menuClosed: document.querySelector(\'[role="menu"]\') === null,',
          '    activityStayedOpen: activityPanel() !== null,',
          '    profileFocusRestored: document.activeElement === profileTrigger,',
          '  };',
          '  activityButton().click();',
          '  await settle();',
          '  const toggleClosed = activityPanel() === null;',
          '',
          '  activityButton().focus();',
          '  activityButton().click();',
          '  await settle();',
          '  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });',
          '  window.dispatchEvent(escape);',
          '  await settle();',
          '  const keyboard = {',
          '    prevented: escape.defaultPrevented,',
          '    closed: activityPanel() === null,',
          '    focusRestored: document.activeElement === activityButton(),',
          '  };',
          '  activityButton().click();',
          '  await settle();',
          '  renderSidebar({',
          '    sessions: [], sessionMeta: {}, runningSessions: {}, attentionSessions: {},',
          '    searchActive: true,',
          '  });',
          '  await settle();',
          '  const searchSelection = {',
          '    searchActive: searchButton().classList.contains("active"),',
          '    searchPressed: searchButton().getAttribute("aria-pressed"),',
          '    activityActive: activityButton().classList.contains("active"),',
          '    activityPressed: activityButton().getAttribute("aria-pressed"),',
          '    activityPanelPresent: activityPanel() !== null,',
          '  };',
          '',
          '  renderSidebar({',
          '    sessions, sessionMeta,',
          '    runningSessions: { running: true },',
          '    attentionSessions: { input: "input", done: "done" },',
          '    searchActive: false,',
          '  });',
          '  activityButton().click();',
          '  await settle();',
          '  const rows = Array.from(document.querySelectorAll(".sidebar-activity-item"));',
          '  const icons = Array.from(document.querySelectorAll(".side-header-actions .side-icon-button > svg"));',
          '  const populated = {',
          '    headings: Array.from(document.querySelectorAll(".sidebar-activity-group > h2")).map(compactText),',
          '    labels: rows.map(compactText),',
          '    searchGlyphWidth: icons[0].getBBox().width,',
          '    activityGlyphWidth: icons[1].getBBox().width,',
          '  };',
          '  rows[1].click();',
          '  await settle();',
          '  return {',
          '    initial, empty, layeredEscape, toggleClosed, keyboard, searchSelection, populated, selected,',
          '    closedAfterSelection: activityPanel() === null,',
          '  };',
          '})();',
        ].join("\n"),
        resolveDir: repoRoot,
        sourcefile: "sidebar-activity-harness.jsx",
        loader: "jsx",
      },
      bundle: true,
      format: "iife",
      platform: "browser",
      outfile: rendererPath,
      loader: { ".png": "dataurl", ".svg": "dataurl" },
      logLevel: "silent",
    });

    await writeFile(
      htmlPath,
      '<!doctype html><html><body><div id="root"></div><script src="' +
        rendererPath +
        '"></script></body></html>',
      "utf8",
    );
    await writeFile(
      mainPath,
      [
        'const { app, BrowserWindow } = require("electron");',
        'const htmlPath = process.env.SIDEBAR_ACTIVITY_HARNESS_HTML;',
        'app.commandLine.appendSwitch("disable-gpu");',
        'app.whenReady().then(async () => {',
        '  const window = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });',
        '  try {',
        '    await window.loadFile(htmlPath);',
        '    const result = await window.webContents.executeJavaScript("window.__SIDEBAR_ACTIVITY_RESULT", true);',
        '    process.stdout.write("SIDEBAR_ACTIVITY_RESULT:" + JSON.stringify(result) + "\\n");',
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
              SIDEBAR_ACTIVITY_HARNESS_HTML: htmlPath,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let stdout = "";
        let stderr = "";
        const timeout = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error("Electron activity harness timed out.\n" + stderr));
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
            reject(new Error(`Electron activity harness exited with ${String(code)}.\n${stderr}`));
            return;
          }
          resolveOutput({ stdout, stderr });
        });
      },
    );

    const marker = "SIDEBAR_ACTIVITY_RESULT:";
    const resultLine = output.stdout
      .split("\n")
      .find((line) => line.startsWith(marker));
    if (resultLine === undefined) {
      throw new Error(`Electron activity harness returned no result.\n${output.stdout}\n${output.stderr}`);
    }
    return JSON.parse(resultLine.slice(marker.length)) as HarnessResult;
  } finally {
    await rm(harnessDir, { recursive: true, force: true });
  }
}

// Real-input Electron harness; headless Linux delivers no synthesized
// hover/focus side effects, so it hangs waiting on them. Runs on macOS.
describe.skipIf(process.platform === "linux")("Sidebar Activity rendered behavior", () => {
  it("opens in the rail, reports work, navigates, and closes accessibly", async () => {
    const result = await runRenderedHarness();

    expect(result.initial).toEqual({
      disabled: false,
      expanded: "false",
      panelPresent: false,
    });
    expect(result.empty).toEqual({
      expanded: "true",
      panelLabel: "Activity",
      text: "No new activitySessions waiting for you will appear here.",
    });
    expect(result.layeredEscape).toEqual({
      prevented: true,
      menuClosed: true,
      activityStayedOpen: true,
      profileFocusRestored: true,
    });
    expect(result.toggleClosed).toBe(true);
    expect(result.keyboard).toEqual({
      prevented: true,
      closed: true,
      focusRestored: true,
    });
    expect(result.searchSelection).toEqual({
      searchActive: true,
      searchPressed: "true",
      activityActive: false,
      activityPressed: "false",
      activityPanelPresent: false,
    });
    expect(result.populated.labels).toEqual([
      "Needs reviewinputNeeds your input",
      "Building releaserunningWorking now",
      "Finished taskdoneFinished while you were away",
      "Today tasktoday",
      "Yesterday chatChat",
    ]);
    expect(result.populated.headings).toEqual([
      "Priority",
      "Today",
      "Yesterday",
    ]);
    expect(
      Math.abs(
        result.populated.searchGlyphWidth -
          result.populated.activityGlyphWidth,
      ),
    ).toBeLessThanOrEqual(1.5);
    expect(result.selected).toEqual(["running"]);
    expect(result.closedAfterSelection).toBe(true);
  }, 20_000);
});
