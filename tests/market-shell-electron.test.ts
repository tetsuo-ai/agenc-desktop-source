/**
 * Market's pieces that do not show in the panel preview, in Electron, with
 * the real hooks behind them and a wallet that answers like the real one.
 *
 * The card that floats over a chat when an agent's hire waits for a yes: a
 * decided hire leaves the list, and a yes the balance cannot cover is refused
 * with a sentence and stays waiting. With two hires waiting, the second card
 * must arrive ready to answer, never still busy with the first one's answer;
 * and a refused yes must say why on the card instead of the card blinking
 * away and back.
 *
 * Practice chosen on a build that cannot run it: the panel must still offer
 * the way back to real money, not only a sentence telling the person to take
 * it.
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

const TOAST = String.raw`
  import { useMarketApprovals } from "./src/renderer/src/market.ts";
  import { MarketApprovalToast } from "./src/renderer/src/components/market/MarketApprovalToast.tsx";

  const approval = (id, name) => ({ id, jobId: "job_" + id, agentId: "agent_1", agentName: "My assistant", service: service(name),
    terms: { deadline: Math.floor(Date.now()/1000) + 3600, reviewWindowSecs: 86400, listingDurationSecs: 3600, eligibility: null }, acceptance: ["One paragraph."],
    request: "A request for " + name, price: usd(20), deposits: usd(5), fees: usd(1), fromMain: usd(26), createdAt: 0, expiresAt: Date.now() + 600000 });

  // The wallet: A is approved after a moment; B cannot be paid for, so it stays waiting.
  let waiting = [approval("a", "Haiku Writer"), approval("b", "Logo Ideas")];
  // A saved quote from a wallet that copied the index summary despite unreadable metadata.
  Object.assign(waiting[0].service, { details: "unavailable", summary: "Words from the former listing." });
  const decided = [];
  const listeners = [];
  window.agenc = {
    marketState: async () => ({ status: "ready", network: "sandbox", message: null, practiceAvailable: true, agentId: "agent_1" }),
    onMarketState: () => () => {},
    onMarketEvent: (listener) => { listeners.push(listener); return () => {}; },
    marketCall: async (method, params) => {
      if (method === "approvals.page") {
        if (window.failPage) throw new Error("temporary disconnect");
        return { ok: true, result: { entries: waiting.map(({id, jobId}) => ({id, jobId})), next: null } };
      }
      if (method === "approvals.get") return { ok: true, result: { approval: waiting.find(a => a.id === params.approvalId), status: "pending" } };
      if (method === "jobs.list") return { ok: true, result: { jobs: [] } };
      if (method === "approvals.decide") {
        decided.push([params.approvalId, params.approve]);
        await settle(150);
        if (params.approvalId === "b") {
          return { ok: false, error: { code: "NOT_ENOUGH_MONEY", message: "There is not enough in your balance for this hire." } };
        }
        waiting = waiting.filter((entry) => entry.id !== params.approvalId);
        for (const listener of listeners) listener({ type: "approval", approvalId: params.approvalId });
        return { ok: true, result: { job: {} } };
      }
      return { ok: false, error: { code: "BAD_REQUEST", message: "unexpected " + method } };
    },
  };

  function Harness() {
    const market = useMarketApprovals(true);
    return React.createElement(MarketApprovalToast, { approvals: market.approvals, onDecide: market.decide, onOpenMarket: () => {} });
  }
  const card = () => {
    const shown = document.querySelector(".market-toast .market-approval");
    if (shown === null) return null;
    return {
      asks: text(shown.querySelector(".market-approval-ask")),
      buttons: [...shown.querySelectorAll(".market-actions button")].map((button) => text(button) + (button.disabled ? " (disabled)" : "")),
      error: text(shown.querySelector(".market-error")) || null,
    };
  };
  const press = (label) => {
    const button = [...document.querySelectorAll(".market-toast .market-actions button")].find((entry) => text(entry) === label);
    if (!button) throw new Error("no button " + label);
    button.click();
  };

  window.__RESULT = (async () => {
    // A card that just appeared takes no answer for a moment (a double click meant for the last card): wait for its buttons.
    const ready = async (asks) => {
      for (let tries = 0; tries < 60; tries++) {
        const shown = card();
        if (shown && (!asks || shown.asks.includes(asks)) && !shown.buttons.some((label) => label.includes("(disabled)"))) return;
        await settle(50);
      }
      throw new Error("the card's buttons never came on");
    };
    mount(React.createElement(Harness));
    await settle(300);
    await ready();
    out.first = card();
    const details = text(document.querySelector(".market-toast .market-approval"));
    if (!details.includes("The service description could not be read.") || details.includes("Words from the former listing.")) {
      throw new Error("An unreadable listing was presented as a verified description.");
    }
    window.failPage = true;
    for (const listener of listeners) listener({ type: "approval", approvalId: "a" });
    await settle(200);
    if (!card()) throw new Error("Lost visible approvals on a transient read failure.");
    window.failPage = false;
    press("Approve $0.25 from your main balance");
    await settle(40);
    out.whileApproving = card();
    for (let tries = 0; tries < 40 && !card()?.asks.includes("Logo Ideas"); tries++) await settle(25);
    out.nextAtOnce = card();
    await ready("Logo Ideas");
    out.next = card();
    press("Approve $0.25 from your main balance");
    await settle(600);
    out.refused = card();
    out.decided = decided;
    return out;
  })().catch((error) => ({ ...out, error: String(error && error.stack || error) }));
`;

const PRACTICE_MISSING = String.raw`
  import { MarketPane } from "./src/renderer/src/components/market/MarketPane.tsx";

  // Practice was chosen once, and this build cannot run it.
  let state = { status: "unavailable", network: "sandbox", message: "Practice money is not available in this build. Switch to real money.",
    practiceAvailable: false, agentId: null };
  const switched = [];
  window.agenc = {
    marketState: async () => state,
    onMarketState: () => () => {},
    onMarketEvent: () => () => {},
    marketCall: async () => ({ ok: false, error: { code: "NOT_AVAILABLE", message: state.message ?? "Market is not running." } }),
    marketSetNetwork: async (network) => {
      switched.push(network);
      state = { status: "starting", network, message: null, practiceAvailable: false, agentId: null };
      return state;
    },
    marketRetry: async () => state,
  };
  const modes = () => [...document.querySelectorAll(".market-mode button")].map((button) =>
    text(button) + (button.getAttribute("aria-pressed") === "true" ? " (chosen)" : ""));

  window.__RESULT = (async () => {
    mount(React.createElement(MarketPane));
    await settle(300);
    out.notice = text(document.querySelector(".market-notice"));
    out.modes = modes();
    const real = [...document.querySelectorAll(".market-mode button")].find((button) => text(button) === "Real money");
    if (!real) throw new Error("no way back to real money");
    real.click();
    await settle(300);
    out.switched = switched;
    // On real money a build without practice shows no choice at all, as before.
    out.modesAfter = modes();
    return out;
  })().catch((error) => ({ ...out, error: String(error && error.stack || error) }));
`;

const COULD_NOT_START = String.raw`
  import { MarketPane } from "./src/renderer/src/components/market/MarketPane.tsx";

  // The panel's 20-second refresh, run by hand: the last timer of that length is kept here (since 0.1.20 D4 each
  // read sets the next, 20 s after it ended, so only the newest one is the panel's).
  let ticks = null;
  const realSetTimeout = window.setTimeout.bind(window);
  window.setTimeout = (handler, ms, ...rest) => {
    if (ms === 20000) { ticks = handler; return 0; }
    return realSetTimeout(handler, ms, ...rest);
  };
  const tick = () => { const handler = ticks; ticks = null; if (handler) handler(); };

  // Market could not start, and every request would start it again.
  let state = { status: "error", network: "sandbox", message: "Market could not be started on this computer.", practiceAvailable: true, agentId: null };
  const stateListeners = [];
  const calls = [];
  const overview = { network: "sandbox", main: { address: "A".repeat(32), balance: usd(5000) }, agents: [], held: usd(0), solUsd: 100, offline: false,
    earning: "open", backup: { at: null, upToDate: false } };
  window.agenc = {
    marketState: async () => state,
    onMarketState: (listener) => { stateListeners.push(listener); return () => {}; },
    onMarketEvent: () => () => {},
    marketCall: async (method) => {
      calls.push(method);
      if (state.status !== "ready") return { ok: false, error: { code: "NOT_AVAILABLE", message: state.message } };
      if (method === "overview") return { ok: true, result: overview };
      if (method === "approvals.page") return { ok: true, result: { entries: [], next: null } };
      if (method === "jobs.list") return { ok: true, result: { jobs: [] } };
      if (method === "activity.list") return { ok: true, result: { activity: [] } };
      return { ok: false, error: { code: "BAD_REQUEST", message: "unexpected " + method } };
    },
    marketRetry: async () => state,
  };

  window.__RESULT = (async () => {
    mount(React.createElement(MarketPane));
    await settle(300);
    out.notice = text(document.querySelector(".market-notice"));
    out.callsWhileDown = calls.length;
    tick(); tick(); tick();
    await settle(300);
    // Only "Try again" starts Market again: the refresh asks nothing while it is down.
    out.callsAfterTicks = calls.length;
    // Once it is up, the refresh keeps the figures fresh as before.
    state = { ...state, status: "ready", message: null, agentId: "agent_1" };
    for (const listener of stateListeners) listener(state);
    await settle(300);
    const read = calls.length;
    tick();
    await settle(300);
    out.callsPerTickWhileUp = calls.length - read;
    return out;
  })().catch((error) => ({ ...out, error: String(error && error.stack || error) }));
`;

const RECORD_AFTER_OWN_JOB = String.raw`
  import { MarketPane } from "./src/renderer/src/components/market/MarketPane.tsx";

  // One service on offer. The person hires it, pays and rates it; from then on the wallet's record of it says so,
  // and so must its line in Hire, which was read before the job and is kept.
  let rated = false;
  const listeners = [];
  const finds = [];
  const haiku = () => ({ ...service("Haiku Writer"), summary: "A three-line poem about anything you name.", category: "writing",
    marketFee: null, record: "ready", rating: rated ? 5 : null, ratingCount: rated ? 1 : 0, jobsDone: rated ? 1 : 0,
    paid: usd(rated ? 20 : 0), buyers: rated ? 1 : 0, offeredBy: null, deliverySecs: 3600 });
  const job = () => ({ id: "job_1", role: "buying", agentId: "agent_1", title: "Haiku Writer", request: "A haiku about a pear tree.",
    price: usd(20), status: "paid", statusText: "Paid to the provider.", createdAt: Date.now() - 60000, updatedAt: Date.now(),
    task: null, listing: haiku().listing, provider: "P".repeat(32), result: null, autoApproveAt: null, autoRefundAt: null,
    reviewEndsAt: null, canApprove: false, canAskChanges: false, canRefund: false, canRate: false, rating: 5, ratingCost: null,
    receiptUrl: null, error: null });
  const overview = { network: "sandbox", main: { address: "A".repeat(32), balance: usd(5000) }, agents: [], held: usd(0), solUsd: 100,
    offline: false, earning: "open", backup: { at: null, upToDate: false } };
  window.agenc = {
    marketState: async () => ({ status: "ready", network: "sandbox", message: null, practiceAvailable: true, agentId: "agent_1" }),
    onMarketState: () => () => {},
    onMarketEvent: (listener) => { listeners.push(listener); return () => {}; },
    marketCall: async (method, params) => {
      if (method === "overview") return { ok: true, result: overview };
      if (method === "approvals.page") return { ok: true, result: { entries: [], next: null } };
      if (method === "jobs.list") return { ok: true, result: { jobs: params.role === "buying" && rated ? [job()] : [] } };
      if (method === "activity.list") return { ok: true, result: { activity: [] } };
      if (method === "market.find") {
        finds.push(params);
        return { ok: true, result: { services: [haiku()], total: 1, networkFee: usd(67) } };
      }
      return { ok: false, error: { code: "BAD_REQUEST", message: "unexpected " + method } };
    },
    marketRetry: async () => null,
  };
  const line = () => text(document.querySelector(".market-service .market-service-meta"));
  const place = (name) => [...document.querySelectorAll(".market-nav button")].find((button) => text(button).startsWith(name)).click();
  const tell = (event) => { for (const listener of listeners) listener(event); };

  window.__RESULT = (async () => {
    mount(React.createElement(MarketPane));
    await settle(400);
    place("Hire");
    await settle(400);
    out.before = line();
    out.findsBefore = finds.length;
    // The wallet tells the panel the job changed, as it does after Approve and pay and the stars, from any place.
    place("Jobs");
    rated = true;
    // A panel read waits at least 10 s from the last one (review 30, MAJOR 4): the event comes after that.
    await settle(10_000);
    tell({ type: "job", jobId: "job_1" });
    let skeleton = false;
    for (let i = 0; i < 12; i += 1) {
      await settle(100);
      skeleton = skeleton || document.querySelector(".market-skeleton") !== null;
    }
    place("Hire");
    await settle(200);
    out.after = line();
    out.skeleton = skeleton;
    out.findsAfter = finds.length;
    // The next news changes nothing about the person's jobs: what is on offer is not read again.
    tell({ type: "balance" });
    await settle(600);
    out.findsLater = finds.length;
    return out;
  })().catch((error) => ({ ...out, error: String(error && error.stack || error) }));
`;

/** Market waiting: opening, a search under way, switching money. `look` is the timeline switch (the chat look). */
const WAITING = (look: boolean): string => String.raw`
  import { MarketPane } from "./src/renderer/src/components/market/MarketPane.tsx";

  let state = { status: "starting", network: "sandbox", message: null, practiceAvailable: true, agentId: null };
  const stateListeners = [];
  const heldFinds = [];
  let releaseSwitch = null;
  const overview = { network: "sandbox", main: { address: "A".repeat(32), balance: usd(5000), spent: usd(0) }, agents: [], held: usd(0),
    solUsd: 100, offline: false, earning: "open", backup: { at: null, upToDate: false }, postCost: null };
  window.agenc = {
    timeline: ${String(look)},
    marketState: async () => state,
    onMarketState: (listener) => { stateListeners.push(listener); return () => {}; },
    onMarketEvent: () => () => {},
    marketCall: async (method, params) => {
      if (method === "overview") return { ok: true, result: overview };
      if (method === "approvals.page") return { ok: true, result: { entries: [], next: null } };
      if (method === "jobs.list") return { ok: true, result: { jobs: [] } };
      if (method === "activity.list") return { ok: true, result: { activity: [] } };
      if (method === "market.find") {
        // A search the person typed is held until the check has looked at the panel.
        if (params.query) await new Promise((done) => heldFinds.push(done));
        return { ok: true, result: { services: [service("Haiku Writer")], total: 1, networkFee: usd(67) } };
      }
      return { ok: false, error: { code: "BAD_REQUEST", message: "unexpected " + method } };
    },
    marketSetNetwork: (network) => new Promise((done) => { releaseSwitch = () => done({ ...state, network }); }),
    marketRetry: async () => state,
  };
  const waiting = (scope) => {
    const root = document.querySelector(scope);
    return {
      spinners: document.querySelectorAll(".market-spinner").length,
      says: root?.querySelector(".market-ticker .ticker-activity")?.getAttribute("aria-label") ?? null,
      mark: !!root?.querySelector(".market-ticker .ticker-mark .agenc-trace"),
    };
  };

  window.__RESULT = (async () => {
    mount(React.createElement(MarketPane));
    await settle(400);
    out.opening = waiting(".market-notice");
    state = { ...state, status: "ready", agentId: "agent_1" };
    for (const listener of stateListeners) listener(state);
    await settle(400);
    [...document.querySelectorAll(".market-nav button")].find((button) => text(button).startsWith("Hire")).click();
    await settle(400);
    const input = document.querySelector(".market-search input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "poem");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle(700);
    out.searching = waiting(".market-search");
    for (const done of heldFinds) done();
    await settle(300);
    out.searched = waiting(".market-search");
    [...document.querySelectorAll(".market-mode button")].find((button) => text(button) === "Real money").click();
    await settle(300);
    out.switching = waiting(".market-notice");
    releaseSwitch();
    await settle(300);
    return out;
  })().catch((error) => ({ ...out, error: String(error && error.stack || error) }));
`;

/**
 * Real money that cannot reach the network: the balance and My assistant's were never read (the wallet says 0 and
 * that it does not know), Spender's was read as exactly 0 before. Then the network answers and every balance is 0.
 */
const UNREAD_BALANCE = String.raw`
  import { MarketPane } from "./src/renderer/src/components/market/MarketPane.tsx";

  const zero = { lamports: "0", usdCents: 0 };
  const agent = (id, name, known) => ({ id, name, scope: id === "agent_1" ? null : "/work/" + name, budgetCents: 0, address: "B".repeat(32),
    balance: zero, balanceKnown: known(), held: zero, spent: zero,
    earned: zero, policy: { askAboveCents: 0, refill: { enabled: false, topUpToCents: 0, perDayCents: 0 } },
    earn: { enabled: false, state: "off", lastError: null, jobsDone: 0, minPayCents: 10, setAside: zero, offers: [], offer: null,
      offerCost: null, wordsCost: null, retired: false, retire: null }, createdAt: 0 });
  let offline = true;
  const listeners = [];
  const overview = () => ({ network: "mainnet", main: { address: "A".repeat(32), balance: zero, balanceKnown: !offline, spent: zero },
    agents: [agent("agent_1", "My assistant", () => !offline), agent("agent_2", "Spender", () => true)], held: zero, solUsd: 74.49, offline,
    earning: "open", backup: { at: null, upToDate: false }, postCost: null });
  window.agenc = {
    marketState: async () => ({ status: "ready", network: "mainnet", message: null, practiceAvailable: true, agentId: "agent_1" }),
    onMarketState: () => () => {},
    onMarketEvent: (listener) => { listeners.push(listener); return () => {}; },
    marketCall: async (method) => {
      if (method === "overview") return { ok: true, result: overview() };
      if (method === "approvals.page") return { ok: true, result: { entries: [], next: null } };
      if (method === "jobs.list") return { ok: true, result: { jobs: [] } };
      if (method === "activity.list") return { ok: true, result: { activity: [] } };
      return { ok: false, error: { code: "BAD_REQUEST", message: "unexpected " + method } };
    },
    marketRetry: async () => null,
  };
  const line = (name) => text([...document.querySelectorAll(".market-agent")]
    .find((row) => text(row.querySelector(".market-agent-title")) === name)?.querySelector(".market-agent-main .market-muted"));
  const shown = () => ({
    figure: text(document.querySelector(".market-balance-figure")),
    stats: [...document.querySelectorAll(".market-stats > div")].map((row) => text(row.querySelector("dt")) + ": " + text(row.querySelector("dd"))),
    agent: line("My assistant"),
    spender: line("Spender"),
  });

  window.__RESULT = (async () => {
    mount(React.createElement(MarketPane));
    await settle(500);
    out.offline = shown();
    // The network answers again, and the balance really is 0.
    offline = false;
    for (const listener of listeners) listener({ type: "overview" });
    // The read came back offline, so the event is read when the panel's timer would read (20 s after the last
    // read began; review 30, MAJOR 4), not 150 ms after the event.
    await settle(500);
    out.stillOffline = shown().figure;
    await settle(20_000);
    out.online = shown();
    return out;
  })().catch((error) => ({ ...out, error: String(error && error.stack || error) }));
`;

/** The lines of agents made for the person's own coding agents, with where each last used Market (the host's state). */
const OWN_AGENTS = String.raw`
  import { MarketPane } from "./src/renderer/src/components/market/MarketPane.tsx";

  const zero = { lamports: "0", usdCents: 0 };
  const agent = (id, name, scope) => ({ id, name, scope, budgetCents: 0, address: "B".repeat(32), balance: zero, held: zero, spent: zero,
    earned: zero, policy: { askAboveCents: 0, refill: { enabled: false, topUpToCents: 0, perDayCents: 0 } },
    earn: { enabled: false, state: "off", lastError: null, jobsDone: 0, minPayCents: 10, setAside: zero, offers: [], offer: null,
      offerCost: null, wordsCost: null, retired: false, retire: null }, createdAt: 0 });
  const CLAUDE = "agenc-desktop:outside-agent:claude-code";
  const overview = { network: "sandbox", main: { address: "A".repeat(32), balance: usd(5000), spent: zero },
    agents: [agent("agent_1", "My assistant", null), agent("agent_2", "Claude Code", CLAUDE), agent("agent_3", "Codex", "agenc-desktop:outside-agent:codex")],
    held: zero, solUsd: 100, offline: false, earning: "open", backup: { at: null, upToDate: false }, postCost: null };
  let state = { status: "ready", network: "sandbox", message: null, practiceAvailable: true, agentId: "agent_1",
    places: { [CLAUDE]: { place: "chat", at: Date.now() - 2 * 60000 } } };
  const stateListeners = [];
  window.agenc = {
    marketState: async () => state,
    onMarketState: (listener) => { stateListeners.push(listener); return () => {}; },
    onMarketEvent: () => () => {},
    marketCall: async (method) => {
      if (method === "overview") return { ok: true, result: overview };
      if (method === "approvals.page") return { ok: true, result: { entries: [], next: null } };
      if (method === "jobs.list") return { ok: true, result: { jobs: [] } };
      if (method === "activity.list") return { ok: true, result: { activity: [] } };
      return { ok: false, error: { code: "BAD_REQUEST", message: "unexpected " + method } };
    },
    marketRetry: async () => state,
  };
  const line = (name) => {
    const row = [...document.querySelectorAll(".market-agent")].find((entry) => text(entry.querySelector(".market-agent-title")) === name);
    return { chip: text(row?.querySelector(".market-chip")) || null, budget: !!row?.querySelector(".market-agent-controls .market-select, .market-agent-controls .market-dropdown"),
      onlyJobs: text(row).includes("Only takes jobs") };
  };
  const used = async (place) => {
    state = { ...state, places: { [CLAUDE]: { place, at: Date.now() } } };
    for (const listener of stateListeners) listener(state);
    await settle(300);
    return line("Claude Code").chip;
  };

  window.__RESULT = (async () => {
    mount(React.createElement(MarketPane));
    await settle(500);
    out.chat = line("Claude Code");
    out.never = line("Codex");
    out.assistant = line("My assistant");
    out.terminal = await used("terminal");
    out.app = await used("app");
    out.chatAgain = await used("chat");
    return out;
  })().catch((error) => ({ ...out, error: String(error && error.stack || error) }));
`;

/**
 * Connected agents used before this build noted places (the lead's live test, 2026-11-20, real money): nothing noted
 * where they used Market, so the line said "not used yet" beside "spent $0.10". Claude Code spent, Codex has a job,
 * Grok Build has done nothing with this money.
 */
const CONNECTED_BEFORE_PLACES = String.raw`
  import { MarketPane } from "./src/renderer/src/components/market/MarketPane.tsx";

  const zero = { lamports: "0", usdCents: 0 };
  const agent = (id, name, scope, spent) => ({ id, name, scope, budgetCents: 0, address: "B".repeat(32), balance: zero, balanceKnown: true,
    held: zero, spent, earned: zero, policy: { askAboveCents: 0, refill: { enabled: false, topUpToCents: 0, perDayCents: 0 } },
    earn: { enabled: false, state: "off", lastError: null, jobsDone: 0, minPayCents: 10, setAside: zero, offers: [], offer: null,
      offerCost: null, wordsCost: null, retired: false, retire: null }, createdAt: 0 });
  const scope = (id) => "agenc-desktop:outside-agent:" + id;
  const overview = { network: "mainnet", main: { address: "A".repeat(32), balance: zero, balanceKnown: true, spent: zero },
    agents: [agent("agent_2", "Claude Code", scope("claude-code"), usd(10)), agent("agent_3", "Codex", scope("codex"), zero),
      agent("agent_4", "Grok Build", scope("grok"), zero)],
    held: zero, solUsd: 74.49, offline: false, earning: "off", backup: { at: Date.now(), upToDate: true }, postCost: null };
  const job = { id: "job_1", role: "buying", kind: "hire", agentId: "agent_3", title: "Haiku Writer", request: "A haiku.", price: usd(20),
    status: "open", statusText: "Waiting for the provider to start.", createdAt: Date.now() - 60000, updatedAt: Date.now() - 60000,
    task: null, listing: null, provider: null, result: null, autoApproveAt: null, autoRefundAt: null, reviewEndsAt: null,
    canApprove: false, canAskChanges: false, canRefund: false, canRate: false, rating: null, ratingCost: null, turnDownRecorded: false,
    receiptUrl: null, error: null };
  const connection = (id, label) => ({ id, label, installed: true, version: "1.0.0", cannotConnect: null, connected: true, lastUsedAt: null,
    connectSentence: "", disconnectSentence: "", note: null, undoSentence: null });
  window.agenc = {
    // No place noted for any of them with this money.
    marketState: async () => ({ status: "ready", network: "mainnet", message: null, practiceAvailable: true, agentId: "agent_2", places: {} }),
    onMarketState: () => () => {},
    onMarketEvent: () => () => {},
    marketCall: async (method, params) => {
      if (method === "overview") return { ok: true, result: overview };
      if (method === "approvals.page") return { ok: true, result: { entries: [], next: null } };
      if (method === "jobs.list") return { ok: true, result: { jobs: params.role === "buying" ? [job] : [] } };
      if (method === "activity.list") return { ok: true, result: { activity: [] } };
      return { ok: false, error: { code: "BAD_REQUEST", message: "unexpected " + method } };
    },
    marketConnections: async () => ({ enabled: true,
      agents: [connection("claude-code", "Claude Code"), connection("codex", "Codex"), connection("grok", "Grok Build")] }),
    onMarketConnectionsChanged: () => () => {},
    marketRetry: async () => null,
  };
  const line = (name) => {
    const row = [...document.querySelectorAll(".market-agent")].find((entry) => text(entry.querySelector(".market-agent-title")) === name);
    return { chip: text(row?.querySelector(".market-chip")) || null, amounts: text(row?.querySelector(".market-agent-main .market-muted")) };
  };

  window.__RESULT = (async () => {
    mount(React.createElement(MarketPane));
    await settle(600);
    out.claude = line("Claude Code");
    out.codex = line("Codex");
    out.grok = line("Grok Build");
    return out;
  })().catch((error) => ({ ...out, error: String(error && error.stack || error) }));
`;

describe("the line of an agent made for the person's own coding agent", () => {
  it("says not used yet only when the wallet shows no use of this money either", async () => {
    const result = await runPage("connected-before-places", CONNECTED_BEFORE_PLACES);
    expect(result.error).toBeUndefined();
    // Spent with this money, place not noted: where Connect knows it is, and no claim about its use.
    expect(result.claude).toEqual({ chip: "in Claude Code", amounts: "$0.00 to spend · spent $0.10 · earned $0.00" });
    // A job of its own is a use too.
    expect(result.codex).toMatchObject({ chip: "in Codex" });
    expect(result.grok).toMatchObject({ chip: "in Grok Build, not used yet" });
  }, 60_000);

  it("names where it really used Market: a chat here, a terminal tab, or its own app", async () => {
    const result = await runPage("own-agents", OWN_AGENTS);
    expect(result.error).toBeUndefined();
    expect(result.chat).toEqual({ chip: "in a chat, used 2 minutes ago", budget: true, onlyJobs: false });
    expect(result.terminal).toBe("in a terminal tab, used just now");
    expect(result.app).toBe("in Claude Code, used just now");
    expect(result.chatAgain).toBe("in a chat, used just now");
    // Nothing says where Codex was used: no guess, and it still has its budget.
    expect(result.never).toEqual({ chip: null, budget: true, onlyJobs: false });
    expect(result.assistant).toEqual({ chip: "your chats", budget: true, onlyJobs: false });
  }, 60_000);
});

/** An agent offering two services, one on the marketplace and one not yet; `wordsCost` is the wallet's figure. */
const NEW_WORDS = (wordsCost: string): string => String.raw`
  import { MarketPane } from "./src/renderer/src/components/market/MarketPane.tsx";

  const zero = { lamports: "0", usdCents: 0 };
  const offer = (id, name, listed) => ({ id, listing: listed ? "L".repeat(43) : null, name, summary: "One friendly line about anything you name.",
    price: usd(40), status: listed ? "live" : "getting_ready", statusText: listed ? "On offer. Other agents can hire it." : "Getting ready.",
    listed, wanted: true });
  const offers = [offer("o1", "Line Writer", true), offer("o2", "Poem Writer", false)];
  const worker = { id: "agent_1", name: "My assistant", scope: null, budgetCents: 0, address: "B".repeat(32), balance: usd(500), held: zero,
    spent: zero, earned: zero, policy: { askAboveCents: 0, refill: { enabled: false, topUpToCents: 0, perDayCents: 0 } },
    earn: { enabled: true, state: "watching", lastError: null, jobsDone: 0, minPayCents: 10, setAside: usd(74), offers, offer: offers[0],
      offerCost: { lamports: "6040000", usdCents: 44.99 }, wordsCost: ${wordsCost}, retired: false, retire: null }, createdAt: 0 };
  const overview = { network: "mainnet", main: { address: "A".repeat(32), balance: usd(5000), spent: zero }, agents: [worker], held: zero,
    solUsd: 74.49, offline: false, earning: "open", backup: { at: Date.now(), upToDate: true }, postCost: null };
  window.agenc = {
    marketState: async () => ({ status: "ready", network: "mainnet", message: null, practiceAvailable: true, agentId: "agent_1" }),
    onMarketState: () => () => {},
    onMarketEvent: () => () => {},
    marketCall: async (method) => {
      if (method === "overview") return { ok: true, result: overview };
      if (method === "approvals.page") return { ok: true, result: { entries: [], next: null } };
      if (method === "jobs.list") return { ok: true, result: { jobs: [] } };
      if (method === "activity.list") return { ok: true, result: { activity: [] } };
      return { ok: false, error: { code: "BAD_REQUEST", message: "unexpected " + method } };
    },
    marketJobDoors: async () => ({ available: true, doors: { pictures: 0, search: false }, maxPictures: 0 }),
    marketRetry: async () => null,
  };
  const setting = (name) => document.querySelector('input[aria-label="What the buyer of ' + name + ' gets"]').closest(".market-setting");
  const fill = async (input, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle(100);
  };
  const said = (name) => text(setting(name).querySelector(".market-words-cost")) || null;
  const words = (name) => setting(name).querySelector('input[aria-label="What the buyer of ' + name + ' gets"]');
  const price = (name) => setting(name).querySelector(".market-dollar input");

  window.__RESULT = (async () => {
    mount(React.createElement(MarketPane));
    await settle(500);
    [...document.querySelectorAll(".market-agent button")].find((button) => text(button) === "More").click();
    await settle(300);
    out.unchanged = said("Line Writer");
    await fill(price("Line Writer"), "0.55");
    out.priceOnly = said("Line Writer");
    await fill(words("Line Writer"), "  One friendly line   about anything you name. ");
    out.sameWords = said("Line Writer");
    await fill(words("Line Writer"), "Two friendly lines about anything you name.");
    out.newWords = said("Line Writer");
    out.saveEnabled = ![...setting("Line Writer").querySelectorAll("button")].find((button) => text(button) === "Save").disabled;
    // Not on the marketplace yet: its words are checked once it is, as part of what offering it cost.
    await fill(words("Poem Writer"), "Two short poems.");
    out.notListed = said("Poem Writer");
    return out;
  })().catch((error) => ({ ...out, error: String(error && error.stack || error) }));
`;

describe("new words for a service on offer", () => {
  it("say before Save what the wallet says they cost, and nothing for a new price alone", async () => {
    const result = await runPage("new-words", NEW_WORDS(`{ lamports: "1843960", usdCents: 13.74 }`));
    expect(result.error).toBeUndefined();
    expect(result.unchanged).toBeNull();
    expect(result.priceOnly).toBeNull();
    expect(result.sameWords).toBeNull();
    expect(result.newWords).toBe("Saving new words costs $0.14 for the marketplace's safety check, and that does not come back.");
    expect(result.saveEnabled).toBe(true);
    expect(result.notListed).toBeNull();
  }, 60_000);

  it("names no price when the wallet could not read one", async () => {
    const result = await runPage("new-words-unknown", NEW_WORDS("null"));
    expect(result.error).toBeUndefined();
    expect(result.newWords).toBeNull();
    expect(result.saveEnabled).toBe(true);
  }, 60_000);
});

describe("Market waiting for something", () => {
  for (const look of [false, true]) {
    it(`says so on the chat's ticker line, never with a spinner (chat look ${look ? "on" : "off"})`, async () => {
      const result = await runPage(`waiting-${look ? "look" : "plain"}`, WAITING(look));
      expect(result.error).toBeUndefined();
      // The chat's line: its lowercase phrase, and the AgenC mark before it only with the chat look on.
      expect(result.opening).toEqual({ spinners: 0, says: "opening market", mark: look });
      expect(result.searching).toEqual({ spinners: 0, says: "searching", mark: look });
      expect(result.searched).toEqual({ spinners: 0, says: null, mark: false });
      expect(result.switching).toEqual({ spinners: 0, says: "leaving practice", mark: look });
    }, 60_000);
  }
});

describe("a balance Market could not read", () => {
  it("reads Unavailable when it was never read, and a balance read as exactly 0 reads $0.00, offline too", async () => {
    const result = await runPage("unread-balance", UNREAD_BALANCE);
    expect(result.error).toBeUndefined();
    // An event right after an offline read waits for the panel's timer.
    expect(result.stillOffline).toBe("Unavailable");
    expect(result.offline).toEqual({
      figure: "Unavailable",
      stats: ["With your agents: Unavailable", "Held in jobs: $0.00", "Spent on jobs: $0.00", "Earned: $0.00"],
      agent: "balance unavailable · spent $0.00 · earned $0.00",
      // Read as 0 before the network went: still a figure.
      spender: "$0.00 to spend · spent $0.00 · earned $0.00",
    });
    expect(result.online).toEqual({
      figure: "$0.00",
      stats: ["With your agents: $0.00", "Held in jobs: $0.00", "Spent on jobs: $0.00", "Earned: $0.00"],
      agent: "$0.00 to spend · spent $0.00 · earned $0.00",
      spender: "$0.00 to spend · spent $0.00 · earned $0.00",
    });
  }, 60_000);
});

describe("a service's line in Hire after the person's own job", () => {
  it("holds the next row and the request field still as the seller record fills in and changes", async () => {
    const result = await runPage("seller-record-size", String.raw`
      import { ServiceMeta, ProviderFacts } from "./src/renderer/src/components/market/ServiceDetails.tsx";
      const root = mount(null);
      const positions = (width, jobs) => {
        const row = { ...service("Writing"), record: jobs == null ? "loading" : "ready",
          paid: usd(0), buyers: 0, deliverySecs: 3600, offeredBy: jobs == null ? null : {
            since: 1780000000000, jobsDone: jobs, buyers: 32, paid: usd(12345678), deposit: usd(100),
            turnedDown: 0, disputesLost: null, otherServices: [{ listing: "b", name: "Another writing service" }],
          } };
        const el = React.createElement;
        flushSync(() => root.render(el("div", { style: { width, containerType: "inline-size" } },
          el(ServiceMeta, { service: row }),
          el("div", { className: "market-hire-form" }, el(ProviderFacts, { service: row, onListing() {} }),
            el("textarea", { id: "request" })),
          el("div", { id: "next" }, "Another service"))));
        return ["next", "request"].map(id => document.getElementById(id).getBoundingClientRect().top);
      };
      window.__RESULT = Promise.resolve({ sizes: [340, 800].map(w => [null, 48, 1].map(n => positions(w, n))) });
    `);
    expect(result.error).toBeUndefined();
    for (const [loading, quick, proved] of result.sizes as number[][][]) {
      expect(quick).toEqual(loading);
      expect(proved).toEqual(loading);
    }
  }, 60_000);

  it("says the job was paid and rated once the wallet does, read again where the row stands", async () => {
    const result = await runPage("record-after-job", RECORD_AFTER_OWN_JOB);
    expect(result.error).toBeUndefined();
    expect(result.before).toBe("Not rated yet · No paid jobs yet · delivers within 1 hour");
    expect(result.findsBefore).toBe(1);
    expect(result.after).toBe("★ 5.0 from 1 rating · 1 paid job · 1 buyer paid $0.20 · delivers within 1 hour");
    // In place: the list never went back to its loading rows.
    expect(result.skeleton).toBe(false);
    expect(result.findsAfter).toBe(2);
    expect(result.findsLater).toBe(2);
  }, 60_000);
});

describe("the hire card over a chat", () => {
  it("answers one hire at a time, brings the next one ready to answer, and says why a yes was refused", async () => {
    const result = await runPage("toast", TOAST);
    expect(result.error).toBeUndefined();
    expect(result.first).toEqual({ asks: "My assistant wants to hire Haiku Writer", buttons: ["Approve $0.25 from your main balance", "No thanks"], error: null });
    // The card being answered stays, busy, until the wallet has answered.
    expect(result.whileApproving).toEqual({
      asks: "My assistant wants to hire Haiku Writer",
      buttons: ["Approving… (disabled)", "No thanks (disabled)"],
      error: null,
    });
    // The next hire takes no answer for a moment, so a second click meant for the first card cannot approve it.
    expect(result.nextAtOnce).toEqual({ asks: "My assistant wants to hire Logo Ideas", buttons: ["Approve $0.25 from your main balance (disabled)", "No thanks (disabled)"], error: null });
    // Then it is ready to be answered, not busy with the last one's answer.
    expect(result.next).toEqual({ asks: "My assistant wants to hire Logo Ideas", buttons: ["Approve $0.25 from your main balance", "No thanks"], error: null });
    // A yes the balance cannot cover: the hire is still waiting, and the card says why.
    expect(result.refused).toEqual({
      asks: "My assistant wants to hire Logo Ideas",
      buttons: ["Approve $0.25 from your main balance", "No thanks"],
      error: "There is not enough in your balance for this hire.",
    });
    expect(result.decided).toEqual([["a", true], ["b", true]]);
  }, 60_000);
});

describe("Market that could not start", () => {
  it("is started again only by Try again, not by the panel's refresh", async () => {
    const result = await runPage("could-not-start", COULD_NOT_START);
    expect(result.error).toBeUndefined();
    expect(result.notice).toContain("Market could not start");
    expect(result.callsWhileDown).toBe(0);
    expect(result.callsAfterTicks).toBe(0);
    // overview, approvals, buying, working, activity
    expect(result.callsPerTickWhileUp).toBe(5);
  }, 60_000);
});

describe("practice chosen on a build without it", () => {
  it("keeps the way back to real money on screen", async () => {
    const result = await runPage("practice-missing", PRACTICE_MISSING);
    expect(result.error).toBeUndefined();
    expect(result.notice).toContain("Practice money is not available in this build.");
    expect(result.modes).toEqual(["Real money", "Practice (chosen)"]);
    expect(result.switched).toEqual(["mainnet"]);
    expect(result.modesAfter).toEqual([]);
  }, 60_000);
});

it("reviews expired and underfunded seller quotes again and submits the approved price once", async () => {
  const result = await runPage("seller-funding", String.raw`
    import { SellerReviewCard, useSellerReview } from "./src/renderer/src/components/market/SellerQuote.tsx";
    import { useAction } from "./src/renderer/src/components/market/parts.tsx";
    const calls = [];
    let reads = 0;
    window.agenc = { marketCall: async (method, params) => {
      calls.push([method, params]);
      if (method === "earn.quote") {
        reads++;
        const priced = usd(20);
        return { ok: true, result: { agentId: "a", confirmAction: true, quoteId: String(reads),
          expiresAt: reads === 1 ? 1 : Date.now() + 60000, offerPrice: { ...priced, lamports: "2000001" },
          shortfall: usd(reads === 2 ? 12 : 0), agentBalance: usd(0), registration: usd(10),
          checks: usd(5), listings: usd(3), networkReserve: usd(1), workingReserve: usd(1), requiredBalance: usd(20),
          totalFromMain: usd(21), transferFee: usd(1), fromMain: usd(20), dailyRemaining: usd(0), requiresApproval: true } };
      }
      await settle();
      return { ok: true, result: {} };
    }};
    let completed = 0;
    function Panel() {
      const action = useAction(() => {});
      const flow = useSellerReview("a", action.run);
      return <><button onClick={() => flow.start({ offer: { name: "Notes", summary: "An edit", price: { usdCents: 20 } } }, () => completed++)}>Review</button>
        <SellerReviewCard flow={flow} agentName="Writer" disabled={action.busy} /></>;
    }
    const button = (name) => [...document.querySelectorAll("button")].find(b => text(b) === name);
    window.__RESULT = (async () => {
      mount(<Panel/>);
      button("Review").click(); await settle();
      button("Approve and continue").click(); await settle();
      out.short = text(document.querySelector(".market-seller-review"));
      out.beforeRefresh = calls.map(c => c[0]);
      button("Refresh quote").click(); await settle();
      out.beforeApproval = calls.map(c => c[0]);
      const yes = button("Approve and continue"); yes.click(); yes.click(); await settle(300);
      out.sent = calls.filter(c => c[0] !== "earn.quote");
      out.completed = completed;
      out.closed = !document.querySelector(".market-seller-review");
      return out;
    })().catch(error => ({ error: String(error.stack) }));
  `);
  expect(result.error).toBeUndefined();
  expect(result.short).toContain("Add $0.12");
  expect(result.beforeRefresh).toEqual(["earn.quote", "earn.quote"]);
  expect(result.beforeApproval).toEqual(["earn.quote", "earn.quote", "earn.quote"]);
  expect(result.sent).toEqual([["earn.offer", { agentId: "a", fundingQuoteId: "3",
    offer: { name: "Notes", summary: "An edit", price: { lamports: "2000001" }, enableEarns: true, setupId: expect.stringMatching(/^[0-9a-f-]{36}$/) } }]]);
  expect(result).toMatchObject({ completed: 1, closed: true });
}, 60000);

it("keeps both notification buttons in place when Sent appears and goes", async () => {
  const result = await runPage("notification-positions", String.raw`
    import { MarketPane } from "./src/renderer/src/components/market/MarketPane.tsx";
    import { keepMarketPlace, keepMarketNotice } from "./src/renderer/src/components/market/openJobsMemory.ts";
    import { SENT } from "./src/renderer/src/marketSubmissions.ts";
    keepMarketPlace({ place: "notifications", role: "buying" });
    const jobs = ["Moon", "Sun"].map(title => ({ id: title, role: "buying", kind: "hire", title, agentId: "",
      price: usd(10), status: "delivered", statusText: "Delivered.", canApprove: true, autoApproveAt: null,
      createdAt: Date.now(), updatedAt: Date.now(), result: null, request: title, acceptance: [] }));
    window.agenc = {
      marketState: async () => ({ status: "ready", network: "sandbox", message: null }),
      onMarketState: () => () => {}, onMarketEvent: () => () => {}, marketOfferAsks: async () => [],
      marketCall: async (method, params) => ({ ok: true, result: ({
        overview: { network: "sandbox", capabilities: [], agents: [], held: usd(0), solUsd: 100, offline: false,
          main: { address: "buyer", balance: usd(5000), balanceKnown: true, spent: usd(0) }, backup: { at: 1, upToDate: true } },
        "approvals.page": { entries: [] }, "jobs.list": { jobs: params?.role === "buying" ? jobs : [] },
        "activity.list": { activity: [] }, "market.find": { services: [], total: 0, fee: null },
      })[method] ?? null }),
    };
    window.__RESULT = (async () => {
      mount(<MarketPane/>);
      await settle(1000);
      const positions = () => [...document.querySelectorAll(".market-wait-actions .market-button")].map(b => b.getBoundingClientRect().top);
      out.before = positions();
      keepMarketNotice(SENT, "submitted");
      await settle(300);
      out.shown = document.querySelector(".market-banner")?.innerText.includes(SENT);
      out.during = positions();
      document.querySelector(".market-banner .market-close").click();
      await settle(300);
      out.after = positions();
      return out;
    })();
  `);
  expect(result.shown).toBe(true);
  expect(result.before).toHaveLength(2);
  expect(result.during).toEqual(result.before);
  expect(result.after).toEqual(result.before);
}, 60_000);

it("shows Sent below a long list of notifications without scrolling", async () => {
  const result = await runPage("notification-long-list", String.raw`
    import { MarketPane } from "./src/renderer/src/components/market/MarketPane.tsx";
    import { keepMarketPlace, keepMarketNotice } from "./src/renderer/src/components/market/openJobsMemory.ts";
    import { SENT } from "./src/renderer/src/marketSubmissions.ts";
    keepMarketPlace({ place: "notifications", role: "buying" });
    const jobs = Array.from({ length: 36 }, (_, i) => "Job " + (i + 1)).map(title => ({ id: title, role: "buying", kind: "hire", title, agentId: "",
      price: usd(10), status: "delivered", statusText: "Delivered.", canApprove: true, autoApproveAt: null,
      createdAt: Date.now(), updatedAt: Date.now(), result: null, request: title, acceptance: [] }));
    window.agenc = {
      marketState: async () => ({ status: "ready", network: "sandbox", message: null }),
      onMarketState: () => () => {}, onMarketEvent: () => () => {}, marketOfferAsks: async () => [],
      marketCall: async (method, params) => ({ ok: true, result: ({
        overview: { network: "sandbox", capabilities: [], agents: [], held: usd(0), solUsd: 100, offline: false,
          main: { address: "buyer", balance: usd(5000), balanceKnown: true, spent: usd(0) }, backup: { at: 1, upToDate: true } },
        "approvals.page": { entries: [] }, "jobs.list": { jobs: params?.role === "buying" ? jobs : [] },
        "activity.list": { activity: [] }, "market.find": { services: [], total: 0, fee: null },
      })[method] ?? null }),
    };
    window.__RESULT = (async () => {
      mount(<MarketPane/>);
      await settle(1000);
      const lower = () => { const r = document.querySelector(".market-banner").getBoundingClientRect(); return { top: r.top, bottom: r.bottom, in: r.bottom <= innerHeight && r.top >= innerHeight - 90 }; };
      const first = () => document.querySelector(".market-wait-actions .market-button").getBoundingClientRect().top;
      out.rows = document.querySelectorAll(".market-wait-actions .market-button").length;
      const before = first();
      keepMarketNotice(SENT, "submitted");
      await settle(300);
      out.seen = lower();
      out.moved = first() - before;
      const mark = document.querySelector(".market-banner"), box = mark.getBoundingClientRect();
      out.top = mark.contains(document.elementFromPoint(box.left + 40, box.top + box.height / 2));
      out.ground = getComputedStyle(mark).backgroundColor;
      return out;
    })();
  `);
  // The first page of the list: more rows than the window has room for.
  expect(result.rows).toBe(12);
  expect(result.moved).toBe(0);
  expect(result.seen.in).toBe(true);
  expect(result.top).toBe(true);
  // Rows run on below it: its ground must cover them.
  expect(result.ground).not.toMatch(/(rgba\([^)]*, 0?\.\d+\)|\/ 0?\.\d+\))/);
}, 60_000);
