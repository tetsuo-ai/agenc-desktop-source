import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

interface PanelSnapshot {
  readonly label: string;
  readonly overlay: boolean;
  readonly overflow: boolean;
  readonly pointerEvents: string;
  readonly paneOpen: boolean;
  readonly cards: readonly string[];
  readonly transcriptText: string;
  readonly mediaElements: number;
}

interface PointerCase {
  readonly theme: string;
  readonly long: boolean;
  readonly initial: PanelSnapshot;
  readonly opened: PanelSnapshot;
  readonly closed: PanelSnapshot;
  readonly reopened: PanelSnapshot;
  readonly clicks: readonly { readonly trusted: boolean; readonly label: string }[];
}

interface HarnessResult {
  readonly cases: readonly PointerCase[];
  readonly requestedMedia: readonly string[];
}

const repoRoot = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const electronPath = require("electron") as string;

async function runPointerHarness(): Promise<HarnessResult> {
  const harnessDir = await mkdtemp(join(tmpdir(), "agenc-agents-pointer-"));
  const rendererPath = join(harnessDir, "renderer.js");
  const htmlPath = join(harnessDir, "index.html");
  const mainPath = join(harnessDir, "main.cjs");
  const profilePath = join(harnessDir, "profile");

  try {
    await build({
      stdin: {
        contents: String.raw`
          import React, { useEffect, useState } from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { Transcript } from "./src/renderer/src/components/Transcript.tsx";
          import { AgentsPane } from "./src/renderer/src/components/AgentsPane.tsx";

          // No bridge to a daemon or provider: native tool events are fixtures.
          window.agenc = { clipboardWrite: async () => {} };
          const names = ["gold_demand", "oil_supply", "currency_rates", "risk_review"];
          const nativeAgents = names.map((name, index) => ({
            kind: "tool", id: "spawn-" + index, requestId: "request-" + index,
            toolName: "spawn_agent", state: "done",
            input: { task_name: name, message: "Research " + name, agent_type: "explorer" },
            agent: { status: "running", toolUses: index + 1, tokens: 1000 + index,
              startedAt: Date.now() - 5000, nickname: "Researcher " + (index + 1) },
          }));
          const echo = [
            "<tool_call>", "<function=spawn_agent>", "<parameter=message>",
            "INTERNAL_ARGUMENT_SENTINEL https://example.invalid/agent-argument.png",
            "</parameter>", "<parameter=task_name>", "gold_demand",
            "</parameter>", "</function>", "</tool_call>",
          ].join("\n");
          const itemsFor = (long) => [
            { kind: "user", id: "question", text: long
                ? "Research these markets.\n\n" + "Consider the evidence and explain the assumptions.\n\n".repeat(60)
                : "Research these markets." },
            // Qwen can echo protocol syntax beside the real native calls.
            { kind: "assistant", id: "qwen-tool-echo", text: echo },
            ...nativeAgents,
          ];
          const clicks = [];
          document.addEventListener("click", event => {
            const button = event.target instanceof Element ? event.target.closest("button") : null;
            if (button?.matches(".agents-working, .agents-head-btn[title='Close']")) {
              clicks.push({ trusted: event.isTrusted, label: button.textContent.trim() || button.title });
            }
          });

          function Harness({ long, fixtureKey }) {
            const [open, setOpen] = useState(false);
            const items = itemsFor(long);
            useEffect(() => {
              const show = () => setOpen(true);
              window.addEventListener("agenc:agents-pane-open", show);
              return () => window.removeEventListener("agenc:agents-pane-open", show);
            }, []);
            return React.createElement("main", { className: "harness-layout" },
              React.createElement("section", { className: "harness-chat" },
                React.createElement(Transcript, {
                  items, streaming: true, sessionKey: fixtureKey, turnStartedAt: Date.now() - 5000,
                  cwd: "/tmp/agents-fixture", onRetry: () => true,
                })),
              open ? React.createElement("aside", { className: "side-stack shown" },
                React.createElement(AgentsPane, {
                  items, turnActive: true, wide: false, onToggleWide: () => {}, onClose: () => setOpen(false),
                })) : null,
            );
          }
          const root = createRoot(document.getElementById("root"));
          const settle = async () => {
            for (let frame = 0; frame < 5; frame += 1) {
              await new Promise(resolve => requestAnimationFrame(resolve));
            }
          };
          let generation = 0;
          window.__AGENTS_POINTER = {
            async render(long, theme) {
              clicks.length = 0;
              document.documentElement.className = "platform-mac " + theme;
              generation += 1;
              flushSync(() => root.render(React.createElement(Harness, {
                key: generation, fixtureKey: "agents-" + generation, long,
              })));
              await settle();
              // ResizeObserver chooses the genuine flow/overlay branch.
              const transcript = document.querySelector(".transcript");
              transcript.scrollTop = transcript.scrollHeight;
              await settle();
            },
            settle,
            point(selector) {
              const button = document.querySelector(selector);
              if (!button) throw new Error("Missing pointer target " + selector);
              const rect = button.getBoundingClientRect();
              if (!rect.width || !rect.height) throw new Error("Empty pointer target " + selector);
              return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
            },
            snapshot() {
              const transcript = document.querySelector(".transcript");
              const indicator = document.querySelector(".agents-working");
              return {
                label: indicator?.textContent.trim() ?? "",
                overlay: indicator?.closest(".ticker-overlay") !== null,
                overflow: transcript.scrollHeight > transcript.clientHeight + 1,
                pointerEvents: indicator ? getComputedStyle(indicator).pointerEvents : "missing",
                paneOpen: document.querySelector(".agents-pane") !== null,
                cards: Array.from(document.querySelectorAll(".agents-card-title")).map(node => node.textContent.trim()),
                transcriptText: document.querySelector(".transcript-zone").textContent,
                mediaElements: document.querySelectorAll(".transcript-zone img, .transcript-zone video, .transcript-zone audio").length,
              };
            },
            clicks: () => [...clicks],
          };
        `,
        resolveDir: repoRoot,
        sourcefile: "agents-pointer-harness.jsx",
        loader: "jsx",
      },
      bundle: true,
      // Components import the agents' PNG logos, SVG icons and fonts, as in the other UI tests.
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
      format: "iife",
      platform: "browser",
      outfile: rendererPath,
      logLevel: "silent",
    });

    await writeFile(htmlPath, `<!doctype html><html><head>
      <link rel="stylesheet" href="${pathToFileURL(join(repoRoot, "src/renderer/styles.css")).href}">
      <style>.harness-layout { display: flex; width: 100%; height: 100%; padding: 20px; gap: 12px; background: var(--chat-surface); }
      .harness-chat { display: flex; flex: 1; min-width: 0; min-height: 0; }
      .harness-layout > .side-stack { transition: none; }</style>
      </head><body><div id="root"></div><script src="${pathToFileURL(rendererPath).href}"></script></body></html>`, "utf8");
    await writeFile(mainPath, String.raw`
      const { app, BrowserWindow } = require("electron");
      app.setPath("userData", process.env.AGENTS_POINTER_PROFILE);
      app.commandLine.appendSwitch("disable-gpu");
      app.whenReady().then(async () => {
        const win = new BrowserWindow({
          width: 1100, height: 700, show: false,
          webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
        });
        const requestedMedia = [];
        win.webContents.session.webRequest.onBeforeRequest((details, callback) => {
          const external = /^(https?|agenc-media):/.test(details.url);
          if (external) requestedMedia.push(details.url);
          callback({ cancel: external });
        });
        const evaluate = code => win.webContents.executeJavaScript(code, true);
        const settle = () => evaluate("(async () => window.__AGENTS_POINTER.settle())()");
        const snapshot = () => evaluate("window.__AGENTS_POINTER.snapshot()");
        const click = async selector => {
          const point = await evaluate("window.__AGENTS_POINTER.point(" + JSON.stringify(selector) + ")");
          // Chromium hit testing, not DOM.click/dispatchEvent: this is the
          // essential regression for the inherited pointer-events:none bug.
          win.webContents.sendInputEvent({ type: "mouseMove", ...point });
          win.webContents.sendInputEvent({ type: "mouseDown", ...point, button: "left", clickCount: 1 });
          win.webContents.sendInputEvent({ type: "mouseUp", ...point, button: "left", clickCount: 1 });
          await settle();
        };
        const waitForPane = async open => {
          const deadline = Date.now() + 2000;
          while (Date.now() < deadline) {
            if ((await snapshot()).paneOpen === open) return;
            await new Promise(resolve => setTimeout(resolve, 30));
          }
          throw new Error("Real pointer click did not " + (open ? "open" : "close") + " Agents: " + JSON.stringify(await snapshot()));
        };
        try {
          await win.loadFile(process.env.AGENTS_POINTER_HTML);
          const cases = [];
          for (const theme of ["", "theme-dark", "theme-glass", "theme-glass theme-dark"]) {
            for (const long of [false, true]) {
              await evaluate("(async () => window.__AGENTS_POINTER.render(" + long + ", " + JSON.stringify(theme) + "))()");
              const initial = await snapshot();
              await click(".agents-working");
              await waitForPane(true);
              const opened = await snapshot();
              await click(".agents-head-btn[title='Close']");
              await waitForPane(false);
              const closed = await snapshot();
              await click(".agents-working");
              await waitForPane(true);
              const reopened = await snapshot();
              const clicks = await evaluate("window.__AGENTS_POINTER.clicks()");
              cases.push({ theme, long, initial, opened, closed, reopened, clicks });
            }
          }
          process.stdout.write("AGENTS_POINTER_RESULT:" + JSON.stringify({ cases, requestedMedia }) + "\n");
          app.quit();
        } catch (error) {
          process.stderr.write(String(error && error.stack ? error.stack : error) + "\n");
          app.exit(1);
        }
      });
    `, "utf8");

    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profilePath}`, mainPath], {
        cwd: repoRoot,
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", AGENTS_POINTER_PROFILE: profilePath, AGENTS_POINTER_HTML: htmlPath },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      const timeout = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`Agents pointer harness timed out.\n${stderr}`));
      }, 30_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", code => {
        clearTimeout(timeout);
        if (code !== 0) reject(new Error(`Agents pointer harness exited with ${String(code)}.\n${stderr}`));
        else resolveOutput(stdout);
      });
    });
    const marker = "AGENTS_POINTER_RESULT:";
    const line = output.split("\n").find(entry => entry.startsWith(marker));
    if (line === undefined) throw new Error(`Missing agents pointer result.\n${output}`);
    return JSON.parse(line.slice(marker.length)) as HarnessResult;
  } finally {
    await rm(harnessDir, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform === "linux")("agents panel real pointer interaction", () => {
  it("opens and reopens from flow and overlay tickers without rendering Qwen tool echoes", async () => {
    const result = await runPointerHarness();
    expect(result.cases).toHaveLength(8);
    expect(result.requestedMedia).toEqual([]);
    for (const entry of result.cases) {
      const description = `${entry.theme || "light"} / ${entry.long ? "overflow" : "flow"}`;
      expect(entry.initial.overlay, description).toBe(entry.long);
      expect(entry.initial.overflow, description).toBe(entry.long);
      expect(entry.initial.pointerEvents, description).toBe("auto");
      expect(entry.initial.label, description).toBe("4 agents working");
      expect(entry.initial.paneOpen, description).toBe(false);
      expect(entry.closed.paneOpen, description).toBe(false);
      for (const state of [entry.opened, entry.reopened]) {
        expect(state.paneOpen, description).toBe(true);
        expect(state.cards, description).toEqual(["gold demand", "oil supply", "currency rates", "risk review"]);
      }
      for (const state of [entry.initial, entry.opened, entry.closed, entry.reopened]) {
        expect(state.mediaElements, description).toBe(0);
        expect(state.transcriptText, description).not.toMatch(/<tool_call>|<function=|<parameter=|INTERNAL_ARGUMENT_SENTINEL|agent-argument\.png/);
      }
      expect(entry.clicks, description).toEqual([
        { trusted: true, label: "4 agents working" },
        { trusted: true, label: "Close" },
        { trusted: true, label: "4 agents working" },
      ]);
    }
  }, 35_000);
});
