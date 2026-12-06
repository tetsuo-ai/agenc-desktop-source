// Headless end to end for byoa3, in the real app (out/): an outside chat shows the model its CLI
// reports; the model and effort picker changes the next turn; "Open in Claude Code" / "Open in Codex"
// opens the same conversation in the CLI's own screen in a Desktop terminal tab, and "Back to chat"
// returns, after which the chat continues the same session. Setup as in drive.mjs (a Core of its own
// in a private AGENC_HOME, the person's own claude and codex logins). No Market tool is called.
//
//   npx electron-vite build
//   E2E_ROOT=<a folder only you can write to> E2E_AGENC_BIN=~/.local/bin/agenc \
//     node scripts/outside-chat-e2e/drive-byoa3.mjs "$PWD" <captures dir> both
//
// The CLIs' own screens are driven by typing into their tab. If a CLI asks its own first-run question
// (folder trust, an update), the script does not answer it: it records it and goes back to the chat.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { stripVTControlCharacters } from "node:util";
import { join } from "node:path";
import { connect } from "./cdp.mjs";
import { chooseOption, openCli, pickAgent as selectAgent } from "./picker.mjs";

const [repo, captures, which = "both"] = process.argv.slice(2);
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
// Native terminals can end an OSC with either BEL or ST. Keep the text between controls.
const termOut = async () => stripVTControlCharacters(await cdp.evaluate('return window.__term?.out ?? "";'));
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
const TRUST = /trust\s*the\s*(files|contents)|Do\s*you\s*trust|I\s*trust\s*this\s*folder|Allow\s*Codex\s*to\s*work\s*in\s*this\s*folder/i;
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

  const plan = {
    claude: { label: "Claude Code", word: "LANTERN", tuiWord: "COMET", model: ["haiku 5.5", "haiku"], effort: "low" },
    codex: { label: "Codex", word: "ORCHID", tuiWord: "MAPLE", model: "gpt 6 luna", effort: "low" },
  };
  for (const key of which === "both" ? ["claude", "codex"] : [which]) {
    const p = plan[key];
    current = key;
    const r = results[key] = {};
    await pickAgent(p.label);
    r.pillBefore = await cdp.evaluate(pill);
    r.openDisabledBefore = await cdp.evaluate(`const b = document.querySelector(".outside-open-cli")
      ?? [...document.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === ${JSON.stringify("Open in " + p.label)});
      return !b || b.disabled;`);
    note(`${p.label}: pill before any turn ${JSON.stringify(r.pillBefore)}, native conversation unavailable ${r.openDisabledBefore}`);
    await shot(`${key}-01-empty`);

    // 1. Show the model the CLI reports.
    r.turn1 = await ask(`Remember the word ${p.word}. Reply with exactly ${p.word} and nothing else. Do not use any tool.`, [p.word], `${p.label} turn 1`);
    r.pillAfterTurn1 = await cdp.evaluate(pill);
    note(`${p.label}: pill after turn 1 ${JSON.stringify(r.pillAfterTurn1)}`);
    await shot(`${key}-02-model-shown`);

    // 2. Pick another model and effort: shown as next, used by the next turn, which reports it.
    r.models = await choose("model", p.model);
    r.efforts = await choose("effort", p.effort);
    r.pillPending = await cdp.evaluate(pill);
    await shot(`${key}-03-pick-pending`);
    r.turn2 = await ask(`Which word did I ask you to remember? Reply with that word only.`, [p.word], `${p.label} turn 2 on the new pick`);
    r.pillAfterTurn2 = await cdp.evaluate(pill);
    note(`${p.label}: pill after turn 2 ${JSON.stringify(r.pillAfterTurn2)}`);
    await shot(`${key}-04-new-model-reported`);

    // 3. Open the same conversation in the CLI's own screen, then come back.
    await cdp.evaluate(`window.__term = { ...window.__term, id: null, out: "", closed: false }; return true;`);
    r.openLabel = await openCli(cdp, p.label);
    await cdp.waitFor(`return !!document.querySelector(".outside-cli-banner") && !!window.__term.id;`, "the banner and the terminal tab", 60000);
    r.banner = await cdp.evaluate(`return document.querySelector(".outside-cli-banner")?.innerText ?? null;`);
    r.composerDisabled = await cdp.evaluate(`return document.querySelector(".composer textarea")?.disabled ?? null;`);
    r.tabTitle = await cdp.evaluate(`return window.__term.title;`);
    note(`${p.label}: open in the CLI: banner ${JSON.stringify(r.banner)}, composer disabled ${r.composerDisabled}, tab ${r.tabTitle}`);
    // Ready: the earlier conversation is on screen, or the CLI asks its own first-run question.
    let screen = await waitTerm(new RegExp(`${p.word}|${FIRST_RUN.source}`, "i"), `${p.label}'s own screen`, 90000).catch(e => { note(e.message); return null; });
    await sleep(4000);
    screen = await termOut();
    await shot(`${key}-05-open-in-cli`);
    r.skipped = [];
    for (let round = 0; round < 3 && !TRUST.test(screen) && SKIPPABLE.test(screen) && !new RegExp(p.word).test(screen); round += 1) {
      r.skipped.push(SKIPPABLE.exec(screen)[0]);
      note(`${p.label}: its own question "${SKIPPABLE.exec(screen)[0]}": Esc (skip once)`);
      await cdp.evaluate(`window.__term.out = ""; return true;`);
      await termWrite("\x1b");
      screen = await waitTerm(new RegExp(`${p.word}|${FIRST_RUN.source}`, "i"), `${p.label}'s screen after skipping`, 60000).catch(e => { note(e.message); return ""; });
      await sleep(3000);
      screen = await termOut();
    }
    r.firstRunQuestion = TRUST.test(screen) ? (TRUST.exec(screen)?.[0] ?? true) : null;
    r.historyShown = new RegExp(p.word).test(screen);
    note(`${p.label}: own screen shows the earlier word ${r.historyShown}; first-run question ${JSON.stringify(r.firstRunQuestion)}`);
    if (r.firstRunQuestion === null && r.historyShown) {
      // Say something in the CLI's own screen.
      await termWrite(`Also remember the word ${p.tuiWord}. Reply with that new word only.`);
      await sleep(700);
      await termWrite("\r");
      const tuiRe = new RegExp(`${p.tuiWord}[\\s\\S]*${p.tuiWord}`);
      await waitTerm(tuiRe, `${p.label}'s answer in its own screen`, 180000).then(() => { r.tuiTurn = true; }, e => { r.tuiTurn = false; note(e.message); });
      await sleep(6000);
      await shot(`${key}-06-turn-in-cli`);
    }
    writeFileSync(join(captures, `${key}-terminal.txt`), (await termOut()).split(process.env.HOME).join("~").slice(-20000));
    await cdp.evaluate(`document.querySelector(".outside-cli-banner button").click(); return true;`);
    await cdp.waitFor(`return !document.querySelector(".outside-cli-banner") && window.__term.closed === true;`, "back to the chat", 60000);
    await sleep(1500);
    r.noteAfterBack = await cdp.evaluate(`return document.querySelector(".session-notice")?.innerText ?? null;`);
    r.composerEnabledAfterBack = await cdp.evaluate(`return document.querySelector(".composer textarea")?.disabled === false;`);
    r.transcriptHasTuiWord = await cdp.evaluate(`return [...document.querySelectorAll(".msg-assistant")].some(m => m.innerText.includes(${JSON.stringify(p.tuiWord)}));`);
    note(`${p.label}: back: note ${JSON.stringify(r.noteAfterBack)}, composer enabled ${r.composerEnabledAfterBack}, transcript shows the CLI-screen turn ${r.transcriptHasTuiWord}`);
    await shot(`${key}-07-back-to-chat`);
    if (!r.firstRunQuestion && (!r.historyShown || !r.tuiTurn || (key === "codex" && !r.transcriptHasTuiWord)))
      throw new Error(`${p.label} did not complete the native terminal round trip`);
    const words = r.tuiTurn === true ? [p.word, p.tuiWord] : [p.word];
    r.turn3 = await ask(`Which word or words did I ask you to remember so far? Reply with the words only.`, words, `${p.label} turn 3 after coming back`);
    r.pillAfterTurn3 = await cdp.evaluate(pill);
    await shot(`${key}-08-continued`);
  }
  // Dark theme of the last chat with the model menu open.
  await cdp.evaluate(`document.documentElement.classList.add("theme-dark"); document.querySelector(".outside-model-pill").click(); return true;`);
  await sleep(500);
  await shot("zz-dark-model-menu");
  results.ok = true;
} catch (error) {
  process.exitCode = 1;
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
