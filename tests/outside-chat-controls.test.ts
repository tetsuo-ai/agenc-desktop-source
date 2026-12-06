/**
 * An outside chat's composer controls in the real Composer: the model pill
 * names only the model the CLI reported, its menu lists what the CLI offers,
 * a pick asks the app and shows as "next" until a turn uses it, a pick during
 * a turn says it waits, "Open in Claude Code" opens the conversation in the
 * CLI's own screen once there is one, and the banner's "Back to chat" asks the
 * app to end it. Claude Code's list is the real `initialize` answer recorded
 * on this PC (fixtures/claude-initialize.jsonl): names in the app's style, the
 * CLI's notes, each model's efforts, and before a first message the model its
 * own setting stands for, marked "default". While the CLI's screen is open
 * the composer says so, never a daemon message. AGENC_OUTSIDE_AGENT_CAPTURES=<folder> keeps a screenshot per theme.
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
const FORBIDDEN = /\b(escrow|lamports?|blockchain|on-chain|signature|transaction|rpc|pda|mainnet|devnet|keypair|private key|smart contract|token account)\b/i;

type ControlsResult = Record<string, unknown> & { readonly texts: readonly string[] };

async function run(): Promise<ControlsResult> {
  const dir = await mkdtemp(join(tmpdir(), "agenc-outside-controls-"));
  const captures = process.env.AGENC_OUTSIDE_AGENT_CAPTURES ?? "";
  try {
    const recording = await readFile(join(repoRoot, "src/main/outsideAgents/chat/fixtures/claude-initialize.jsonl"), "utf8");
    const models = initializeModels(JSON.parse(recording.trim().split("\n")[1]!).response.response);
    if (!models) throw new Error("Missing Claude model list");
    await build({
      stdin: {
        contents: String.raw`
          import React from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { Composer } from "./src/renderer/src/components/Composer.tsx";
          import { OpenInCliButton, OutsideCliBanner, OutsideModelPill, outsideCliOpenText } from "./src/renderer/src/components/OutsideChatControls.tsx";
          import "./src/renderer/styles.css";

          const calls = [];
          const claudeCli = ${JSON.stringify(claudeCatalog(models))};
          const claudeDocumented = { harness: "claude-code", source: "documented", offersDefault: true,
            models: [...["fable", "opus", "sonnet"].map(id => ({ id, label: id, efforts: ["low", "medium", "high", "xhigh", "max"] })),
              { id: "claude-opus-5-5", label: "opus 5.5", efforts: ["low", "medium", "high", "xhigh", "max"] }] };
          const codexCatalog = { harness: "codex", source: "cli", offersDefault: false, models: [
            { id: "gpt-6.1-sol", label: "gpt 6.1 sol", efforts: ["low", "medium", "high", "xhigh", "max", "ultra"], defaultEffort: "low", isDefault: true },
            { id: "gpt-6-astra", label: "gpt 6 astra", efforts: ["low", "medium", "high", "xhigh", "max", "ultra"], defaultEffort: "medium" },
            { id: "gpt-6-luna", label: "gpt 6 luna", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium" } ] };
          const stubs = {
            outsideAgents: async () => ({ enabled: true, agents: [
              { id: "claude-code", label: "Claude Code", installed: true, version: "2.1.321" },
              { id: "codex", label: "Codex", installed: true, version: "0.162.1" } ] }),
            outsideChatModels: async (sessionId) => { calls.push(["models", sessionId]); return { ok: true, catalog: sessionId.includes("codex") ? codexCatalog : sessionId.includes("doc") ? claudeDocumented : claudeCli }; },
            outsideChatPick: async (sessionId, choice) => { calls.push(["pick", sessionId, choice]); return { ok: true }; },
            outsideChatOpenCli: async (sessionId) => { calls.push(["open", sessionId]); return { ok: true }; },
            outsideChatBack: async (sessionId) => { calls.push(["back", sessionId]); return { ok: true }; },
          };
          window.agenc = new Proxy(stubs, { get: (target, key) => key in target ? target[key] : (() => Promise.resolve(undefined)) });
          const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
          const text = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
          const texts = [];
          const keep = (el) => { const value = text(el); texts.push(value); return value; };
          const hover = (el) => el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
          const mount = ({ sessionId, harness, state, running = false, banner = false, paused }) => {
            const holder = document.createElement("div"); document.getElementById("root").appendChild(holder);
            const root = createRoot(holder);
            flushSync(() => root.render(React.createElement(React.Fragment, null,
              banner ? React.createElement(OutsideCliBanner, { sessionId, harness }) : null,
              React.createElement(Composer, { running, disabled: banner, onSend: () => true, onStop: () => {},
                agentPicker: { cwd: "/workspaces/desktop", active: harness, hasMessages: true, onPick: async () => null },
                outsideControls: {
                  lead: React.createElement(OpenInCliButton, { sessionId, harness, state, running }),
                  trail: React.createElement(OutsideModelPill, { sessionId, harness, state, running, disabled: banner }),
                  ...(paused !== undefined ? { paused } : {}),
                } }))));
            return { root, holder };
          };
          const base = { reportedModel: "claude-opus-5-5", reportedEffort: null, pick: null, pickPending: false, hasConversation: true, openInCli: false };
          window.__SHOT = async (name) => {
            if (!window.__SHOTS_ON) return;
            window.__SHOT_REQ = name;
            while (window.__SHOT_REQ) await settle(30);
          };
          window.__CONTROLS = (async () => {
            await settle(200);
            const out = {};
            // No model reported yet, no conversation: the pill never guesses, the button waits.
            // Claude Code without its list (initialize failed): "model", never a guess.
            const fallback = mount({ sessionId: "oa-claude-doc", harness: "claude-code", state: { ...base, reportedModel: null, hasConversation: false } });
            await settle();
            out.fallbackPill = keep(fallback.holder.querySelector(".outside-model-pill"));
            fallback.root.unmount(); fallback.holder.remove();
            // With its list: the model its own setting stands for, marked default.
            const fresh = mount({ sessionId: "oa-claude-1", harness: "claude-code", state: { ...base, reportedModel: null, hasConversation: false } });
            await settle();
            out.freshPill = keep(fresh.holder.querySelector(".outside-model-pill"));
            out.freshPillTitle = fresh.holder.querySelector(".outside-model-pill").title;
            fresh.root.unmount(); fresh.holder.remove();
            // A model picked before the first message: only the pick.
            const freshPick = mount({ sessionId: "oa-claude-1", harness: "claude-code",
              state: { ...base, reportedModel: null, hasConversation: false, pick: { model: "haiku", effort: "low" }, pickPending: true } });
            await settle();
            out.freshPickPill = keep(freshPick.holder.querySelector(".outside-model-pill"));
            freshPick.root.unmount(); freshPick.holder.remove();
            const freshEffort = mount({ sessionId: "oa-claude-1", harness: "claude-code",
              state: { ...base, reportedModel: null, hasConversation: false, pick: { model: null, effort: "high" }, pickPending: true } });
            await settle();
            out.freshEffortPill = keep(freshEffort.holder.querySelector(".outside-model-pill"));
            freshEffort.root.unmount(); freshEffort.holder.remove();
            const freshAgain = mount({ sessionId: "oa-claude-1", harness: "claude-code", state: { ...base, reportedModel: null, hasConversation: false } });
            await settle();
            await window.__SHOT("claude-before-first-message");
            out.freshOpenDisabled = freshAgain.holder.querySelector(".outside-open-cli").disabled;
            out.freshOpenTitle = freshAgain.holder.querySelector(".outside-open-cli").title;
            freshAgain.root.unmount(); freshAgain.holder.remove();

            const claude = mount({ sessionId: "oa-claude-1", harness: "claude-code", state: base });
            await settle();
            out.claudePill = keep(claude.holder.querySelector(".outside-model-pill"));
            out.openLabel = keep(claude.holder.querySelector(".outside-open-cli"));
            claude.holder.querySelector(".outside-model-pill").click(); await settle(120);
            out.claudeMenu = keep(claude.holder.querySelector(".outside-model-menu"));
            const rows = claude.holder.querySelectorAll(".outside-model-menu .mep-row");
            rows[0].querySelector("button").click(); await settle();
            out.claudeModels = [...document.querySelectorAll(".outside-model-submenu .mep-sub-item")].map(keep);
            await window.__SHOT("claude-models");
            rows[1].querySelector("button").click(); await settle();
            out.claudeEfforts = [...document.querySelectorAll(".outside-model-submenu .mep-sub-item")].map(keep);
            rows[0].querySelector("button").click(); await settle();
            [...document.querySelectorAll(".outside-model-submenu .mep-sub-item")].find(el => text(el).startsWith("sonnet 5.5")).click(); await settle();
            claude.holder.querySelector(".outside-open-cli").click(); await settle();
            claude.root.unmount(); claude.holder.remove();

            // A model that takes no effort: the effort menu says so.
            const haiku = mount({ sessionId: "oa-claude-1", harness: "claude-code",
              state: { ...base, pick: { model: "claude-haiku-4-5-20251001", effort: null }, pickPending: true } });
            await settle();
            haiku.holder.querySelector(".outside-model-pill").click(); await settle(120);
            out.haikuPill = keep(haiku.holder.querySelector(".outside-model-pill"));
            out.haikuMenu = keep(haiku.holder.querySelector(".outside-model-menu"));
            haiku.holder.querySelectorAll(".outside-model-menu .mep-row")[1].querySelector("button").click(); await settle();
            out.haikuEfforts = keep(document.querySelector(".outside-model-submenu"));
            haiku.holder.querySelector(".outside-model-pill").click(); await settle();
            haiku.root.unmount(); haiku.holder.remove();

            // The pick is shown as next until a turn uses it; during a turn it says it waits.
            const pending = mount({ sessionId: "oa-claude-1", harness: "claude-code", running: true,
              state: { ...base, pick: { model: "sonnet", effort: "low" }, pickPending: true } });
            await settle();
            out.pendingPill = keep(pending.holder.querySelector(".outside-model-pill"));
            out.runningOpenDisabled = pending.holder.querySelector(".outside-open-cli").disabled;
            pending.holder.querySelector(".outside-model-pill").click(); await settle(120);
            out.runningFoot = keep(pending.holder.querySelector(".outside-model-foot"));
            await window.__SHOT("claude-pending");
            pending.holder.querySelector(".outside-model-pill").click(); await settle();
            pending.root.unmount(); pending.holder.remove();

            const codex = mount({ sessionId: "oa-codex-1", harness: "codex",
              state: { ...base, reportedModel: "gpt-6-astra", reportedEffort: "xhigh" } });
            await settle();
            out.codexPill = keep(codex.holder.querySelector(".outside-model-pill"));
            codex.holder.querySelector(".outside-model-pill").click(); await settle(120);
            const codexRows = codex.holder.querySelectorAll(".outside-model-menu .mep-row");
            codexRows[0].querySelector("button").click(); await settle();
            out.codexModels = [...document.querySelectorAll(".outside-model-submenu .mep-sub-item")].map(keep);
            codexRows[1].querySelector("button").click(); await settle();
            out.codexEfforts = [...document.querySelectorAll(".outside-model-submenu .mep-sub-item")].map(keep);
            await window.__SHOT("codex-efforts");
            [...document.querySelectorAll(".outside-model-submenu .mep-sub-item")].find(el => text(el).startsWith("medium")).click(); await settle();
            codex.root.unmount(); codex.holder.remove();

            // A paused outside chat with no words given still never blames the daemon.
            const bare = mount({ sessionId: "oa-claude-1", harness: "claude-code", banner: true, state: { ...base, openInCli: true } });
            await settle();
            out.barePlaceholder = keep({ textContent: bare.holder.querySelector(".composer textarea")?.placeholder ?? "" });
            bare.root.unmount(); bare.holder.remove();

            const open = mount({ sessionId: "oa-claude-1", harness: "claude-code", banner: true, state: { ...base, openInCli: true },
              paused: outsideCliOpenText("claude-code") });
            await settle();
            out.banner = keep(open.holder.querySelector(".outside-cli-banner"));
            out.textareaDisabled = open.holder.querySelector(".composer textarea")?.disabled ?? null;
            out.pausedPlaceholder = keep({ textContent: open.holder.querySelector(".composer textarea")?.placeholder ?? "" });
            await window.__SHOT("open-in-cli");
            open.holder.querySelector(".outside-cli-banner button").click(); await settle();
            out.calls = calls;
            out.texts = texts;
            return out;
          })();
        `,
        resolveDir: repoRoot, sourcefile: "outside-controls-harness.jsx", loader: "jsx",
      },
      bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"),
      loader: { ".jsonl": "text", ".png": "dataurl", ".svg": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl" }, logLevel: "silent",
      plugins: [{ name: "unreachable-audio-worklet", setup(bundler) {
        bundler.onResolve({ filter: /whisper-capture\.worklet\.js\?worker&url$/ }, () => ({ path: "fixture-worklet", namespace: "fixture" }));
        bundler.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'export default "about:blank";', loader: "js" }));
      } }],
    });
    await writeFile(join(dir, "index.html"), `<!doctype html><html class="theme-dark"><head><link rel="stylesheet" href="./renderer.css"></head><body><div class="app"><main class="main" style="justify-content:flex-end;padding:340px 24px 24px"><div class="main-column"><div id="root"></div></div></main></div><script src="./renderer.js"></script></body></html>`);
    await writeFile(join(dir, "main.cjs"), String.raw`
      const { app, BrowserWindow } = require("electron");
      const { writeFileSync } = require("node:fs");
      const { join } = require("node:path");
      app.setPath("userData", process.env.PICKER_PROFILE);
      app.commandLine.appendSwitch("disable-gpu");
      app.whenReady().then(async () => {
        const window = new BrowserWindow({ show: false, width: 900, height: 640,
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true, backgroundThrottling: false } });
        window.webContents.session.webRequest.onBeforeRequest((request, callback) => callback({ cancel: /^(https?|wss?):/i.test(request.url) }));
        try {
          await window.loadFile(process.env.PICKER_HTML);
          const captures0 = process.env.PICKER_CAPTURES;
          if (captures0) await window.webContents.executeJavaScript("window.__SHOTS_ON = true");
          let finished = false;
          const pending = window.webContents.executeJavaScript("window.__CONTROLS", true).finally(() => { finished = true; });
          // Screenshots the page asks for mid-run (only with a captures folder).
          while (captures0 && !finished) {
            const name = await window.webContents.executeJavaScript("window.__SHOT_REQ ?? null");
            if (name) {
              await new Promise((r) => setTimeout(r, 150));
              writeFileSync(join(captures0, "outside-" + name + ".png"), (await window.webContents.capturePage()).toPNG());
              await window.webContents.executeJavaScript("window.__SHOT_REQ = null");
            }
            await new Promise((r) => setTimeout(r, 40));
          }
          const result = await pending;
          const captures = process.env.PICKER_CAPTURES;
          if (captures) {
            for (const [name, classes] of [["dark", "theme-dark"], ["light", ""], ["glass-dark", "theme-glass theme-dark"]]) {
              await window.webContents.executeJavaScript("document.documentElement.className = " + JSON.stringify(classes));
              await new Promise((r) => setTimeout(r, 300));
              writeFileSync(join(captures, "outside-controls-" + name + ".png"), (await window.webContents.capturePage()).toPNG());
            }
          }
          process.stdout.write("CONTROLS_RESULT:" + JSON.stringify(result) + "\n");
          app.quit();
        } catch (error) { process.stderr.write(String(error && error.stack || error) + "\n"); app.exit(1); }
      });
    `);
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${join(dir, "profile")}`, join(dir, "main.cjs")], {
        cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", PICKER_HTML: join(dir, "index.html"), PICKER_PROFILE: join(dir, "profile"), PICKER_CAPTURES: captures },
      });
      let stdout = ""; let stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); fail(new Error(`timed out\n${stderr}`)); }, 20_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk; });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk; });
      child.on("close", code => { clearTimeout(timer); if (code === 0) done(stdout); else fail(new Error(`exit ${String(code)}\n${stderr}`)); });
    });
    const line = output.split("\n").find(entry => entry.startsWith("CONTROLS_RESULT:"));
    if (line === undefined) throw new Error(`no result\n${output}`);
    return JSON.parse(line.slice("CONTROLS_RESULT:".length)) as ControlsResult;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("outside chat controls", () => {
  it("name the reported model, offer what the CLI offers, and open the conversation in the CLI", async () => {
    const result = await run();
    expect(result.fallbackPill).toBe("model");
    expect(result.freshPill).toBe("opus 5.5default");
    expect(result.freshPillTitle).toBe("Your own Claude Code setting, opus 5.5 now");
    expect(result.freshPickPill).toBe("next haiku 5.5 low");
    expect(result.freshEffortPill).toBe("opus 5.5defaultnext high");
    expect(result.freshOpenDisabled).toBe(true);
    expect(result.freshOpenTitle).toContain("Send a first message");
    expect(result.claudePill).toBe("opus 5.5");
    expect(result.openLabel).toBe("Open in Claude Code");
    expect(result.claudeMenu).toContain("Model");
    expect(result.claudeMenu).toContain("Effort");
    // Model and Effort only: no sentence under them.
    expect(result.claudeMenu).not.toMatch(/offers you|Your pick|next message|Answers here/);
    expect(result.claudeModels).toEqual([
      "defaultYour own setting, now opus 5.5",
      "opus 5.5For complex work and everyday tasks",
      "fable 5.2For your toughest challenges",
      "sonnet 5.5Most efficient for simpler tasks",
      "haiku 5.5Fastest for quick answers",
      "fable 5.1Most capable for your hardest and longest-running tasks",
      "haiku 4.5Fastest for quick answers",
      "sonnet 5Efficient for routine tasks",
      "opus 5Best for everyday, complex tasks",
      "fable 5Most capable for your hardest and longest-running tasks",
      "opus 4.8Best for everyday, complex tasks",
      "opus 4.7Best for everyday, complex tasks",
      "opus 4.6Best for everyday, complex tasks",
      "sonnet 4.6Efficient for routine tasks",
    ]);
    expect(result.haikuPill).toBe("opus 5.5next haiku 4.5");
    expect(result.haikuMenu).toContain("haiku 4.5");
    expect(result.haikuEfforts).toContain("No effort levels for this model");
    expect(result.claudeEfforts).toEqual(["defaultYour own setting", "low", "medium", "high", "xhighConsumes usage limits faster", "maxConsumes usage limits faster"]);
    expect(result.pendingPill).toBe("opus 5.5next sonnet low");
    expect(result.runningOpenDisabled).toBe(true);
    expect(result.runningFoot).toBe("");
    expect(result.codexPill).toBe("gpt 6 astraxhigh");
    expect(result.codexModels).toEqual(["gpt 6.1 solIts default", "gpt 6 astraRunning now", "gpt 6 luna"]);
    expect(result.codexEfforts).toEqual(["low", "mediumIts default", "high", "xhighConsumes usage limits faster",
      "maxConsumes usage limits faster", "ultraConsumes usage limits faster"]);
    expect(result.banner).toContain("Open in Claude Code's own screen");
    expect(result.banner).toContain("Back to chat");
    expect(result.textareaDisabled).toBe(true);
    expect(result.pausedPlaceholder).toBe("Open in Claude Code's own screen, in the terminal.");
    expect(result.barePlaceholder).toBe("This chat waits.");
    expect(result.calls).toEqual([
      // Before a first message, Claude Code's pill asks for the list at once (its fallback, then its real list).
      ["models", "oa-claude-doc"],
      ["models", "oa-claude-1"],
      ["models", "oa-claude-1"],
      ["models", "oa-claude-1"],
      ["models", "oa-claude-1"],
      ["models", "oa-claude-1"],
      ["pick", "oa-claude-1", { model: "sonnet", effort: null }],
      ["open", "oa-claude-1"],
      ["models", "oa-claude-1"],
      ["models", "oa-claude-1"],
      ["models", "oa-codex-1"],
      ["pick", "oa-codex-1", { model: null, effort: "medium" }],
      ["back", "oa-claude-1"],
    ]);
    for (const value of result.texts) {
      expect(value).not.toMatch(FORBIDDEN);
      expect(value).not.toMatch(/[–—]/);
    }
  }, 60_000);
});
