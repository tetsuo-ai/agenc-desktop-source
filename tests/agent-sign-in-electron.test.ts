/**
 * The Agent list's sign-in marker in the real components, in Electron, with
 * real pointer and key input (Core's picker and an outside agent's):
 *
 * - with the timeline switch on, an installed agent the main process calls
 *   signed out shows "sign in" beside its name, and nothing else changes;
 * - the list asks once each time it opens, never on a render while open;
 * - its row opens the agent's own login with the chat's folder instead of
 *   picking it, and the keyboard reaches it;
 * - while that login is open, a quiet line offers Back to chat;
 * - with the switch off the list asks nothing and shows no marker.
 *
 * AGENC_SIGN_IN_CAPTURES=<folder> keeps the open list in light, dark and glass.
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

async function run(): Promise<Record<string, unknown>> {
  const dir = await mkdtemp(join(tmpdir(), "agenc-sign-in-list-"));
  try {
    await build({
      stdin: {
        contents: String.raw`
          import React, { useState } from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { ModelEffortPill } from "./src/renderer/src/components/ModelEffortPill.tsx";
          import { OutsideModelPill } from "./src/renderer/src/components/OutsideChatControls.tsx";
          import { AgentList, RecipientMarks } from "./src/renderer/src/components/AgentPicker.tsx";
          import { AgentSignInLine, useAgentSignIn } from "./src/renderer/src/components/AgentSignIn.tsx";
          import "./src/renderer/styles.css";
          import "./src/renderer/motion.css";
          import "./src/renderer/src/components/agent-picker.css";
          import "./src/renderer/src/look/tokens.css";
          import "./src/renderer/src/look/frame.css";
          import "./src/renderer/src/look/composer.css";
          import "./src/renderer/src/look/lead.css";

          const calls = { asks: 0, signIns: [], backs: [], picks: [] };
          const signingIn = new Set();
          let changed = null;
          let timeline = true;
          const catalog = { harness: "codex", source: "cli", offersDefault: false, models: [
            { id: "gpt-6-luna", label: "gpt 6 luna", efforts: ["low", "medium"], defaultEffort: "low" } ] };
          window.agenc = new Proxy({
            get timeline() { return timeline; },
            platform: "linux",
            outsideAgents: async () => ({ enabled: true, agents: [
              { id: "claude-code", label: "Claude Code", installed: true, version: "2.1.328" },
              { id: "codex", label: "Codex", installed: true, version: "0.169.0" },
              { id: "grok", label: "Grok Build", installed: true, version: "1.0.5" },
              { id: "antigravity", label: "Antigravity CLI", installed: false, version: null } ] }),
            outsideChatModels: async () => ({ ok: true, catalog }),
            outsideAgentsSignIn: async () => { calls.asks += 1; return { signedOut: ["claude-code"], signingIn: [...signingIn] }; },
            // As the main process: a change carries what it keeps; a login's end forgets that agent's answer.
            outsideAgentSignIn: async (harness, cwd) => {
              calls.signIns.push([harness, cwd]); signingIn.add(harness);
              changed?.({ signedOut: ["claude-code"], signingIn: [...signingIn] }); return { ok: true };
            },
            outsideAgentSignInBack: async harness => {
              calls.backs.push(harness); signingIn.delete(harness);
              changed?.({ signedOut: [], signingIn: [...signingIn] }); return { ok: true };
            },
            onOutsideSignInChanged: listener => { changed = listener; return () => { changed = null; }; },
          }, { get: (target, key) => key in target ? target[key] : (() => Promise.resolve(undefined)) });

          let rerender = () => {};
          function agentRow(active) {
            return { mark: React.createElement(RecipientMarks, { agent: active }), label: active === "agenc" ? "AgenC" : "Codex", rows: 5,
              list: close => React.createElement(AgentList, { active, cwd: "/work/project", onDone: close,
                onPick: async agent => { calls.picks.push(agent); return null; } }) };
          }
          function Line() {
            const state = useAgentSignIn(true);
            return state.signingIn[0] ? React.createElement(AgentSignInLine, { harness: state.signingIn[0] }) : null;
          }
          function Picker({ which }) {
            const [, setRenders] = useState(0);
            rerender = () => setRenders(n => n + 1);
            const [effort, setEffort] = useState("high");
            // The app hands the picker its look (onMenuChange) only with the timeline switch on.
            if (which === "core") return React.createElement(ModelEffortPill, {
              ...(timeline ? { onMenuChange: () => {} } : {}), modelLabel: "Claude Sonnet 5", modelValue: "claude-sonnet-5", providerId: "anthropic",
              modelOptions: [{ value: "claude-sonnet-5", label: "Claude Sonnet 5" }], effortValue: effort, onPickModel: () => {},
              onPickEffort: setEffort, onBrowseAll: () => {}, agent: agentRow("agenc") });
            return React.createElement(OutsideModelPill, { sessionId: "oa-codex", harness: "codex", running: false, agent: agentRow("codex"),
              state: { reportedModel: "gpt-6-luna", reportedEffort: "low", pick: null, pickPending: false, hasConversation: true, openInCli: false } });
          }
          function Shell({ which }) {
            return React.createElement("div", { className: "app" },
              React.createElement("main", { className: "main", style: { position: "fixed", inset: 0, display: "flex", flexDirection: "column",
                justifyContent: "flex-end", alignItems: "center", padding: "10px", gap: "10px" } },
                React.createElement("textarea", { id: "elsewhere", "aria-label": "Elsewhere", style: { width: "720px", height: "120px" } }),
                timeline ? React.createElement(Line) : null,
                React.createElement("div", { className: "composer", "data-chat-composer": true },
                  React.createElement("div", { className: "composer-inner" },
                    React.createElement("div", { className: "composer-row" },
                      React.createElement("div", { className: "composer-icons" }),
                      React.createElement("div", { className: "composer-icons" },
                        React.createElement("span", { className: "composer-model-controls" }, React.createElement(Picker, { which }))))))));
          }
          const root = createRoot(document.getElementById("root"));
          const box = el => { const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; };
          const list = () => [...document.querySelectorAll(".mep-submenu")].find(el => el.dataset.state !== "exiting") ?? null;
          const rowOf = label => [...document.querySelectorAll(".mep-menu .mep-row")].find(r => r.querySelector(".mep-row-label")?.textContent === label);
          const itemOf = name => [...(list()?.querySelectorAll(".agent-sub-item") ?? [])].find(e => e.querySelector(".mep-sub-title")?.textContent === name);
          window.harness = {
            calls,
            setTimeline: on => { timeline = on; document.documentElement.classList.toggle("tl-look", on); document.documentElement.classList.toggle("tl-motion", on); },
            mount: which => { flushSync(() => root.render(React.createElement(Shell, { which, key: which + String(timeline) }))); },
            rerender: () => { flushSync(() => rerender()); },
            trigger: () => box(document.querySelector(".mep-pill")),
            open: () => !!document.querySelector(".mep-menu"),
            row: label => box(rowOf(label)),
            item: name => { const el = itemOf(name); return el ? box(el) : null; },
            rows: () => [...(list()?.querySelectorAll(".agent-sub-item") ?? [])].map(el => ({
              name: el.querySelector(".mep-sub-title")?.textContent ?? "", mark: el.querySelector(".agent-sign-in-mark")?.textContent ?? null,
              role: el.getAttribute("role"), label: el.getAttribute("aria-label"), disabled: el.disabled,
              signedOutClass: el.classList.contains("agent-signed-out") })),
            markStyle: () => { const m = list()?.querySelector(".agent-sign-in-mark"); if (!m) return null;
              const s = getComputedStyle(m); return { color: s.color, shadow: s.boxShadow, radius: s.borderRadius, size: s.fontSize }; },
            line: () => { const el = document.querySelector(".agent-sign-in-line"); return el ? { text: el.querySelector(".session-notice-text")?.textContent ?? "",
              button: el.querySelector("button")?.textContent ?? "", role: el.getAttribute("role") } : null; },
            back: () => box(document.querySelector(".agent-sign-in-line button")),
            focused: () => { const e = document.activeElement; return e?.querySelector?.(".mep-sub-title, .mep-row-label")?.textContent ?? e?.className ?? null; },
          };
          document.documentElement.className = "platform-linux theme-dark tl-motion tl-look";
        `,
        resolveDir: repoRoot, sourcefile: "sign-in-list-harness.jsx", loader: "jsx",
      },
      bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"),
      loader: { ".png": "dataurl", ".svg": "dataurl", ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" }, logLevel: "silent",
    });
    await writeFile(join(dir, "index.html"), `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="./renderer.css"></head><body><div id="root"></div><script src="./renderer.js"></script></body></html>`);
    await writeFile(join(dir, "main.cjs"), String.raw`
      const { app, BrowserWindow } = require("electron");
      const { writeFileSync } = require("node:fs");
      const { join } = require("node:path");
      app.setPath("userData", process.env.SIGN_IN_PROFILE);
      app.commandLine.appendSwitch("disable-gpu");
      app.whenReady().then(async () => {
        const out = {};
        try {
          const win = new BrowserWindow({ show: false, width: 1100, height: 700, useContentSize: true,
            webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true, backgroundThrottling: false } });
          win.webContents.session.webRequest.onBeforeRequest((request, callback) => callback({ cancel: /^(https?|wss?):/i.test(request.url) }));
          const wc = win.webContents;
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          const js = source => wc.executeJavaScript("(() => { " + source + " })()", true);
          const move = async p => { wc.sendInputEvent({ type: "mouseMove", x: Math.round(p.x), y: Math.round(p.y) }); await sleep(300); };
          const click = async p => {
            wc.sendInputEvent({ type: "mouseMove", x: Math.round(p.x), y: Math.round(p.y) });
            wc.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, x: Math.round(p.x), y: Math.round(p.y) });
            wc.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, x: Math.round(p.x), y: Math.round(p.y) });
            await sleep(350);
          };
          const key = async (keyCode) => {
            wc.focus();
            wc.sendInputEvent({ type: "keyDown", keyCode });
            if (keyCode === "Enter") wc.sendInputEvent({ type: "char", keyCode: "\r" });
            wc.sendInputEvent({ type: "keyUp", keyCode });
            await sleep(250);
          };
          await win.loadFile(process.env.SIGN_IN_HTML);
          wc.debugger.attach("1.3");
          await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
          for (const which of ["core", "outside"]) {
            const r = {};
            await js("window.harness.setTimeline(true); window.harness.mount(" + JSON.stringify(which) + "); return true;");
            await sleep(400);
            await click(await js("return window.harness.trigger();"));
            await move(await js("return window.harness.row('Agent');"));
            await sleep(300);
            r.rows = await js("return window.harness.rows();");
            r.asksAfterOpen = await js("return window.harness.calls.asks;");
            // Renders while the list is open ask nothing.
            for (let n = 0; n < 3; n += 1) await js("window.harness.rerender(); return true;");
            await move(await js("return window.harness.item('Codex');"));
            await sleep(200);
            r.asksAfterRenders = await js("return window.harness.calls.asks;");
            r.markStyle = { dark: await js("return window.harness.markStyle();") };
            const captures = process.env.SIGN_IN_CAPTURES;
            for (const [name, classes] of [["light", ""], ["glass", " theme-dark theme-glass"], ["dark", " theme-dark"]]) {
              await js("document.documentElement.className = 'platform-linux tl-motion tl-look" + classes + "'; return true;");
              await sleep(250);
              r.markStyle[name] = await js("return window.harness.markStyle();");
              if (captures && which === "core") writeFileSync(join(captures, "agent-list-sign-in-" + name + ".png"), (await wc.capturePage()).toPNG());
            }
            // Opening the list again asks again: the main process answers from what it kept.
            await move(await js("return window.harness.row('Model');"));
            await move(await js("return window.harness.row('Agent');"));
            await sleep(300);
            r.asksAfterReopen = await js("return window.harness.calls.asks;");
            // The keyboard reaches the row: from AgenC, down to Claude Code.
            await js("document.querySelector('.agent-signed-out')?.previousElementSibling?.focus(); return true;");
            await key("Down");
            r.keyFocus = await js("return document.activeElement?.getAttribute('aria-label') ?? null;");
            // Its click opens the login with the chat's folder, picks nothing, and closes the picker.
            await click(await js("return window.harness.item('Claude Code');"));
            await sleep(200);
            r.afterSignIn = { open: await js("return window.harness.open();"), signIns: await js("return window.harness.calls.signIns.length;"),
              picks: await js("return window.harness.calls.picks.length;"), line: await js("return window.harness.line();") };
            if (process.env.SIGN_IN_CAPTURES && which === "core") writeFileSync(join(process.env.SIGN_IN_CAPTURES, "sign-in-line-dark.png"), (await wc.capturePage()).toPNG());
            await click(await js("return window.harness.back();"));
            await sleep(200);
            r.afterBack = { line: await js("return window.harness.line();"), backs: await js("return window.harness.calls.backs.length;") };
            out[which] = r;
          }
          // The switch off: nothing is asked and no row changes; a click picks the agent as before.
          await js("window.harness.setTimeline(false); window.harness.mount('core'); return true;");
          await sleep(400);
          const asksBefore = await js("return window.harness.calls.asks;");
          await click(await js("return window.harness.trigger();"));
          await move(await js("return window.harness.row('Agent');"));
          await sleep(300);
          const off = { rows: await js("return window.harness.rows();") };
          await click(await js("return window.harness.item('Claude Code');"));
          await sleep(200);
          off.asks = (await js("return window.harness.calls.asks;")) - asksBefore;
          off.line = await js("return window.harness.line();");
          out.off = off;
          out.calls = await js("return window.harness.calls;");
          process.stdout.write("SIGN_IN_RESULT:" + JSON.stringify(out) + "\n");
          app.quit();
        } catch (error) { process.stderr.write(String(error && error.stack || error) + "\n"); app.exit(1); }
      });
    `);
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electronPath, ["--no-sandbox", "--disable-gpu", "--use-mock-keychain", `--user-data-dir=${join(dir, "profile")}`, join(dir, "main.cjs")], {
        cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", SIGN_IN_HTML: join(dir, "index.html"), SIGN_IN_PROFILE: join(dir, "profile"),
          SIGN_IN_CAPTURES: process.env.AGENC_SIGN_IN_CAPTURES ?? "" },
      });
      let stdout = ""; let stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); fail(new Error(`timed out\n${stderr}`)); }, 90_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk; });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk; });
      child.on("close", code => { clearTimeout(timer); if (code === 0) done(stdout); else fail(new Error(`exit ${String(code)}\n${stderr}`)); });
    });
    const line = output.split("\n").find(entry => entry.startsWith("SIGN_IN_RESULT:"));
    if (line === undefined) throw new Error(`no result\n${output}`);
    return JSON.parse(line.slice("SIGN_IN_RESULT:".length)) as Record<string, unknown>;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

interface Row { name: string; mark: string | null; role: string | null; label: string | null; disabled: boolean; signedOutClass: boolean }
interface Style { color: string; shadow: string; radius: string; size: string }
interface Pass {
  rows: Row[]; asksAfterOpen: number; asksAfterRenders: number; asksAfterReopen: number; keyFocus: string | null;
  markStyle: Record<"dark" | "light" | "glass", Style>;
  afterSignIn: { open: boolean; signIns: number; picks: number; line: { text: string; button: string; role: string } | null };
  afterBack: { line: unknown; backs: number };
}

describe("the Agent list's sign-in marker", () => {
  it("marks a signed-out agent, asks once per opening, opens its login from the row, and changes nothing with the switch off", async () => {
    const result = await run();
    let asks = 0;
    let signIns = 0;
    for (const which of ["core", "outside"]) {
      const r = result[which] as Pass;
      expect(r.rows, which).toEqual([
        { name: "AgenC", mark: null, role: "menuitemradio", label: null, disabled: false, signedOutClass: false },
        { name: "Claude Code", mark: "sign in", role: "menuitem", label: "Claude Code, sign in", disabled: false, signedOutClass: true },
        { name: "Codex", mark: null, role: "menuitemradio", label: null, disabled: false, signedOutClass: false },
        { name: "Grok Build", mark: null, role: "menuitemradio", label: null, disabled: false, signedOutClass: false },
        { name: "Antigravity CLI", mark: null, role: "menuitemradio", label: null, disabled: true, signedOutClass: false },
      ]);
      expect(r.asksAfterOpen, which).toBe(asks + 1);
      expect(r.asksAfterRenders, which).toBe(asks + 1);
      expect(r.asksAfterReopen, which).toBe(asks + 2);
      asks += 2;
      // A quiet oval in every theme, its ink following the theme.
      for (const theme of ["light", "dark", "glass"] as const) {
        expect(r.markStyle[theme].radius, `${which} ${theme}`).toBe("999px");
        expect(r.markStyle[theme].shadow, `${which} ${theme}`).toMatch(/inset/);
      }
      expect(r.markStyle.light.color).not.toBe(r.markStyle.dark.color);
      expect(r.keyFocus, which).toBe("Claude Code, sign in");
      signIns += 1;
      expect(r.afterSignIn, which).toEqual({ open: false, signIns, picks: 0,
        line: { text: "Signing in to Claude Code", button: "Back to chat", role: "status" } });
      expect(r.afterBack, which).toEqual({ line: null, backs: signIns });
    }
    const off = result.off as { rows: Row[]; asks: number; line: unknown };
    expect(off.asks).toBe(0);
    expect(off.rows.every(row => row.mark === null && row.role === "menuitemradio" && !row.signedOutClass)).toBe(true);
    expect(off.line).toBeNull();
    const calls = result.calls as { signIns: Array<[string, string]>; picks: string[] };
    expect(calls.signIns).toEqual([["claude-code", "/work/project"], ["claude-code", "/work/project"]]);
    // With the switch off, the same click picks the agent as it always did.
    expect(calls.picks).toEqual(["claude-code"]);
  }, 120_000);
});
