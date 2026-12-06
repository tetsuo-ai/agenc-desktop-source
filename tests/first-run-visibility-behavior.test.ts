import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

interface FirstRunVisibilityResult {
  readonly hidden: {
    readonly phase: string | null;
    readonly completions: number;
  };
  readonly focused: {
    readonly phase: string | null;
  };
  readonly pausedAtReady: {
    readonly phase: string | null;
    readonly completions: number;
  };
  readonly resumed: {
    readonly completions: number;
    readonly renderCompletions: number;
    readonly completionWasActive: boolean;
  };
}

const repoRoot = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const electronPath = require("electron") as string;

async function runFirstRunVisibilityHarness(): Promise<FirstRunVisibilityResult> {
  const harnessDir = await mkdtemp(join(tmpdir(), "agenc-first-run-visibility-"));
  const rendererPath = join(harnessDir, "renderer.js");
  const htmlPath = join(harnessDir, "index.html");
  const mainPath = join(harnessDir, "main.cjs");
  const profilePath = join(harnessDir, "profile");

  try {
    await build({
      stdin: {
        contents: String.raw`
          import React from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { FirstRunFlow } from "./src/renderer/src/components/FirstRunFlow.tsx";

          let visible = false;
          let focused = false;
          let completions = 0;
          let renderCompletions = 0;
          const completionActivity = [];

          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            get: () => visible ? "visible" : "hidden",
          });
          Object.defineProperty(document, "hasFocus", {
            configurable: true,
            value: () => focused,
          });
          Object.defineProperty(window, "matchMedia", {
            configurable: true,
            value: () => ({
              matches: true,
              media: "(prefers-reduced-motion: reduce)",
              onchange: null,
              addEventListener() {},
              removeEventListener() {},
              addListener() {},
              removeListener() {},
              dispatchEvent: () => true,
            }),
          });
          Object.defineProperty(window, "agenc", {
            configurable: true,
            value: {
              platform: "darwin",
              onEvent: () => () => {},
              runtimeReadiness: async () => ({
                phase: "ready",
                detail: null,
                inventory: {
                  health: true,
                  providers: true,
                  sessions: true,
                  plugins: true,
                  skills: true,
                },
              }),
              completeFirstRun: async () => {
                completionActivity.push(visible && focused);
                completions += 1;
              },
              reconnect: async () => {},
            },
          });

          const phase = () => document.querySelector(".first-run-root")?.dataset.phase ?? null;
          const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
          const waitFor = async (predicate, label) => {
            const deadline = Date.now() + 7_000;
            while (!predicate()) {
              if (Date.now() >= deadline) throw new Error("Timed out waiting for " + label);
              await sleep(10);
            }
          };
          const setPresentationActive = (active) => {
            visible = active;
            focused = active;
            document.dispatchEvent(new Event("visibilitychange"));
            window.dispatchEvent(new Event(active ? "focus" : "blur"));
          };

          const root = createRoot(document.getElementById("root"));
          flushSync(() => root.render(React.createElement(FirstRunFlow, {
            onComplete: () => { renderCompletions += 1; },
          })));

          window.__FIRST_RUN_VISIBILITY_RESULT = (async () => {
            await sleep(500);
            const hidden = { phase: phase(), completions };

            setPresentationActive(true);
            await sleep(60);
            const focused = { phase: phase() };
            await waitFor(() => phase() === "ready", "ready phase");

            setPresentationActive(false);
            await sleep(450);
            const pausedAtReady = { phase: phase(), completions };

            setPresentationActive(true);
            await waitFor(() => completions === 1 && renderCompletions === 1, "first-run completion");
            await sleep(350);
            return {
              hidden,
              focused,
              pausedAtReady,
              resumed: {
                completions,
                renderCompletions,
                completionWasActive: completionActivity[0] === true,
              },
            };
          })();
        `,
        resolveDir: repoRoot,
        sourcefile: "first-run-visibility-harness.jsx",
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
      `<!doctype html><html><body><div id="root"></div><script src="${rendererPath}"></script></body></html>`,
      "utf8",
    );
    await writeFile(
      mainPath,
      [
        'const { app, BrowserWindow } = require("electron");',
        'const htmlPath = process.env.FIRST_RUN_VISIBILITY_HARNESS_HTML;',
        'app.commandLine.appendSwitch("disable-gpu");',
        'app.whenReady().then(async () => {',
        '  const window = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });',
        '  try {',
        '    await window.loadFile(htmlPath);',
        '    const result = await window.webContents.executeJavaScript("window.__FIRST_RUN_VISIBILITY_RESULT", true);',
        '    process.stdout.write("FIRST_RUN_VISIBILITY_RESULT:" + JSON.stringify(result) + "\\n");',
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
            `--user-data-dir=${profilePath}`,
            mainPath,
          ],
          {
            cwd: repoRoot,
            env: {
              ...process.env,
              ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
              FIRST_RUN_VISIBILITY_HARNESS_HTML: htmlPath,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let stdout = "";
        let stderr = "";
        const timeout = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error(`Electron first-run visibility harness timed out.\n${stderr}`));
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
            reject(new Error(`Electron first-run visibility harness exited with ${String(code)}.\n${stderr}`));
            return;
          }
          resolveOutput({ stdout, stderr });
        });
      },
    );

    const marker = "FIRST_RUN_VISIBILITY_RESULT:";
    const resultLine = output.stdout
      .split("\n")
      .find((line) => line.startsWith(marker));
    if (resultLine === undefined) {
      throw new Error(`Electron first-run visibility harness returned no result.\n${output.stdout}\n${output.stderr}`);
    }
    return JSON.parse(resultLine.slice(marker.length)) as FirstRunVisibilityResult;
  } finally {
    await rm(harnessDir, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform === "linux")("FirstRunFlow visibility behavior", () => {
  it("pauses the intro while hidden or blurred and completes only after focus returns", async () => {
    const result = await runFirstRunVisibilityHarness();

    expect(result.hidden).toEqual({ phase: "welcome", completions: 0 });
    expect(result.focused).toEqual({ phase: "welcome" });
    expect(result.pausedAtReady).toEqual({ phase: "ready", completions: 0 });
    expect(result.resumed).toEqual({
      completions: 1,
      renderCompletions: 1,
      completionWasActive: true,
    });
  }, 25_000);
});
