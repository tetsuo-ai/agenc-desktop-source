import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

interface LayoutSnapshot {
  readonly transcriptClientWidth: number;
  readonly transcriptScrollWidth: number;
  readonly userMessageFits: boolean;
  readonly userContentFits: boolean;
  readonly userLineRects: number;
  readonly messagesFit: boolean;
  readonly proseLineRects: number;
  readonly codeScrollsLocally: boolean;
  readonly tableScrollsLocally: boolean;
}

interface HarnessResult {
  readonly wide: LayoutSnapshot;
  readonly narrow: LayoutSnapshot;
}

const repoRoot = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const electronPath = require("electron") as string;

async function runRenderedHarness(): Promise<HarnessResult> {
  const harnessDir = await mkdtemp(join(tmpdir(), "agenc-message-layout-"));
  const rendererPath = join(harnessDir, "renderer.js");
  const stylesPath = join(harnessDir, "styles.css");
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
          import { Markdown } from "./src/renderer/src/components/Markdown.tsx";

          const hash = "a".repeat(160);
          const call = "call-" + "70387db9-e673-4c88-80f5-3591a0473110".repeat(4);
          const prose = [
            JSON.stringify({ result_sha256: hash, tool_call_id: call }),
            JSON.stringify({ kind: "agenc_compaction_context_v1", summary_sha256: hash }),
          ].join("\n");
          const userPayload = JSON.stringify({ result_sha256: "a".repeat(600) });
          const code = "\`\`\`json\n" + JSON.stringify({ result_sha256: hash, tool_call_id: call }) + "\n\`\`\`";
          const table = [
            "| field | value |",
            "|---|---|",
            "| result_sha256 | " + hash + " |",
          ].join("\n");

          function Message({ text, marker }) {
            return React.createElement(
              "div",
              { className: "msg-assistant", "data-marker": marker },
              React.createElement(Markdown, { text }),
            );
          }

          function UserMessage({ text }) {
            return React.createElement(
              "div",
              { className: "msg-user-wrap" },
              React.createElement(
                "div",
                { className: "msg-user" },
                React.createElement("div", { className: "msg-user-text" }, text),
              ),
            );
          }

          function Harness() {
            return React.createElement(
              "div",
              { id: "shell" },
              React.createElement(
                "div",
                { className: "transcript-zone" },
                React.createElement(
                  "div",
                  { className: "transcript" },
                  React.createElement(
                    "div",
                    { className: "transcript-inner" },
                    React.createElement(UserMessage, { text: userPayload }),
                    React.createElement(Message, { text: prose, marker: "prose" }),
                    React.createElement(Message, { text: code, marker: "code" }),
                    React.createElement(Message, { text: table, marker: "table" }),
                  ),
                ),
              ),
            );
          }

          flushSync(() => createRoot(document.getElementById("root")).render(React.createElement(Harness)));

          const settle = () => new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
          const snapshot = () => {
            const transcript = document.querySelector(".transcript");
            const inner = document.querySelector(".transcript-inner");
            const innerRect = inner.getBoundingClientRect();
            const userMessage = document.querySelector(".msg-user");
            const userRect = userMessage.getBoundingClientRect();
            const userRange = document.createRange();
            userRange.selectNodeContents(document.querySelector(".msg-user-text"));
            const messages = Array.from(document.querySelectorAll(".msg-assistant"));
            const paragraph = document.querySelector('[data-marker="prose"] p');
            const range = document.createRange();
            range.selectNodeContents(paragraph);
            const pre = document.querySelector('[data-marker="code"] pre');
            const tableWrap = document.querySelector('[data-marker="table"] .md-table-wrap');
            return {
              transcriptClientWidth: transcript.clientWidth,
              transcriptScrollWidth: transcript.scrollWidth,
              userMessageFits:
                userRect.left >= innerRect.left - 0.5 && userRect.right <= innerRect.right + 0.5,
              userContentFits: userMessage.scrollWidth <= userMessage.clientWidth,
              userLineRects: userRange.getClientRects().length,
              messagesFit: messages.every((message) => {
                const rect = message.getBoundingClientRect();
                return rect.left >= innerRect.left - 0.5 && rect.right <= innerRect.right + 0.5;
              }),
              proseLineRects: range.getClientRects().length,
              codeScrollsLocally: pre.scrollWidth > pre.clientWidth,
              tableScrollsLocally: tableWrap.scrollWidth > tableWrap.clientWidth,
            };
          };

          // A finished entrance animation that still fills stays on the document
          // timeline for the life of the transcript — one per message, held in
          // Blink rather than the JS heap, which is how a long session's
          // renderer grew while its heap stood still (#183).
          const retainedEntranceAnimations = async () => {
            await Promise.all(
              document.getAnimations().map((animation) => animation.finished.catch(() => {})),
            );
            await settle();
            return document
              .getAnimations()
              .filter((animation) => animation.animationName === "msg-in").length;
          };

          window.__MESSAGE_LAYOUT_RESULT = (async () => {
            await settle();
            const wide = snapshot();
            document.getElementById("shell").style.width = "420px";
            await settle();
            const narrow = snapshot();
            return { wide, narrow, retainedEntranceAnimations: await retainedEntranceAnimations() };
          })();
        `,
        resolveDir: repoRoot,
        sourcefile: "message-layout-harness.jsx",
        loader: "jsx",
      },
      bundle: true,
      format: "iife",
      platform: "browser",
      outfile: rendererPath,
      logLevel: "silent",
    });

    await copyFile(join(repoRoot, "src/renderer/styles.css"), stylesPath);
    await writeFile(
      htmlPath,
      [
        "<!doctype html><html><head>",
        '<meta charset="utf-8"><link rel="stylesheet" href="styles.css">',
        '<style>#shell{width:640px;height:720px;display:flex}body{margin:0}</style>',
        '</head><body><div id="root"></div><script src="renderer.js"></script></body></html>',
      ].join(""),
      "utf8",
    );
    await writeFile(
      mainPath,
      String.raw`
        const { app, BrowserWindow } = require("electron");
        const htmlPath = process.env.MESSAGE_LAYOUT_HARNESS_HTML;
        app.commandLine.appendSwitch("disable-gpu");
        app.whenReady().then(async () => {
          const window = new BrowserWindow({
            show: false,
            width: 760,
            height: 820,
            webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
          });
          try {
            await window.loadFile(htmlPath);
            const result = await window.webContents.executeJavaScript(
              "window.__MESSAGE_LAYOUT_RESULT",
              true,
            );
            process.stdout.write("MESSAGE_LAYOUT_RESULT:" + JSON.stringify(result) + "\n");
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
            MESSAGE_LAYOUT_HARNESS_HTML: htmlPath,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let stdout = "";
      let stderr = "";
      const timeout = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`Electron message layout harness timed out.\n${stderr}`));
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
          reject(new Error(`Electron message layout harness exited with ${String(code)}.\n${stderr}`));
          return;
        }
        resolveOutput({ stdout, stderr });
      });
    });

    const marker = "MESSAGE_LAYOUT_RESULT:";
    const resultLine = output.stdout.split("\n").find((line) => line.startsWith(marker));
    if (resultLine === undefined) {
      throw new Error(`Electron message layout harness returned no result.\n${output.stdout}\n${output.stderr}`);
    }
    return JSON.parse(resultLine.slice(marker.length)) as HarnessResult;
  } finally {
    await rm(harnessDir, { recursive: true, force: true });
  }
}

describe("Chat message rendered layout", () => {
  it("wraps long prose while code and tables scroll only inside their own blocks", async () => {
    const result = await runRenderedHarness();

    for (const snapshot of [result.wide, result.narrow]) {
      expect(snapshot.transcriptScrollWidth).toBe(snapshot.transcriptClientWidth);
      expect(snapshot.userMessageFits).toBe(true);
      expect(snapshot.userContentFits).toBe(true);
      expect(snapshot.userLineRects).toBeGreaterThan(1);
      expect(snapshot.messagesFit).toBe(true);
      expect(snapshot.proseLineRects).toBeGreaterThan(1);
      expect(snapshot.codeScrollsLocally).toBe(true);
      expect(snapshot.tableScrollsLocally).toBe(true);
    }
  }, 20_000);

  it("does not keep a finished entrance animation for every message", async () => {
    // `animation: msg-in … both` held each finished entrance on the document
    // timeline forever: one live Animation per message, in Blink and not in the
    // JS heap, which is the shape #183 describes — a renderer that grows with
    // the session while `Runtime.getHeapUsage` stays flat.
    const result = await runRenderedHarness();
    expect(result.retainedEntranceAnimations).toBe(0);
  }, 20_000);
});
