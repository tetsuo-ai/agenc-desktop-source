import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

type MenuKind = "project" | "session";

interface MenuItemResult {
  readonly text: string;
  readonly role: string | null;
  readonly checked: string | null;
}

interface MenuBehaviorResult {
  readonly menuRole: string | null;
  readonly menuLabel: string | null;
  readonly items: readonly MenuItemResult[];
  readonly initialFocus: string;
  readonly focusAfterCallbackRerender: string;
  readonly escapePrevented: boolean;
  readonly closedAfterEscape: boolean;
  readonly focusRestoredAfterEscape: boolean;
  readonly escapeCloseRevision: number | null;
  readonly closedAfterOutsideMouseDown: boolean;
  readonly openBeforeSecondTriggerClick: boolean;
  readonly closedAfterSecondTriggerClick: boolean;
}

interface HarnessResult {
  readonly project: MenuBehaviorResult;
  readonly session: MenuBehaviorResult;
}

const repoRoot = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const electronPath = require("electron") as string;

async function runRenderedHarness(): Promise<HarnessResult> {
  const harnessDir = await mkdtemp(join(tmpdir(), "agenc-action-menus-"));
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
          'import { PROJECT_MENU_ID, ProjectMenu } from "./src/renderer/src/components/ProjectMenu.tsx";',
          'import { SESSION_MENU_ID, SessionMenu } from "./src/renderer/src/components/SessionMenu.tsx";',
          "",
          "const controls = {};",
          "const closeRevisions = { project: [], session: [] };",
          "window.agenc = {",
          "  revealFolder: async () => {},",
          "  clipboardWrite: async () => {},",
          "};",
          "",
          "function ProjectHarness() {",
          "  const [open, setOpen] = React.useState(false);",
          "  const [revision, setRevision] = React.useState(0);",
          "  const triggerRef = React.useRef(null);",
          "  controls.projectRerender = () => setRevision((value) => value + 1);",
          "  return React.createElement(React.Fragment, null,",
          "    React.createElement(\"button\", {",
          "      id: \"project-trigger\",",
          "      ref: triggerRef,",
          "      type: \"button\",",
          "      \"aria-haspopup\": \"menu\",",
          "      \"aria-expanded\": open,",
          "      \"aria-controls\": open ? PROJECT_MENU_ID : undefined,",
          "      onClick: () => setOpen((value) => !value),",
          "    }, \"Project options\"),",
          "    open ? React.createElement(ProjectMenu, {",
          "      name: \"Desktop\",",
          "      cwd: \"/tmp/desktop\",",
          "      pinned: false,",
          "      anchor: { top: 24, left: 24 },",
          "      trigger: triggerRef.current,",
          "      onTogglePinned: () => {},",
          "      onNewSession: () => {},",
          "      onClose: () => {",
          "        closeRevisions.project.push(revision);",
          "        setOpen(false);",
          "      },",
          "    }) : null,",
          "  );",
          "}",
          "",
          "function SessionHarness() {",
          "  const [open, setOpen] = React.useState(false);",
          "  const [revision, setRevision] = React.useState(0);",
          "  const triggerRef = React.useRef(null);",
          "  controls.sessionRerender = () => setRevision((value) => value + 1);",
          "  return React.createElement(React.Fragment, null,",
          "    React.createElement(\"button\", {",
          "      id: \"session-trigger\",",
          "      ref: triggerRef,",
          "      type: \"button\",",
          "      \"aria-haspopup\": \"menu\",",
          "      \"aria-expanded\": open,",
          "      \"aria-controls\": open ? SESSION_MENU_ID : undefined,",
          "      onClick: () => setOpen((value) => !value),",
          "    }, \"Session options\"),",
          "    open ? React.createElement(SessionMenu, {",
          "      session: { sessionId: \"session-1\", cwd: \"/tmp/desktop\" },",
          "      meta: { title: \"Desktop review\" },",
          "      anchor: { top: 24, left: 180 },",
          "      trigger: triggerRef.current,",
          "      onMetaChange: () => {},",
          "      onForkSession: () => {},",
          "      onTerminateSession: () => {},",
          "      onMove: () => {},",
          "      onClose: () => {",
          "        closeRevisions.session.push(revision);",
          "        setOpen(false);",
          "      },",
          "    }) : null,",
          "  );",
          "}",
          "",
          "flushSync(() => {",
          "  createRoot(document.getElementById(\"project-root\")).render(React.createElement(ProjectHarness));",
          "  createRoot(document.getElementById(\"session-root\")).render(React.createElement(SessionHarness));",
          "});",
          "",
          "const settle = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));",
          "const text = (element) => (element?.textContent ?? \"\").replace(/\\s+/g, \" \" ).trim();",
          "const trigger = (kind) => document.getElementById(kind + \"-trigger\");",
          "const menu = (kind) => kind === \"project\"",
          "  ? document.getElementById(PROJECT_MENU_ID)",
          "  : document.getElementById(SESSION_MENU_ID);",
          "const items = (kind) => Array.from(menu(kind)?.querySelectorAll('[role=\"menuitem\"], [role=\"menuitemcheckbox\"]') ?? []);",
          "const pressEscape = () => {",
          "  const event = new KeyboardEvent(\"keydown\", { key: \"Escape\", bubbles: true, cancelable: true });",
          "  window.dispatchEvent(event);",
          "  return event.defaultPrevented;",
          "};",
          "const open = async (kind) => {",
          "  const button = trigger(kind);",
          "  button.focus();",
          "  button.click();",
          "  await settle();",
          "};",
          "const realTriggerClick = async (kind) => {",
          "  const button = trigger(kind);",
          "  button.focus();",
          "  button.dispatchEvent(new MouseEvent(\"mousedown\", { bubbles: true, cancelable: true }));",
          "  button.dispatchEvent(new MouseEvent(\"mouseup\", { bubbles: true, cancelable: true }));",
          "  button.click();",
          "  await settle();",
          "};",
          "",
          "async function inspect(kind) {",
          "  await open(kind);",
          "  const openedMenu = menu(kind);",
          "  if (!openedMenu) throw new Error(\"Menu did not open: \" + kind);",
          "  const openedItems = items(kind);",
          "  const initialFocus = text(document.activeElement);",
          "  const itemResults = openedItems.map((item) => ({",
          "    text: text(item),",
          "    role: item.getAttribute(\"role\"),",
          "    checked: item.getAttribute(\"aria-checked\"),",
          "  }));",
          "",
          "  controls[kind + \"Rerender\"]();",
          "  await settle();",
          "  const focusAfterCallbackRerender = text(document.activeElement);",
          "  const escapePrevented = pressEscape();",
          "  await settle();",
          "  const closedAfterEscape = menu(kind) === null;",
          "  const focusRestoredAfterEscape = document.activeElement === trigger(kind);",
          "  const escapeCloseRevision = closeRevisions[kind].at(-1) ?? null;",
          "",
          "  await open(kind);",
          "  document.getElementById(\"outside\").dispatchEvent(",
          "    new MouseEvent(\"mousedown\", { bubbles: true, cancelable: true }),",
          "  );",
          "  await settle();",
          "  const closedAfterOutsideMouseDown = menu(kind) === null;",
          "",
          "  await open(kind);",
          "  const openBeforeSecondTriggerClick = menu(kind) !== null;",
          "  await realTriggerClick(kind);",
          "  const closedAfterSecondTriggerClick = menu(kind) === null;",
          "",
          "  return {",
          "    menuRole: openedMenu.getAttribute(\"role\"),",
          "    menuLabel: openedMenu.getAttribute(\"aria-label\"),",
          "    items: itemResults,",
          "    initialFocus,",
          "    focusAfterCallbackRerender,",
          "    escapePrevented,",
          "    closedAfterEscape,",
          "    focusRestoredAfterEscape,",
          "    escapeCloseRevision,",
          "    closedAfterOutsideMouseDown,",
          "    openBeforeSecondTriggerClick,",
          "    closedAfterSecondTriggerClick,",
          "  };",
          "}",
          "",
          "window.__SIDEBAR_ACTION_MENUS_RESULT = (async () => ({",
          "  project: await inspect(\"project\"),",
          "  session: await inspect(\"session\"),",
          "}))();",
        ].join("\n"),
        resolveDir: repoRoot,
        sourcefile: "sidebar-action-menus-harness.jsx",
        loader: "jsx",
      },
      bundle: true,
      format: "iife",
      platform: "browser",
      outfile: rendererPath,
      logLevel: "silent",
    });

    await writeFile(
      htmlPath,
      '<!doctype html><html><body><div id="project-root"></div><div id="session-root"></div><button id="outside">Outside</button><script src="' +
        rendererPath +
        '"></script></body></html>',
      "utf8",
    );
    await writeFile(
      mainPath,
      [
        'const { app, BrowserWindow } = require("electron");',
        "const htmlPath = process.env.SIDEBAR_ACTION_MENUS_HARNESS_HTML;",
        "",
        'app.commandLine.appendSwitch("disable-gpu");',
        "app.whenReady().then(async () => {",
        "  const window = new BrowserWindow({",
        "    show: false,",
        "    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },",
        "  });",
        "  try {",
        "    await window.loadFile(htmlPath);",
        "    const result = await window.webContents.executeJavaScript(",
        '      "window.__SIDEBAR_ACTION_MENUS_RESULT",',
        "      true,",
        "    );",
        '    process.stdout.write("SIDEBAR_ACTION_MENUS_RESULT:" + JSON.stringify(result) + "\\n");',
        "    app.quit();",
        "  } catch (error) {",
        '    process.stderr.write(String(error && error.stack ? error.stack : error) + "\\n");',
        "    app.exit(1);",
        "  }",
        "});",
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
              SIDEBAR_ACTION_MENUS_HARNESS_HTML: htmlPath,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let stdout = "";
        let stderr = "";
        const timeout = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error("Electron action-menu harness timed out.\n" + stderr));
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
                "Electron action-menu harness exited with " +
                  String(code) +
                  ".\n" +
                  stderr,
              ),
            );
            return;
          }
          resolveOutput({ stdout, stderr });
        });
      },
    );

    const marker = "SIDEBAR_ACTION_MENUS_RESULT:";
    const resultLine = output.stdout
      .split("\n")
      .find((line) => line.startsWith(marker));
    if (resultLine === undefined) {
      throw new Error(
        "Electron action-menu harness returned no result.\n" +
          output.stdout +
          "\n" +
          output.stderr,
      );
    }
    return JSON.parse(resultLine.slice(marker.length)) as HarnessResult;
  } finally {
    await rm(harnessDir, { recursive: true, force: true });
  }
}

// Real-input Electron harness; headless Linux delivers no synthesized
// hover/focus side effects, so it hangs waiting on them. Runs on macOS.
describe.skipIf(process.platform === "linux")("rendered project and session action menus", () => {
  it("preserves menu semantics, dismissal, and trigger focus across callback rerenders", async () => {
    const result = await runRenderedHarness();

    expect(result.project.menuRole).toBe("menu");
    expect(result.project.menuLabel).toBe("Project options for Desktop");
    expect(result.project.items).toEqual([
      { text: "New session", role: "menuitem", checked: null },
      { text: "Show in file manager", role: "menuitem", checked: null },
      { text: "Copy path", role: "menuitem", checked: null },
    ]);
    expect(result.project.initialFocus).toBe("New session");
    expect(result.project.focusAfterCallbackRerender).toBe("New session");

    expect(result.session.menuRole).toBe("menu");
    expect(result.session.menuLabel).toBe("Session options for Desktop review");
    expect(result.session.items).toEqual([
      { text: "Pin session", role: "menuitemcheckbox", checked: "false" },
      { text: "Rename…", role: "menuitem", checked: null },
      { text: "Open in file manager", role: "menuitem", checked: null },
      { text: "Move up", role: "menuitem", checked: null },
      { text: "Move down", role: "menuitem", checked: null },
      { text: "Move to group…", role: "menuitem", checked: null },
      { text: "New session", role: "menuitem", checked: null },
      { text: "Archive", role: "menuitem", checked: null },
      { text: "Delete", role: "menuitem", checked: null },
    ]);
    expect(result.session.initialFocus).toBe("Pin session");
    expect(result.session.focusAfterCallbackRerender).toBe("Pin session");

    const interactionSummary = (menuResult: MenuBehaviorResult) => ({
      escapePrevented: menuResult.escapePrevented,
      closedAfterEscape: menuResult.closedAfterEscape,
      focusRestoredAfterEscape: menuResult.focusRestoredAfterEscape,
      escapeCloseRevision: menuResult.escapeCloseRevision,
      closedAfterOutsideMouseDown: menuResult.closedAfterOutsideMouseDown,
      openBeforeSecondTriggerClick: menuResult.openBeforeSecondTriggerClick,
      closedAfterSecondTriggerClick: menuResult.closedAfterSecondTriggerClick,
    });
    const expectedInteractions = {
      escapePrevented: true,
      closedAfterEscape: true,
      focusRestoredAfterEscape: true,
      escapeCloseRevision: 1,
      closedAfterOutsideMouseDown: true,
      openBeforeSecondTriggerClick: true,
      closedAfterSecondTriggerClick: true,
    };

    expect({
      project: interactionSummary(result.project),
      session: interactionSummary(result.session),
    }).toEqual({
      project: expectedInteractions,
      session: expectedInteractions,
    });
  }, 20_000);
});
