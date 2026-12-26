/**
 * Market read before it is opened (warmStart.ts): the panel then opens on
 * what was read, never on "opening market", and reads it again in place.
 * Without the warm-up, or offline, it opens as it always did.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

type PageResult = Record<string, unknown>;

/** Shared by every harness: a page helper set, and a wallet's money and services. */
const COMMON = String.raw`
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { flushSync } from "react-dom";
  import "./src/renderer/styles.css";
  import "./src/renderer/market.css";

  const usd = (cents) => ({ lamports: String(cents * 100000), usdCents: cents });
  const service = (name) => ({ listing: "L".repeat(32) + name.length, name, summary: null, description: null, category: null, tags: [],
    inputs: [], outputs: [], terms: [], details: "ready", price: usd(20), rating: null, ratingCount: 0, jobsDone: 0,
    provider: "P".repeat(32), deliverySecs: null });
  const settle = (ms = 120) => new Promise((done) => setTimeout(done, ms));
  const text = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
  const mount = (element) => {
    const root = createRoot(document.getElementById("root"));
    flushSync(() => root.render(element));
    return root;
  };
  const out = {};
`;

/** Bundle `harness` (which sets window.__RESULT to a promise), run it offscreen, return what it resolved to. */
async function runPage(name: string, harness: string): Promise<PageResult> {
  const dir = await mkdtemp(join(tmpdir(), `agenc-market-${name}-`));
  try {
    await build({
      stdin: { contents: COMMON + harness, resolveDir: repoRoot, sourcefile: `market-${name}-harness.jsx`, loader: "jsx" },
      bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"),
      loader: { ".png": "dataurl", ".svg": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl" }, logLevel: "silent",
    });
    await writeFile(join(dir, "index.html"), `<!doctype html><html class="theme-dark"><head><link rel="stylesheet" href="./renderer.css"></head><body><div id="root"></div><script src="./renderer.js"></script></body></html>`);
    await writeFile(join(dir, "main.cjs"), String.raw`
      const { app, BrowserWindow } = require("electron");
      app.setPath("userData", process.env.PAGE_PROFILE);
      app.commandLine.appendSwitch("disable-gpu");
      app.whenReady().then(async () => {
        const window = new BrowserWindow({ show: false, width: 1000, height: 700,
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true, backgroundThrottling: false } });
        window.webContents.session.webRequest.onBeforeRequest((request, callback) => callback({ cancel: /^(https?|wss?):/i.test(request.url) }));
        window.webContents.on("console-message", (_event, level, message) => { if (level >= 2) process.stderr.write("[page] " + message + "\n"); });
        try {
          await window.loadFile(process.env.PAGE_HTML);
          const result = await window.webContents.executeJavaScript("window.__RESULT", true);
          process.stdout.write("PAGE_RESULT:" + JSON.stringify(result) + "\n");
          app.quit();
        } catch (error) { process.stderr.write(String(error && error.stack || error) + "\n"); app.exit(1); }
      });
    `);
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${join(dir, "profile")}`, join(dir, "main.cjs")], {
        cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", PAGE_HTML: join(dir, "index.html"), PAGE_PROFILE: join(dir, "profile") },
      });
      let stdout = ""; let stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); fail(new Error(`timed out\n${stderr}`)); }, 30_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk; });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk; });
      child.on("close", code => { clearTimeout(timer); if (code === 0) done(stdout); else fail(new Error(`exit ${String(code)}\n${stderr}`)); });
    });
    const line = output.split("\n").find(entry => entry.startsWith("PAGE_RESULT:"));
    if (line === undefined) throw new Error(`no result\n${output}`);
    return JSON.parse(line.slice("PAGE_RESULT:".length)) as PageResult;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}


/** A wallet that answers like the preview's, each answer after `window.slow` ms, with every request counted. */
const WALLET = String.raw`
  import { createMockMarket } from "./src/renderer/src/devMockMarket.ts";
  import { MarketPane } from "./src/renderer/src/components/market/MarketPane.tsx";
  import { warmMarketPanel } from "./src/renderer/src/market.ts";
  import { warmServices } from "./src/renderer/src/components/market/useServices.ts";

  const mock = createMockMarket();
  const calls = [];
  window.slow = 0;
  window.offline = false;
  /** The marketplace's list cannot be read, while the wallet itself answers. */
  window.away = false;
  const bridge = { ...mock,
    marketCall: async (method, params) => {
      calls.push(method);
      if (window.slow) await settle(window.slow);
      if (window.offline || (window.away && method === "market.find")) return { ok: false, error: { code: "NETWORK", message: "The network cannot be reached." } };
      return mock.marketCall(method, params);
    },
  };
  // As the panel preview has it (market-preview.tsx).
  window.agenc = { ...bridge, platform: "linux", clipboardWrite: async () => {}, openExternal: async () => {} };
  const count = (method) => calls.filter((entry) => entry === method).length;
  const shown = () => ({
    waiting: text(document.querySelector(".market-notice-waiting")) || null,
    nav: document.querySelector(".market-nav") !== null,
    ticker: document.querySelector(".market-place:not([hidden]) .market-ticker") !== null,
  });
  /** Samples what is on screen every 20 ms for a while: whether the wait line or a ticker ever showed. */
  const watch = async (ms) => {
    let waited = false; let ticked = false;
    for (let spent = 0; spent < ms; spent += 20) {
      const now = shown();
      waited ||= now.waiting !== null; ticked ||= now.ticker;
      await settle(20);
    }
    return { waited, ticked };
  };
`;

const WARM = String.raw`
  window.__RESULT = (async () => {
    const state = await window.agenc.marketState(false);
    out.warmPanel = await warmMarketPanel(state);
    out.warmHire = await warmServices(state.network);
    const before = { overview: count("overview"), find: count("market.find") };
    // Every answer from now on is slow: what shows at once was read before.
    window.slow = 400;
    mount(React.createElement(MarketPane));
    await settle(40);
    out.opened = shown();
    const nav = document.querySelector(".market-nav");
    out.homeWatch = await watch(900);
    out.readAgain = count("overview") > before.overview;
    out.sameNav = nav !== null && nav.isConnected && document.querySelector(".market-nav") === nav;
    document.getElementById("market-tab-hire").click();
    await settle(40);
    const hire = document.getElementById("market-place-hire");
    out.hireTicker = hire.querySelector(".market-ticker") !== null;
    out.hireText = text(hire).slice(0, 200);
    out.hireWatch = await watch(1200);
    out.hireReadAgain = count("market.find") > before.find;
    out.hireAfter = text(hire).slice(0, 200);
    document.getElementById("market-tab-jobs").click();
    await settle(40);
    out.jobsTicker = document.getElementById("market-place-jobs").querySelector(".market-ticker") !== null;
    return out;
  })();
`;

const COLD = String.raw`
  window.__RESULT = (async () => {
    window.slow = 400;
    mount(React.createElement(MarketPane));
    await settle(40);
    out.opened = shown();
    await settle(2500);
    out.later = shown();
    return out;
  })();
`;

const OFFLINE = String.raw`
  window.__RESULT = (async () => {
    window.offline = true;
    const state = await window.agenc.marketState(false);
    out.warmPanel = await warmMarketPanel(state);
    out.warmHire = await warmServices(state.network);
    window.slow = 200;
    mount(React.createElement(MarketPane));
    await settle(40);
    out.opened = shown();
    await settle(1200);
    out.later = text(document.querySelector(".market-notice")).slice(0, 200);
    return out;
  })();
`;

const KEPT = String.raw`
  import { forgetWarmServices, recallServices } from "./src/renderer/src/components/market/useServices.ts";
  import { readKeptServices } from "./src/renderer/src/components/market/keptServices.ts";

  window.__RESULT = (async () => {
    await window.agenc.marketSetNetwork("mainnet");
    out.read = await warmServices("mainnet");
    // It is written down behind the read.
    let kept;
    for (let tries = 0; kept === undefined && tries < 100; tries++) { await settle(20); kept = await readKeptServices("mainnet"); }
    out.kept = kept?.page.services.length ?? 0;
    // A new start: the app remembers nothing, the disk does, and the marketplace is away.
    forgetWarmServices();
    window.away = true;
    await recallServices("mainnet");
    mount(React.createElement(MarketPane));
    await settle(400);
    document.getElementById("market-tab-hire").click();
    await settle(40);
    const hire = document.getElementById("market-place-hire");
    out.names = [...hire.querySelectorAll(".market-services .market-service")].map(text).filter(Boolean).length;
    out.skeleton = hire.querySelector(".market-skeleton") !== null;
    await settle(600);
    out.warning = text(hire.querySelector(".market-warn"));
    out.still = [...hire.querySelectorAll(".market-services .market-service")].map(text).filter(Boolean).length;
    return out;
  })();
`;

describe("Market read before it is opened", () => {
  it("opens on what was read, without the wait line, and reads it again in place", async () => {
    const result = await runPage("warm", WALLET + WARM);
    expect(result.warmPanel).toBe(true);
    expect(result.warmHire).toBe(true);
    expect(result.opened).toEqual({ waiting: null, nav: true, ticker: false });
    expect(result.homeWatch).toEqual({ waited: false, ticked: false });
    expect(result.readAgain).toBe(true);
    expect(result.sameNav).toBe(true);
    // Hire opens on its first page: no ticker, the services there, read again where they stand.
    expect(result.hireTicker).toBe(false);
    expect(String(result.hireText).length).toBeGreaterThan(0);
    expect(result.hireWatch).toEqual({ waited: false, ticked: false });
    expect(result.hireReadAgain).toBe(true);
    expect(result.hireAfter).toBe(result.hireText);
    expect(result.jobsTicker).toBe(false);
  }, 60_000);

  it("without the warm-up opens as before: the wait line, then the panel", async () => {
    const result = await runPage("cold", WALLET + COLD);
    expect(result.opened).toMatchObject({ waiting: "opening market", nav: false });
    expect(result.later).toMatchObject({ waiting: null, nav: true });
  }, 60_000);

  it("opens Hire on the list of an earlier start when the marketplace is away", async () => {
    const result = await runPage("kept", WALLET + KEPT);
    expect(result.read).toBe(true);
    expect(result.kept).toBeGreaterThan(0);
    expect(result.names).toBe(result.kept);
    expect(result.skeleton).toBe(false);
    expect(String(result.warning)).toContain("Try again");
    expect(result.still).toBe(result.kept);
  }, 60_000);

  it("offline it keeps nothing, and the panel opens as it does without it", async () => {
    const result = await runPage("offline", WALLET + OFFLINE);
    expect(result.warmPanel).toBe(false);
    expect(result.warmHire).toBe(false);
    expect(result.opened).toMatchObject({ waiting: "opening market", nav: false });
    expect(String(result.later)).toContain("Market did not answer");
  }, 60_000);
});
