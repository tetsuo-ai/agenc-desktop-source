import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { beforeAll, describe, expect, it } from "vitest";

interface HarnessResult {
  accounting: {
    capacity: string; available: string; meter: string; sourceTotal: string;
    sources: string; afterLateResponse: string; attributedModels: string;
    pollingSingleFlight: boolean; refreshAfterTurn: boolean; error: string;
    recovered: string; staleCallbackIgnored: boolean; staleGenerationIgnored: boolean;
    unknownCosts: boolean; knownCosts: boolean;
  };
  interaction: {
    modal: boolean; focusInside: boolean; tabWrap: boolean; reverseTabWrap: boolean;
    escaped: boolean; restoredFocus: boolean; docked: boolean; dockCompact: boolean;
    dockEscapeStaysOpen: boolean; unpinned: boolean; activity: boolean; backdrop: boolean;
  };
  appearances: {
    theme: string; width: number; padding: string; titleSize: string; metadataSize: string;
    textContrast: number; metadataContrast: number; backdrop: string; background: string;
    horizontalOverflow: boolean;
  }[];
  narrow: {
    left: number; right: number; top: number; bottom: number;
    viewportWidth: number; viewportHeight: number; horizontalOverflow: boolean; scrolls: boolean;
  };
}

const repoRoot = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const electronPath = require("electron") as string;

async function runContextHarness(): Promise<HarnessResult> {
  const directory = await mkdtemp(join(tmpdir(), "agenc-session-context-"));
  const rendererPath = join(directory, "renderer.js");
  const htmlPath = join(directory, "index.html");
  const mainPath = join(directory, "main.cjs");
  const profilePath = join(directory, "profile");
  try {
    await build({
      stdin: {
        contents: String.raw`
          import React from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { TokenCorePanel } from "./src/renderer/src/components/SessionContextPanel.tsx";

          // Only the panel's poll clock is controlled. Real promises and React
          // effects still run, including late responses from a previous model.
          const originalTimeout = window.setTimeout.bind(window);
          const originalClear = window.clearTimeout.bind(window);
          const polls = new Map();
          let nextPoll = 1000000;
          window.setTimeout = (callback, delay, ...args) => {
            if (delay !== 5000) return originalTimeout(callback, delay, ...args);
            const id = nextPoll++;
            polls.set(id, () => callback(...args));
            return id;
          };
          window.clearTimeout = (id) => { polls.delete(id); originalClear(id); };
          const requests = [];
          const accepted = [];
          let activeRequests = 0;
          let maxActiveRequests = 0;
          window.agenc = { usage: (sessionId) => new Promise((resolve, reject) => {
            activeRequests += 1;
            maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
            requests.push({ sessionId, model: props.model, settled: false, resolve, reject });
          }) };
          const usage = (model, windowTokens = 65536) => ({
            inputTokens: 100000, outputTokens: 1200, totalTokens: 101200,
            costUsd: 0, costKnown: false, contextModel: model, contextProvider: "test-provider",
            contextBreakdown: { model, provider: "test-provider", estimated: true, windowTokens,
              messageTokens: 8500, systemPromptTokens: 0, systemToolTokens: 11700,
              systemToolCount: 12, mcpToolTokens: 0, mcpToolCount: 0,
              deferredToolTokens: 30000, deferredToolCount: 25, memoryFileTokens: 0, memoryFileCount: 0 },
          });
          const lastUsage = { inputTokens: 1200, outputTokens: 50, totalTokens: 1250, costUsd: 0, costKnown: false };
          let visible = true;
          let activityCalls = 0;
          let props = {
            sessionId: "session-test", connectionGeneration: 0, model: "model-a", provider: "test-provider",
            modelLabel: "Model A", providerLabel: "Test provider", reportedContextTokens: 18300,
            lastUsage, lastTurnModels: ["Test / Model A"],
            spend: { ...usage("model-a"), turns: 3, turnsKnown: true, totalsKnown: true,
              modelUsage: [{ provider: "test-provider", model: "model-a", inputTokens: 1200,
                outputTokens: 50, totalTokens: 1250, turns: 1 }], unattributedTokens: 99950 },
            running: false, liveOutputTokens: 0, pinned: false,
            onTogglePinned: () => render({ pinned: !props.pinned }),
            onOpenActivity: () => { activityCalls += 1; },
            onClose: () => { visible = false; render(); },
            onUsageSnapshot: (sessionId, snapshot, connectionGeneration) => {
              accepted.push({ model: snapshot.contextModel, connectionGeneration });
            },
          };
          const root = createRoot(document.getElementById("root"));
          const render = (extra = {}) => {
            props = { ...props, ...extra };
            flushSync(() => root.render(React.createElement("div", {
              className: props.pinned ? "harness-host session-context-dock" : "harness-host",
            }, visible ? React.createElement(TokenCorePanel, props) : null)));
          };
          const settle = async () => {
            for (let frame = 0; frame < 3; frame += 1) await new Promise(resolve => requestAnimationFrame(resolve));
          };
          const resolveRequest = async (index, snapshot) => {
            const request = requests[index];
            if (!request || request.settled) throw new Error("Invalid request resolution " + index);
            request.settled = true; activeRequests -= 1; request.resolve(snapshot); await settle();
          };
          const rejectRequest = async (index) => {
            const request = requests[index];
            request.settled = true; activeRequests -= 1; request.reject(new Error("offline")); await settle();
          };
          const firePoll = async () => {
            const scheduled = [...polls.values()]; polls.clear();
            scheduled.forEach(callback => callback()); await settle();
          };
          const text = (selector) => (document.querySelector(selector)?.textContent ?? "").replace(/\s+/g, " ").trim();
          const button = (label) => document.querySelector('button[aria-label="' + label + '"]');
          const key = (value, shiftKey = false) => window.dispatchEvent(new KeyboardEvent("keydown", {
            key: value, shiftKey, bubbles: true, cancelable: true,
          }));
          const contrast = (foreground, background) => {
            const channels = color => color.match(/[\d.]+/g).map(Number);
            const fg = channels(foreground), bg = channels(background), alpha = fg[3] ?? 1;
            const luminance = rgb => rgb.slice(0, 3).map(value => {
              const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            }).reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
            const l1 = luminance(fg.slice(0, 3).map((value, i) => value * alpha + bg[i] * (1 - alpha)));
            const l2 = luminance(bg);
            return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
          };
          const reopen = async (extra = {}) => {
            document.getElementById("opener").focus(); visible = true; render(extra); await settle();
            await resolveRequest(requests.length - 1, usage(props.model));
          };
          document.getElementById("opener").focus(); render();

          window.__CONTEXT_HARNESS = {
            async accounting() {
              await settle();
              await resolveRequest(0, usage("model-a"));
              document.querySelector(".tcore-sources-toggle").click(); await settle();
              const initial = {
                capacity: text(".tcore-capacity"), available: text(".tcore-available"),
                meter: document.querySelector('[role="meter"]').getAttribute("aria-valuenow"),
                sourceTotal: text(".tcore-source-total"), sources: text(".tcore-sources"),
              };
              const costValues = () => [...document.querySelectorAll(".tcore-metrics article dl > div:last-child dd")]
                .map(node => node.textContent);
              const unknownCosts = costValues().every(value => value === "Not available");
              document.querySelector(".tcore-model-usage summary").click(); await settle();
              const attributedModels = text(".tcore-model-usage");
              render({ running: true }); await settle();
              const pendingPollRequest = requests.length - 1;
              const beforePoll = requests.length;
              await firePoll(); await firePoll();
              const noPollDuringRequest = requests.length === beforePoll && activeRequests === 1;
              await resolveRequest(pendingPollRequest, usage("model-a"));
              await firePoll();
              const nextPollRequest = requests.length - 1;
              const afterPoll = requests.length;
              await firePoll();
              const pollingSingleFlight = noPollDuringRequest && afterPoll === beforePoll + 1 &&
                requests.length === afterPoll && maxActiveRequests === 1;
              await resolveRequest(nextPollRequest, usage("model-a"));
              render({ running: false, lastUsage: { ...lastUsage, totalTokens: 1400 } }); await settle();
              const refreshAfterTurn = requests.length === afterPoll + 1 && polls.size === 0;
              const staleRequest = requests.length - 1;
              render({ model: "model-b", modelLabel: "Model B", reportedContextTokens: null }); await settle();
              const modelBRequest = requests.length - 1;
              await resolveRequest(modelBRequest, usage("model-b", 262144));
              const acceptedBeforeLate = accepted.length;
              await resolveRequest(staleRequest, usage("model-a", 65536));
              const afterLateResponse = text(".tcore-model") + " / " + text(".tcore-capacity");
              const staleCallbackIgnored = accepted.length === acceptedBeforeLate && accepted.at(-1).model === "model-b";
              button("Refresh session context").click(); await settle();
              await rejectRequest(requests.length - 1);
              const error = text(".tcore-status");
              button("Refresh session context").click(); await settle();
              await resolveRequest(requests.length - 1, usage("model-b", 262144));
              const recovered = text(".tcore-status");
              button("Refresh session context").click(); await settle();
              const oldConnectionRequest = requests.length - 1;
              render({ connectionGeneration: 1 }); await settle();
              await resolveRequest(requests.length - 1, usage("model-b", 400000));
              const acceptedBeforeOldConnection = accepted.length;
              await resolveRequest(oldConnectionRequest, usage("model-b", 65536));
              const staleGenerationIgnored = accepted.length === acceptedBeforeOldConnection &&
                accepted.at(-1).connectionGeneration === 1 && text(".tcore-capacity").includes("400.0k tokens");
              render({ lastUsage: { ...lastUsage, costKnown: true, costUsd: 0.25 },
                spend: { ...props.spend, costKnown: true, costUsd: 1.5 } });
              await settle();
              await resolveRequest(requests.length - 1, usage("model-b", 400000));
              const knownCosts = JSON.stringify(costValues()) === JSON.stringify(["$0.2500", "$1.5000"]);
              return { ...initial, attributedModels, pollingSingleFlight, refreshAfterTurn,
                afterLateResponse, staleCallbackIgnored, staleGenerationIgnored,
                unknownCosts, knownCosts, error, recovered };
            },
            async interaction() {
              visible = false; render(); await settle();
              await reopen();
              const panel = document.querySelector(".tcore");
              const modal = panel.getAttribute("role") === "dialog" && panel.getAttribute("aria-modal") === "true";
              const focusInside = document.activeElement === panel;
              const buttons = [...panel.querySelectorAll("button:not(:disabled)")];
              buttons.at(-1).focus(); key("Tab");
              const tabWrap = document.activeElement === buttons[0];
              key("Tab", true);
              const reverseTabWrap = document.activeElement === buttons.at(-1);
              key("Escape"); await settle();
              const escaped = !document.querySelector(".tcore");
              const restoredFocus = document.activeElement === document.getElementById("opener");
              await reopen();
              button("Pin Session context to the right side").click(); await settle();
              const docked = !!document.querySelector(".session-context-dock aside .tcore.docked") &&
                document.querySelector(".tcore").getAttribute("role") === null &&
                document.querySelector(".tcore").getAttribute("aria-modal") === null;
              const dockPanel = document.querySelector(".tcore.docked");
              const dockCompact = dockPanel.getBoundingClientRect().width <= 430 &&
                dockPanel.scrollWidth <= dockPanel.clientWidth &&
                getComputedStyle(dockPanel.querySelector(".tcore-metrics")).gridTemplateColumns.split(" ").length === 1;
              key("Escape"); await settle();
              const dockEscapeStaysOpen = !!document.querySelector(".tcore.docked");
              button("Show Session context as a floating panel").click(); await settle();
              const unpinned = !!document.querySelector('.tcore-overlay [role="dialog"]');
              [...document.querySelectorAll(".tcore button")].find(node => node.textContent === "Token activity").click();
              const activity = activityCalls === 1;
              document.querySelector(".tcore-overlay").click(); await settle();
              const backdrop = !document.querySelector(".tcore");
              await reopen({ modelLabel: "A deliberately long selected model title for compact inspector truncation" });
              return { modal, focusInside, tabWrap, reverseTabWrap, escaped, restoredFocus,
                docked, dockCompact, dockEscapeStaysOpen, unpinned, activity, backdrop };
            },
            async appearance(theme) {
              document.documentElement.className = "platform-mac " + theme;
              await settle();
              const panel = document.querySelector(".tcore");
              await Promise.all(panel.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {})));
              const style = getComputedStyle(panel);
              const title = getComputedStyle(panel.querySelector("h2"));
              const metadata = getComputedStyle(panel.querySelector(".tcore-head p"));
              return { theme, width: panel.getBoundingClientRect().width, padding: style.padding,
                titleSize: title.fontSize, metadataSize: metadata.fontSize,
                textContrast: contrast(title.color, style.backgroundColor),
                metadataContrast: contrast(metadata.color, style.backgroundColor),
                backdrop: style.backdropFilter, background: style.backgroundColor,
                horizontalOverflow: panel.scrollWidth > panel.clientWidth };
            },
            async narrow() {
              await settle();
              if (!document.querySelector(".tcore-sources")) document.querySelector(".tcore-sources-toggle").click();
              await settle();
              const panel = document.querySelector(".tcore"), rect = panel.getBoundingClientRect();
              return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
                viewportWidth: innerWidth, viewportHeight: innerHeight,
                horizontalOverflow: panel.scrollWidth > panel.clientWidth,
                scrolls: panel.scrollHeight > panel.clientHeight && getComputedStyle(panel).overflowY === "auto" };
            },
          };
        `,
        resolveDir: repoRoot,
        sourcefile: "context-panel-harness.jsx",
        loader: "jsx",
      },
      bundle: true,
      format: "iife",
      platform: "browser",
      outfile: rendererPath,
      logLevel: "silent",
    });
    await writeFile(htmlPath, `<!doctype html><html class="platform-mac"><head>
      <link rel="stylesheet" href="${pathToFileURL(join(directory, "renderer.css")).href}">
      <link rel="stylesheet" href="${pathToFileURL(join(repoRoot, "src/renderer/styles.css")).href}">
      <style>.harness-host.session-context-dock { height: 660px; }
      #opener { position: fixed; left: 8px; top: 8px; }</style></head>
      <body><button id="opener">Open context</button><div id="root"></div>
      <script src="${pathToFileURL(rendererPath).href}"></script></body></html>`, "utf8");
    await writeFile(mainPath, String.raw`
      const { app, BrowserWindow } = require("electron");
      app.setPath("userData", process.env.CONTEXT_PANEL_PROFILE);
      app.commandLine.appendSwitch("disable-gpu");
      app.whenReady().then(async () => {
        const win = new BrowserWindow({ width: 1000, height: 820, show: false,
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
        try {
          await win.loadFile(process.env.CONTEXT_PANEL_HTML);
          const accounting = await win.webContents.executeJavaScript("(async () => window.__CONTEXT_HARNESS.accounting())()", true);
          const interaction = await win.webContents.executeJavaScript("(async () => window.__CONTEXT_HARNESS.interaction())()", true);
          const appearances = [];
          for (const theme of ["", "theme-dark", "theme-glass", "theme-glass theme-dark"]) {
            appearances.push(await win.webContents.executeJavaScript(
              "(async () => window.__CONTEXT_HARNESS.appearance(" + JSON.stringify(theme) + "))()", true));
          }
          win.setContentSize(360, 480);
          const narrow = await win.webContents.executeJavaScript("(async () => window.__CONTEXT_HARNESS.narrow())()", true);
          process.stdout.write("CONTEXT_PANEL_RESULT:" + JSON.stringify({ accounting, interaction, appearances, narrow }) + "\n");
          app.quit();
        } catch (error) {
          process.stderr.write(String(error && error.stack ? error.stack : error) + "\n"); app.exit(1);
        }
      });
    `, "utf8");
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profilePath}`, mainPath], {
        cwd: repoRoot,
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", CONTEXT_PANEL_PROFILE: profilePath, CONTEXT_PANEL_HTML: htmlPath },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => {
        child.kill("SIGKILL"); reject(new Error(`Context panel harness timed out.\n${stderr}`));
      }, 20_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", code => {
        clearTimeout(timeout);
        if (code !== 0) reject(new Error(`Context panel harness exited with ${String(code)}.\n${stderr}`));
        else resolveOutput(stdout);
      });
    });
    const marker = "CONTEXT_PANEL_RESULT:";
    const line = output.split("\n").find(entry => entry.startsWith(marker));
    if (line === undefined) throw new Error(`Missing context panel result.\n${output}`);
    return JSON.parse(line.slice(marker.length)) as HarnessResult;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform === "linux")("rendered session context panel", () => {
  let result: HarnessResult;
  beforeAll(async () => { result = await runContextHarness(); }, 25_000);

  it("keeps reported usage separate from estimates and refreshes without stale responses", () => {
    expect(result.accounting.capacity).toBe("18.3k / 65.5k tokens");
    expect(result.accounting.available).toBe("Available47.2k tokens");
    expect(result.accounting.meter).toBe("28");
    expect(result.accounting.sourceTotal).toBe("Estimated loaded total20.2k");
    expect(result.accounting.sources).toContain("different counting method");
    expect(result.accounting.sources).toContain("not loaded");
    expect(result.accounting.afterLateResponse).toContain("Model B");
    expect(result.accounting.afterLateResponse).toContain("262.1k tokens");
    expect(result.accounting.afterLateResponse).not.toContain("65.5k");
    expect(result.accounting.attributedModels).toContain("Model not recorded");
    expect(result.accounting.pollingSingleFlight).toBe(true);
    expect(result.accounting.refreshAfterTurn).toBe(true);
    expect(result.accounting.staleCallbackIgnored).toBe(true);
    expect(result.accounting.staleGenerationIgnored).toBe(true);
    expect(result.accounting.unknownCosts).toBe(true);
    expect(result.accounting.knownCosts).toBe(true);
    expect(result.accounting.error).toContain("Snapshot unavailable");
    expect(result.accounting.recovered).toBe("Snapshot up to date");
  });

  it("supports modal focus, docking, theme contrast and a compact narrow viewport", () => {
    for (const [name, passed] of Object.entries(result.interaction)) expect(passed, name).toBe(true);
    for (const appearance of result.appearances) {
      expect(appearance.width, appearance.theme).toBeLessThanOrEqual(620);
      expect(appearance.titleSize).toBe("14px");
      expect(appearance.metadataSize).toBe("12px");
      expect(parseFloat(appearance.padding)).toBeLessThanOrEqual(20);
      expect(appearance.backdrop).toBe("none");
      expect(appearance.background).toBe(appearance.theme.includes("theme-dark") ? "rgb(28, 28, 31)" : "rgb(247, 247, 248)");
      expect(appearance.textContrast, appearance.theme).toBeGreaterThanOrEqual(4.5);
      expect(appearance.metadataContrast, appearance.theme).toBeGreaterThanOrEqual(4.5);
      expect(appearance.horizontalOverflow, appearance.theme).toBe(false);
    }
    expect(result.narrow.left).toBeGreaterThanOrEqual(19);
    expect(result.narrow.right).toBeLessThanOrEqual(result.narrow.viewportWidth - 19);
    expect(result.narrow.top).toBeGreaterThanOrEqual(19);
    expect(result.narrow.bottom).toBeLessThanOrEqual(result.narrow.viewportHeight - 19);
    expect(result.narrow.horizontalOverflow).toBe(false);
    expect(result.narrow.scrolls).toBe(true);
  });
});
