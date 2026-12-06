/**
 * The outside agent's picker with the timeline switch on, in the real
 * component, with real pointer and key input in an offscreen window:
 *
 * - Usage only informs ("56% used", the most limiting window, its reset time
 *   in the tooltip): no chevron, no list on hover or click, never a stop for
 *   the arrow keys. It opens a list only while the CLI counts a reset this
 *   account can use, and that list holds the reset and nothing else.
 * - Speed shows only where the CLI's list gives the model a speed (Codex's
 *   service tiers, Claude Code's fast mode from its recorded `initialize`
 *   answer), lowercase, stays open after a pick, and the pick goes to the
 *   host as the next message's speed. A model without one has no row.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

import { claudeCatalog, initializeModels } from "../src/main/outsideAgents/chat/claudeEngine.js";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

async function run(): Promise<Record<string, unknown>> {
  const dir = await mkdtemp(join(tmpdir(), "agenc-usage-speed-"));
  try {
    const recording = await readFile(join(repoRoot, "src/main/outsideAgents/chat/fixtures/claude-initialize.jsonl"), "utf8");
    const response = JSON.parse(recording.trim().split("\n")[1]!).response.response;
    const claude = claudeCatalog(initializeModels(response)!, true);
    await build({
      stdin: {
        contents: String.raw`
          import React, { useState } from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { OutsideModelPill } from "./src/renderer/src/components/OutsideChatControls.tsx";
          import "./src/renderer/styles.css";
          import "./src/renderer/motion.css";
          import "./src/renderer/src/components/agent-picker.css";
          import "./src/renderer/src/look/tokens.css";
          import "./src/renderer/src/look/composer.css";

          const later = Date.now() + 3 * 86400000;
          const astra = { id: "gpt-6.2-astra", label: "gpt 6.2 astra", efforts: ["low", "medium", "high"], defaultEffort: "medium",
            speeds: [{ id: "default", label: "standard" }, { id: "priority", label: "fast" }] };
          const codex = { harness: "codex", source: "cli", offersDefault: false, models: [astra,
            { id: "gpt-old", label: "gpt old", efforts: ["low", "medium"], defaultEffort: "medium" }] };
          const catalogs = { codex, claude: ${JSON.stringify(claude)} };
          const calls = { picks: [], resets: 0 };
          let resetAnswer = { ok: true, outcome: "reset" };
          let setOutside = () => {};
          let catalog = codex;
          window.agenc = new Proxy({
            timeline: true, platform: "darwin",
            outsideChatModels: async () => ({ ok: true, catalog }),
            outsideChatPick: async (sessionId, choice) => {
              calls.picks.push(choice);
              // The host answers with the chat's new state.
              setTimeout(() => setOutside(state => ({ ...state, pick: choice, pickPending: true })), 20);
              return { ok: true };
            },
            outsideChatResetLimit: async () => {
              calls.resets += 1;
              const answer = resetAnswer;
              // The CLI used it: the limits read again say so.
              if (answer.ok && answer.outcome === "reset") setTimeout(() => setOutside(state => {
                const { limitResets, ...rest } = state;
                return { ...rest, planWindows: state.planWindows.map(row => ({ ...row, usedPercent: 0 })) };
              }), 20);
              return answer;
            },
          }, { get: (target, key) => key in target ? target[key] : (() => Promise.resolve(undefined)) });
          document.documentElement.className = "platform-mac theme-dark tl-motion tl-look";

          const base = { reportedEffort: "low", pick: null, pickPending: false, hasConversation: true, openInCli: false };
          const scenarios = {
            astra: { harness: "codex", catalog: "codex", state: { ...base, reportedModel: "gpt-6.2-astra", reportedSpeed: "default",
              planWindows: [{ id: "codex/primary", label: "7 day", usedPercent: 56, resetsAt: later }] } },
            old: { harness: "codex", catalog: "codex", state: { ...base, reportedModel: "gpt-old",
              planWindows: [{ id: "codex/primary", label: "7 day", usedPercent: 56, resetsAt: later }] } },
            reset: { harness: "codex", catalog: "codex", state: { ...base, reportedModel: "gpt-6.2-astra", reportedSpeed: "default", limitResets: 1,
              planWindows: [{ id: "codex/primary", label: "7 day", usedPercent: 100, resetsAt: later }] } },
            claude: { harness: "claude-code", catalog: "claude", state: { ...base, reportedModel: "claude-opus-5-5", reportedEffort: null, reportedSpeed: "standard",
              planWindows: [{ id: "five_hour", label: "5 hour", usedPercent: 12, resetsAt: later - 86400000 },
                { id: "seven_day", label: "7 day", usedPercent: 0.61 * 100, resetsAt: later }] } },
            claudeNoUsage: { harness: "claude-code", catalog: "claude", state: { ...base, reportedModel: "claude-opus-5-5", reportedEffort: null, reportedSpeed: "standard" } },
            // Fast was picked and a turn used it, but Codex reports the thread at standard: that is the speed in effect.
            astraRanStandard: { harness: "codex", catalog: "codex", state: { ...base, reportedModel: "gpt-6.2-astra", reportedSpeed: "default",
              pick: { model: null, effort: null, speed: "priority" }, pickPending: false } },
          };
          function Outside({ scenario }) {
            const [state, setState] = useState(scenario.state);
            setOutside = setState;
            return React.createElement(OutsideModelPill, { sessionId: "oa-" + scenario.harness, harness: scenario.harness, state, running: false });
          }
          function Shell({ name }) {
            const scenario = scenarios[name];
            catalog = catalogs[scenario.catalog];
            return React.createElement("div", { className: "app" },
              React.createElement("main", { className: "main", style: { position: "fixed", inset: 0, display: "flex", flexDirection: "column",
                justifyContent: "flex-end", alignItems: "center", padding: "10px", gap: "10px" } },
                React.createElement("textarea", { id: "elsewhere", "aria-label": "Elsewhere", style: { width: "720px", height: "120px" } }),
                React.createElement("div", { className: "composer", "data-chat-composer": true },
                  React.createElement("div", { className: "composer-inner" },
                    React.createElement("div", { className: "composer-row" },
                      React.createElement("div", { className: "composer-icons" }),
                      React.createElement("div", { className: "composer-icons" },
                        React.createElement("span", { className: "composer-model-controls" },
                          React.createElement(Outside, { scenario }))))))));
          }
          const root = createRoot(document.getElementById("root"));
          const box = el => { const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; };
          const list = () => [...document.querySelectorAll(".mep-submenu")].find(el => el.dataset.state !== "exiting") ?? null;
          const rowOf = label => [...document.querySelectorAll(".mep-menu .mep-row")].find(r => r.querySelector(".mep-row-label")?.textContent === label);
          window.harness = {
            calls,
            answerReset: answer => { resetAnswer = answer; },
            mount: name => { flushSync(() => root.render(React.createElement(Shell, { name, key: name }))); },
            trigger: () => box(document.querySelector(".mep-pill")),
            pill: () => document.querySelector(".mep-pill").textContent.replace(/\s+/g, " ").trim(),
            open: () => !!document.querySelector(".mep-menu"),
            rows: () => [...document.querySelectorAll(".mep-menu .mep-row .mep-row-label")].map(el => el.textContent),
            row: label => box(rowOf(label)),
            rowValue: label => rowOf(label)?.querySelector(".mep-row-value")?.textContent ?? null,
            usage: () => {
              const r = rowOf("Usage");
              if (!r) return null;
              const button = r.querySelector("button");
              return { value: r.querySelector(".mep-row-value")?.textContent ?? null, button: !!button, chevron: !!r.querySelector(".mep-row-chevron"),
                haspopup: button?.getAttribute("aria-haspopup") ?? null, disabled: r.getAttribute("aria-disabled"), tabbable: r.tabIndex >= 0 || !!button,
                title: r.title || button?.title || "" };
            },
            list: () => { const l = list(); return l && { role: l.getAttribute("role"), items: [...l.querySelectorAll('[role^="menuitem"]')].map(e => e.textContent.trim()),
              alert: l.querySelector('[role="alert"]')?.textContent ?? null }; },
            item: text => { const el = [...(list()?.querySelectorAll('[role^="menuitem"]') ?? [])].find(e => e.textContent.trim() === text); return el ? box(el) : null; },
            checked: () => list()?.querySelector('[aria-checked="true"] .mep-sub-title')?.textContent ?? null,
            gap: () => { const l = list(), m = document.querySelector(".mep-menu"); return l && m ? Math.round((m.getBoundingClientRect().left - l.getBoundingClientRect().right) * 10) / 10 : null; },
            elsewhere: () => box(document.getElementById("elsewhere")),
            focused: () => { const e = document.activeElement; return e?.querySelector?.(".mep-row-label")?.textContent ?? e?.className ?? null; },
          };
        `,
        resolveDir: repoRoot, sourcefile: "usage-speed-harness.jsx", loader: "jsx",
      },
      bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"),
      loader: { ".png": "dataurl", ".svg": "dataurl", ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" }, logLevel: "silent",
    });
    await writeFile(join(dir, "index.html"), `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="./renderer.css"></head><body><div id="root"></div><script src="./renderer.js"></script></body></html>`);
    await writeFile(join(dir, "main.cjs"), String.raw`
      const { app, BrowserWindow } = require("electron");
      app.setPath("userData", process.env.USAGE_PROFILE);
      app.commandLine.appendSwitch("disable-gpu");
      app.whenReady().then(async () => {
        const out = {};
        try {
          const win = new BrowserWindow({ show: false, width: 1440, height: 900, useContentSize: true,
            webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true, backgroundThrottling: false } });
          win.webContents.session.webRequest.onBeforeRequest((request, callback) => callback({ cancel: /^(https?|wss?):/i.test(request.url) }));
          const wc = win.webContents;
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          const js = source => wc.executeJavaScript("(() => { " + source + " })()", true);
          const h = expression => js("return window.harness." + expression + ";");
          const move = async p => { wc.sendInputEvent({ type: "mouseMove", x: Math.round(p.x), y: Math.round(p.y) }); await sleep(300); };
          const click = async p => {
            const at = { x: Math.round(p.x), y: Math.round(p.y) };
            wc.sendInputEvent({ type: "mouseMove", ...at });
            wc.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...at });
            wc.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...at });
            await sleep(350);
          };
          const key = async keyCode => {
            wc.focus();
            wc.sendInputEvent({ type: "keyDown", keyCode });
            if (keyCode === "Enter") wc.sendInputEvent({ type: "char", keyCode: "\r" });
            wc.sendInputEvent({ type: "keyUp", keyCode });
            await sleep(250);
          };
          await win.loadFile(process.env.USAGE_HTML);
          wc.debugger.attach("1.3");
          await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
          const mount = async name => { await js("window.harness.mount(" + JSON.stringify(name) + "); return true;"); await sleep(400); };
          const openMenu = async () => { await click(await h("trigger()")); await sleep(150); };

          // Codex, gpt 6.2 astra: Speed row, and Usage as information only.
          await mount("astra");
          await openMenu();
          const a = {};
          a.rows = await h("rows()");
          a.speedValue = await h("rowValue('Speed')");
          a.usage = await h("usage()");
          await move(await h("row('Usage')"));
          a.listOnUsageHover = await h("list()");
          await click(await h("row('Usage')"));
          a.afterUsageClick = { open: await h("open()"), list: await h("list()") };
          // The arrow keys stop on the rows that open a list; Usage is not one of them.
          await key("Escape");
          await js("document.querySelector('.mep-pill').focus(); return true;");
          await key("Enter");
          a.keyFirst = await h("focused()");
          await key("End");
          a.keyLast = await h("focused()");
          await key("Down");
          a.keyWrapped = await h("focused()");
          await key("Escape");
          await openMenu();
          await move(await h("row('Speed')"));
          a.speedList = await h("list()");
          a.speedChecked = await h("checked()");
          a.speedGap = await h("gap()");
          await click(await h("item('fast')"));
          await sleep(200);
          a.afterFast = { open: await h("open()"), value: await h("rowValue('Speed')"), checked: await h("checked()"), pill: await h("pill()") };
          // Effort keeps the speed; the menu stays open.
          await move(await h("row('Effort')"));
          await click(await h("item('high')"));
          await sleep(200);
          a.afterEffort = { open: await h("open()"), speed: await h("rowValue('Speed')") };
          out.astra = a;

          // A model without a speed: no Speed row.
          await mount("old");
          await openMenu();
          out.old = { rows: await h("rows()"), usage: await h("usage()") };

          // A reset the account can use: the one thing the Usage list holds.
          await mount("reset");
          await openMenu();
          const r = {};
          r.usage = await h("usage()");
          await move(await h("row('Usage')"));
          r.list = await h("list()");
          await js("window.harness.answerReset({ ok: true, outcome: 'noCredit' }); return true;");
          await click(await h("item('reset usage')"));
          await sleep(200);
          r.afterNoCredit = await h("list()");
          await js("window.harness.answerReset({ ok: true, outcome: 'reset' }); return true;");
          await click(await h("item('reset usage')"));
          await sleep(300);
          r.afterReset = { open: await h("open()"), list: await h("list()"), usage: await h("usage()") };
          out.reset = r;

          // Claude Code from its recorded initialize answer: fast on opus, none on sonnet.
          await mount("claude");
          await openMenu();
          const c = {};
          c.rows = await h("rows()");
          c.usage = await h("usage()");
          c.speedValue = await h("rowValue('Speed')");
          await move(await h("row('Speed')"));
          c.speedList = await h("list()");
          await click(await h("item('fast')"));
          await sleep(200);
          c.afterFast = { value: await h("rowValue('Speed')"), pill: await h("pill()") };
          await move(await h("row('Model')"));
          await click(await h("item('sonnet 5.5')"));
          await sleep(250);
          c.afterSonnet = { rows: await h("rows()"), pill: await h("pill()") };
          out.claude = c;

          // Claude Code before (or without) a usage reading: no Usage row at all, never "unavailable".
          await mount("claudeNoUsage");
          await openMenu();
          out.claudeNoUsage = { rows: await h("rows()"), usage: await h("usage()"), text: await js("return document.querySelector('.mep-menu')?.textContent ?? '';") };

          await mount("astraRanStandard");
          await openMenu();
          await sleep(200);
          out.ranStandard = { pill: await h("pill()"), speed: await h("rowValue('Speed')") };

          out.calls = await h("calls");
          process.stdout.write("USAGE_SPEED_RESULT:" + JSON.stringify(out) + "\n");
          app.quit();
        } catch (error) { process.stderr.write(String(error && error.stack || error) + "\n"); app.exit(1); }
      });
    `);
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electronPath, ["--no-sandbox", "--disable-gpu", join(dir, "main.cjs")], {
        cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", USAGE_HTML: join(dir, "index.html"), USAGE_PROFILE: join(dir, "profile") },
      });
      let stdout = ""; let stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); fail(new Error(`timed out\n${stderr}`)); }, 90_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk; });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk; });
      child.on("close", code => { clearTimeout(timer); if (code === 0) done(stdout); else fail(new Error(`exit ${String(code)}\n${stderr}`)); });
    });
    const line = output.split("\n").find(entry => entry.startsWith("USAGE_SPEED_RESULT:"));
    if (line === undefined) throw new Error(`no result\n${output}`);
    return JSON.parse(line.slice("USAGE_SPEED_RESULT:".length)) as Record<string, unknown>;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("outside picker, switch on: Usage and Speed", () => {
  it("shows Usage as information unless a reset can be used, and Speed only where the CLI lists one", async () => {
    const result = await run() as Record<string, Record<string, any>>;
    const { astra, old, reset, claude, calls } = result as any;

    // Usage: the number, the reset time in the tooltip, nothing to open.
    expect(astra.rows).toEqual(["Model", "Effort", "Speed", "Usage"]);
    expect(astra.usage).toMatchObject({ value: "56% used", button: false, chevron: false, haspopup: null, disabled: "true", tabbable: false });
    expect(astra.usage.title).toMatch(/^Resets /);
    expect(astra.listOnUsageHover).toBeNull();
    expect(astra.afterUsageClick).toEqual({ open: true, list: null });
    expect(astra.keyFirst).toBe("Model");
    expect(astra.keyLast).toBe("Speed");
    expect(astra.keyWrapped).toBe("Model");

    // Speed: lowercase, beside its row, stays open after a pick, the pick goes to the host.
    expect(astra.speedValue).toBe("standard");
    expect(astra.speedList).toEqual({ role: "menu", items: ["standard", "fast"], alert: null });
    expect(astra.speedChecked).toBe("standard");
    expect(astra.speedGap).toBeCloseTo(6, 0);
    expect(astra.afterFast).toEqual({ open: true, value: "fast", checked: "fast", pill: "gpt 6.2 astralowfast" });
    expect(astra.afterEffort).toEqual({ open: true, speed: "fast" });
    expect(calls.picks.slice(0, 2)).toEqual([{ model: null, effort: null, speed: "priority" }, { model: null, effort: "high", speed: "priority" }]);

    // A model without a speed has no row.
    expect(old.rows).toEqual(["Model", "Effort", "Usage"]);
    expect(old.usage.button).toBe(false);

    // A reset the CLI counts: the row opens a list with the reset alone.
    expect(reset.usage).toMatchObject({ value: "100% used", button: true, chevron: true, haspopup: "menu" });
    expect(reset.usage.title).toMatch(/^Resets /);
    expect(reset.list).toEqual({ role: "menu", items: ["reset usage"], alert: null });
    expect(reset.afterNoCredit).toEqual({ role: "menu", items: ["reset usage"], alert: "No reset left" });
    expect(calls.resets).toBe(2);
    expect(reset.afterReset.open).toBe(true);
    expect(reset.afterReset.list).toBeNull();
    expect(reset.afterReset.usage).toMatchObject({ value: "0% used", button: false, chevron: false });

    // Claude Code: fast on the model that takes it, from its own list; none on sonnet.
    expect(claude.rows).toEqual(["Model", "Effort", "Speed", "Usage"]);
    // The most limiting of its two windows, rounded as the app shows a percent.
    expect(claude.usage).toMatchObject({ value: "61% used", button: false });
    expect(claude.usage.title).toMatch(/^7 day resets /);
    expect(claude.speedValue).toBe("standard");
    expect(claude.speedList.items).toEqual(["standard", "fast"]);
    expect(claude.afterFast.value).toBe("fast");
    expect(calls.picks[2]).toEqual({ model: null, effort: null, speed: "fast" });
    // Sonnet takes no fast mode: the speed is dropped with the pick, and the row goes.
    expect(calls.picks[3]).toEqual({ model: "sonnet", effort: null });
    expect(claude.afterSonnet.rows).toEqual(["Model", "Effort", "Usage"]);
    expect(claude.afterSonnet.pill).not.toContain("fast");

    // The speed in effect is what Codex reports, not a pick it ran at another speed.
    expect((result as any).ranStandard).toEqual({ pill: "gpt 6.2 astralow", speed: "standard" });

    // No usage reading: the row is left out, not shown as "unavailable".
    const { claudeNoUsage } = result as any;
    expect(claudeNoUsage.rows).toEqual(["Model", "Effort", "Speed"]);
    expect(claudeNoUsage.usage).toBeNull();
    expect(claudeNoUsage.text).not.toMatch(/unavailable/i);
  }, 120_000);
});
