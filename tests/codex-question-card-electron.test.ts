/**
 * Codex's own questions on the timeline's question card, in Electron: the real
 * AskCard (as the chat's panel draws a pending agent question) fed the
 * question Codex asked in a recorded plan turn
 * (src/main/outsideAgents/chat/fixtures/codex-plan-question.jsonl), as the
 * Codex engine hands it to the host. The card shows Codex's words, header and
 * options; a pick answers; own words are offered only where Codex takes them;
 * Skip answers as before. What the card sends is then turned into Codex's
 * answer (codexAnswers), the shape its app server expects.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

import { codexAnswers, codexQuestions } from "../src/main/outsideAgents/chat/codexEngine.js";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

type Json = Record<string, unknown>;
type CardResult = Record<string, unknown>;

async function recordedQuestion(): Promise<Json> {
  const text = await readFile(join(repoRoot, "src/main/outsideAgents/chat/fixtures/codex-plan-question.jsonl"), "utf8");
  const line = text.split("\n").filter(Boolean).map(entry => JSON.parse(entry) as Json).find(entry => entry.method === "item/tool/requestUserInput");
  if (line === undefined) throw new Error("no recorded question");
  return line.params as Json;
}

async function run(cards: Json): Promise<CardResult> {
  const dir = await mkdtemp(join(tmpdir(), "agenc-codex-question-card-"));
  try {
    await build({
      stdin: {
        contents: String.raw`
          import React from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { AskCard } from "./src/renderer/src/components/timeline/AskCard.tsx";
          import "./src/renderer/styles.css";

          window.agenc = new Proxy({ timeline: true }, { get: (target, key) => key in target ? target[key] : (() => Promise.resolve(undefined)) });
          const cards = ${JSON.stringify(cards)};
          const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms));
          const text = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
          const permission = (id, input) => ({ pendingId: id, sessionId: "oa-codex-chat", requestId: id, operationId: "op-1", clientMessageId: "cm-1",
            turnId: "turn-1", toolName: "AskUserQuestion", permissions: [], input });
          const mount = (id, input) => {
            const decisions = [];
            const holder = document.createElement("div"); document.getElementById("root").appendChild(holder);
            const root = createRoot(holder);
            flushSync(() => root.render(React.createElement(AskCard, { panel: true, cwd: "/work/project",
              ask: { id, type: "permission", state: "pending", request: permission(id, input) },
              actions: { permission: (pendingId, decision) => decisions.push([pendingId, decision]), question: () => {} } })));
            return { holder, decisions, unmount: () => { root.unmount(); holder.remove(); } };
          };
          const read = (holder) => ({
            label: holder.querySelector("section.tl-ask")?.getAttribute("aria-label") ?? null,
            question: text(holder.querySelector(".ask-question")),
            header: text(holder.querySelector(".perm-sheet-reason")),
            options: [...holder.querySelectorAll(".perm-choice")].map((choice) => ({ label: text(choice.querySelector(".perm-choice-label")), note: text(choice.querySelector(".perm-choice-hint")) })),
            ownWords: holder.querySelector(".ask-free input") !== null,
            skip: holder.querySelector(".ask-skip") !== null,
          });
          const type = async (holder, value) => {
            const field = holder.querySelector(".ask-free input");
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, value);
            field.dispatchEvent(new Event("input", { bubbles: true }));
            await settle();
            field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
            await settle();
          };
          window.__CARD = (async () => {
            const out = {};
            try {
              await settle(200);
              // The recorded question: Codex's words, its header, its options with their notes, and room for own words.
              const recorded = mount("q-recorded", cards.recorded);
              await settle();
              out.recorded = read(recorded.holder);
              out.focused = document.activeElement?.classList.contains("perm-choice") ?? false;
              [...recorded.holder.querySelectorAll(".perm-choice")].find((choice) => text(choice.querySelector(".perm-choice-label")) === "YAML").click();
              await settle();
              out.recordedDecisions = recorded.decisions;
              recorded.unmount();
              // Own words on the same question.
              const own = mount("q-own", cards.recorded);
              await settle();
              await type(own.holder, "INI, please");
              out.ownDecisions = own.decisions;
              own.unmount();
              // A question that takes only its options: no box for own words; Skip answers as before.
              const strict = mount("q-strict", cards.strict);
              await settle();
              out.strict = read(strict.holder);
              strict.holder.querySelector(".ask-skip").click();
              await settle();
              out.strictDecisions = strict.decisions;
              strict.unmount();
              // A question with no options: own words are the answer.
              const open = mount("q-open", cards.open);
              await settle();
              out.open = read(open.holder);
              await type(open.holder, "tidy");
              out.openDecisions = open.decisions;
              open.unmount();
              // Claude Code's own questions, which carry no isOther: as before, with own words.
              const claude = mount("q-claude", { questions: [{ question: "Pick a color?", header: "Color", multiSelect: false, options: [{ label: "Red" }, { label: "Blue" }] }] });
              await settle();
              out.claude = read(claude.holder);
              claude.unmount();
            } catch (error) { out.error = String(error && error.stack || error); }
            return out;
          })();
        `,
        resolveDir: repoRoot, sourcefile: "codex-question-card-harness.jsx", loader: "jsx",
      },
      bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"),
      loader: { ".jsonl": "text", ".png": "dataurl", ".svg": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl" }, logLevel: "silent",
      plugins: [{ name: "unreachable-audio-worklet", setup(bundler) {
        bundler.onResolve({ filter: /whisper-capture\.worklet\.js\?worker&url$/ }, () => ({ path: "fixture-worklet", namespace: "fixture" }));
        bundler.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'export default "about:blank";', loader: "js" }));
      } }],
    });
    await writeFile(join(dir, "index.html"), `<!doctype html><html class="theme-dark"><head><link rel="stylesheet" href="./renderer.css"></head><body><div class="app"><main class="main"><div class="main-column"><div id="root"></div></div></main></div><script src="./renderer.js"></script></body></html>`);
    await writeFile(join(dir, "main.cjs"), String.raw`
      const { app, BrowserWindow } = require("electron");
      app.setPath("userData", process.env.CARD_PROFILE);
      app.commandLine.appendSwitch("disable-gpu");
      app.whenReady().then(async () => {
        const window = new BrowserWindow({ show: false, width: 900, height: 700,
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true, backgroundThrottling: false } });
        window.webContents.session.webRequest.onBeforeRequest((request, callback) => callback({ cancel: /^(https?|wss?):/i.test(request.url) }));
        window.webContents.on("console-message", (_event, level, message) => { if (level >= 3) process.stderr.write("[page] " + message + "\n"); });
        try {
          await window.loadFile(process.env.CARD_HTML);
          const result = await window.webContents.executeJavaScript("window.__CARD", true);
          process.stdout.write("CARD_RESULT:" + JSON.stringify(result) + "\n");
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
      const timer = setTimeout(() => { child.kill("SIGKILL"); fail(new Error(`timed out\n${stderr}`)); }, 30_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk; });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk; });
      child.on("close", code => { clearTimeout(timer); if (code === 0) done(stdout); else fail(new Error(`exit ${String(code)}\n${stderr}`)); });
    });
    const line = output.split("\n").find(entry => entry.startsWith("CARD_RESULT:"));
    if (line === undefined) throw new Error(`no result\n${output}`);
    return JSON.parse(line.slice("CARD_RESULT:".length)) as CardResult;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("Codex's questions on the question card", () => {
  it("show Codex's question, answer with a pick or own words where Codex takes them, and go back in Codex's shape", async () => {
    const params = await recordedQuestion();
    const strictParams = { ...params, questions: [{ id: "scope", header: "Scope", question: "Plan only the file, or the loader too?", isOther: false, isSecret: false,
      options: [{ label: "Only the file", description: "One config file" }, { label: "File and loader", description: "Also code that reads it" }] }] };
    const openParams = { ...params, questions: [{ id: "name", header: "Name", question: "What should the file be called?", isOther: false, isSecret: false, options: null }] };
    const cards = { recorded: { questions: codexQuestions(params) }, strict: { questions: codexQuestions(strictParams) }, open: { questions: codexQuestions(openParams) } };
    const result = await run(cards);
    expect(result.error).toBeUndefined();

    // The recorded question, as the person sees it.
    expect(result.recorded).toEqual({ label: "Agent question", question: "Which format should the command line tool’s config file use?", header: "File format",
      options: [
        { label: "JSON (Recommended)", note: "Strict syntax with broad support in command line tools." },
        { label: "YAML", note: "Readable configuration with comments and indentation-based structure." },
        { label: "TOML", note: "Readable configuration with comments and explicit sections." },
      ], ownWords: true, skip: true });
    // The keyboard lands on the first option.
    expect(result.focused).toBe(true);
    // A pick answers once, and goes back to Codex under its own question id.
    const [[pendingId, pick]] = result.recordedDecisions as [string, { behavior: string; askUserQuestionInput: { answers: Record<string, string> } }][];
    expect(pendingId).toBe("q-recorded");
    expect(pick).toMatchObject({ behavior: "allow", scope: "once" });
    expect(codexAnswers(params, pick.askUserQuestionInput.answers)).toEqual({ answers: { config_format: { answers: ["YAML"] } } });
    // Own words, as Codex's own clients send them.
    const [[, own]] = result.ownDecisions as [string, { askUserQuestionInput: { answers: Record<string, string> } }][];
    expect(codexAnswers(params, own.askUserQuestionInput.answers)).toEqual({ answers: { config_format: { answers: ["user_note: INI, please"] } } });

    // Only its options: no box for own words; Skip answers as before (Codex gets no answers and goes on).
    expect(result.strict).toMatchObject({ question: "Plan only the file, or the loader too?", ownWords: false, skip: true,
      options: [{ label: "Only the file", note: "One config file" }, { label: "File and loader", note: "Also code that reads it" }] });
    expect(result.strictDecisions).toEqual([["q-strict", { behavior: "deny", reason: "skipped in AgenC Desktop" }]]);

    // No options: own words are the answer.
    expect(result.open).toMatchObject({ question: "What should the file be called?", options: [], ownWords: true });
    const [[, named]] = result.openDecisions as [string, { askUserQuestionInput: { answers: Record<string, string> } }][];
    expect(codexAnswers(openParams, named.askUserQuestionInput.answers)).toEqual({ answers: { name: { answers: ["user_note: tidy"] } } });

    // Claude Code's questions keep their box for own words.
    expect(result.claude).toMatchObject({ question: "Pick a color?", ownWords: true });
  }, 60_000);
});
