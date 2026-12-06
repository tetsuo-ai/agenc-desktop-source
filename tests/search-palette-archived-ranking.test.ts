/**
 * Search excluded archived sessions outright, which was the other way an
 * archived session became unreachable once the user navigated away from
 * it (the sidebar hiding it was the first). This harness renders the real
 * SearchPalette and proves archived sessions are found, marked as
 * archived, ranked after non-archived matches, and open normally when
 * picked.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it, describe } from "vitest";

interface HarnessResult {
  readonly emptyQuery: { readonly titles: readonly string[]; readonly tags: readonly string[] };
  readonly filtered: { readonly titles: readonly string[]; readonly tags: readonly string[] };
  readonly pickedArchived: { readonly picked: readonly string[]; readonly closed: number };
}

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

async function runHarness(): Promise<HarnessResult> {
  const directory = await mkdtemp(join(tmpdir(), "agenc-search-archived-"));
  const mainPath = join(directory, "main.cjs");
  try {
    await build({
      stdin: {
        contents: `
          import React from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { SearchPalette } from "./src/renderer/src/components/SearchPalette.tsx";
          import "./src/renderer/styles.css";

          const sessions = [
            { sessionId: "s-arch-1", cwd: "/work/rocket" },
            { sessionId: "s-live-1", cwd: "/work/rocket" },
            { sessionId: "s-live-2", cwd: "/work/comet" },
            { sessionId: "s-arch-2", cwd: "/work/dust" },
          ];
          const sessionMeta = {
            "s-arch-1": { title: "Alpha rocket archived", archived: true },
            "s-live-1": { title: "Alpha rocket live" },
            "s-live-2": { title: "Beta comet live" },
            "s-arch-2": { title: "Gamma dust archived", archived: true },
          };
          const calls = { picked: [], closed: 0 };
          const root = createRoot(document.getElementById("root"));
          const settle = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));

          const render = () => flushSync(() => root.render(React.createElement(SearchPalette, {
            sessions, sessionMeta,
            onPick: (session) => calls.picked.push(session.sessionId),
            onClose: () => { calls.closed += 1; root.render(null); },
          })));

          const snapshot = () => {
            const rows = Array.from(document.querySelectorAll(".search-row"));
            return {
              titles: rows.map((row) => (row.querySelector(".search-title")?.textContent ?? "").trim()),
              tags: rows.map((row) => (row.querySelector(".archived-tag")?.textContent ?? "").trim()),
            };
          };

          window.__SEARCH_ARCHIVED_RESULT = (async () => {
            await document.fonts.ready;
            render();
            await settle();
            const emptyQuery = snapshot();

            const input = document.querySelector(".search-box input");
            const setValue = (value) => {
              const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
              setter.call(input, value);
              input.dispatchEvent(new Event("input", { bubbles: true }));
            };
            setValue("alpha");
            await settle();
            const filtered = snapshot();

            setValue("gamma");
            await settle();
            const gammaRow = document.querySelector(".search-row");
            gammaRow.click();
            await wait(10);

            return { emptyQuery, filtered, pickedArchived: { picked: calls.picked, closed: calls.closed } };
          })();
        `,
        resolveDir: repoRoot,
        sourcefile: "search-archived-harness.jsx",
        loader: "jsx",
      },
      bundle: true,
      format: "iife",
      platform: "browser",
      outfile: join(directory, "renderer.js"),
      logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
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
        const window = new BrowserWindow({ show: false, width: 600, height: 800,
          webPreferences: { offscreen: true, backgroundThrottling: false,
            contextIsolation: true, nodeIntegration: false, sandbox: true } });
        window.webContents.session.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
          (_request, callback) => callback({ cancel: true }));
        try {
          await window.loadFile(${JSON.stringify(join(directory, "index.html"))});
          const result = await window.webContents.executeJavaScript("window.__SEARCH_ARCHIVED_RESULT", true);
          process.stdout.write("SEARCH_ARCHIVED_RESULT:" + JSON.stringify(result) + "\\n");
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
        reject(new Error("Search archived harness timed out.\n" + stderr));
      }, 15_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
      child.on("error", (error) => { clearTimeout(timeout); reject(error); });
      child.on("close", (code) => {
        clearTimeout(timeout);
        if (code !== 0) reject(new Error("Search archived harness exited " + String(code) + "\n" + stderr));
        else resolveOutput(stdout);
      });
    });
    const marker = "SEARCH_ARCHIVED_RESULT:";
    const result = output.split("\n").find((line) => line.startsWith(marker));
    if (result === undefined) throw new Error("No search archived result.\n" + output);
    return JSON.parse(result.slice(marker.length)) as HarnessResult;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform === "linux")("Search palette archived ranking rendered behavior", () => {
  it("includes archived sessions, marks them, ranks them after non-archived matches, and opens them on pick", async () => {
    const result = await runHarness();

    expect(result.emptyQuery.titles).toEqual([
      "Alpha rocket live",
      "Beta comet live",
      "Alpha rocket archived",
      "Gamma dust archived",
    ]);
    expect(result.emptyQuery.tags).toEqual(["", "", "Archived", "Archived"]);

    expect(result.filtered.titles).toEqual([
      "Alpha rocket live",
      "Alpha rocket archived",
    ]);
    expect(result.filtered.tags).toEqual(["", "Archived"]);

    expect(result.pickedArchived.picked).toEqual(["s-arch-2"]);
    expect(result.pickedArchived.closed).toBeGreaterThanOrEqual(1);
  }, 20_000);
});
