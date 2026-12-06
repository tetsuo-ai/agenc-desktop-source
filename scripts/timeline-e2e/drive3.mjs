// Headless end to end for the timeline on Core's six capabilities (tl-caps). The real built app (out/), its own Core
// daemon in a private AGENC_HOME (never ~/.agenc), real turns on DeepSeek Flash through a local recording proxy that
// alone holds the key (Core sees a placeholder). Timeline switch on.
//
// Turn 1 writes a to-do list, then edits a file with a SHELL command (sed), so only Core's workspace snapshot can see
// the change, and runs the code. Turn 2 runs a long command, and its output is read while it runs. Then the app is
// quit and started again on the same Core, and the chat is reopened: it must still fold its turns.
//
//   npx electron-vite build
//   E2E_ROOT=<private folder> E2E_AGENC_BIN=<runtime>/node_modules/@tetsuo-ai/runtime/bin/agenc E2E_PROXY_URL=http://127.0.0.1:<port>/v1 \
//     node scripts/timeline-e2e/drive3.mjs "$PWD" <captures dir> <label>
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect } from "./cdp.mjs";

const [repo, captures, label = "caps"] = process.argv.slice(2);
if (!process.env.E2E_ROOT || !process.env.E2E_AGENC_BIN || !process.env.E2E_PROXY_URL) {
  throw new Error("E2E_ROOT, E2E_AGENC_BIN and E2E_PROXY_URL are required");
}
const themes = process.env.E2E_THEMES === "light" ? ["light"] : ["light", "dark", "glass"];
mkdirSync(captures, { recursive: true });
process.umask(0o077);
const root = mkdtempSync(join(resolve(process.env.E2E_ROOT), `run3-${label}-`));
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
writeFileSync(join(project, "package.json"), JSON.stringify({ name: "math", version: "1.0.0", type: "module" }, null, 2) + "\n");

const log = [];
const note = (line) => { const l = `${new Date().toISOString()} ${line}`; log.push(l); console.log(l); };
const record = join(root, "turn-record.jsonl");
// The runtime's own Node, for its launcher; nothing from the user's install.
// E2E_AGENC_BIN is the launcher's real path (<runtime>/node_modules/@tetsuo-ai/runtime/bin/agenc): through the .bin
// symlink it starts and prints nothing.
const runtimeNode = join(process.env.E2E_AGENC_BIN.split("/node_modules/")[0], "node_modules", ".agenc-node", "bin");
const env = {
  HOME: process.env.HOME, USER: process.env.USER, LOGNAME: process.env.USER, SHELL: "/bin/bash", LANG: "en_US.UTF-8",
  PATH: `${runtimeNode}:/usr/local/bin:/usr/bin:/bin`,
  AGENC_HOME: home, AGENC_BIN: process.env.E2E_AGENC_BIN,
  // Placeholder only: the recording proxy adds the real key upstream.
  DEEPSEEK_API_KEY: "via-recorder", DEEPSEEK_BASE_URL: process.env.E2E_PROXY_URL,
  ELECTRON_DISABLE_SANDBOX: "1", ELECTRON_OZONE_PLATFORM_HINT: "headless",
  AGENC_DESKTOP_TURN_RECORD: record, AGENC_DESKTOP_TURN_RECORD_RAW: "1",
  AGENC_DESKTOP_TIMELINE: "1",
};
const electron = join(repo, "node_modules", "electron", "dist", "electron");
let child;
let cdp;
let mainLog = "";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch(tag) {
  const port = 9400 + Math.floor(Math.random() * 400);
  child = spawn(electron, [repo, `--user-data-dir=${join(root, "userdata")}`, `--remote-debugging-port=${port}`, "--window-size=1280,1000"],
    { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
  mainLog += `\n===== launch ${tag} =====\n`;
  child.stdout.on("data", (d) => { mainLog += d; });
  child.stderr.on("data", (d) => { mainLog += d; });
  cdp = await connect(port, { timeoutMs: 90000 });
  await cdp.send("Page.enable");
  await cdp.waitFor(`return document.readyState === "complete" && !!document.querySelector("#root")?.children.length;`, "the app", 90000);
  note(`launched (${tag})`);
}

async function quit() {
  cdp?.close();
  cdp = undefined;
  child.kill("SIGTERM");
  for (let i = 0; i < 20 && child.exitCode === null; i += 1) await sleep(250);
  if (child.exitCode === null) child.kill("SIGKILL");
  await sleep(500);
}

const results = { label, bin: process.env.E2E_AGENC_BIN.split(process.env.HOME).join("~") };
async function shot(name) {
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(captures, `${label}-${name}.png`), Buffer.from(data, "base64"));
  note(`capture ${label}-${name}.png`);
}
async function type(text) {
  await cdp.evaluate(`document.querySelector(".composer textarea").focus(); return true;`);
  await cdp.send("Input.insertText", { text });
  await sleep(200);
  for (const type of ["keyDown", "keyUp"]) {
    await cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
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

const EDIT = "Work in this project. First write a to-do list of two short steps with your to-do tool. " +
  "Then use only your shell tool: run `sed -i 's/a - b/a + b/' src/math.js`, then run " +
  "`node -e \"import('./src/math.js').then(m => console.log(m.add(2, 3)))\"`. " +
  "Mark both to-dos done and answer in one short sentence.";
const SLOW = "Run the shell command `for i in 1 2 3 4 5 6 7 8 9 10; do echo tick $i; sleep 1; done` and then say done.";

async function runTurn(prompt, { name, watchOutput = false } = {}) {
  const started = Date.now();
  await type(prompt);
  await cdp.waitFor(`return !!document.querySelector(".composer [title='Stop turn']");`, "the turn to start", 30000).catch((e) => note(`start wait: ${e.message}`));
  let approvals = 0;
  const outputs = [];
  let opened = false;
  while (Date.now() - started < 300000) {
    const state = await cdp.evaluate(`return {
      busy: !!document.querySelector(".composer [title='Stop turn']"),
      card: [...document.querySelectorAll(".permission-decision")].map(b => b.innerText.split("\\n")[0]),
      group: [...document.querySelectorAll("[data-timeline='group']")].map(g => g.innerText.replace(/\\n+/g, " | ")),
      terminal: document.querySelector(".tl-terminal")?.innerText ?? null,
    };`);
    if (state.card.length > 0) {
      approvals += 1;
      const allow = state.card.find((c) => /^Allow once/i.test(c)) ?? state.card.find((c) => /^Allow/i.test(c));
      if (allow === undefined) throw new Error(`no allow choice on the card: ${JSON.stringify(state.card)}`);
      await cdp.evaluate(`[...document.querySelectorAll(".permission-decision")].find(b => b.innerText.startsWith(${JSON.stringify(allow)})).click(); return true;`);
      await sleep(1200);
      continue;
    }
    if (watchOutput && state.busy) {
      if (!opened && state.group.length > 0) {
        // Open the live group: its running command opens and streams.
        opened = await click(`document.querySelector("[data-timeline='group'] .tl-work-head")`);
        await sleep(300);
      }
      if (state.terminal !== null && state.terminal.trim().length > 0 && outputs.at(-1)?.text !== state.terminal) {
        outputs.push({ ms: Date.now() - started, text: state.terminal });
        if (outputs.length === 2) {
          await scrollTo(`document.querySelector("[data-timeline='group']")`);
          for (const name of themes.slice(0, 2)) {
            await theme(name);
            await shot(`02-live-output-${name}`);
          }
          await theme("light");
        }
      }
    }
    if (!state.busy && Date.now() - started > 4000) break;
    await sleep(400);
  }
  const turn = { name, seconds: Math.round((Date.now() - started) / 1000), approvals };
  if (watchOutput) turn.liveOutputs = outputs;
  return turn;
}

const facts = `return {
  folds: [...document.querySelectorAll("[data-timeline='fold']")].map(f => f.innerText.replace(/\\n+/g, " | ")),
  cards: [...document.querySelectorAll("[data-timeline='turn-cards']")].map(c => c.innerText.replace(/\\n+/g, " | ")),
  plans: [...document.querySelectorAll(".tl-plan")].map(p => p.innerText.replace(/\\n+/g, " | ")),
  changes: [...document.querySelectorAll(".tl-changes")].map(c => c.innerText.replace(/\\n+/g, " | ")),
  usage: [...document.querySelectorAll(".tl-usage")].map(u => u.innerText.replace(/\\n+/g, " | ")),
  ends: [...document.querySelectorAll(".tl-end")].map(e => e.innerText.replace(/\\n+/g, " | ")),
  answers: [...document.querySelectorAll(".msg-assistant")].map(m => m.innerText),
  errors: [...document.querySelectorAll(".notice-line.err")].map(e => e.innerText),
};`;

try {
  await launch("first");
  await cdp.evaluate(`localStorage.setItem("agenc-desktop:last-cwd", ${JSON.stringify(project)});
    localStorage.setItem("agenc-desktop:default-project-mode", "project");
    localStorage.setItem("agenc-desktop:app-theme", "light");
    localStorage.setItem("agenc-desktop:theme-glass", "false");
    location.reload(); return true;`);
  await sleep(2500);
  await cdp.waitFor(`return !!document.querySelector(".composer textarea");`, "the composer", 90000);
  await sleep(3000);
  results.timelineFlag = await cdp.evaluate(`return window.agenc?.timeline ?? null;`);

  results.turn1 = await runTurn(EDIT, { name: "shell edit" });
  note(`turn 1: ${JSON.stringify(results.turn1)}`);
  await sleep(1500);
  results.fileAfterTurn1 = readFileSync(join(project, "src", "math.js"), "utf8");
  results.afterTurn1 = await cdp.evaluate(facts);
  note(`after turn 1: ${JSON.stringify(results.afterTurn1)}`);
  // Open the changed file: its diff is read from the main process now.
  await click(`[...document.querySelectorAll(".tl-changes .tl-file")].find(f => /math\\.js/.test(f.innerText))`);
  await sleep(1200);
  results.diffShown = await cdp.evaluate(`return document.querySelector(".tl-changes .tl-diff")?.innerText ?? null;`);
  note(`diff shown: ${JSON.stringify(results.diffShown)}`);
  for (const name of themes) {
    await theme(name);
    await scrollTo(`document.querySelector("[data-timeline='turn-cards']")`);
    await shot(`01-changes-usage-${name}`);
  }
  await theme("light");

  results.turn2 = await runTurn(SLOW, { name: "long command", watchOutput: true });
  note(`turn 2: ${JSON.stringify(results.turn2)}`);
  await sleep(1500);
  results.afterTurn2 = await cdp.evaluate(facts);
  note(`after turn 2: ${JSON.stringify(results.afterTurn2)}`);
  results.sessionTitle = await cdp.evaluate(`return document.querySelector(".session-item.active .label")?.innerText ?? null;`);

  // Quit and start again on the same Core: the chat is reopened from Core's transcript.
  await quit();
  await launch("reopen");
  await cdp.waitFor(`return !!document.querySelector(".session-item-main");`, "the session list", 90000);
  await sleep(1500);
  await click(`[...document.querySelectorAll(".session-item")].find(r => r.classList.contains("active"))?.querySelector(".session-item-main") ?? document.querySelector(".session-item-main")`);
  await cdp.waitFor(`return document.querySelectorAll(".msg-assistant").length >= 2;`, "the reopened chat", 90000).catch((e) => note(`reopen wait: ${e.message}`));
  await sleep(2500);
  results.reopened = await cdp.evaluate(facts);
  note(`reopened: ${JSON.stringify(results.reopened)}`);
  for (const name of themes) {
    await theme(name);
    await click(`document.querySelector("[data-timeline='fold'] .tl-work-head")`);
    await sleep(400);
    await scrollTo(`document.querySelector("[data-timeline='fold']")`);
    await shot(`03-reopened-${name}`);
    if (name === "light") {
      results.reopenedSteps = await cdp.evaluate(`return [...document.querySelectorAll("[data-timeline='fold'] .tl-work-steps > *")].map(s => s.innerText.split("\\n")[0]);`);
      note(`reopened steps: ${JSON.stringify(results.reopenedSteps)}`);
    }
    await click(`document.querySelector("[data-timeline='fold'] .tl-work-head")`);
    await sleep(300);
  }
  await theme("light");
  results.ok = true;
} catch (error) {
  results.ok = false;
  results.error = error instanceof Error ? error.message : String(error);
  note(`FAILED: ${results.error}`);
  if (cdp) await shot("zz-failure").catch(() => {});
} finally {
  if (child) await quit().catch(() => {});
  const scrub = (text) => text.split(root).join("<e2e-root>").split(process.env.HOME).join("~");
  try { writeFileSync(join(captures, `e2e3-${label}-turns.jsonl`), scrub(readFileSync(record, "utf8"))); } catch (error) { note(`no turn record: ${error.message}`); }
  writeFileSync(join(captures, `e2e3-${label}-result.json`), scrub(JSON.stringify(results, null, 2)));
  writeFileSync(join(captures, `e2e3-${label}-main.log`), scrub(mainLog));
  writeFileSync(join(captures, `e2e3-${label}-steps.log`), scrub(log.join("\n") + "\n"));
  console.log(JSON.stringify(results, null, 2));
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      if (readFileSync(`/proc/${pid}/environ`, "latin1").split("\0").includes(`AGENC_HOME=${home}`)) process.kill(Number(pid), "SIGTERM");
    } catch {}
  }
  await sleep(1500);
  if (process.env.E2E_KEEP !== "1") rmSync(root, { recursive: true, force: true });
}
