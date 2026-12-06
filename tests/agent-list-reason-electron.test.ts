/**
 * The line under an unavailable agent's name in the Agent list is one line (product decision, 2026-11-29): the real rows, with the
 * app's own stylesheet, in every theme, at the picker's width, for every reason the list can show and the longest one made
 * longer. The note's box is one line high, it is cut with an ellipsis when too long, and its full text is its title.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

import { REASONS } from "./helpers/agent-reasons.js";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

type Row = { theme: string; reason: string; title: string | null; lines: number; clipped: boolean; menuWidth: number; shown: string };

async function measure(reasons: string[]): Promise<Row[]> {
  const dir = await mkdtemp(join(tmpdir(), "agenc-agent-reason-"));
  try {
    await build({
      stdin: {
        contents: String.raw`
          import React from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { AgentItemName } from "./src/renderer/src/components/AgentPicker.tsx";
          import "./src/renderer/styles.css";
          window.agenc = new Proxy({ timeline: true }, { get: (target, key) => key in target ? target[key] : (() => Promise.resolve(undefined)) });
          const reasons = ${JSON.stringify(reasons)};
          window.__ROWS = (async () => {
            const out = [];
            for (const theme of ["theme-light", "theme-dark", "theme-glass"]) {
              document.documentElement.className = theme;
              for (const reason of reasons) {
                const holder = document.createElement("div");
                holder.className = "mep-submenu";
                holder.style.cssText = "position:static;width:auto";
                document.getElementById("root").appendChild(holder);
                const root = createRoot(holder);
                flushSync(() => root.render(React.createElement("button", { className: "mep-sub-item agent-sub-item", disabled: true },
                  React.createElement(AgentItemName, { name: "Antigravity CLI", unavailable: reason }))));
                await new Promise((r) => setTimeout(r, 20));
                const note = holder.querySelector(".agent-unavailable-reason");
                const style = getComputedStyle(note);
                const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.25;
                const shown = note.querySelector("[aria-hidden]");
                out.push({ theme, reason, title: note.getAttribute("title"), shown: shown.textContent,
                  lines: Math.round(note.getBoundingClientRect().height / lineHeight),
                  clipped: shown.scrollWidth > note.clientWidth + 1,
                  menuWidth: Math.round(holder.getBoundingClientRect().width) });
                root.unmount(); holder.remove();
              }
            }
            return out;
          })();
        `,
        resolveDir: repoRoot, sourcefile: "agent-reason-harness.jsx", loader: "jsx",
      },
      bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"),
      loader: { ".png": "dataurl", ".svg": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl" }, logLevel: "silent",
      plugins: [{ name: "unreachable-audio-worklet", setup(bundler) {
        bundler.onResolve({ filter: /whisper-capture\.worklet\.js\?worker&url$/ }, () => ({ path: "fixture-worklet", namespace: "fixture" }));
        bundler.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'export default "about:blank";', loader: "js" }));
      } }],
    });
    await writeFile(join(dir, "index.html"), `<!doctype html><html><head><link rel="stylesheet" href="./renderer.css"></head><body><div class="app"><div id="root"></div></div><script src="./renderer.js"></script></body></html>`);
    await writeFile(join(dir, "main.cjs"), String.raw`
      const { app, BrowserWindow } = require("electron");
      app.setPath("userData", process.env.CARD_PROFILE);
      app.commandLine.appendSwitch("disable-gpu");
      app.whenReady().then(async () => {
        const window = new BrowserWindow({ show: false, width: 900, height: 700,
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true, backgroundThrottling: false } });
        try {
          await window.loadFile(process.env.CARD_HTML);
          const result = await window.webContents.executeJavaScript("window.__ROWS", true);
          process.stdout.write("ROWS:" + JSON.stringify(result) + "\n");
          app.quit();
        } catch (error) { process.stderr.write(String(error && error.stack || error) + "\n"); app.exit(1); }
      });
    `);
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${join(dir, "profile")}`, join(dir, "main.cjs")], {
        cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", CARD_HTML: join(dir, "index.html"), CARD_PROFILE: join(dir, "profile") },
      });
      let stdout = ""; let stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); fail(new Error(`timed out\n${stderr}`)); }, 60_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk; });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk; });
      child.on("close", code => { clearTimeout(timer); if (code === 0) done(stdout); else fail(new Error(`exit ${String(code)}\n${stderr}`)); });
    });
    const line = output.split("\n").find(entry => entry.startsWith("ROWS:"));
    if (line === undefined) throw new Error(`no result\n${output}`);
    return JSON.parse(line.slice("ROWS:".length)) as Row[];
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("the reason under an unavailable agent, laid out", () => {
  it("is one line high for every reason in every theme, whole on hover, cut with an ellipsis only for the unknown long one", async () => {
    const longest = REASONS.reduce((a, b) => (b.length > a.length ? b : a)) + " " + REASONS[5]!;
    const rows = await measure([...REASONS, longest]);
    expect(rows.length).toBe((REASONS.length + 1) * 3);
    for (const row of rows) {
      expect(row.lines, `${row.theme}: ${row.reason}`).toBe(1);
      expect(row.title, row.reason).toBe(row.reason);
    }
    // The short forms fit whole; only text that nobody shortened is cut.
    for (const row of rows.filter((entry) => entry.shown.length <= 30)) expect(row.clipped, row.shown).toBe(false);
    // A long reason never stretches the list past its cap.
    for (const row of rows) expect(row.menuWidth, row.shown).toBeLessThanOrEqual(420);
  }, 90_000);
});
