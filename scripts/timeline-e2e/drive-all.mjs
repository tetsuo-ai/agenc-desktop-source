// Headless end to end of the merged parity build (feat/parity-all). The real built app (out/), its own Core daemon in
// a private AGENC_HOME (never ~/.agenc), real turns on DeepSeek Flash at low effort through a local recording proxy
// that alone holds the key (Core sees a placeholder).
//
// One project, a git repository with one commit. On: the composer's @ files, $ skills and / commands popups; a turn
// that writes a to-do list, edits a file with the edit tool (the approval shows inside the turn with its diff, then
// "Allow once"), runs the code and answers; the folded turn and its cards; the sidebar list; the git panel with the
// uncommitted change and its diff. Every view in light, dark and glass. Off: the same turn, and none of the new
// surfaces may exist. Optional E2E_OUTSIDE=claude-code|codex adds a turn of that outside agent in the main chat
// (only on a build with feat/outside-in-timeline).
//
//   npx electron-vite build
//   E2E_ROOT=<private folder> E2E_AGENC_BIN=<runtime>/node_modules/@tetsuo-ai/runtime/bin/agenc E2E_PROXY_URL=http://127.0.0.1:<port>/v1 \
//     node scripts/timeline-e2e/drive-all.mjs "$PWD" <captures dir> <label> on|off
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect } from "./cdp.mjs";
import { chooseOption, pickAgent } from "../outside-chat-e2e/picker.mjs";

const [repo, captures, label = "all", mode = "on"] = process.argv.slice(2);
const on = mode === "on";
if (!process.env.E2E_ROOT || !process.env.E2E_AGENC_BIN || !process.env.E2E_PROXY_URL) {
  throw new Error("E2E_ROOT, E2E_AGENC_BIN and E2E_PROXY_URL are required");
}
const themes = ["light", "dark", "glass"];
mkdirSync(captures, { recursive: true });
process.umask(0o077);
const root = mkdtempSync(join(resolve(process.env.E2E_ROOT), `all-${label}-`));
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
  ...(on && process.env.E2E_OUTSIDE ? { AGENC_DESKTOP_OUTSIDE_AGENTS: "1" } : {}),
  ...(process.env.E2E_OUTSIDE_PATH ? { PATH: `${process.env.E2E_OUTSIDE_PATH}:${runtimeNode}:/usr/local/bin:/usr/bin:/bin` } : {}),
};
const electron = join(repo, "node_modules", "electron", "dist", "electron");
let child;
let cdp;
let mainLog = "";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch() {
  const port = 9400 + Math.floor(Math.random() * 400);
  child = spawn(electron, [repo, `--user-data-dir=${join(root, "userdata")}`, `--remote-debugging-port=${port}`, "--window-size=1360,1000"],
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

const EDIT = "Work in this project. First write a to-do list of two short steps with your to-do tool. " +
  "Then fix the bug in src/math.js (it subtracts instead of adding) with your file edit tool, not the shell. " +
  "Then run `node src/math.test.js` with your shell tool. Mark both to-dos done and answer in one short sentence.";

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
  folds: [...document.querySelectorAll("[data-timeline='fold']")].map(f => f.innerText.replace(/\\n+/g, " | ")),
  plans: [...document.querySelectorAll(".tl-plan")].map(p => p.innerText.replace(/\\n+/g, " | ")),
  changes: [...document.querySelectorAll(".tl-changes")].map(c => c.innerText.replace(/\\n+/g, " | ")),
  usage: [...document.querySelectorAll(".tl-usage")].map(u => u.innerText.replace(/\\n+/g, " | ")),
  askLines: [...document.querySelectorAll(".tl-ask-line")].map(a => a.innerText.replace(/\\n+/g, " | ")),
  answers: [...document.querySelectorAll(".msg-assistant")].map(m => m.innerText),
  errors: [...document.querySelectorAll(".notice-line.err")].map(e => e.innerText),
  timelineMarkup: document.querySelectorAll("[data-timeline], .tl-part, .tl-ask, .tl-usage").length,
  sidebar: document.querySelector(".side-scroll")?.innerText.replace(/\\n+/g, " | ") ?? null,
  gitToggle: !!document.querySelector(".git-panel-toggle"),
  worktreeSwitch: !!document.querySelector(".worktree-start-toggle, [data-worktree-start]"),
  emDash: document.body.innerText.includes("\\u2014"),
  // For the switch-off comparison with main: every class name on screen.
  classes: [...new Set([...document.querySelectorAll("[class]")].flatMap(e => [...e.classList]))].sort(),
};`;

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
  results.timelineFlag = await cdp.evaluate(`return window.agenc?.timeline ?? null;`);
  results.home = await cdp.evaluate(facts);
  note(`home: ${JSON.stringify(results.home)}`);

  // The composer's three popups, before any turn.
  results.popups = {};
  for (const [kind, text] of [["files", "@src/m"], ["skills", "$agenc"], ["commands", "/"]]) {
    results.popups[kind] = await popup(kind, text);
    if (on) for (const name of themes) { await theme(name); await shot(`00-composer-${kind}-${name}`); }
    await theme("light");
    await key("Escape", "Escape", 27);
  }
  await clearComposer();

  results.turn1 = await runTurn(EDIT);
  note(`turn 1: ${JSON.stringify(results.turn1)}`);
  await sleep(2000);
  results.fileAfterTurn1 = readFileSync(join(project, "src", "math.js"), "utf8");
  results.afterTurn1 = await cdp.evaluate(facts);
  note(`after turn 1: ${JSON.stringify(results.afterTurn1)}`);

  if (on) {
    // The folded turn with its cards, then the fold opened, then the changes card's diff.
    for (const name of themes) {
      await theme(name);
      await scrollTo(`document.querySelector("[data-timeline='fold']") ?? document.querySelector(".msg-assistant")`);
      await shot(`03-turn-folded-${name}`);
    }
    await theme("light");
    await click(`document.querySelector("[data-timeline='fold'] .tl-work-head")`);
    await sleep(500);
    results.foldSteps = await cdp.evaluate(`return [...document.querySelectorAll("[data-timeline='fold'] .tl-work-steps > *")].map(s => s.innerText.split("\\n")[0]);`);
    note(`fold steps: ${JSON.stringify(results.foldSteps)}`);
    for (const name of themes) { await theme(name); await scrollTo(`document.querySelector("[data-timeline='fold']")`); await shot(`04-turn-open-${name}`); }
    await theme("light");
    await click(`document.querySelector("[data-timeline='fold'] .tl-work-head")`);
    await click(`[...document.querySelectorAll(".tl-changes .tl-file")].find(f => /math\\.js/.test(f.innerText))`);
    await sleep(1200);
    results.changesDiff = await cdp.evaluate(`return document.querySelector(".tl-changes .tl-diff")?.innerText ?? null;`);
    for (const name of themes) { await theme(name); await scrollTo(`document.querySelector("[data-timeline='turn-cards']") ?? document.querySelector(".tl-changes")`); await shot(`05-turn-cards-${name}`); }
    await theme("light");

    // The git panel: the turn's uncommitted change and its diff.
    results.gitToggle = await click(`document.querySelector(".git-panel-toggle")`);
    await cdp.waitFor(`return !!document.querySelector(".gitp-branch");`, "the git panel", 30000).catch((e) => note(`git panel: ${e.message}`));
    await sleep(1500);
    results.gitPanel = await cdp.evaluate(`const p = document.querySelector(".gitp-branch")?.closest("aside, section, div.git-panel-dock, [class*='git-panel']");
      return { branch: document.querySelector(".gitp-branch")?.innerText ?? null, text: p?.innerText.replace(/\\n+/g, " | ").slice(0, 800) ?? null };`);
    note(`git panel: ${JSON.stringify(results.gitPanel)}`);
    const opened = await click(`[...document.querySelectorAll("[class*='gitp'] button")].find(b => /math\\.js/.test(b.innerText) && !/commit/i.test(b.innerText))`);
    await sleep(1500);
    results.gitDiff = opened ? await cdp.evaluate(`return [...document.querySelectorAll("[class*='git-panel'] .diff-line, .gitp-scroll .diff-line")].map(l => l.className.replace("diff-line ", "") + " " + l.innerText.replace(/\\n/g, " ")).slice(0, 12);`) : null;
    note(`git diff: ${JSON.stringify(results.gitDiff)}`);
    for (const name of themes) { await theme(name); await shot(`06-git-panel-and-sidebar-${name}`); }
    await theme("light");
    // The diff pane's line comment (cx-diffs): click a changed line, write the comment, Add to draft.
    results.lineComment = { line: await click(`document.querySelector(".gitp-diff .review-line[aria-label^='new line']") ?? document.querySelector(".gitp-diff .review-line")`) };
    await sleep(400);
    results.lineComment.typed = await cdp.evaluate(`const el = document.querySelector(".review-form textarea"); if (!el) return false;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, "Keep this a plain sum.");
      el.dispatchEvent(new Event("input", { bubbles: true })); return true;`);
    await sleep(300);
    for (const name of themes) { await theme(name); await shot(`06b-diff-line-comment-${name}`); }
    await theme("light");
    results.lineComment.added = await click(`[...document.querySelectorAll(".review-form button")].find(b => b.textContent === "Add to draft")`);
    await sleep(600);
    results.lineComment.notes = await cdp.evaluate(`return [...document.querySelectorAll(".review-note")].map(n => n.innerText.replace(/\\n+/g, " | "));`);
    results.lineComment.send = await cdp.evaluate(`return [...document.querySelectorAll(".gitp button")].some(b => b.textContent === "Send comments");`);
    note(`line comment: ${JSON.stringify(results.lineComment)}`);
    for (const name of themes) { await theme(name); await shot(`06c-diff-draft-comment-${name}`); }
    await theme("light");
    await click(`document.querySelector(".git-panel-toggle")`);
    await sleep(500);

    // The sidebar list after the turn.
    results.sidebar = await cdp.evaluate(`return document.querySelector(".side-scroll")?.innerText.replace(/\\n+/g, " | ") ?? null;`);
    note(`sidebar: ${JSON.stringify(results.sidebar)}`);
    for (const name of themes) { await theme(name); await shot(`07-sidebar-${name}`); }
    await theme("light");

    if (process.env.E2E_OUTSIDE) {
      const agent = process.env.E2E_OUTSIDE;
      if (agent !== "codex" && agent !== "claude-code") throw new Error("E2E_OUTSIDE must be codex or claude-code");
      const name = agent === "codex" ? "Codex" : "Claude Code";
      await pickAgent(cdp, name);
      await chooseOption(cdp, "model", agent === "codex" ? "gpt 6 luna" : "haiku 5.5");
      await chooseOption(cdp, "effort", "low");
      await send("Reply with the single word PRAIRIE. Use no tools.");
      await cdp.waitFor(`return [...document.querySelectorAll(".msg-assistant")].at(-1)?.innerText.trim() === "PRAIRIE"
        && !document.querySelector(".composer [title='Stop turn']");`, name + " in the timeline", 90000);
      results.outside = { agent, answer: await cdp.evaluate('return [...document.querySelectorAll(".msg-assistant")].at(-1).innerText.trim();') };
      await shot("08-outside-turn");
    }
  } else {
    await shot("03-turn-off");
  }
  results.final = await cdp.evaluate(facts);
  results.ok = true;
} catch (error) {
  process.exitCode = 1;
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
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      if (readFileSync(`/proc/${pid}/environ`, "latin1").split("\0").includes(`AGENC_HOME=${home}`)) process.kill(Number(pid), "SIGTERM");
    } catch {}
  }
  await sleep(1500);
  if (process.env.E2E_KEEP !== "1") rmSync(root, { recursive: true, force: true });
}
