// Headless end to end for timeline phases 2 and 3: the real built app (out/), its own Core daemon in a private
// AGENC_HOME (never ~/.agenc), one real turn on DeepSeek Flash through a local recording proxy that alone holds the
// key (Core sees a placeholder). The turn writes a to-do list, reads files, opens a picture, runs commands, edits a
// file and makes a picture; a second turn is stopped by the Stop button. The app records the turn events
// (AGENC_DESKTOP_TURN_RECORD) for the reducer tests.
//
//   npx electron-vite build
//   E2E_ROOT=<private folder> E2E_AGENC_BIN=~/.local/bin/agenc E2E_PROXY_URL=http://127.0.0.1:<port>/v1 \
//     node scripts/timeline-e2e/drive2.mjs "$PWD" <captures dir> on|off
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { connect } from "./cdp.mjs";

const [repo, captures, mode = "on"] = process.argv.slice(2);
const timeline = mode === "on";
if (!process.env.E2E_ROOT || !process.env.E2E_AGENC_BIN || !process.env.E2E_PROXY_URL) {
  throw new Error("E2E_ROOT, E2E_AGENC_BIN and E2E_PROXY_URL are required");
}
mkdirSync(captures, { recursive: true });
process.umask(0o077);
const root = mkdtempSync(join(process.env.E2E_ROOT, `run2-${mode}-`));
const home = join(root, "agenc-home");
mkdirSync(home, { mode: 0o700 });
writeFileSync(join(home, "config.toml"),
  'config_version = 2\nmodel = "deepseek-flash"\nmodel_provider = "deepseek"\nreasoning_effort = "low"\nmax_output_tokens = 2048\n');
mkdirSync(join(root, "userdata"), { mode: 0o700 });
writeFileSync(join(root, "userdata", "first-run.json"), JSON.stringify({ schemaVersion: 1, status: "completed", completedAt: new Date().toISOString(), source: "onboarding" }));
const project = join(root, "math-project");
mkdirSync(join(project, "src"), { recursive: true });
mkdirSync(join(project, "assets"), { recursive: true });
writeFileSync(join(project, "README.md"), "# math\n\nA tiny library with one function, add.\n");
writeFileSync(join(project, "src", "math.js"), "export function add(a, b) {\n  return a - b;\n}\n");
writeFileSync(join(project, "package.json"), JSON.stringify({ name: "math", version: "1.0.0", type: "module" }, null, 2) + "\n");

/** A small real PNG (a blue square with an orange band), made here so the test needs no file. */
function png(width, height) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const row = [0];
    for (let x = 0; x < width; x += 1) row.push(...(y > height * 0.4 && y < height * 0.6 ? [240, 140, 40] : [40, 90, 200]));
    rows.push(Buffer.from(row));
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}
writeFileSync(join(project, "assets", "logo.png"), png(96, 64));

const log = [];
const note = (line) => { const l = `${new Date().toISOString()} ${line}`; log.push(l); console.log(l); };
const record = join(root, "turn-record.jsonl");
const env = {
  HOME: process.env.HOME, USER: process.env.USER, LOGNAME: process.env.USER, SHELL: "/bin/bash", LANG: "en_US.UTF-8",
  PATH: `${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
  AGENC_HOME: home, AGENC_BIN: process.env.E2E_AGENC_BIN,
  // Placeholder only: the recording proxy adds the real key upstream.
  DEEPSEEK_API_KEY: "via-recorder", DEEPSEEK_BASE_URL: process.env.E2E_PROXY_URL,
  ELECTRON_DISABLE_SANDBOX: "1", ELECTRON_OZONE_PLATFORM_HINT: "headless",
  AGENC_DESKTOP_TURN_RECORD: record,
  ...(timeline ? { AGENC_DESKTOP_TIMELINE: "1" } : {}),
};
const electron = join(repo, "node_modules", "electron", "dist", "electron");
const port = Number(process.env.E2E_DEBUG_PORT ?? 9400 + Math.floor(Math.random() * 400));
const child = spawn(electron, [repo, "--use-mock-keychain", `--user-data-dir=${join(root, "userdata")}`, `--remote-debugging-port=${port}`, "--window-size=1280,1000"],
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
const click = (selector) => cdp.evaluate(`const el = ${selector}; el?.click(); return !!el;`);
const scrollTo = (selector) => cdp.evaluate(`const el = ${selector}; el?.scrollIntoView({ block: "start" }); return !!el;`);
const PROMPT = "Work in this project step by step. First write a to-do list of three short steps with your to-do tool. " +
  "Then list the files, read README.md and src/math.js, and open the picture assets/logo.png with your file read tool. " +
  "Run the shell command `node -e \"import('./src/math.js').then(m => console.log(m.add(2, 3)))\"`. " +
  "Fix the bug in add with a file edit, run the same command again, then run " +
  "`cp assets/logo.png result.png`. Mark every to-do done, answer in one short sentence what was wrong, " +
  "and include this exact picture in your answer: ![Result](result.png).";
const SLOW = "Run the shell command `for i in 1 2 3 4 5 6 7 8 9 10; do echo tick $i; sleep 1; done` and then say done.";

async function runTurn(prompt, { stopAfterMs } = {}) {
  const started = Date.now();
  await type(prompt);
  await cdp.waitFor(`return !!document.querySelector(".composer [title='Stop turn']");`, "the turn to start", 30000).catch((e) => note(`start wait: ${e.message}`));
  let approvals = 0;
  const groups = [];
  let liveShot = false;
  let outputShot = false;
  while (Date.now() - started < 300000) {
    const state = await cdp.evaluate(`return {
      busy: !!document.querySelector(".composer [title='Stop turn']"),
      card: [...document.querySelectorAll(".permission-decision")].map(b => b.innerText.split("\\n")[0]),
      group: [...document.querySelectorAll("[data-timeline='group']")].map(g => g.innerText.replace(/\\n+/g, " | ")),
    };`);
    if (state.group.length > 0) {
      const text = state.group.join(" || ");
      if (groups.at(-1) !== text) groups.push(text);
      if (timeline && !liveShot && text.includes(" | ") && stopAfterMs === undefined) {
        liveShot = true;
        await shot(`${mode}-01-running-live-step`);
      }
    }
    if (stopAfterMs !== undefined && timeline && !outputShot && Date.now() - started > 2500) {
      // Open the live group and its running command: its output streams in.
      outputShot = true;
      await click(`document.querySelector("[data-timeline='group'] .tl-work-head")`);
      await sleep(2500);
      await scrollTo(`document.querySelector("[data-timeline='group']")`);
      await sleep(300);
      await shot(`${mode}-05-live-command-output`);
      results.liveOutput = await cdp.evaluate(`return document.querySelector(".tl-terminal")?.innerText ?? null;`);
    }
    if (state.card.length > 0) {
      approvals += 1;
      if (approvals === 1 && stopAfterMs === undefined) await shot(`${mode}-02-approval-card`);
      const allow = state.card.find((c) => /^Allow once/i.test(c)) ?? state.card.find((c) => /^Allow/i.test(c));
      if (allow === undefined) throw new Error(`no allow choice on the card: ${JSON.stringify(state.card)}`);
      await cdp.evaluate(`[...document.querySelectorAll(".permission-decision")].find(b => b.innerText.startsWith(${JSON.stringify(allow)})).click(); return true;`);
      await sleep(1200);
      continue;
    }
    if (stopAfterMs !== undefined && state.busy && Date.now() - started > stopAfterMs) {
      await click(`document.querySelector(".composer [title='Stop turn']")`);
      note("pressed Stop");
      stopAfterMs = Number.POSITIVE_INFINITY;
    }
    if (!state.busy && Date.now() - started > 4000) break;
    await sleep(500);
  }
  return { seconds: Math.round((Date.now() - started) / 1000), approvals, groups };
}

try {
  cdp = await connect(port, { timeoutMs: 90000 });
  await cdp.send("Page.enable");
  note(`connected; timeline switch ${timeline ? "on" : "off"}`);
  await cdp.waitFor(`return document.readyState === "complete" && !!document.querySelector("#root")?.children.length;`, "the app", 90000);
  await cdp.evaluate(`localStorage.setItem("agenc-desktop:last-cwd", ${JSON.stringify(project)});
    localStorage.setItem("agenc-desktop:default-project-mode", "project");
    localStorage.setItem("agenc-desktop:app-theme", "light");
    localStorage.setItem("agenc-desktop:theme-glass", "false");
    location.reload(); return true;`);
  await sleep(2500);
  await cdp.waitFor(`return !!document.querySelector(".composer textarea");`, "the composer", 90000);
  await sleep(3000);
  results.timelineFlag = await cdp.evaluate(`return window.agenc?.timeline ?? null;`);
  note(`window.agenc.timeline = ${results.timelineFlag}`);

  results.turn1 = await runTurn(PROMPT);
  note(`turn 1: ${JSON.stringify(results.turn1)}`);
  await sleep(1500);
  const facts = `return {
    folds: [...document.querySelectorAll("[data-timeline='fold']")].map(f => f.innerText.replace(/\\n+/g, " | ")),
    cards: [...document.querySelectorAll("[data-timeline='turn-cards']")].map(c => c.innerText.replace(/\\n+/g, " | ")),
    reasoning: document.querySelectorAll(".tl-reasoning").length,
    plans: document.querySelectorAll(".tl-plan").length,
    changes: [...document.querySelectorAll(".tl-changes .tl-file")].map(f => f.innerText.replace(/\\n+/g, " ")),
    pictures: document.querySelectorAll(".tl-pictures img").length,
    usage: [...document.querySelectorAll(".tl-usage")].map(u => u.innerText.replace(/\\n+/g, " | ")),
    ends: [...document.querySelectorAll(".tl-end")].map(e => e.innerText.replace(/\\n+/g, " | ")),
    answer: [...document.querySelectorAll(".msg-assistant")].map(m => m.innerText).at(-1) ?? null,
    errors: [...document.querySelectorAll(".notice-line.err")].map(e => e.innerText),
  };`;
  results.afterTurn1 = await cdp.evaluate(facts);
  note(`after turn 1: ${JSON.stringify(results.afterTurn1)}`);
  if (timeline) {
    assert.deepEqual(readFileSync(join(project, "result.png")), readFileSync(join(project, "assets/logo.png")));
    const pictureNames = await cdp.waitFor(`const images = [...document.querySelectorAll(".tl-picture img")];
      return images.some(i => i.alt === "logo.png" && i.naturalWidth === 96)
        && images.some(i => i.alt === "result.png" && i.naturalWidth === 96) && images.map(i => i.alt);`, "both pictures");
    results.pictureNames = pictureNames;
    await click(`document.querySelector('.tl-picture[aria-label="Open picture result.png"]')`);
    await cdp.waitFor(`const i = document.querySelector(".tl-viewer[open] img"); return i?.alt === "result.png" && i.naturalWidth === 96;`, "the returned picture in the viewer");
    await shot(`${mode}-picture-viewer`);
    await click(`document.querySelector('.tl-viewer [aria-label="Close viewer"]')`);
    assert.ok(results.afterTurn1.changes.some(row => row.includes("src/math.js") && row.includes("+1") && row.includes("−1")));
    for (const name of ["light", "dark", "glass"]) {
      await theme(name);
      await scrollTo(`document.querySelector("[data-timeline='fold']")`);
      await shot(`${mode}-03-turn-${name}`);
      await click(`document.querySelector("[data-timeline='fold'] .tl-work-head")`);
      await sleep(400);
      // Open the first command step (its output box) and the first thinking row.
      await click(`[...document.querySelectorAll("[data-timeline='fold'] .ag-step-head")].find(h => /^Ran node/.test(h.innerText))`);
      await click(`document.querySelector("[data-timeline='fold'] .tl-reasoning-toggle")`);
      await sleep(400);
      await scrollTo(`document.querySelector("[data-timeline='fold']")`);
      await shot(`${mode}-04-expanded-${name}`);
      if (name === "light") {
        results.expanded = await cdp.evaluate(`return [...document.querySelectorAll("[data-timeline='fold'] .tl-work-steps > *")].map(s => s.innerText.split("\\n")[0]);`);
        note(`expanded steps: ${JSON.stringify(results.expanded)}`);
      }
      await click(`document.querySelector("[data-timeline='fold'] .tl-work-head")`);
      await sleep(300);
      // The cards: open the changed file's diff.
      await click(`document.querySelector(".tl-changes .tl-file")`);
      await sleep(400);
      await scrollTo(`document.querySelector("[data-timeline='turn-cards']")`);
      await shot(`${mode}-06-cards-${name}`);
      await click(`document.querySelector(".tl-changes .tl-file")`);
      await sleep(200);
    }
    await theme("light");
  } else {
    await shot(`${mode}-03-finished`);
  }

  results.turn2 = await runTurn(SLOW, { stopAfterMs: 6000 });
  note(`turn 2: ${JSON.stringify(results.turn2)}`);
  await sleep(1500);
  results.afterTurn2 = await cdp.evaluate(facts);
  if (timeline) assert.equal(await cdp.evaluate(`return document.querySelectorAll("[aria-label='Turn stopped']").length;`), 1);
  note(`after turn 2: ${JSON.stringify(results.afterTurn2)}`);
  await cdp.evaluate(`document.querySelector(".transcript")?.scrollTo?.(0, 1e9); [...document.querySelectorAll(".transcript, .transcript-scroll")].forEach(e => e.scrollTop = e.scrollHeight); return true;`);
  await sleep(300);
  await shot(`${mode}-07-stopped-turn`);
  if (timeline) {
    await theme("dark");
    await shot(`${mode}-07-stopped-turn-dark`);
    await theme("light");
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
  const scrub = (text) => text.split(root).join("<e2e-root>").split(process.env.HOME).join("~");
  try { writeFileSync(join(captures, `e2e2-${mode}-turns.jsonl`), scrub(readFileSync(record, "utf8"))); } catch (error) { note(`no turn record: ${error.message}`); }
  writeFileSync(join(captures, `e2e2-${mode}-result.json`), scrub(JSON.stringify(results, null, 2)));
  writeFileSync(join(captures, `e2e2-${mode}-main.log`), scrub(mainLog));
  writeFileSync(join(captures, `e2e2-${mode}-steps.log`), scrub(log.join("\n") + "\n"));
  console.log(JSON.stringify(results, null, 2));
  process.exitCode = results.ok ? 0 : 1;
  if (existsSync(join(home, "daemon.pid"))) {
    execFileSync(env.AGENC_BIN, ["daemon", "stop"], { cwd: root, env, timeout: 10000, stdio: "ignore" });
  }
  if (process.env.E2E_KEEP !== "1") rmSync(root, { recursive: true, force: true });
}
