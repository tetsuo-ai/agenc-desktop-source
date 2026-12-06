import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

interface DisclosureSnapshot {
  readonly label: string;
  readonly rows: number;
  readonly expanded: string | null;
  readonly fontFamily: string;
  readonly parentFontFamily: string;
  readonly fontSize: string;
  readonly fontWeight: string;
  readonly lineHeight: string;
  readonly whiteSpace: string;
  readonly numeric: string;
  readonly height: number;
  readonly textLines: number;
  readonly overflow: number;
}

interface ThemeResult {
  readonly theme: string;
  readonly project: readonly DisclosureSnapshot[];
  readonly recents: readonly DisclosureSnapshot[];
  readonly duplicateProjects: readonly {
    readonly text: string;
    readonly title: string;
    readonly hintCount: number;
    readonly chevronCount: number;
    readonly addVisible: boolean;
    readonly expanded: readonly (string | null)[];
    readonly otherExpanded: string | null;
    readonly newSessionCwd: string;
    readonly copiedPath: string;
  }[];
}

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

async function runHarness(): Promise<readonly ThemeResult[]> {
  const directory = await mkdtemp(join(tmpdir(), "agenc-sidebar-disclosure-"));
  const mainPath = join(directory, "main.cjs");
  try {
    await build({
      stdin: {
        contents: `
          import React from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { Sidebar } from "./src/renderer/src/components/Sidebar.tsx";
          import "./src/renderer/styles.css";
          const copiedPaths = [];
          const newSessionPaths = [];
          Object.defineProperty(window, "agenc", { value: {
            platform: "darwin", clipboardWrite: async (cwd) => { copiedPaths.push(cwd); },
          } });
          localStorage.clear();
          localStorage.setItem("agenc-desktop:sidebar-recents-open", "1");
          const noop = () => {};
          const duplicatePaths = ["/fixtures/profile-one/agenc", "/fixtures/profile-two/agenc"];
          const project = Array.from({ length: 21 }, (_, index) => ({
            sessionId: "project-" + index, cwd: "/work/project",
            createdAt: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
          }));
          const recents = Array.from({ length: 11 }, (_, index) => ({
            sessionId: "recent-" + index, cwd: "/work/scratch",
            createdAt: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
          }));
          const sessions = [...project, ...recents];
          const sessionMeta = Object.fromEntries(sessions.map((session) => [
            session.sessionId, { title: session.sessionId, projectless: session.sessionId.startsWith("recent-") },
          ]));
          const root = createRoot(document.getElementById("root"));
          flushSync(() => root.render(React.createElement(Sidebar, {
            status: "connected", activeSessionId: null, sessions, sessionMeta,
            knownWorkspaces: ["/work/project", ...duplicatePaths], runningSessions: {}, attentionSessions: {},
            avatarImage: "",
            onSelectSession: noop, onMetaChange: noop, onForkSession: noop,
            onOpenSettings: noop, onOpenPlugins: noop, pluginsActive: false,
            onOpenProfileSettings: noop,
            onTerminateSession: noop, onNewSession: noop,
            onNewSessionIn: (cwd) => newSessionPaths.push(cwd), onProjectFocused: noop,
            onToggleSidebar: noop, searchActive: false, onOpenSearch: noop, onReconnect: noop,
          })));
          const settle = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          function snapshot(selector) {
            const section = document.querySelector(selector);
            const button = section.querySelector(".sidebar-show-more");
            const style = getComputedStyle(button);
            const bounds = button.getBoundingClientRect();
            const text = document.createRange();
            text.selectNodeContents(button);
            return {
              label: button.textContent.trim(), rows: section.querySelectorAll(".session-item").length,
              expanded: button.getAttribute("aria-expanded"),
              fontFamily: style.fontFamily, parentFontFamily: getComputedStyle(button.parentElement).fontFamily,
              fontSize: style.fontSize, fontWeight: style.fontWeight, lineHeight: style.lineHeight,
              whiteSpace: style.whiteSpace, numeric: style.fontVariantNumeric, height: bounds.height,
              textLines: text.getClientRects().length, overflow: Math.max(0, button.scrollWidth - button.clientWidth),
            };
          }
          async function toggle(selector) {
            document.querySelector(selector + " .sidebar-show-more").click();
            await settle();
            return snapshot(selector);
          }
          async function inspectDuplicateProjects() {
            const buttons = [...document.querySelectorAll(".project-toggle")]
              .filter((button) => duplicatePaths.includes(button.title));
            const results = [];
            for (const button of buttons) {
              const row = button.closest(".project-row");
              const other = buttons.find((candidate) => candidate !== button);
              const add = row.querySelector(".project-add-btn");
              const expanded = [button.getAttribute("aria-expanded")];
              button.click();
              await settle();
              expanded.push(button.getAttribute("aria-expanded"));
              const otherExpanded = other.getAttribute("aria-expanded");
              button.click();
              await settle();
              expanded.push(button.getAttribute("aria-expanded"));
              add.click();
              row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
              await settle();
              const copy = [...document.querySelectorAll('.project-menu [role="menuitem"]')]
                .find((item) => item.textContent.trim() === "Copy path");
              if (!copy) throw new Error("Missing project Copy path action");
              copy.click();
              await settle();
              results.push({
                text: row.innerText.trim(), title: button.title,
                hintCount: row.querySelectorAll(".project-hint").length,
                chevronCount: button.querySelectorAll(".sidebar-chevron").length,
                addVisible: add.getBoundingClientRect().width > 0 && getComputedStyle(add).visibility === "visible",
                expanded, otherExpanded,
                newSessionCwd: newSessionPaths.at(-1), copiedPath: copiedPaths.at(-1),
              });
            }
            return results;
          }
          window.__DISCLOSURE_RESULT = (async () => {
            await document.fonts.ready;
            const results = [];
            for (const theme of ["", "theme-dark", "theme-glass", "theme-dark theme-glass"]) {
              document.documentElement.className = "platform-mac " + theme;
              await settle();
              const project = [snapshot(".projects-section")];
              const recents = [snapshot(".recents-section")];
              project.push(await toggle(".projects-section"));
              project.push(await toggle(".projects-section"));
              recents.push(await toggle(".recents-section"));
              recents.push(await toggle(".recents-section"));
              const duplicateProjects = await inspectDuplicateProjects();
              results.push({ theme, project, recents, duplicateProjects });
            }
            return results;
          })();
        `,
        resolveDir: repoRoot,
        sourcefile: "sidebar-disclosure-harness.jsx",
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
          const result = await window.webContents.executeJavaScript("window.__DISCLOSURE_RESULT", true);
          process.stdout.write("SIDEBAR_DISCLOSURE_RESULT:" + JSON.stringify(result) + "\\n");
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
        reject(new Error("Sidebar disclosure harness timed out.\n" + stderr));
      }, 15_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
      child.on("error", (error) => { clearTimeout(timeout); reject(error); });
      child.on("close", (code) => {
        clearTimeout(timeout);
        if (code !== 0) reject(new Error("Sidebar disclosure harness exited " + String(code) + "\n" + stderr));
        else resolveOutput(stdout);
      });
    });
    const marker = "SIDEBAR_DISCLOSURE_RESULT:";
    const result = output.split("\n").find((line) => line.startsWith(marker));
    if (result === undefined) throw new Error("No sidebar disclosure result.\n" + output);
    return JSON.parse(result.slice(marker.length)) as readonly ThemeResult[];
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform === "linux")("Sidebar disclosure rendered behavior", () => {
  it("keeps disclosures compact and duplicate project names path-free in every theme", async () => {
    const results = await runHarness();
    expect(results).toHaveLength(4);
    for (const result of results) {
      expect(result.project.map(({ label, rows }) => ({ label, rows }))).toEqual([
        { label: "show 16 more", rows: 5 }, { label: "show less", rows: 21 }, { label: "show 16 more", rows: 5 },
      ]);
      expect(result.recents.map(({ label, rows }) => ({ label, rows }))).toEqual([
        { label: "show 3 more", rows: 8 }, { label: "show less", rows: 11 }, { label: "show 3 more", rows: 8 },
      ]);
      expect(result.project.map(({ expanded }) => expanded)).toEqual(["false", "true", "false"]);
      expect(result.recents.map(({ expanded }) => expanded)).toEqual(["false", "true", "false"]);
      expect(result.duplicateProjects.map(({ title }) => title).sort()).toEqual([
        "/fixtures/profile-one/agenc", "/fixtures/profile-two/agenc",
      ]);
      for (const project of result.duplicateProjects) {
        expect(project.text, result.theme).toBe("agenc");
        expect(project.hintCount).toBe(0);
        expect(project.chevronCount).toBe(1);
        expect(project.addVisible).toBe(true);
        expect(project.expanded).toEqual(["true", "false", "true"]);
        expect(project.otherExpanded).toBe("true");
        expect(project.newSessionCwd).toBe(project.title);
        expect(project.copiedPath).toBe(project.title);
      }
      for (const snapshot of [...result.project, ...result.recents]) {
        expect(snapshot.fontFamily, result.theme).toBe(snapshot.parentFontFamily);
        expect(snapshot.fontSize).toBe("12.5px");
        expect(snapshot.fontWeight).toBe("400");
        expect(snapshot.lineHeight).toBe("18px");
        expect(snapshot.whiteSpace).toBe("nowrap");
        expect(snapshot.numeric).toContain("tabular-nums");
        expect(snapshot.height).toBe(26);
        expect(snapshot.textLines).toBe(1);
        expect(snapshot.overflow).toBe(0);
      }
    }
  }, 20_000);
});
