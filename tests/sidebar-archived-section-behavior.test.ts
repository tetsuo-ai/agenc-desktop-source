/**
 * Once a session is archived and the user navigates away, today it can
 * never be reached again: the sidebar hides it, search excludes it, and the
 * only Unarchive entry point lives inside the session's own menu. This
 * harness renders the real Sidebar component and drives it like a user
 * would, to prove the new Archived disclosure makes archived sessions
 * reachable again: hidden with nothing archived, shown with a count once
 * something is, collapsed by default, and its rows open like any other.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

interface HarnessResult {
  readonly beforeArchiving: { readonly sectionPresent: boolean };
  readonly collapsedByDefault: {
    readonly sectionPresent: boolean;
    readonly ariaExpanded: string | null;
    readonly ariaHidden: string | null;
    readonly count: string;
    readonly label: string;
  };
  readonly expanded: {
    readonly ariaExpanded: string | null;
    readonly ariaHidden: string | null;
    readonly order: readonly string[];
    readonly tags: readonly string[];
  };
  readonly selected: readonly string[];
  readonly menuItems: readonly string[];
}

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

async function runHarness(): Promise<HarnessResult> {
  const directory = await mkdtemp(join(tmpdir(), "agenc-sidebar-archived-"));
  const mainPath = join(directory, "main.cjs");
  try {
    await build({
      stdin: {
        contents: `
          import React from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { Sidebar } from "./src/renderer/src/components/Sidebar.tsx";
          import { SESSION_MENU_ID } from "./src/renderer/src/components/SessionMenu.tsx";
          import "./src/renderer/styles.css";

          Object.defineProperty(window, "agenc", { value: {
            platform: "darwin", revealFolder: async () => {}, clipboardWrite: async () => {},
          } });
          localStorage.clear();

          const sessions = [
            { sessionId: "keep-1", cwd: "/work/proj", createdAt: "2026-01-05T00:00:00.000Z" },
          ];
          const archivedOlder = { sessionId: "arch-1", cwd: "/work/proj", createdAt: "2026-01-01T00:00:00.000Z" };
          const archivedNewer = { sessionId: "arch-2", cwd: "/work/proj", createdAt: "2026-01-02T00:00:00.000Z" };
          const sessionMeta = {
            "keep-1": { title: "Kept chat" },
            "arch-1": { title: "Older archived chat", archived: true, lastOpenedAt: "2026-01-01T10:00:00.000Z" },
            "arch-2": { title: "Newer archived chat", archived: true, lastOpenedAt: "2026-01-03T10:00:00.000Z" },
          };
          const selected = [];
          const noop = () => {};
          const baseProps = {
            status: "connected", activeSessionId: null, sessions, sessionMeta,
            knownWorkspaces: ["/work/proj"], runningSessions: {}, attentionSessions: {},
            avatarImage: "",
            onSelectSession: (session) => selected.push(session.sessionId),
            onMetaChange: noop, onForkSession: noop,
            onOpenSettings: noop, onOpenPlugins: noop, pluginsActive: false,
            onOpenProfileSettings: noop,
            onTerminateSession: noop, onNewSession: noop,
            onNewSessionIn: noop, onProjectFocused: noop,
            onToggleSidebar: noop, searchActive: false, onOpenSearch: noop, onReconnect: noop,
          };

          const root = createRoot(document.getElementById("root"));
          const settle = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const compact = (el) => (el?.textContent ?? "").replace(/\\s+/g, " ").trim();

          window.__ARCHIVED_RESULT = (async () => {
            await document.fonts.ready;

            // Nothing archived yet: the entry does not exist at all.
            flushSync(() => root.render(React.createElement(Sidebar, { ...baseProps, archivedSessions: [] })));
            await settle();
            const beforeArchiving = { sectionPresent: document.querySelector(".archived-section") !== null };

            // Two archived sessions: the entry appears, collapsed, with a count.
            flushSync(() => root.render(React.createElement(Sidebar, {
              ...baseProps, archivedSessions: [archivedOlder, archivedNewer],
            })));
            await settle();
            const toggle = document.querySelector(".archived-toggle");
            const panel = document.querySelector(".archived-panel");
            const collapsedByDefault = {
              sectionPresent: document.querySelector(".archived-section") !== null,
              ariaExpanded: toggle.getAttribute("aria-expanded"),
              ariaHidden: panel.getAttribute("aria-hidden"),
              inert: panel.hasAttribute("inert"),
              count: compact(toggle.querySelector(".sidebar-section-count")),
              label: compact(toggle),
            };

            // Expand it.
            toggle.click();
            await settle();
            const rows = () => Array.from(document.querySelectorAll(".archived-section .session-item"));
            const expanded = {
              ariaExpanded: toggle.getAttribute("aria-expanded"),
              ariaHidden: panel.getAttribute("aria-hidden"),
              inert: panel.hasAttribute("inert"),
              order: rows().map((row) => compact(row.querySelector(".label"))),
              tags: rows().map((row) => compact(row.querySelector(".archived-tag"))),
            };

            // Open the newer archived row: it should behave like any session row.
            const newerRow = rows().find((row) => compact(row.querySelector(".label")) === "Newer archived chat");
            newerRow.querySelector(".session-item-main").click();
            await settle();

            // Its menu still offers Unarchive (the only entry point today), reached
            // from the new list instead of only from wherever the row used to live.
            newerRow.querySelector(".session-menu-btn").click();
            await settle();
            const menu = document.getElementById(SESSION_MENU_ID);
            const menuItems = Array.from(
              menu.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]'),
            ).map(compact);

            return { beforeArchiving, collapsedByDefault, expanded, selected, menuItems };
          })();
        `,
        resolveDir: repoRoot,
        sourcefile: "sidebar-archived-harness.jsx",
        loader: "jsx",
      },
      bundle: true,
      format: "iife",
      platform: "browser",
      outfile: join(directory, "renderer.js"),
      loader: { ".png": "dataurl", ".svg": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl" },
      logLevel: "silent",
    });
    await writeFile(
      join(directory, "index.html"),
      '<!doctype html><html><head><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>',
    );
    await writeFile(mainPath, `
      const { app, BrowserWindow } = require("electron");
      app.setPath("userData", ${JSON.stringify(join(directory, "profile"))});
      app.commandLine.appendSwitch("disable-gpu");
      app.whenReady().then(async () => {
        const window = new BrowserWindow({ show: false, width: 360, height: 900,
          webPreferences: { offscreen: true, backgroundThrottling: false,
            contextIsolation: true, nodeIntegration: false, sandbox: true } });
        window.webContents.session.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
          (_request, callback) => callback({ cancel: true }));
        try {
          await window.loadFile(${JSON.stringify(join(directory, "index.html"))});
          const result = await window.webContents.executeJavaScript("window.__ARCHIVED_RESULT", true);
          process.stdout.write("SIDEBAR_ARCHIVED_RESULT:" + JSON.stringify(result) + "\\n");
          app.quit();
        } catch (error) {
          process.stderr.write(String(error.stack || error) + "\\n");
          app.exit(1);
        }
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, ["--headless", "--disable-gpu", mainPath], {
        cwd: directory,
        env: { PATH: process.env.PATH, TMPDIR: directory, ELECTRON_DISABLE_SECURITY_WARNINGS: "true" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      const timeout = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error("Sidebar archived harness timed out.\n" + stderr));
      }, 15_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
      child.on("error", (error) => { clearTimeout(timeout); reject(error); });
      child.on("close", (code) => {
        clearTimeout(timeout);
        if (code !== 0) reject(new Error("Sidebar archived harness exited " + String(code) + "\n" + stderr));
        else resolveOutput(stdout);
      });
    });
    const marker = "SIDEBAR_ARCHIVED_RESULT:";
    const result = output.split("\n").find((line) => line.startsWith(marker));
    if (result === undefined) throw new Error("No sidebar archived result.\n" + output);
    return JSON.parse(result.slice(marker.length)) as HarnessResult;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform === "linux")("Sidebar Archived section rendered behavior", () => {
  it("stays out of the way with nothing archived, then lists and reopens archived sessions once there are some", async () => {
    const result = await runHarness();

    expect(result.beforeArchiving.sectionPresent).toBe(false);

    expect(result.collapsedByDefault.sectionPresent).toBe(true);
    expect(result.collapsedByDefault.ariaExpanded).toBe("false");
    expect(result.collapsedByDefault.ariaHidden).toBe("true");
    // Out of the tab order at once, not only after the closing transition.
    expect(result.collapsedByDefault.inert).toBe(true);
    expect(result.collapsedByDefault.count).toBe("2");
    expect(result.collapsedByDefault.label).toContain("Archived");

    expect(result.expanded.ariaExpanded).toBe("true");
    expect(result.expanded.ariaHidden).toBe("false");
    expect(result.expanded.inert).toBe(false);
    // Most recently opened archived session first, same convention as Recents.
    expect(result.expanded.order).toEqual([
      "Newer archived chat",
      "Older archived chat",
    ]);
    expect(result.expanded.tags).toEqual(["Archived", "Archived"]);

    expect(result.selected).toEqual(["arch-2"]);
    expect(result.menuItems.some((item) => item === "Unarchive")).toBe(true);
    expect(result.menuItems.some((item) => item === "Archive")).toBe(false);
  }, 20_000);
});
