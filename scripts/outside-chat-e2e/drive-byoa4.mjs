// Headless end to end for byoa4, in the real app (out/), Claude Code only: before any message the
// model pill shows what the person's own setting stands for (from Claude Code's `initialize` answer,
// no model call) and the menu lists the account's models with their notes and efforts; one turn on a
// picked model (haiku, low) reports it; while the CLI's own screen is open the composer says so, never
// a daemon message. Setup as in drive-byoa3.mjs. No Market tool is called.
//
//   npx electron-vite build
//   E2E_ROOT=<a folder only you can write to> E2E_AGENC_BIN=~/.local/bin/agenc \
//     node scripts/outside-chat-e2e/drive-byoa4.mjs "$PWD" <captures dir>
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "./cdp.mjs";
import { chooseOption, openCli, pickAgent as selectAgent } from "./picker.mjs";

const [repo, captures] = process.argv.slice(2);
// Core refuses a home whose folders others may write to, so not /tmp.
const root = mkdtempSync(join(process.env.E2E_ROOT ?? tmpdir(), "run-"));
process.umask(0o022);
mkdirSync(join(root, "agenc-home"), { mode: 0o700 });
// A profile that finished setup before: the first-run screens (Whisper download) are not what this checks.
mkdirSync(join(root, "userdata"), { mode: 0o700 });
writeFileSync(join(root, "userdata", "first-run.json"), JSON.stringify({ schemaVersion: 1, status: "completed", completedAt: new Date().toISOString(), source: "onboarding" }));
const project = join(process.env.E2E_PROJECT_ROOT ?? join(repo, "tmp"), `e2e-project-${Date.now().toString(36)}`);
mkdirSync(project, { recursive: true });
writeFileSync(join(project, "README.md"), "# A test project\n");
const stub = join(root, "agenc-stub");
writeFileSync(stub, "#!/bin/sh\necho 'AgenC Core is not part of this test' >&2\nexit 1\n");
chmodSync(stub, 0o755);
const log = [];
const note = (line) => { const l = `${new Date().toISOString()} ${line}`; log.push(l); console.log(l); };

const env = {
  HOME: process.env.HOME, USER: process.env.USER, LOGNAME: process.env.USER, SHELL: "/bin/bash", LANG: "en_US.UTF-8",
  PATH: "/usr/local/bin:/usr/bin:/bin",
  // A Core of its own: the person's agenc binary with an empty, private AGENC_HOME (never ~/.agenc).
  AGENC_HOME: join(root, "agenc-home"), AGENC_BIN: process.env.E2E_AGENC_BIN ?? stub, AGENC_DESKTOP_OUTSIDE_AGENTS: process.env.E2E_SWITCH ?? "1",
  AGENC_DESKTOP_TIMELINE: process.env.E2E_TIMELINE ?? "1",
  ELECTRON_DISABLE_SANDBOX: "1", ELECTRON_OZONE_PLATFORM_HINT: "headless",
};
const electron = join(repo, "node_modules", "electron", "dist", "electron");
const port = 9400 + Math.floor(Math.random() * 400);
const child = spawn(electron, [repo, `--user-data-dir=${join(root, "userdata")}`, `--remote-debugging-port=${port}`, "--window-size=1440,960"],
  { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
let mainLog = "";
child.stdout.on("data", d => { mainLog += d; });
child.stderr.on("data", d => { mainLog += d; });


const results = {};
let cdp;
async function shot(name) {
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(captures, `${name}.png`), Buffer.from(data, "base64"));
  note(`capture ${name}.png`);
}
async function type(text) {
  await cdp.evaluate(`document.querySelector(".composer textarea").focus(); return true;`);
  await cdp.send("Input.insertText", { text });
  await new Promise(r => setTimeout(r, 200));
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const pickAgent = label => selectAgent(cdp, label);
async function waitIdle(ms) {
  await sleep(800);
  await cdp.waitFor(`return !document.querySelector(".composer [title='Stop turn']");`, "the turn to end", ms);
}
const assistantCount = `return document.querySelectorAll(".msg-assistant").length;`;
async function ask(text, words, label, ms = 240000) {
  const before = await cdp.evaluate(assistantCount);
  const started = Date.now();
  await type(text);
  const check = `const all = [...document.querySelectorAll(".msg-assistant")]; if (all.length <= ${before}) return false;
    const last = all.at(-1).innerText; return ${JSON.stringify(words)}.every(w => last.toUpperCase().includes(w)) ? last : false;`;
  const reply = await cdp.waitFor(check, label, ms);
  await waitIdle(120000).catch(e => note(`idle wait: ${e.message}`));
  note(`${label}: ${JSON.stringify(reply)} in ${Math.round((Date.now() - started) / 1000)} s`);
  return { reply, seconds: Math.round((Date.now() - started) / 1000) };
}
const pill = `return document.querySelector(".outside-model-pill")?.innerText?.replace(/\\s+/g, " ").trim() ?? null;`;
const choose = (row, item) => chooseOption(cdp, row, item);
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\x1b\][^\x07]*\x07/g, "").replace(/\x1b[()][0-9A-B]/g, "").replace(/\x1b[=>]/g, "");
const termOut = async () => stripAnsi(await cdp.evaluate(`return window.__term?.out ?? "";`));
async function termWrite(data) {
  await cdp.evaluate(`const id = window.__term?.id; if (!id) throw new Error("no terminal"); await window.agenc.terminalWrite(id, ${JSON.stringify(data)}); return true;`);
}
async function waitTerm(re, label, ms) {
  const t0 = Date.now();
  for (;;) {
    const out = await termOut();
    const m = re.exec(out);
    if (m) return out;
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${label}; tail: ${JSON.stringify(out.slice(-600))}`);
    await sleep(500);
  }
}
// Questions the CLI asks on its own. Folder trust is never answered here. Codex's update offer and its hook
// review are skipped once with Esc (its own "esc skip"): nothing is updated, nothing trusted, nothing remembered.
const TRUST = /trust the (files|contents)|Do you trust|Allow Codex to work in this folder/i;
const SKIPPABLE = /Update available|review (the )?hooks|hooks? (need|require)s? review/i;
const FIRST_RUN = new RegExp(`${TRUST.source}|${SKIPPABLE.source}`, "i");
let current = "";

try {
  cdp = await connect(port, { timeoutMs: 90000 });
  await cdp.send("Page.enable");
  note("connected to the window");
  await cdp.waitFor(`return document.readyState === "complete" && !!document.querySelector("#root")?.children.length;`, "the app", 90000);
  await cdp.evaluate(`localStorage.setItem("agenc-desktop:last-cwd", ${JSON.stringify(project)}); localStorage.setItem("agenc-desktop:default-project-mode", "project"); location.reload(); return true;`);
  await sleep(2500);
  await cdp.waitFor(`return !!document.querySelector(".composer textarea");`, "the composer", 90000);
  await sleep(1500);
  // Follow the terminal tab the app opens, to read and type into the CLI's own screen.
  await cdp.evaluate(`window.__term = { id: null, out: "" };
    window.agenc.onTerminalOpened(i => { window.__term.id = i.id; window.__term.out = ""; window.__term.title = i.title ?? null; });
    window.agenc.onTerminalData(d => { if (d.id === window.__term.id) window.__term.out = (window.__term.out + d.data).slice(-200000); });
    window.agenc.onTerminalClosed(i => { if (i.id === window.__term.id) window.__term.closed = true; });
    return true;`);

  const key = current = "claude";
  const r = results.claude = {};
  await pickAgent("Claude Code");
  // 1. Before any message: the list is asked of Claude Code (no turn), and the pill names its default.
  r.pillBefore = await cdp.waitFor(`const t = document.querySelector(".outside-model-pill")?.innerText?.replace(/\\s+/g, " ").trim(); return t && t !== "model" ? t : false;`, "the default on the pill", 60000);
  r.pillTitleBefore = await cdp.evaluate(`return document.querySelector(".outside-model-pill")?.title ?? null;`);
  r.assistantBefore = await cdp.evaluate(assistantCount);
  note(`pill before any message ${JSON.stringify(r.pillBefore)} (${r.pillTitleBefore}), assistant messages ${r.assistantBefore}`);
  await shot("claude-01-default-before-first-message");
  r.models = await choose("model", "haiku 5.5");
  note(`model list ${JSON.stringify(r.models)}`);
  r.efforts = await choose("effort", "low");
  note(`effort list ${JSON.stringify(r.efforts)}`);
  r.pillPending = await cdp.evaluate(pill);
  note(`pill with the pick ${JSON.stringify(r.pillPending)}`);
  await shot("claude-02-pick-pending");

  // 2. One turn on the pick: Claude Code reports haiku.
  r.turn1 = await ask("Remember the word KESTREL. Reply with exactly KESTREL and nothing else. Do not use any tool.", ["KESTREL"], "Claude Code turn on haiku low");
  r.pillAfter = await cdp.evaluate(pill);
  note(`pill after the turn ${JSON.stringify(r.pillAfter)}`);
  await shot("claude-03-haiku-reported");
  await cdp.evaluate(`document.querySelector(".outside-model-pill").click(); return true;`);
  await cdp.waitFor(`return !!document.querySelector(".outside-model-menu");`, "the model menu");
  await cdp.evaluate(`[...document.querySelectorAll(".outside-model-menu .mep-row-main")].find(b => b.querySelector(".mep-row-label")?.textContent === "Model").click(); return true;`);
  await cdp.waitFor(`return [...document.querySelectorAll(".outside-model-submenu .mep-sub-item")].length > 0;`, "the model list", 60000);
  await sleep(300);
  await shot("claude-04-model-menu-after-turn");
  await cdp.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); return true;`);
  await sleep(300);

  // 3. The CLI's own screen: the paused composer says where the conversation is.
  await cdp.evaluate(`window.__term = { ...window.__term, id: null, out: "", closed: false }; return true;`);
  await openCli(cdp, "Claude Code");
  await cdp.waitFor(`return !!document.querySelector(".outside-cli-banner") && !!window.__term.id;`, "the banner and the terminal tab", 60000);
  await waitTerm(/KESTREL|trust/i, "Claude Code's own screen", 90000).catch(e => note(e.message));
  await sleep(3000);
  r.banner = await cdp.evaluate(`return document.querySelector(".outside-cli-banner")?.innerText ?? null;`);
  r.placeholder = await cdp.evaluate(`return document.querySelector(".composer textarea")?.placeholder ?? null;`);
  r.composerDisabled = await cdp.evaluate(`return document.querySelector(".composer textarea")?.disabled ?? null;`);
  note(`open in the CLI: banner ${JSON.stringify(r.banner)}, composer ${JSON.stringify(r.placeholder)} disabled ${r.composerDisabled}`);
  await shot("claude-05-open-in-cli");
  writeFileSync(join(captures, "claude-terminal.txt"), (await termOut()).split(process.env.HOME).join("~").slice(-20000));
  await cdp.evaluate(`document.querySelector(".outside-cli-banner button").click(); return true;`);
  await cdp.waitFor(`return !document.querySelector(".outside-cli-banner") && window.__term.closed === true;`, "back to the chat", 60000);
  await sleep(1000);
  await shot("claude-06-back-to-chat");
  results.ok = true;
} catch (error) {
  results.ok = false;
  results.error = error instanceof Error ? error.message : String(error);
  note(`FAILED: ${results.error}`);
  if (cdp) await shot("zz-failure").catch(() => {});
} finally {
  cdp?.close();
  child.kill("SIGTERM");
  await sleep(2500);
  if (child.exitCode === null) child.kill("SIGKILL");
  const chats = join(root, "userdata", "outside-chats.json");
  results.savedChats = existsSync(chats) ? JSON.parse(readFileSync(chats, "utf8")).chats.map(c => ({ harness: c.harness, entries: c.entries.length,
    agentSession: c.agentSessionId !== null, model: c.model, effort: c.effort ?? null, pick: c.pick ?? null })) : null;
  writeFileSync(join(captures, "e2e-result.json"), JSON.stringify(results, null, 2));
  writeFileSync(join(captures, "e2e-main.log"), mainLog.split(process.env.HOME).join("~"));
  writeFileSync(join(captures, "e2e-steps.log"), log.join("\n") + "\n");
  console.log(JSON.stringify(results, null, 2));
  rmSync(root, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
}
