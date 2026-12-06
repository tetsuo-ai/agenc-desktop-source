import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

interface ProgressSample {
  readonly elapsedMs: number;
  readonly label: string | null;
  readonly percent: number | null;
}

interface FirstRunProgressBehaviorResult {
  readonly lateReadySignal: {
    readonly preparingElapsedMs: number;
    readonly preparingMounted: boolean;
    readonly phase: string | null;
    readonly percent: number | null;
  };
  readonly recoverySamples: readonly ProgressSample[];
  readonly readyPacing: {
    readonly finalizingElapsedMs: number;
    readonly fullElapsedMs: number;
  };
  readonly atFullProgress: {
    readonly preparingMounted: boolean;
    readonly phase: string | null;
    readonly percent: number | null;
  };
  readonly beforeSettle: {
    readonly elapsedMs: number;
    readonly preparingMounted: boolean;
    readonly phase: string | null;
  };
  readonly ready: {
    readonly completions: number;
    readonly phase: string | null;
    readonly settleElapsedMs: number;
  };
  readonly postReadyRegression: {
    readonly completions: number;
    readonly phase: string | null;
    readonly percent: number | null;
  };
  readonly completionRecovery: {
    readonly attempts: number;
    readonly buttons: number;
    readonly completed: number;
  };
}

const repoRoot = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const electronPath = require("electron") as string;

async function runFirstRunProgressBehaviorHarness(): Promise<FirstRunProgressBehaviorResult> {
  const harnessDir = await mkdtemp(join(tmpdir(), "agenc-first-run-progress-"));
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

          let eventListener = null;
          let completions = 0;
          let completed = 0;
          let rejectFirstCompletion = null;

          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            get: () => "visible",
          });
          Object.defineProperty(document, "hasFocus", {
            configurable: true,
            value: () => true,
          });
          Object.defineProperty(window, "matchMedia", {
            configurable: true,
            value: () => ({
              matches: false,
              media: "(prefers-reduced-motion: reduce)",
              onchange: null,
              addEventListener() {},
              removeEventListener() {},
              addListener() {},
              removeListener() {},
              dispatchEvent: () => true,
            }),
          });

          const inventory = (patch = {}) => ({
            health: false,
            providers: false,
            sessions: false,
            plugins: false,
            skills: false,
            ...patch,
          });
          const readiness = (phase, current) => ({
            phase,
            detail: null,
            inventory: current,
          });
          const starting = readiness("starting", inventory());

          Object.defineProperty(window, "agenc", {
            configurable: true,
            value: {
              platform: "darwin",
              onEvent: (listener) => {
                eventListener = listener;
                return () => { eventListener = null; };
              },
              runtimeReadiness: async () => starting,
              completeFirstRun: () => {
                completions += 1;
                if (completions !== 1) return Promise.resolve();
                return new Promise((_, reject) => {
                  rejectFirstCompletion = reject;
                });
              },
              reconnect: async () => {},
            },
          });

          const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
          const phase = () => document.querySelector(".first-run-root")?.dataset.phase ?? null;
          const preparingMounted = () => document.querySelector(".first-run-preparing") !== null;
          const progressPercent = () => {
            const raw = document.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow");
            return raw === undefined || raw === null ? null : Number(raw);
          };
          const progressLabel = () =>
            document.querySelector('[role="progressbar"]')?.getAttribute("aria-valuetext") ?? null;
          const waitFor = async (predicate, label) => {
            const deadline = performance.now() + 12_000;
            while (!predicate()) {
              if (performance.now() >= deadline) throw new Error("Timed out waiting for " + label);
              await sleep(5);
            }
          };
          const emitReadiness = (current) => {
            if (eventListener === null) throw new Error("Runtime readiness listener is not installed");
            eventListener({ kind: "runtime-readiness", readiness: current });
          };

          const root = createRoot(document.getElementById("root"));
          flushSync(() => root.render(React.createElement(FirstRunFlow, {
            onComplete: () => { completed += 1; },
          })));

          window.__FIRST_RUN_PROGRESS_BEHAVIOR_RESULT = (async () => {
            await waitFor(() => phase() === "preparing", "Preparing phase");
            const preparingAt = performance.now();

            const throughPlugins = readiness("hydrating", inventory({
              health: true,
              providers: true,
              sessions: true,
              plugins: true,
            }));
            emitReadiness(throughPlugins);
            await waitFor(() => progressPercent() === 80, "initial plugins milestone");

            emitReadiness(readiness("hydrating", inventory({ health: true })));
            await waitFor(() => progressPercent() === 20, "hydration regression");
            await sleep(80);
            if (progressPercent() !== 20) {
              throw new Error("Regressed milestone did not settle at 20%");
            }

            const recoveryAt = performance.now();
            const recoverySamples = [{
              elapsedMs: 0,
              label: progressLabel(),
              percent: progressPercent(),
            }];
            let lastPercent = progressPercent();
            emitReadiness(throughPlugins);
            while (progressPercent() !== 80) {
              await sleep(5);
              const current = progressPercent();
              if (current !== lastPercent) {
                recoverySamples.push({
                  elapsedMs: performance.now() - recoveryAt,
                  label: progressLabel(),
                  percent: current,
                });
                lastPercent = current;
              }
            }

            const lateReadyTarget = preparingAt + 4_800;
            if (performance.now() < lateReadyTarget) {
              await sleep(lateReadyTarget - performance.now());
            }

            const readySignalAt = performance.now();
            emitReadiness(readiness("ready", inventory({
              health: true,
              providers: true,
              sessions: true,
              plugins: true,
              skills: true,
            })));
            await sleep(30);
            const lateReadySignal = {
              preparingElapsedMs: readySignalAt - preparingAt,
              preparingMounted: preparingMounted(),
              phase: phase(),
              percent: progressPercent(),
            };

            await waitFor(() => progressPercent() === 95, "finalizing milestone");
            const finalizingAt = performance.now();
            await waitFor(() => progressPercent() === 100, "full progress");
            const fullAt = performance.now();
            const atFullProgress = {
              preparingMounted: preparingMounted(),
              phase: phase(),
              percent: progressPercent(),
            };

            await sleep(350);
            const beforeSettle = {
              elapsedMs: performance.now() - fullAt,
              preparingMounted: preparingMounted(),
              phase: phase(),
            };

            await waitFor(() => phase() === "ready", "Ready phase after progress settle");
            const readyAt = performance.now();
            const ready = {
              completions,
              phase: phase(),
              settleElapsedMs: readyAt - fullAt,
            };

            await waitFor(() => completions === 1, "first completion attempt");
            emitReadiness(readiness("ready", inventory({
              health: true,
              providers: true,
              sessions: true,
              plugins: true,
            })));
            await waitFor(() => phase() === "preparing", "Preparing after malformed ready regression");
            await waitFor(() => progressPercent() === 80, "regressed skills milestone");
            const postReadyRegression = {
              completions,
              phase: phase(),
              percent: progressPercent(),
            };

            emitReadiness(readiness("ready", inventory({
              health: true,
              providers: true,
              sessions: true,
              plugins: true,
              skills: true,
            })));
            await waitFor(() => phase() === "ready", "Ready after recovering completion readiness");
            await sleep(5_200);
            if (completions !== 1) {
              throw new Error("Onboarding overlapped completion attempts");
            }
            if (document.querySelectorAll("button").length !== 0) {
              throw new Error("Onboarding rendered a recovery button");
            }
            if (rejectFirstCompletion === null) {
              throw new Error("First completion attempt was not pending");
            }
            rejectFirstCompletion(new Error("temporary completion failure"));
            await waitFor(() => completions === 2 && completed === 1, "automatic completion retry");
            return {
              lateReadySignal,
              recoverySamples,
              readyPacing: {
                finalizingElapsedMs: finalizingAt - readySignalAt,
                fullElapsedMs: fullAt - readySignalAt,
              },
              atFullProgress,
              beforeSettle,
              ready,
              postReadyRegression,
              completionRecovery: {
                attempts: completions,
                buttons: document.querySelectorAll("button").length,
                completed,
              },
            };
          })();
        `,
        resolveDir: repoRoot,
        sourcefile: "first-run-progress-behavior-harness.jsx",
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
        'const htmlPath = process.env.FIRST_RUN_PROGRESS_HARNESS_HTML;',
        'app.commandLine.appendSwitch("disable-gpu");',
        'app.whenReady().then(async () => {',
        '  const window = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });',
        '  try {',
        '    await window.loadFile(htmlPath);',
        '    const result = await window.webContents.executeJavaScript("window.__FIRST_RUN_PROGRESS_BEHAVIOR_RESULT", true);',
        '    process.stdout.write("FIRST_RUN_PROGRESS_BEHAVIOR_RESULT:" + JSON.stringify(result) + "\\n");',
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
              FIRST_RUN_PROGRESS_HARNESS_HTML: htmlPath,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let stdout = "";
        let stderr = "";
        const timeout = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error(`Electron first-run progress harness timed out.\n${stderr}`));
        }, 35_000);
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
            reject(new Error(`Electron first-run progress harness exited with ${String(code)}.\n${stderr}`));
            return;
          }
          resolveOutput({ stdout, stderr });
        });
      },
    );

    const marker = "FIRST_RUN_PROGRESS_BEHAVIOR_RESULT:";
    const resultLine = output.stdout
      .split("\n")
      .find((line) => line.startsWith(marker));
    if (resultLine === undefined) {
      throw new Error(`Electron first-run progress harness returned no result.\n${output.stdout}\n${output.stderr}`);
    }
    return JSON.parse(resultLine.slice(marker.length)) as FirstRunProgressBehaviorResult;
  } finally {
    await rm(harnessDir, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform === "linux")("FirstRunFlow staged progress behavior", () => {
  it("paces recovered milestones and holds Preparing through the full ready settle", async () => {
    const result = await runFirstRunProgressBehaviorHarness();

    expect(result.recoverySamples.map(({ percent }) => percent)).toEqual([20, 40, 60, 80]);
    expect(result.recoverySamples.map(({ label }) => label)).toEqual([
      "setting up the essentials",
      "preparing your workspace",
      "bringing your tools together",
      "taking care of the details",
    ]);
    for (let index = 1; index < result.recoverySamples.length; index += 1) {
      expect(
        result.recoverySamples[index].elapsedMs - result.recoverySamples[index - 1].elapsedMs,
      ).toBeGreaterThanOrEqual(500);
    }

    expect(result.lateReadySignal.preparingElapsedMs).toBeGreaterThanOrEqual(4_700);
    expect(result.lateReadySignal).toMatchObject({
      preparingMounted: true,
      phase: "preparing",
      percent: 80,
    });
    expect(result.readyPacing.finalizingElapsedMs).toBeGreaterThanOrEqual(500);
    expect(result.readyPacing.fullElapsedMs).toBeGreaterThanOrEqual(1_100);

    expect(result.atFullProgress).toEqual({
      preparingMounted: true,
      phase: "preparing",
      percent: 100,
    });
    expect(result.beforeSettle.elapsedMs).toBeGreaterThanOrEqual(340);
    expect(result.beforeSettle).toMatchObject({
      preparingMounted: true,
      phase: "preparing",
    });
    expect(result.ready.phase).toBe("ready");
    expect(result.ready.settleElapsedMs).toBeGreaterThanOrEqual(420);
    expect(result.ready.completions).toBe(0);
    expect(result.postReadyRegression).toEqual({
      completions: 1,
      phase: "preparing",
      percent: 80,
    });
    expect(result.completionRecovery).toEqual({
      attempts: 2,
      buttons: 0,
      completed: 1,
    });
  }, 45_000);
});
