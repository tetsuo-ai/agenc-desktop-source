// Run the built app with a private Core on DeepSeek Flash at low through the recording proxy.
// Check the files, Git state, conversation and recovered draft after Restore and Undo.
// E2E_ROOT=<private folder> E2E_AGENC_BIN=<runtime>/node_modules/@tetsuo-ai/runtime/bin/agenc E2E_PROXY_URL=<recorder> \
//   node scripts/timeline-e2e/drive-rollback.mjs "$PWD" <captures dir> rollback on
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect } from "./cdp.mjs";

const [repo, captures, label = "all", mode = "on"] = process.argv.slice(2);
const on = mode === "on";
if (!process.env.E2E_ROOT || !process.env.E2E_AGENC_BIN || !process.env.E2E_PROXY_URL) {
  throw new Error("E2E_ROOT, E2E_AGENC_BIN and E2E_PROXY_URL are required");
}
const themes = ["light", "dark", "glass"];
mkdirSync(captures, { recursive: true });
process.umask(0o077);
const root = mkdtempSync(join(resolve(process.env.E2E_ROOT), `rollback-${label}-`));
const home = join(root, "agenc-home");
mkdirSync(home, { mode: 0o700 });
writeFileSync(join(home, "config.toml"),
  'config_version = 2\nmodel = "deepseek-flash"\nmodel_provider = "deepseek"\nreasoning_effort = "low"\nmax_output_tokens = 2048\n');
mkdirSync(join(root, "userdata"), { mode: 0o700 });
writeFileSync(join(root, "userdata", "first-run.json"), JSON.stringify({ schemaVersion: 1, status: "completed", completedAt: new Date().toISOString(), source: "onboarding" }));
const project = join(root, "math-project");
mkdirSync(join(project, "src"), { recursive: true });
writeFileSync(join(project, "README.md"), "# math\n\nA tiny library with one function, add.\n");
writeFileSync(join(project, "src", "math.js"), "export function add(a, b) {\n  return a - b;\n}\n");
writeFileSync(join(project, "src", "math.test.js"), "import { add } from './math.js';\nif (add(2, 3) !== 5) throw new Error('add is wrong');\nconsole.log('ok');\n");
writeFileSync(join(project, "src", "format.js"), "export const format = (n) => `= ${n}`;\n");
writeFileSync(join(project, "package.json"), JSON.stringify({ name: "math", version: "1.0.0", type: "module" }, null, 2) + "\n");
const git = (...args) => execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", "-c", "init.defaultBranch=main", ...args], { cwd: project, stdio: "ignore" });
git("init", "-q");
git("add", ".");
git("commit", "-q", "-m", "Start the math library");
const initialHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd: project, encoding: "utf8" }).trim();

const log = [];
const note = (line) => { const l = `${new Date().toISOString()} ${line}`; log.push(l); console.log(l); };
const record = join(root, "turn-record.jsonl");
// The runtime's own Node for its launcher. E2E_AGENC_BIN is the launcher's real path.
const runtimeNode = join(process.env.E2E_AGENC_BIN.split("/node_modules/")[0], "node_modules", ".agenc-node", "bin");
const env = {
  HOME: process.env.HOME, USER: process.env.USER, LOGNAME: process.env.USER, SHELL: "/bin/bash", LANG: "en_US.UTF-8",
  PATH: `${runtimeNode}:/usr/local/bin:/usr/bin:/bin`,
  AGENC_HOME: home, AGENC_BIN: process.env.E2E_AGENC_BIN,
  // Placeholder only: the recording proxy adds the real key upstream.
  DEEPSEEK_API_KEY: "via-recorder", DEEPSEEK_BASE_URL: process.env.E2E_PROXY_URL,
  ELECTRON_DISABLE_SANDBOX: "1", ELECTRON_OZONE_PLATFORM_HINT: "headless",
  AGENC_DESKTOP_TURN_RECORD: record,
  ...(on ? { AGENC_DESKTOP_TIMELINE: "1" } : {}),
  ...(process.env.E2E_OUTSIDE_PATH ? { PATH: `${process.env.E2E_OUTSIDE_PATH}:${runtimeNode}:/usr/local/bin:/usr/bin:/bin` } : {}),
};
const electron = join(repo, "node_modules", "electron", "dist", "electron");
let child;
let cdp;
let mainLog = "";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch() {
  const port = Number(process.env.E2E_DEBUG_PORT ?? 9400 + Math.floor(Math.random() * 400));
  child = spawn(electron, [repo, "--use-mock-keychain", `--user-data-dir=${join(root, "userdata")}`, `--remote-debugging-port=${port}`, "--window-size=1360,1000"],
    { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => { mainLog += d; });
  child.stderr.on("data", (d) => { mainLog += d; });
  cdp = await connect(port, { timeoutMs: 90000 });
  await cdp.send("Page.enable");
  await cdp.waitFor(`return document.readyState === "complete" && !!document.querySelector("#root")?.children.length;`, "the app", 90000);
  note("launched");
}
async function quit() {
  cdp?.close();
  cdp = undefined;
  child.kill("SIGTERM");
  for (let i = 0; i < 20 && child.exitCode === null; i += 1) await sleep(250);
  if (child.exitCode === null) child.kill("SIGKILL");
  await sleep(500);
}

const results = { label, mode, bin: process.env.E2E_AGENC_BIN.split(process.env.HOME).join("~") };
async function shot(name) {
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(captures, `${label}-${name}.png`), Buffer.from(data, "base64"));
  note(`capture ${label}-${name}.png`);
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
async function clearComposer() {
  await cdp.evaluate(`const t = document.querySelector(".composer textarea"); t.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(t, "");
    t.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" })); return true;`);
  await sleep(250);
}
async function typeText(text) {
  await cdp.evaluate(`document.querySelector(".composer textarea").focus(); return true;`);
  await cdp.send("Input.insertText", { text });
  await sleep(300);
}
async function key(name, code = name, vk = 0) {
  for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await sleep(200);
}
const send = async (text) => { await clearComposer(); await typeText(text); await key("Enter", "Enter", 13); };

const popupFacts = `const menu = document.querySelector(".composer-mention-menu, .composer-catalog-menu");
  return menu ? { catalog: menu.classList.contains("composer-catalog-menu"),
    heading: menu.querySelector(".composer-catalog-heading")?.innerText ?? null,
    options: [...menu.querySelectorAll("[role=option]")].map(o => o.innerText.split("\\n")[0]).slice(0, 8),
    note: menu.querySelector(".composer-catalog-note")?.innerText ?? null } : null;`;
async function popup(kind, text, waitMs = 8000) {
  await clearComposer();
  await typeText(text);
  const t0 = Date.now();
  let facts = null;
  while (Date.now() - t0 < waitMs) {
    facts = await cdp.evaluate(popupFacts);
    if (facts && (facts.options.length > 0 || facts.note)) break;
    await sleep(300);
  }
  note(`popup ${kind} ${JSON.stringify(text)}: ${JSON.stringify(facts)}`);
  return facts;
}

const EDIT = "Fix the bug in src/math.js (it subtracts instead of adding) with your file edit tool, not the shell. " +
  "Do not run anything. Answer in one short sentence.";
const WRITE = "Create the file notes.txt containing the single line hello, with your file write tool, not the shell. " +
  "Answer in one short sentence.";
const ASK = "Answer with one word, yes or no, and use no tools: in this conversation so far, did I ask you to create a file named notes.txt?";

async function runTurn(prompt) {
  const started = Date.now();
  await send(prompt);
  await cdp.waitFor(`return !!document.querySelector(".composer [title='Stop turn']");`, "the turn to start", 30000).catch((e) => note(`start wait: ${e.message}`));
  const turn = { approvals: 0 };
  let liveShot = false;
  while (Date.now() - started < 300000) {
    const state = await cdp.evaluate(`return {
      busy: !!document.querySelector(".composer [title='Stop turn']"),
      allow: !!document.querySelector(".permission-decision.primary:not(:disabled)"),
      group: document.querySelector("[data-timeline='group']")?.innerText.replace(/\\n+/g, " | ") ?? null,
    };`);
    if (state.allow) {
      turn.approvals += 1;
      const facts = await cdp.evaluate(`const b = document.querySelector(".permission-decision.primary:not(:disabled)"); const c = b.closest(".tl-ask");
        return { inTurn: !!c && !!c.closest(".transcript"), sheet: !c && !!b.closest(".perm-sheet"),
          title: (c ?? b.closest(".perm-sheet"))?.querySelector(".tl-ask-label, h2")?.innerText ?? null,
          diffRows: c ? [...c.querySelectorAll(".tl-ask-diff .diff-line")].map(l => l.className.replace("diff-line ", "") + " " + l.innerText.replace(/\\n/g, " ")) : [],
          rawPatch: !!c?.querySelector("pre.tl-ask-diff"),
          choices: [...(c ?? document).querySelectorAll(".permission-decision")].map(x => x.innerText) };`);
      note(`approval ${turn.approvals}: ${JSON.stringify(facts)}`);
      (turn.asks ??= []).push(facts);
      if (turn.approvals === 1 || (facts.diffRows.length > 0 && !turn.diffShot)) {
        if (facts.diffRows.length > 0) turn.diffShot = true;
        for (const name of themes) {
          await theme(name);
          await scrollTo(`document.querySelector('.tl-ask[data-ask-state="pending"]') ?? document.querySelector(".perm-sheet")`);
          await shot(`02-approval-in-turn-${facts.diffRows.length > 0 ? "diff-" : ""}${name}`);
        }
        await theme("light");
      }
      await click(`document.querySelector(".permission-decision.primary:not(:disabled)")`);
      await sleep(1200);
      continue;
    }
    if (on && state.busy && state.group && !liveShot) {
      liveShot = true;
      await scrollTo(`document.querySelector("[data-timeline='group']")`);
      await shot("01-running-live-step");
    }
    if (!state.busy && Date.now() - started > 4000) break;
    await sleep(400);
  }
  turn.seconds = Math.round((Date.now() - started) / 1000);
  return turn;
}


const facts = `return {
  users: [...document.querySelectorAll(".msg-user-wrap .msg-user-text")].map(u => u.innerText),
  restoreButtons: document.querySelectorAll(".msg-user-wrap .tl-restore-button").length,
  undo: document.querySelector(".tl-restore-undo")?.innerText.replace(/\\n+/g, " | ") ?? null,
  answers: [...document.querySelectorAll(".msg-assistant")].map(m => m.innerText),
  draft: document.querySelector(".composer textarea")?.value,
  errors: [...document.querySelectorAll(".notice-line.err")].map(e => e.innerText),
  emDash: document.body.innerText.includes("\\u2014"),
};`;
const fileState = () => ({
  math: /a\s*\+\s*b/.test(readFileSync(join(project, "src", "math.js"), "utf8")) ? "fixed" : "buggy",
  notes: (() => { try { return readFileSync(join(project, "notes.txt"), "utf8").trim(); } catch { return "absent"; } })(),
  index: execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: project, encoding: "utf8" }).trim(),
  head: execFileSync("git", ["rev-parse", "HEAD"], { cwd: project, encoding: "utf8" }).trim(),
  refs: execFileSync("git", ["for-each-ref", "--format=%(refname)", "refs/agenc/"], { cwd: project, encoding: "utf8" }).trim().split("\n").filter(Boolean).length,
});

function checkState(state, math, notes, users) {
  assert.equal(state.files.math, math);
  assert.equal(state.files.notes, notes);
  assert.equal(state.files.head, initialHead);
  assert.equal(state.files.index, "");
  assert.deepEqual(state.view.users, users);
  assert.deepEqual(state.view.errors, []);
}

/** Opens the restore of the n-th person's message (0 first) and returns what the popup lists. */
async function openRestore(index) {
  await cdp.evaluate(`const b = document.querySelectorAll(".msg-user-wrap .tl-restore-button")[${index}]; b.scrollIntoView({ block: "center" }); b.click(); return true;`);
  await cdp.waitFor(`const p = document.querySelector(".tl-restore-pop"); return !!p && !/^Loading/.test(p.innerText);`, "the restore list", 30000);
  await sleep(400);
  return cdp.evaluate(`const p = document.querySelector(".tl-restore-pop");
    return { rows: [...p.querySelectorAll(".tl-restore-files li")].map(l => l.innerText.replace(/\\n+/g, " ")),
      buttons: [...p.querySelectorAll("button")].map(b => b.innerText), text: p.innerText.replace(/\\n+/g, " | ") };`);
}
async function confirmRestore() {
  await click(`document.querySelector(".tl-restore-go")`);
  await cdp.waitFor(`return !document.querySelector(".tl-restore-pop");`, "the restore to finish", 60000);
  await sleep(3000);
}

try {
  await launch();
  await cdp.send("Runtime.enable");
  await cdp.evaluate(`localStorage.setItem("agenc-desktop:last-cwd", ${JSON.stringify(project)});
    localStorage.setItem("agenc-desktop:default-project-mode", "project");
    localStorage.setItem("agenc-desktop:app-theme", "light");
    localStorage.setItem("agenc-desktop:theme-glass", "false");
    location.reload(); return true;`);
  await sleep(2500);
  await cdp.waitFor(`return !!document.querySelector(".composer textarea");`, "the composer", 90000);
  await sleep(3000);

  results.turn1 = await runTurn(EDIT);
  await sleep(1500);
  results.afterTurn1 = { files: fileState(), view: await cdp.evaluate(facts) };
  checkState(results.afterTurn1, "fixed", "absent", [EDIT]);
  note(`after turn 1: ${JSON.stringify(results.afterTurn1)}`);
  results.turn2 = await runTurn(WRITE);
  await sleep(1500);
  results.afterTurn2 = { files: fileState(), view: await cdp.evaluate(facts) };
  checkState(results.afterTurn2, "fixed", "hello", [EDIT, WRITE]);
  note(`after turn 2: ${JSON.stringify(results.afterTurn2)}`);
  if (!on) throw new Error("this e2e needs the switch on");

  // Restore the second turn: the popup lists the files, two buttons.
  results.popup2 = await openRestore(1);
  note(`restore popup, turn 2: ${JSON.stringify(results.popup2)}`);
  for (const name of themes) { await theme(name); await shot(`10-restore-confirm-${name}`); }
  await theme("light");
  await confirmRestore();
  results.afterRestore2 = { files: fileState(), view: await cdp.evaluate(facts) };
  checkState(results.afterRestore2, "fixed", "absent", [EDIT]);
  assert.equal(results.afterRestore2.view.draft, WRITE);
  note(`after restoring turn 2: ${JSON.stringify(results.afterRestore2)}`);
  // What Core's transcript says about the kept message after the rewind.
  results.coreEntriesAfterRewind = await cdp.evaluate(`const state = await window.agenc.getState();
    const ids = (state.sessions ?? []).map(x => x.sessionId);
    const out = [];
    for (const id of ids) { const t = await window.agenc.transcript(id); out.push({ id, entries: t.entries.map(e => ({ role: e.role, cm: e.clientMessageId ?? null, id: e.id })) }); }
    return out;`);
  note(`core entries after rewind: ${JSON.stringify(results.coreEntriesAfterRewind)}`);
  assert.equal(results.coreEntriesAfterRewind.length, 1);
  assert.deepEqual(results.coreEntriesAfterRewind[0].entries.map(e => e.role), ["user", "assistant"]);
  for (const name of themes) { await theme(name); await scrollTo(`document.querySelector(".tl-restore-undo")`); await shot(`11-restored-undo-${name}`); }
  await theme("light");

  // Undo: the files come back (Core cannot put a rewound conversation back).
  await click(`document.querySelector(".tl-restore-undo button")`);
  await cdp.waitFor(`return !document.querySelector(".tl-restore-undo");`, "the undo to finish", 60000);
  await sleep(2500);
  results.afterUndo = { files: fileState(), view: await cdp.evaluate(facts) };
  checkState(results.afterUndo, "fixed", "hello", [EDIT]);
  note(`after undo: ${JSON.stringify(results.afterUndo)}`);

  // Does Core still know the rewound request?
  results.turn3 = await runTurn(ASK);
  await sleep(1500);
  results.afterTurn3 = { files: fileState(), view: await cdp.evaluate(facts) };
  checkState(results.afterTurn3, "fixed", "hello", [EDIT, ASK]);
  assert.match(results.afterTurn3.view.answers.at(-1) ?? "", /^no\b/i);
  note(`after turn 3: ${JSON.stringify(results.afterTurn3)}`);
  for (const name of themes) { await theme(name); await shot(`12-after-ask-${name}`); }
  await theme("light");

  // Undo brought notes.txt back after its turn was cut. The default restore
  // keeps that other change and reverts the edit explained by the first turn.
  results.popup1 = await openRestore(0);
  const kept = await cdp.evaluate(`return [...document.querySelectorAll(".tl-restore-other label")].map(row => ({
    path: row.querySelector(".tl-restore-path")?.textContent, checked: row.querySelector("input")?.checked
  }));`);
  assert.deepEqual(kept, [{ path: "notes.txt", checked: false }]);
  note(`restore popup, turn 1: ${JSON.stringify(results.popup1)}`);
  await shot("13-restore-first-confirm-light");
  await confirmRestore();
  results.afterRestore1 = { files: fileState(), view: await cdp.evaluate(facts) };
  checkState(results.afterRestore1, "buggy", "hello", []);
  assert.equal(results.afterRestore1.view.draft, EDIT);
  note(`after restoring turn 1: ${JSON.stringify(results.afterRestore1)}`);
  await shot("14-restored-first-light");
  results.ok = true;
} catch (error) {
  results.ok = false;
  results.error = error instanceof Error ? error.message : String(error);
  note(`FAILED: ${results.error}`);
  if (cdp) await shot("zz-failure").catch(() => {});
} finally {
  if (child) await quit().catch(() => {});
  const scrub = (text) => text.split(root).join("<e2e-root>").split(process.env.HOME).join("~");
  try { writeFileSync(join(captures, `e2e-${label}-turns.jsonl`), scrub(readFileSync(record, "utf8"))); } catch (error) { note(`no turn record: ${error.message}`); }
  writeFileSync(join(captures, `e2e-${label}-result.json`), scrub(JSON.stringify(results, null, 2)));
  writeFileSync(join(captures, `e2e-${label}-main.log`), scrub(mainLog));
  writeFileSync(join(captures, `e2e-${label}-steps.log`), scrub(log.join("\n") + "\n"));
  console.log(scrub(JSON.stringify(results, null, 2)));
  process.exitCode = results.ok ? 0 : 1;
  // The home is unique to this run, even if another Desktop is using the same binary.
  if (existsSync(join(home, "daemon.pid"))) {
    execFileSync(env.AGENC_BIN, ["daemon", "stop"], { cwd: root, env, timeout: 10000, stdio: "ignore" });
  }
  if (process.env.E2E_KEEP !== "1") rmSync(root, { recursive: true, force: true });
}
