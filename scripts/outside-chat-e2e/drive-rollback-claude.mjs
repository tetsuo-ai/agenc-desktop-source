// Rollback end to end with Claude Code (feat/parity-rollback), adapted from drive-tl-outside.mjs: both switches on,
// Core a stub, Claude Code on haiku 5.5 at low effort in a folder without git (so the checkpoint is the private
// store in app data). Turn 1 writes notes.txt (alpha), turn 2 changes it (beta). Turn 2 is restored from the chat
// (files and conversation: Claude Code resumes at turn 1's last message as a new session), the restore is undone
// and done again, then turn 3 asks what the conversation knows. Captures in light, dark and glass.
//
//   npx electron-vite build
//   E2E_ROOT=<private folder> E2E_PROJECT_ROOT=<folder Claude Code may work in> node scripts/outside-chat-e2e/drive-rollback-claude.mjs "$PWD" <captures>
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "./cdp.mjs";
import { chooseOption, pickAgent as selectAgent } from "./picker.mjs";

const [repo, captures] = process.argv.slice(2);
mkdirSync(captures, { recursive: true });
const root = mkdtempSync(join(process.env.E2E_ROOT ?? tmpdir(), "run-"));
process.umask(0o022);
mkdirSync(join(root, "agenc-home"), { mode: 0o700 });
mkdirSync(join(root, "userdata"), { mode: 0o700 });
writeFileSync(join(root, "userdata", "first-run.json"), JSON.stringify({ schemaVersion: 1, status: "completed", completedAt: new Date().toISOString(), source: "onboarding" }));
const project = join(process.env.E2E_PROJECT_ROOT ?? join(repo, "tmp"), `e2e-rollback-${Date.now().toString(36)}`);
mkdirSync(project, { recursive: true });
writeFileSync(join(project, "README.md"), "# A test project\n");
copyFileSync(join(repo, "build", "icons", "icon_128.png"), join(project, "logo.png"));
const stub = join(root, "agenc-stub");
writeFileSync(stub, "#!/bin/sh\necho 'AgenC Core is not part of this test' >&2\nexit 1\n");
chmodSync(stub, 0o755);
const log = [];
const note = (line) => { const l = `${new Date().toISOString()} ${line}`; log.push(l); console.log(l); };

const env = {
  HOME: process.env.HOME, USER: process.env.USER, LOGNAME: process.env.USER, SHELL: "/bin/bash", LANG: "en_US.UTF-8",
  PATH: `${process.env.HOME}/.local/bin:/usr/local/bin:/usr/bin:/bin`,
  AGENC_HOME: join(root, "agenc-home"), AGENC_BIN: stub,
  AGENC_DESKTOP_OUTSIDE_AGENTS: "1", AGENC_DESKTOP_TIMELINE: process.env.E2E_TIMELINE ?? "1",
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
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function shot(name) {
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(captures, `${name}.png`), Buffer.from(data, "base64"));
  note(`capture ${name}.png`);
}
async function type(text) {
  await cdp.evaluate(`document.querySelector(".composer textarea").focus(); return true;`);
  await cdp.send("Input.insertText", { text });
  await sleep(200);
  for (const t of ["keyDown", "keyUp"]) {
    await cdp.send("Input.dispatchKeyEvent", { type: t, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  }
}
async function theme(name) {
  await cdp.evaluate(`const r = document.documentElement;
    r.classList.toggle("theme-dark", ${JSON.stringify(name !== "light")});
    r.classList.toggle("theme-glass", ${JSON.stringify(name === "glass")});
    return true;`);
  await sleep(500);
}
const click = (selector) => cdp.evaluate(`const el = ${selector}; el?.click(); return !!el;`);
const scrollTo = (selector) => cdp.evaluate(`const el = ${selector}; el?.scrollIntoView({ block: "start" }); return !!el;`);

/** Core is a stub here: its start screen offers "Open anyway", which a person would press. */
async function openAnyway() {
  const t0 = Date.now();
  while (Date.now() - t0 < 25000) {
    const pressed = await cdp.evaluate(`const b = [...document.querySelectorAll("button")].find(x => x.innerText.trim() === "Open anyway"); b?.click(); return !!b;`);
    if (pressed) { note("pressed Open anyway (Core is a stub)"); await sleep(800); return; }
    await sleep(1000);
  }
}

async function pickAgent(label) {
  const picker = await selectAgent(cdp, label, async picker => {
    if (picker === "one picker") await shot(`${label === "Claude Code" ? "a" : "b"}-00-one-picker-agents`);
  });
  note(`picked ${label} in the ${picker}`);
  results[`picked-${label}`] = picker;
}
const chooseIn = (row, item) => chooseOption(cdp, row, item);

const TURN1 = "Create the file notes.txt containing the single line alpha with your Write tool. Answer in one short sentence.";
const TURN2 = "Change alpha to beta in notes.txt with your Edit tool. Answer in one short sentence.";
const TURN3 = "Use no tools. Answer in one sentence: which words have I asked you to put in notes.txt so far?";
const themes = ["light", "dark", "glass"];

async function runTurn(key, prompt) {
  const started = Date.now();
  await type(prompt);
  await cdp.waitFor(`return !!document.querySelector(".composer [title='Stop turn']");`, "the turn to start", 30000).catch(e => note(`start wait: ${e.message}`));
  let approvals = 0;
  const groups = [];
  let liveShot = false;
  while (Date.now() - started < 300000) {
    const state = await cdp.evaluate(`return {
      busy: !!document.querySelector(".composer [title='Stop turn']"),
      card: [...document.querySelectorAll(".permission-decision")].map(b => b.innerText.split("\\n")[0]),
      plan: [...document.querySelectorAll(".tl-plan-actions button")].map(b => b.innerText.trim()),
      group: [...document.querySelectorAll("[data-timeline='group']")].map(g => g.innerText.replace(/\\n+/g, " | ")),
    };`);
    if (state.group.length > 0) {
      const text = state.group.join(" || ");
      if (groups.at(-1) !== text) groups.push(text);
      if (!liveShot && text.length > 0) { liveShot = true; }
    }
    if (state.plan.includes("Implement plan")) {
      // Claude Code's plan approval: the sheet shows the plan; approve exactly it.
      approvals += 1;
      await cdp.evaluate(`[...document.querySelectorAll(".tl-plan-actions button")].find(b => b.innerText.includes("Implement plan")).click(); return true;`);
      await sleep(1200);
      continue;
    }
    if (state.card.length > 0) {
      approvals += 1;
      const allow = state.card.find(c => /^Allow once/i.test(c));
      if (allow === undefined) throw new Error(`no Allow once on the card: ${JSON.stringify(state.card)}`);
      await cdp.evaluate(`[...document.querySelectorAll(".permission-decision")].find(b => b.innerText.startsWith(${JSON.stringify(allow)})).click(); return true;`);
      await sleep(1200);
      continue;
    }
    if (!state.busy && Date.now() - started > 4000) break;
    await sleep(400);
  }
  return { seconds: Math.round((Date.now() - started) / 1000), approvals, groups };
}


const facts = `return {
  users: [...document.querySelectorAll(".msg-user-wrap .msg-user-text")].map(u => u.innerText),
  draft: document.querySelector(".composer textarea")?.value,
  restoreButtons: document.querySelectorAll(".msg-user-wrap .tl-restore-button").length,
  undo: document.querySelector(".tl-restore-undo")?.innerText.replace(/\\n+/g, " | ") ?? null,
  answers: [...document.querySelectorAll(".msg-assistant")].map(m => m.innerText),
  emDash: document.body.innerText.includes("\\u2014"),
};`;
const notes = () => { try { return readFileSync(join(project, "notes.txt"), "utf8").trim(); } catch { return "absent"; } };
const savedChat = () => {
  const chats = join(root, "userdata", "outside-chats.json");
  if (!existsSync(chats)) return null;
  const chat = JSON.parse(readFileSync(chats, "utf8")).chats.at(-1);
  return chat ? { agentSessionId: chat.agentSessionId, rewind: chat.rewind ?? null, anchor: chat.anchor ?? null,
    entries: chat.entries.length, undo: chat.undo != null } : null;
};
const state = async (label) => {
  await sleep(1200);
  const value = { notes: notes(), view: await cdp.evaluate(facts), chat: savedChat() };
  results[label] = value;
  note(`${label}: ${JSON.stringify(value)}`);
  return value;
};
async function openRestore(index) {
  await cdp.evaluate(`const b = document.querySelectorAll(".msg-user-wrap .tl-restore-button")[${index}]; b.scrollIntoView({ block: "center" }); b.click(); return true;`);
  await cdp.waitFor(`const p = document.querySelector(".tl-restore-pop"); return !!p && !/^Loading/.test(p.innerText);`, "the restore list", 30000);
  await sleep(400);
  return cdp.evaluate(`const p = document.querySelector(".tl-restore-pop");
    return { rows: [...p.querySelectorAll(".tl-restore-files li")].map(l => l.innerText.replace(/\\n+/g, " ")),
      buttons: [...p.querySelectorAll("button")].map(b => b.innerText) };`);
}
async function confirmRestore() {
  await click(`document.querySelector(".tl-restore-go")`);
  await cdp.waitFor(`return !document.querySelector(".tl-restore-pop");`, "the restore to finish", 60000);
  await sleep(2500);
}

try {
  cdp = await connect(port, { timeoutMs: 90000 });
  await cdp.send("Page.enable");
  await cdp.waitFor(`return document.readyState === "complete" && !!document.querySelector("#root")?.children.length;`, "the app", 90000);
  await cdp.evaluate(`localStorage.setItem("agenc-desktop:last-cwd", ${JSON.stringify(project)}); localStorage.setItem("agenc-desktop:default-project-mode", "project");
    localStorage.setItem("agenc-desktop:app-theme", "light"); localStorage.setItem("agenc-desktop:theme-glass", "false"); location.reload(); return true;`);
  await sleep(2500);
  await cdp.waitFor(`return !!document.querySelector(".composer textarea");`, "the composer", 90000);
  await sleep(1500);
  await openAnyway();
  await pickAgent("Claude Code");
  await chooseIn("model", "haiku 5.5");
  await chooseIn("effort", "low");

  results.turn1 = await runTurn("claude", TURN1);
  const first = await state("afterTurn1");
  assert.equal(first.notes, "alpha");
  results.turn2 = await runTurn("claude", TURN2);
  const second = await state("afterTurn2");
  assert.equal(second.notes, "beta");

  results.popup2 = await openRestore(1);
  note(`restore popup: ${JSON.stringify(results.popup2)}`);
  for (const name of themes) { await theme(name); await shot(`claude-10-restore-confirm-${name}`); }
  await theme("light");
  await confirmRestore();
  const restored = await state("afterRestore2");
  assert.equal(restored.notes, "alpha");
  assert.deepEqual(restored.view.users, [TURN1]);
  assert.equal(restored.view.draft, TURN2);
  for (const name of themes) { await theme(name); await scrollTo(`document.querySelector(".tl-restore-undo")`); await shot(`claude-11-restored-undo-${name}`); }
  await theme("light");

  await click(`document.querySelector(".tl-restore-undo button")`);
  await cdp.waitFor(`return !document.querySelector(".tl-restore-undo");`, "the undo to finish", 60000);
  const undone = await state("afterUndo");
  assert.equal(undone.notes, "beta");
  assert.deepEqual(undone.view.users, [TURN1, TURN2]);
  await shot("claude-12-after-undo-light");

  await openRestore(1);
  await confirmRestore();
  const again = await state("afterRestoreAgain");
  assert.equal(again.view.draft, TURN2);
  assert.equal(again.notes, "alpha");
  // The chat restores the removed message to the composer. Replace it with the recall question.
  await cdp.evaluate('document.querySelector(".composer textarea").select();');

  results.turn3 = await runTurn("claude", TURN3);
  const recalled = await state("afterTurn3");
  assert.deepEqual(recalled.view.users, [TURN1, TURN3]);
  assert.equal(recalled.notes, "alpha");
  assert.match(recalled.view.answers.at(-1), /alpha/i);
  assert.doesNotMatch(recalled.view.answers.at(-1), /beta/i);
  assert.ok(recalled.chat?.agentSessionId && recalled.chat.agentSessionId !== second.chat?.agentSessionId);
  for (const name of themes) { await theme(name); await shot(`claude-13-after-ask-${name}`); }
  await theme("light");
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
  results.checkpointStore = existsSync(join(root, "userdata", "checkpoints", "folders")) ? "private store in app data" : "none";
  results.projectHasGit = existsSync(join(project, ".git"));
  const home = process.env.HOME;
  writeFileSync(join(captures, "e2e-claude-result.json"), JSON.stringify(results, null, 2).split(home).join("~"));
  writeFileSync(join(captures, "e2e-claude-steps.log"), log.join("\n").split(home).join("~"));
  writeFileSync(join(captures, "e2e-claude-main.log"), mainLog.split(home).join("~").slice(-200000));
  process.exit(results.ok ? 0 : 1);
}
