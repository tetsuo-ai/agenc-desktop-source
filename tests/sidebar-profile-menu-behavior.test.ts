import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

interface HarnessResult {
  readonly initial: {
    readonly expanded: string | null;
    readonly controls: string | null;
    readonly menuPresent: boolean;
  };
  readonly opened: {
    readonly expanded: string | null;
    readonly menuId: string | null;
    readonly menuLabel: string | null;
    readonly menuItems: readonly string[];
    readonly focused: string;
    readonly dialogPresent: boolean;
  };
  readonly keyboard: {
    readonly arrowDownPrevented: boolean;
    readonly focusedAfterArrowDown: string;
    readonly endPrevented: boolean;
    readonly focusedAfterEnd: string;
    readonly homePrevented: boolean;
    readonly focusedAfterHome: string;
    readonly waitingReachable: boolean;
    readonly wrappedToUpdate: boolean;
    readonly escapePrevented: boolean;
    readonly closedAfterEscape: boolean;
    readonly focusRestored: boolean;
  };
  readonly feedback: {
    readonly href: string | null;
    readonly target: string | null;
    readonly rel: string | null;
    readonly closedAfterClick: boolean;
  };
  readonly unnamed: {
    readonly items: readonly string[];
    readonly triggerName: string;
    readonly triggerLabel: string | null;
    readonly nameRowPresent: boolean;
  };
  readonly named: {
    readonly triggerName: string;
    readonly triggerTitle: string | null;
    readonly triggerLabel: string | null;
  };
  readonly afterTwoReturns: { readonly firstFocus: string; readonly telegram: boolean; readonly installs: number };
  readonly actions: readonly string[];
  readonly closedAfterActions: readonly boolean[];
  readonly telegramDialogOpen: boolean;
  readonly closedAfterOutsidePointer: boolean;
}

const repoRoot = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const electronPath = require("electron") as string;

async function runRenderedHarness(): Promise<HarnessResult> {
  const harnessDir = await mkdtemp(join(tmpdir(), "agenc-profile-menu-"));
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
          'import { SidebarProfileMenu } from "./src/renderer/src/components/SidebarProfileMenu.tsx";',
          "",
          "const actions = [];",
          "window.agenc = { openaiAuthMode: async () => \"apiKey\", providerStatus: async () => [], browserSuspend: async () => {}, telegramCapabilities: async () => ({ available: true, contractVersion: 2, multiAgent: true, providerSelection: true, accountLinking: \"local-confirmation\" }), telegramAgentsList: async () => ({ agents: [] }), pickDirectory: async () => null };",
          'const personName = "Pavel Ch";',
          'const avatarImage = "data:image/svg+xml,%3Csvg xmlns=\\"http://www.w3.org/2000/svg\\" width=\\"20\\" height=\\"20\\"/%3E";',
          "const root = createRoot(document.getElementById(\"root\"));",
          "let installs = 0;",
          "const renderName = (name, update) => flushSync(() => root.render(React.createElement(SidebarProfileMenu, {",
          "  personName: name,",
          "  avatarImage, update,",
          '  onOpenSettings: () => actions.push("settings"),',
          "})));",
          "renderName(personName);",
          "",
          "const settle = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));",
          'const trigger = () => document.querySelector(".profile-trigger");',
          'const menu = () => document.querySelector(\'[role="menu"]\');',
          'const menuItems = () => Array.from(document.querySelectorAll(\'[role="menuitem"]\'));',
          "const itemText = (element) => (element?.textContent ?? \"\").replace(/\\s+/g, \" \").trim();",
          "const press = (target, key) => {",
          "  const event = new KeyboardEvent(\"keydown\", { key, bubbles: true, cancelable: true });",
          "  target.dispatchEvent(event);",
          "  return event.defaultPrevented;",
          "};",
          "const openMenu = async () => {",
          "  trigger().click();",
          "  await settle();",
          "};",
          "const clickItem = async (label) => {",
          "  const item = menuItems().find((candidate) => itemText(candidate) === label);",
          "  if (!item) throw new Error(\"Missing menu item: \" + label);",
          "  item.click();",
          "  await settle();",
          "  return menu() === null;",
          "};",
          "",
          "window.__SIDEBAR_PROFILE_RESULT = (async () => {",
          "  const initial = {",
          "    expanded: trigger().getAttribute(\"aria-expanded\"),",
          "    controls: trigger().getAttribute(\"aria-controls\"),",
          "    menuPresent: menu() !== null,",
          "  };",
          "",
          "  await openMenu();",
          "  const opened = {",
          "    expanded: trigger().getAttribute(\"aria-expanded\"),",
          "    menuId: menu()?.id ?? null,",
          "    menuLabel: menu()?.getAttribute(\"aria-label\") ?? null,",
          "    menuItems: menuItems().map(itemText),",
          "    focused: document.activeElement?.getAttribute(\"aria-label\") ?? itemText(document.activeElement),",
          "    dialogPresent: document.querySelector(\'[role=\"dialog\"]\') !== null,",
          "  };",
          "",
          "  const arrowDownPrevented = press(document.activeElement, \"ArrowDown\");",
          "  await settle();",
          "  const focusedAfterArrowDown = itemText(document.activeElement);",
          "  const endPrevented = press(document.activeElement, \"End\");",
          "  await settle();",
          "  const focusedAfterEnd = itemText(document.activeElement);",
          "  const homePrevented = press(document.activeElement, \"Home\");",
          "  await settle();",
          "  const focusedAfterHome = document.activeElement?.getAttribute(\"aria-label\") ?? itemText(document.activeElement);",
          '  const waitingReachable = document.activeElement.matches("[aria-disabled=true]:not(:disabled)");',
          '  press(document.activeElement, "End");',
          '  press(document.activeElement, "ArrowDown");',
          '  const wrappedToUpdate = document.activeElement === menuItems()[0];',
          "  const escapePrevented = press(document.activeElement, \"Escape\");",
          "  await settle();",
          "  const keyboard = {",
          "    arrowDownPrevented,",
          "    focusedAfterArrowDown,",
          "    endPrevented,",
          "    focusedAfterEnd,",
          "    homePrevented,",
          "    focusedAfterHome, waitingReachable, wrappedToUpdate,",
          "    escapePrevented,",
          "    closedAfterEscape: menu() === null,",
          "    focusRestored: document.activeElement === trigger(),",
          "  };",
          "",
          "  const closedAfterActions = [];",
          "  await openMenu();",
          "  closedAfterActions.push(await clickItem(\"Telegram agents\"));",
          "  await settle();",
          "  const telegramDialogOpen = document.querySelector(\"dialog[open]\") !== null;",
          "  document.querySelector(\"dialog[open]\")?.dispatchEvent(new Event(\"cancel\", { cancelable: true }));",
          "  await settle();",
          "  await openMenu();",
          "  closedAfterActions.push(await clickItem(\"Settings\"));",
          "",
          "  await openMenu();",
          "  const feedbackLink = menuItems().find((candidate) => itemText(candidate) === \"Feedback\");",
          "  const feedback = {",
          "    href: feedbackLink?.getAttribute(\"href\") ?? null,",
          "    target: feedbackLink?.getAttribute(\"target\") ?? null,",
          "    rel: feedbackLink?.getAttribute(\"rel\") ?? null,",
          "    closedAfterClick: false,",
          "  };",
          "  feedbackLink.addEventListener(\"click\", (event) => event.preventDefault(), { once: true });",
          "  feedbackLink.click();",
          "  await settle();",
          "  feedback.closedAfterClick = menu() === null;",
          "",
          "  const named = {",
          '    triggerName: itemText(document.querySelector(".profile-trigger-name")),',
          '    triggerTitle: trigger().getAttribute("title"),',
          '    triggerLabel: trigger().getAttribute("aria-label"),',
          "  };",
          "",
          "  await openMenu();",
          "  document.getElementById(\"outside\").dispatchEvent(new PointerEvent(\"pointerdown\", { bubbles: true }));",
          "  await settle();",
          "  const closedAfterOutsidePointer = menu() === null;",
          "",
          "  renderName(\"\");",
          "  await settle();",
          "  await openMenu();",
          "  const unnamed = {",
          '    items: menuItems().map(itemText),',
          '    triggerName: itemText(document.querySelector(".profile-trigger-name")),',
          '    triggerLabel: trigger().getAttribute("aria-label"),',
          '    nameRowPresent: document.querySelector(".profile-menu-identity") !== null,',
          "  };",
          "",
          "  trigger().click();",
          "  await settle();",
          '  renderName(personName, { state: { status: "downloaded", availableVersion: "0.1.7", canInstall: true },',
          '    install: () => { installs++; } });',
          '  window.installCount = () => installs;',
          "  trigger().focus();",
          "  return {",
          "    initial,",
          "    opened,",
          "    keyboard,",
          "    feedback,",
          "    unnamed,",
          "    named,",
          "    actions,",
          "    closedAfterActions,",
          "    telegramDialogOpen,",
          "    closedAfterOutsidePointer,",
          "  };",
          "})();",
        ].join("\n"),
        resolveDir: repoRoot,
        sourcefile: "sidebar-profile-menu-harness.jsx",
        loader: "jsx",
      },
      bundle: true,
      format: "iife",
      platform: "browser",
      outfile: rendererPath,
      // The Telegram agents item brings the Telegram mark and the dialog's Select, whose icons are svg and png files.
      loader: { ".png": "dataurl", ".svg": "dataurl" },
      logLevel: "silent",
    });

    await writeFile(
      htmlPath,
      '<!doctype html><html><body><div id="root"></div><button id="outside">Outside</button><script src="' +
        rendererPath +
        '"></script></body></html>',
      "utf8",
    );
    await writeFile(
      mainPath,
      [
        'const { app, BrowserWindow } = require("electron");',
        "const htmlPath = process.env.SIDEBAR_PROFILE_HARNESS_HTML;",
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
        '      "window.__SIDEBAR_PROFILE_RESULT",',
        "      true,",
        "    );",
        '    window.webContents.focus();',
        '    const enter = async () => {',
        '      window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Return" });',
        '      window.webContents.sendInputEvent({ type: "char", keyCode: String.fromCharCode(13) });',
        '      window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Return" });',
        '      await new Promise(resolve => setTimeout(resolve, 100));',
        '    };',
        '    await enter();',
        '    const firstFocus = await window.webContents.executeJavaScript("document.activeElement.textContent.trim()");',
        '    await enter();',
        '    result.afterTwoReturns = { firstFocus, ...await window.webContents.executeJavaScript("({ telegram: !!document.querySelector(\'dialog[open]\'), installs: window.installCount() })") };',
        '    process.stdout.write("SIDEBAR_PROFILE_RESULT:" + JSON.stringify(result) + "\\n");',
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
              SIDEBAR_PROFILE_HARNESS_HTML: htmlPath,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let stdout = "";
        let stderr = "";
        const timeout = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error("Electron harness timed out.\n" + stderr));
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
                "Electron harness exited with " +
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

    const marker = "SIDEBAR_PROFILE_RESULT:";
    const resultLine = output.stdout
      .split("\n")
      .find((line) => line.startsWith(marker));
    if (resultLine === undefined) {
      throw new Error(
        "Electron harness returned no result.\n" +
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
describe.skipIf(process.platform === "linux")("SidebarProfileMenu rendered behavior", () => {
  it("shows the person's name once, routes its actions and supports disclosure dismissal and keyboard focus", async () => {
    const result = await runRenderedHarness();

    expect(result.initial).toEqual({
      expanded: "false",
      controls: "sidebar-profile-menu",
      menuPresent: false,
    });
    expect(result.opened).toEqual({
      expanded: "true",
      menuId: "sidebar-profile-menu",
      menuLabel: "Profile",
      menuItems: ["Check for updates", "Telegram agents", "Feedback", "Settings"],
      focused: "Telegram agents",
      dialogPresent: false,
    });
    expect(result.keyboard).toEqual({
      arrowDownPrevented: true,
      focusedAfterArrowDown: "Feedback",
      endPrevented: true,
      focusedAfterEnd: "Settings",
      homePrevented: true,
      focusedAfterHome: "Check for updates",
      waitingReachable: true,
      wrappedToUpdate: true,
      escapePrevented: true,
      closedAfterEscape: true,
      focusRestored: true,
    });
    expect(result.feedback).toEqual({
      href: "https://github.com/tetsuo-ai/agenc-desktop-source/issues",
      target: "_blank",
      rel: "noreferrer noopener",
      closedAfterClick: true,
    });
    expect(result.named).toEqual({
      triggerName: "Pavel Ch",
      triggerTitle: "Pavel Ch",
      triggerLabel: "Profile menu for Pavel Ch",
    });
    // No name set: the button says Profile; the popup never repeats a name.
    expect(result.unnamed).toEqual({
      items: ["Check for updates", "Telegram agents", "Feedback", "Settings"],
      triggerName: "Profile",
      triggerLabel: "Profile menu",
      nameRowPresent: false,
    });
    expect(result.afterTwoReturns).toEqual({ firstFocus: "Telegram agents", telegram: true, installs: 0 });
    expect(result.telegramDialogOpen).toBe(true);
    expect(result.actions).toEqual(["settings"]);
    expect(result.closedAfterActions).toEqual([true, true]);
    expect(result.closedAfterOutsidePointer).toBe(true);
  }, 20_000);
});
