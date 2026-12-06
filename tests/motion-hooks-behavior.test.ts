/**
 * The motion hooks in a real renderer (Electron, painting offscreen):
 * presence keeps a surface for its exit, the fold runs its states, the
 * reveal stops only at word ends, a fresh-word span keeps its node while
 * words join after it, and follow-scroll glides and lets the reader go.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const electronPath = require("electron") as string;

const harness = String.raw`
import React, { useRef, useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Collapse, usePresence, useWordReveal, useFollowScroll, MOTION } from "./src/renderer/src/motion.ts";
import { Markdown } from "./src/renderer/src/components/Markdown.tsx";

window.agenc = { timeline: true };
document.documentElement.classList.add("tl-motion");
let reduce = false;
const nativeMatch = window.matchMedia.bind(window);
window.matchMedia = query => query.includes("prefers-reduced-motion") ? { matches: reduce, media: query, addEventListener() {}, removeEventListener() {} } : nativeMatch(query);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const host = document.getElementById("root");
const root = createRoot(host);
const render = node => flushSync(() => root.render(node));

async function presence() {
  let api;
  function Probe({ open }) { const p = usePresence(open, 150); api = p; return p.mounted ? React.createElement("div", { id: "p", "data-state": p.state }) : null; }
  render(React.createElement(Probe, { open: false }));
  const closedAtStart = document.getElementById("p") === null;
  render(React.createElement(Probe, { open: true }));
  const openNow = document.getElementById("p") !== null;
  await frame(); await frame();
  const openState = document.getElementById("p")?.dataset.state;
  render(React.createElement(Probe, { open: false }));
  await frame();
  const exiting = document.getElementById("p")?.dataset.state;
  await sleep(220);
  const goneAfter = document.getElementById("p") === null;
  reduce = true;
  render(React.createElement(Probe, { open: true }));
  await frame();
  render(React.createElement(Probe, { open: false }));
  await frame();
  const reducedGone = document.getElementById("p") === null;
  reduce = false;
  render(null);
  return { closedAtStart, openNow, openState, exiting, goneAfter, reducedGone };
}

async function collapse() {
  const view = open => render(React.createElement(Collapse, { open }, React.createElement("ol", { className: "tl-steps" }, React.createElement("li", null, "step"))));
  view(false);
  const none = host.querySelector(".m-collapse") === null;
  view(true);
  const first = host.querySelector(".m-collapse")?.dataset.state;
  await frame(); await frame(); await sleep(30);
  const settled = host.querySelector(".m-collapse")?.dataset.state;
  view(false);
  await frame();
  const closing = host.querySelector(".m-collapse")?.dataset.state;
  const closingHidden = host.querySelector(".m-collapse")?.getAttribute("aria-hidden");
  await sleep(MOTION.medium + 80);
  const removed = host.querySelector(".m-collapse") === null;
  render(null);
  return { none, first, settled, closing, closingHidden, removed };
}

async function reveal() {
  const seen = [];
  function Probe({ text, live }) { const shown = useWordReveal(text, live); seen.push(shown); return React.createElement("p", { id: "r" }, shown); }
  const full = "Streaming answers arrive in bursts and the reveal should only ever stop where a word ends so nothing reads cut in half. ".repeat(3);
  render(React.createElement(Probe, { text: "Streaming", live: true }));
  await sleep(120);
  // A burst after a pause: paced over frames.
  render(React.createElement(Probe, { text: full, live: true }));
  const end = performance.now() + 3000;
  while (document.getElementById("r").textContent.length < full.length && performance.now() < end) await frame();
  const steps = [...new Set(seen)].filter(s => s.length > 0 && s.length < full.length);
  const cut = steps.filter(s => !/\s/.test(full[s.length]));
  // A steady stream shows as it comes, cut back to the last whole word, then the rest after a short wait.
  render(React.createElement(Probe, { text: full + "and mo", live: true }));
  const heldWord = document.getElementById("r").textContent;
  await sleep(220);
  const flushedWord = document.getElementById("r").textContent;
  render(React.createElement(Probe, { text: full + "and more", live: false }));
  const notLive = document.getElementById("r").textContent;
  render(null);
  return { steps: steps.length, cut, reachedEnd: seen.includes(full), heldWord, flushedWord, notLive };
}

async function fresh() {
  const md = (text, live) => render(React.createElement(Markdown, { text, live, incremental: true, runSessionId: "s", runMessageId: "m" }));
  const spans = () => [...host.querySelectorAll(".md-fresh")];
  const settle = async () => { for (let i = 0; i < 3; i++) await frame(); };
  md("First words of the answer ", true);
  await settle();
  const firstSpan = spans()[0];
  const firstText = firstSpan?.textContent;
  await sleep(120);
  md("First words of the answer arrive and more join them. ", true);
  await settle();
  const kept = firstSpan !== undefined && firstSpan.isConnected && spans()[0] === firstSpan;
  const stillFading = Number(firstSpan?.style.opacity) > 0 && Number(firstSpan?.style.opacity) < 1;
  const count = spans().length;
  const secondText = spans()[1]?.textContent;
  const animation = getComputedStyle(spans().at(-1)).animationName;
  await sleep(100);
  // Ticks carry the fade on between updates.
  const lastInk = Number(spans().at(-1).style.opacity);
  await sleep(MOTION.text + 100);
  // Nothing new arrived: the fade still finishes.
  const settledInk = spans().map(s => s.style.opacity);
  await sleep(300);
  md("First words of the answer arrive and more join them. Done ", true);
  await settle();
  const afterFade = spans().map(s => s.textContent).join("");
  md("First words of the answer arrive and more join them. Done", false);
  const finished = spans().length;
  const text = host.textContent;
  render(null);
  return { firstText, kept, stillFading, count, secondText, animation, lastInk, settledInk: settledInk.every(v => v === ""), afterFade, finished, text };
}

async function follow() {
  let api;
  let stick;
  function Probe({ rows }) {
    const ref = useRef(null);
    const stickRef = useRef(true);
    stick = stickRef;
    api = useFollowScroll(ref, stickRef, true, () => {});
    useEffect(() => { api.glide(); }, [rows]);
    return React.createElement("div", { id: "s", ref, style: { height: "200px", overflow: "auto" } },
      React.createElement("div", null, Array.from({ length: rows }, (_, i) => React.createElement("div", { key: i, style: { height: "40px" } }, "row " + i))));
  }
  render(React.createElement(Probe, { rows: 4 }));
  await frame();
  // Four rows fit: a wheel up has nothing to read above and releases nothing.
  document.getElementById("s").dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
  const keptWhileFits = stick.current === true;
  render(React.createElement(Probe, { rows: 12 }));
  const scroller = document.getElementById("s");
  const positions = [];
  for (let i = 0; i < 30; i++) { await frame(); positions.push(scroller.scrollTop); }
  const end = scroller.scrollHeight - scroller.clientHeight;
  const gradual = positions.filter(p => p > 0 && p < end).length;
  scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
  const released = stick.current === false;
  const at = scroller.scrollTop;
  render(React.createElement(Probe, { rows: 20 }));
  for (let i = 0; i < 10; i++) await frame();
  const stayed = scroller.scrollTop === at;
  render(null);
  return { keptWhileFits, gradual, reachedEnd: positions.at(-1) === end, released, stayed };
}

(async () => {
  try {
    window.__RESULT = { presence: await presence(), collapse: await collapse(), reveal: await reveal(), fresh: await fresh(), follow: await follow() };
  } catch (error) {
    window.__RESULT = { error: String(error && error.stack || error) };
  }
})();
`;

async function run(): Promise<Record<string, Record<string, unknown>>> {
  const dir = await mkdtemp(join(tmpdir(), "agenc-motion-hooks-"));
  try {
    const rendererPath = join(dir, "renderer.js");
    await build({
      stdin: { contents: harness, resolveDir: repoRoot, sourcefile: "motion-hooks-harness.jsx", loader: "jsx" },
      bundle: true, format: "iife", platform: "browser", outfile: rendererPath, logLevel: "silent",
      loader: { ".png": "dataurl", ".svg": "dataurl", ".css": "empty" }, define: { "import.meta.env.DEV": "false" },
    });
    await copyFile(join(repoRoot, "src/renderer/motion.css"), join(dir, "motion.css"));
    await writeFile(join(dir, "index.html"), '<!doctype html><html><head><link rel="stylesheet" href="motion.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(dir, "main.cjs"), [
      'const { app, BrowserWindow } = require("electron");',
      'app.commandLine.appendSwitch("disable-gpu");',
      "app.whenReady().then(async () => {",
      "  const win = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true } });",
      "  win.webContents.setFrameRate(60);",
      "  try {",
      "    await win.loadFile(process.env.MOTION_HOOKS_HTML);",
      "    const end = Date.now() + 30000;",
      '    let result = null;',
      '    while (result === null && Date.now() < end) { result = await win.webContents.executeJavaScript("window.__RESULT ?? null"); if (result === null) await new Promise(r => setTimeout(r, 100)); }',
      '    process.stdout.write("MOTION_HOOKS:" + JSON.stringify(result) + "\\n");',
      "    app.quit();",
      "  } catch (error) { process.stderr.write(String(error) + \"\\n\"); app.exit(1); }",
      "});",
    ].join("\n"));
    const stdout = await new Promise<string>((resolveOut, reject) => {
      const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", "--user-data-dir=" + join(dir, "profile"), join(dir, "main.cjs")],
        { cwd: repoRoot, env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", ELECTRON_OZONE_PLATFORM_HINT: "headless", MOTION_HOOKS_HTML: join(dir, "index.html") }, stdio: ["ignore", "pipe", "pipe"] });
      let out = ""; let err = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("motion hooks harness timed out\n" + err)); }, 60_000);
      child.stdout.on("data", (chunk: Buffer) => { out += chunk.toString(); });
      child.stderr.on("data", (chunk: Buffer) => { err += chunk.toString(); });
      child.on("close", code => { clearTimeout(timer); if (code !== 0) reject(new Error("exit " + String(code) + "\n" + err)); else resolveOut(out); });
    });
    const line = stdout.split("\n").find(entry => entry.startsWith("MOTION_HOOKS:"));
    if (line === undefined) throw new Error("no result\n" + stdout);
    return JSON.parse(line.slice("MOTION_HOOKS:".length)) as Record<string, Record<string, unknown>>;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("motion hooks in a renderer", () => {
  it("present, fold, reveal, keep fresh spans and follow the end", async () => {
    const result = await run();
    expect(result.error).toBeUndefined();
    expect(result.presence).toEqual({ closedAtStart: true, openNow: true, openState: "open", exiting: "exiting", goneAfter: true, reducedGone: true });
    expect(result.collapse).toEqual({ none: true, first: "entering", settled: "open", closing: "closed", closingHidden: "true", removed: true });
    expect(result.reveal!.cut).toEqual([]);
    expect(result.reveal!.steps as number).toBeGreaterThanOrEqual(3);
    expect(result.reveal!.reachedEnd).toBe(true);
    expect(result.reveal!.notLive).toContain("and more");
    expect(String(result.reveal!.heldWord).endsWith("half. and ")).toBe(true);
    expect(String(result.reveal!.flushedWord).endsWith("and mo")).toBe(true);
    expect(result.fresh).toEqual({ firstText: "First words of the answer ", kept: true, stillFading: true, count: 2,
      secondText: "arrive and more join them. ", animation: "none", lastInk: expect.any(Number), settledInk: true, afterFade: "Done ", finished: 0,
      text: "First words of the answer arrive and more join them. Done" });
    expect(result.fresh!.lastInk as number).toBeGreaterThan(0.2);
    expect(result.fresh!.lastInk as number).toBeLessThan(0.9);
    expect(result.follow).toEqual({ keptWhileFits: true, gradual: expect.any(Number), reachedEnd: true, released: true, stayed: true });
    expect(result.follow!.gradual as number).toBeGreaterThanOrEqual(2);
  }, 90_000);
});
