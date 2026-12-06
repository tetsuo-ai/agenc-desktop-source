import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

interface HarnessResult {
  readonly changes: string[];
  readonly selections: string[];
  readonly keyboard: {
    readonly rightPrevented: boolean;
    readonly leftPrevented: boolean;
    readonly homePrevented: boolean;
    readonly endPrevented: boolean;
    readonly upPrevented: boolean;
    readonly downPrevented: boolean;
  };
  readonly focusedAfterRight: string;
  readonly valueAfterVerticalKeys: string;
  readonly indicator: {
    readonly ready: string;
    readonly x: string;
    readonly width: string;
  };
}

const repoRoot = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const electronPath = require("electron") as string;

async function runRenderedHarness(): Promise<HarnessResult> {
  const harnessDir = await mkdtemp(join(tmpdir(), "agenc-plugin-tabs-"));
  const rendererPath = join(harnessDir, "renderer.js");
  const htmlPath = join(harnessDir, "index.html");
  const mainPath = join(harnessDir, "main.cjs");
  const profilePath = join(harnessDir, "profile");

  try {
    await build({
      stdin: {
        contents: String.raw`
          import React, { useState } from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { PluginTabs } from "./src/renderer/src/components/plugins/PluginTabs.tsx";

          const resizeObservers = [];
          window.ResizeObserver = class {
            constructor(callback) {
              this.callback = callback;
              resizeObservers.push(this);
            }
            observe() {}
            disconnect() {}
          };

          Object.defineProperties(HTMLButtonElement.prototype, {
            offsetLeft: {
              configurable: true,
              get() {
                return Array.from(this.parentElement.querySelectorAll("button")).indexOf(this) * 100;
              },
            },
            offsetWidth: {
              configurable: true,
              get() {
                return Number(this.dataset.testWidth ?? 84);
              },
            },
          });

          const changes = [];
          let currentValue = "personal";
          const options = [
            { value: "personal", label: "Personal" },
            { value: "system", label: "System" },
            { value: "disabled", label: "Disabled", disabled: true },
            { value: "recommended", label: "Recommended" },
          ];

          function Harness() {
            const [value, setValue] = useState("personal");
            currentValue = value;
            return React.createElement(PluginTabs, {
              value,
              options,
              ariaLabel: "Skill source",
              onChange(nextValue) {
                changes.push(nextValue);
                setValue(nextValue);
              },
            });
          }

          const root = createRoot(document.getElementById("root"));
          flushSync(() => root.render(React.createElement(Harness)));

          const settle = () => new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
          const buttons = () => Array.from(document.querySelectorAll('[role="tab"]'));
          const selected = () =>
            buttons().find((button) => button.getAttribute("aria-selected") === "true")?.textContent;
          const press = (button, key) => {
            const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
            button.dispatchEvent(event);
            return event.defaultPrevented;
          };

          window.__PLUGIN_TABS_RESULT = (async () => {
            const selections = [selected()];

            buttons()[1].click();
            await settle();
            selections.push(selected());

            const rightPrevented = press(buttons()[1], "ArrowRight");
            await settle();
            selections.push(selected());
            const focusedAfterRight = document.activeElement?.textContent;

            const leftPrevented = press(buttons()[3], "ArrowLeft");
            await settle();
            selections.push(selected());

            const homePrevented = press(buttons()[1], "Home");
            await settle();
            selections.push(selected());

            const endPrevented = press(buttons()[0], "End");
            await settle();
            selections.push(selected());

            const upPrevented = press(buttons()[3], "ArrowUp");
            const downPrevented = press(buttons()[3], "ArrowDown");
            await settle();

            buttons()[3].dataset.testWidth = "131";
            for (const observer of resizeObservers) observer.callback([], observer);

            const tablist = document.querySelector('[role="tablist"]');
            return {
              changes,
              selections,
              keyboard: {
                rightPrevented,
                leftPrevented,
                homePrevented,
                endPrevented,
                upPrevented,
                downPrevented,
              },
              focusedAfterRight,
              valueAfterVerticalKeys: currentValue,
              indicator: {
                ready: tablist.dataset.indicatorReady,
                x: tablist.style.getPropertyValue("--plugin-tab-x"),
                width: tablist.style.getPropertyValue("--plugin-tab-w"),
              },
            };
          })();
        `,
        resolveDir: repoRoot,
        sourcefile: "plugin-tabs-harness.jsx",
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
      `<!doctype html><html><body><div id="root"></div><script src="${rendererPath}"></script></body></html>`,
      "utf8",
    );
    await writeFile(
      mainPath,
      String.raw`
        const { app, BrowserWindow } = require("electron");
        const htmlPath = process.env.PLUGIN_TABS_HARNESS_HTML;

        app.commandLine.appendSwitch("disable-gpu");
        app.whenReady().then(async () => {
          const window = new BrowserWindow({
            show: false,
            webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
          });
          try {
            await window.loadFile(htmlPath);
            const result = await window.webContents.executeJavaScript(
              "window.__PLUGIN_TABS_RESULT",
              true,
            );
            process.stdout.write("PLUGIN_TABS_RESULT:" + JSON.stringify(result) + "\n");
            app.quit();
          } catch (error) {
            process.stderr.write(String(error && error.stack ? error.stack : error) + "\n");
            app.exit(1);
          }
        });
      `,
      "utf8",
    );

    const output = await new Promise<{ stdout: string; stderr: string }>((resolveOutput, reject) => {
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
            PLUGIN_TABS_HARNESS_HTML: htmlPath,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let stdout = "";
      let stderr = "";
      const timeout = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`Electron harness timed out.\n${stderr}`));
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
          reject(new Error(`Electron harness exited with ${String(code)}.\n${stderr}`));
          return;
        }
        resolveOutput({ stdout, stderr });
      });
    });

    const marker = "PLUGIN_TABS_RESULT:";
    const resultLine = output.stdout
      .split("\n")
      .find((line) => line.startsWith(marker));
    if (resultLine === undefined) {
      throw new Error(`Electron harness returned no result.\n${output.stdout}\n${output.stderr}`);
    }
    return JSON.parse(resultLine.slice(marker.length)) as HarnessResult;
  } finally {
    await rm(harnessDir, { recursive: true, force: true });
  }
}

describe("PluginTabs rendered behavior", () => {
  it("changes values, supports horizontal tab keys, and remeasures its indicator", async () => {
    const result = await runRenderedHarness();

    expect(result.selections).toEqual([
      "Personal",
      "System",
      "Recommended",
      "System",
      "Personal",
      "Recommended",
    ]);
    expect(result.changes).toEqual([
      "system",
      "recommended",
      "system",
      "personal",
      "recommended",
    ]);
    expect(result.keyboard).toEqual({
      rightPrevented: true,
      leftPrevented: true,
      homePrevented: true,
      endPrevented: true,
      upPrevented: false,
      downPrevented: false,
    });
    expect(result.focusedAfterRight).toBe("Recommended");
    expect(result.valueAfterVerticalKeys).toBe("recommended");
    expect(result.indicator).toEqual({
      ready: "true",
      x: "300px",
      width: "131px",
    });
  }, 20_000);
});
