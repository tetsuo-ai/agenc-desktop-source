// Headless end to end for timeline basics: the real built app (out/), a real Core daemon of its own in a
// private AGENC_HOME (never ~/.agenc), one real turn with tool calls on DeepSeek Flash through a local
// recording proxy that alone holds the key (Core sees a placeholder). Driven over the DevTools protocol.
//
//   npx electron-vite build
//   E2E_ROOT=<private folder> E2E_AGENC_BIN=~/.local/bin/agenc E2E_PROXY_URL=http://127.0.0.1:<port>/v1 \
//     node scripts/timeline-e2e/drive.mjs "$PWD" <captures dir> on|off
//
// "on" starts the app with AGENC_DESKTOP_TIMELINE=1 and captures the running group, the folded turn and the
// opened fold in light, dark and glass. "off" runs the same turn without the switch and captures it once.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { connect } from "./cdp.mjs";

const [repo, captures, mode = "on"] = process.argv.slice(2);
const timeline = mode === "on";
if (!process.env.E2E_ROOT || !process.env.E2E_AGENC_BIN || !process.env.E2E_PROXY_URL) {
  throw new Error("E2E_ROOT, E2E_AGENC_BIN and E2E_PROXY_URL are required");
}
mkdirSync(captures, { recursive: true });
process.umask(0o077);
const root = mkdtempSync(join(process.env.E2E_ROOT, `run-${mode}-`));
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
const env = {
  HOME: process.env.HOME, USER: process.env.USER, LOGNAME: process.env.USER, SHELL: "/bin/bash", LANG: "en_US.UTF-8",
  PATH: `${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
  AGENC_HOME: home, AGENC_BIN: process.env.E2E_AGENC_BIN,
  // Placeholder only: the recording proxy adds the real key upstream.
  DEEPSEEK_API_KEY: "via-recorder", DEEPSEEK_BASE_URL: process.env.E2E_PROXY_URL,
  ELECTRON_DISABLE_SANDBOX: "1", ELECTRON_OZONE_PLATFORM_HINT: "headless",
  ...(timeline ? { AGENC_DESKTOP_TIMELINE: "1" } : {}),
};
const electron = join(repo, "node_modules", "electron", "dist", "electron");
const port = Number(process.env.E2E_DEBUG_PORT ?? 9400 + Math.floor(Math.random() * 400));
const child = spawn(electron, [repo, "--use-mock-keychain", `--user-data-dir=${join(root, "userdata")}`, `--remote-debugging-port=${port}`, "--window-size=1280,900"],
  { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
let mainLog = "";
child.stdout.on("data", (d) => { mainLog += d; });
child.stderr.on("data", (d) => { mainLog += d; });

const results = { mode };
let cdp;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(name) {
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(captures, `${name}.png`), Buffer.from(data, "base64"));
  note(`capture ${name}.png`);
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
const PROMPT = "In this project, list the files, read README.md and src/math.js, then run the shell command " +
  "`node -e \"import('./src/math.js').then(m => console.log(m.add(2, 3)))\"`. Then fix the bug in add so it adds, run " +
  "the same command again, and answer in one short sentence what was wrong.";

try {
  cdp = await connect(port, { timeoutMs: 90000 });
  await cdp.send("Page.enable");
  note(`connected; timeline switch ${timeline ? "on" : "off"}`);
  await cdp.waitFor(`return document.readyState === "complete" && !!document.querySelector("#root")?.children.length;`, "the app", 90000);
  await cdp.evaluate(`localStorage.setItem("agenc-desktop:last-cwd", ${JSON.stringify(project)});
    localStorage.setItem("agenc-desktop:last-provider", "deepseek");
    localStorage.setItem("agenc-desktop:default-model", "deepseek-flash");
    localStorage.setItem("agenc-desktop:default-project-mode", "project");
    localStorage.setItem("agenc-desktop:app-theme", "light");
    localStorage.setItem("agenc-desktop:theme-glass", "false");
    location.reload(); return true;`);
  await sleep(2500);
  await cdp.waitFor(`return !!document.querySelector(".composer textarea");`, "the composer", 90000);
  await sleep(3000);
  results.timelineFlag = await cdp.evaluate(`return window.agenc?.timeline ?? null;`);
  assert.equal(results.timelineFlag, timeline);
  await cdp.evaluate(`window.coreTurnEnds = [];
    window.agenc.onEvent(event => {
      if (event.kind === "turn-result") window.coreTurnEnds.push({ reason: event.result.stopReason, exit: event.result.exitCode });
      if (event.kind === "turn-error") window.coreTurnEnds.push({ error: event.code });
    }); return true;`);
  note(`window.agenc.timeline = ${results.timelineFlag}`);
  await shot(`${mode}-00-empty`);
  const started = Date.now();
  await type(PROMPT);
  await cdp.waitFor(`return !!document.querySelector(".composer [title='Stop turn']") || window.coreTurnEnds.length > 0;`,
    "the turn to start", 30000);
  let liveShot = false;
  let idleShot = false;
  let approvals = 0;
  const groupSeen = [];
  while (Date.now() - started < 300000) {
    const state = await cdp.evaluate(`return {
      busy: !!document.querySelector(".composer [title='Stop turn']"),
      ended: window.coreTurnEnds.length > 0,
      card: [...document.querySelectorAll(".permission-decision")].map(b => b.innerText.split("\\n")[0]),
      group: [...document.querySelectorAll("[data-timeline='group']")].map(g => g.innerText.replace(/\\n+/g, " | ")),
    };`);
    if (state.group.length > 0) {
      const text = state.group.join(" || ");
      if (groupSeen.at(-1) !== text) groupSeen.push(text);
      // One capture with a live step line under the group, one between steps.
      const withLive = text.includes(" | ");
      if (timeline && !(withLive ? liveShot : idleShot)) {
        if (withLive) liveShot = true; else idleShot = true;
        await shot(`${mode}-01-running-${withLive ? "live-step" : "between-steps"}`);
      }
    }
    if (state.card.length > 0) {
      approvals += 1;
      if (approvals <= 1) await shot(`${mode}-02-approval-card`);
      results.cardChoices = state.card;
      const allow = state.card.find((c) => /^Allow once/i.test(c)) ?? state.card.find((c) => /^Allow/i.test(c));
      if (allow === undefined) throw new Error(`no allow choice on the card: ${JSON.stringify(state.card)}`);
      await cdp.evaluate(`[...document.querySelectorAll(".permission-decision")].find(b => b.innerText.startsWith(${JSON.stringify(allow)})).click(); return true;`);
      await sleep(1200);
      continue;
    }
    if (!state.busy && state.ended) break;
    await sleep(700);
  }
  results.seconds = Math.round((Date.now() - started) / 1000);
  results.approvalsAnswered = approvals;
  results.runningGroups = groupSeen;
  note(`turn ended after ${results.seconds} s, ${approvals} approvals; groups seen: ${JSON.stringify(groupSeen)}`);
  await sleep(1500);
  const facts = `return {
    folds: [...document.querySelectorAll("[data-timeline='fold']")].map(f => f.innerText.replace(/\\n+/g, " | ")),
    groups: document.querySelectorAll("[data-timeline='group']").length,
    answer: [...document.querySelectorAll(".msg-assistant")].map(m => m.innerText).at(-1) ?? null,
    assistants: document.querySelectorAll(".msg-assistant").length,
    done: document.querySelector(".msg-done")?.innerText ?? null,
    errors: [...document.querySelectorAll(".notice-line.err")].map(e => e.innerText),
  };`;
  results.folded = await cdp.evaluate(facts);
  note(`after the turn: ${JSON.stringify(results.folded)}`);
  results.ends = await cdp.evaluate(`return window.coreTurnEnds;`);
  assert.deepEqual(results.ends, [{ reason: "completed", exit: 0 }], "Core must finish the turn");
  assert.match(readFileSync(join(project, "src", "math.js"), "utf8"), /\b(?:a\s*\+\s*b|b\s*\+\s*a)\b/u);
  assert.ok(results.folded.answer?.trim(), "Expected a final answer");
  assert.equal(results.folded.folds.length, timeline ? 1 : 0, "Unexpected number of work folds");
  if (!timeline) {
    await shot(`${mode}-03-finished`);
    await theme("dark");
    await shot(`${mode}-03-finished-dark`);
  } else {
    for (const name of ["light", "dark", "glass"]) {
      await theme(name);
      await shot(`${mode}-03-folded-${name}`);
      await cdp.evaluate(`document.querySelector("[data-timeline='fold'] .tl-work-head")?.click(); return true;`);
      await sleep(400);
      // Open the first command step to show what it ran and what came back.
      await cdp.evaluate(`const step = [...document.querySelectorAll("[data-timeline='fold'] .ag-step-head")].find(h => /^Ran /.test(h.innerText)) ?? document.querySelector("[data-timeline='fold'] .ag-step-head");
        step?.click(); return true;`);
      await sleep(400);
      await cdp.evaluate(`document.querySelector("[data-timeline='fold']")?.scrollIntoView({ block: "start" }); return true;`);
      await sleep(300);
      await shot(`${mode}-04-expanded-${name}`);
      if (name === "light") {
        results.expanded = await cdp.evaluate(`return [...document.querySelectorAll("[data-timeline='fold'] .tl-work-steps > *")].map(s => s.innerText.split("\\n")[0]);`);
        note(`expanded steps: ${JSON.stringify(results.expanded)}`);
        assert.ok(results.expanded.length > 0, "Expected steps inside the open work fold");
      }
      // Close it again for the next theme.
      await cdp.evaluate(`document.querySelector("[data-timeline='fold'] .tl-work-head")?.click(); return true;`);
      await sleep(300);
    }
  }
  results.ok = true;
} catch (error) {
  results.ok = false;
  results.error = error instanceof Error ? error.message : String(error);
  note(`FAILED: ${results.error}`);
  if (cdp) await shot(`${mode}-zz-failure`).catch(() => {});
} finally {
  cdp?.close();
  child.kill("SIGTERM");
  await sleep(2500);
  if (child.exitCode === null) child.kill("SIGKILL");
  const scrub = (text) => text.split(process.env.HOME).join("~");
  writeFileSync(join(captures, `e2e-${mode}-result.json`), scrub(JSON.stringify(results, null, 2)));
  writeFileSync(join(captures, `e2e-${mode}-main.log`), scrub(mainLog));
  writeFileSync(join(captures, `e2e-${mode}-steps.log`), scrub(log.join("\n") + "\n"));
  console.log(JSON.stringify(results, null, 2));
  process.exitCode = results.ok ? 0 : 1;
  if (existsSync(join(home, "daemon.pid"))) {
    execFileSync(env.AGENC_BIN, ["daemon", "stop"], { cwd: root, env, timeout: 10000, stdio: "ignore" });
  }
  if (process.env.E2E_KEEP !== "1") rmSync(root, { recursive: true, force: true });
}
