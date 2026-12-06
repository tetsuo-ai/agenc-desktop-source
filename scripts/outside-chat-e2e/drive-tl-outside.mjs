// Headless end to end for tl-outside (timeline1/DESIGN.md phase 4), in the real built app (out/), with both
// switches on (AGENC_DESKTOP_TIMELINE=1, AGENC_DESKTOP_OUTSIDE_AGENTS=1): Claude Code, then Codex, in the main
// chat, each on a small model picked in the chat's one picker (agent and model in one menu). One turn each makes
// a plan, writes and edits notes.txt, runs `cat notes.txt` and opens logo.png; the person's card answers Allow
// once. Then the turn is checked and captured in light, dark and glass: the fold "Worked for ...", the fold
// opened, the changes card with its diff, the plan card, the picture strip and the usage row.
// Core is a stub (outside chats do not use it). The stub wallet: no Market tool is called.
//
// Set E2E_PICTURES to "Claude Code" or "Codex" for the attachment and viewer checks.
//   npx electron-vite build
//   E2E_ROOT=<a folder only you can write to> node scripts/outside-chat-e2e/drive-tl-outside.mjs "$PWD" <captures dir>
import { spawn } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "./cdp.mjs";
import { chooseOption, openCli, pickAgent as selectAgent } from "./picker.mjs";

const [repo, captures] = process.argv.slice(2);
mkdirSync(captures, { recursive: true });
const root = mkdtempSync(join(process.env.E2E_ROOT ?? tmpdir(), "run-"));
process.umask(0o022);
mkdirSync(join(root, "agenc-home"), { mode: 0o700 });
mkdirSync(join(root, "userdata"), { mode: 0o700 });
writeFileSync(join(root, "userdata", "first-run.json"), JSON.stringify({ schemaVersion: 1, status: "completed", completedAt: new Date().toISOString(), source: "onboarding" }));
const project = join(process.env.E2E_PROJECT_ROOT ?? join(repo, "tmp"), `e2e-tlo-${Date.now().toString(36)}`);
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

const PROMPT = {
  claude: "Plan first: enter plan mode with your EnterPlanMode tool, then present a plan of four numbered steps with "
    + "your ExitPlanMode tool. Once it is approved, do the steps in order with your own tools: 1) Create the file notes.txt "
    + "containing the single line alpha. 2) Edit notes.txt so that alpha becomes beta. 3) Run the shell command "
    + "`cat notes.txt`. 4) Read the picture logo.png and say in five words what it shows. Then answer in one short sentence.",
  codex: "First set a goal for this thread with your goal tool. Then, in order: 1) Create the file notes2.txt containing "
    + "the single line alpha. 2) Change alpha to beta in notes2.txt with a patch. 3) Run the shell command `cat notes2.txt`. "
    + "4) Look at the picture logo.png with your image viewing tool and say in five words what it shows. 5) Mark the goal "
    + "complete. Then answer in one short sentence.",
};

/** "Open in <agent>": the CLI's own screen in a terminal tab, the paused composer, then Back to chat. */
async function openInCliAndBack(key, label) {
  await cdp.evaluate(`window.__term = { id: null, out: "", closed: false };
    window.__termOff?.forEach(off => off?.());
    window.__termOff = [
      window.agenc.onTerminalOpened(i => { window.__term.id = i.id; window.__term.out = ""; }),
      window.agenc.onTerminalData(d => { if (d.id === window.__term.id) window.__term.out = (window.__term.out + d.data).slice(-100000); }),
      window.agenc.onTerminalClosed(i => { if (i.id === window.__term.id) window.__term.closed = true; }),
    ];
    return true;`);
  await openCli(cdp, label);
  await cdp.waitFor(`return !!document.querySelector(".outside-cli-banner") && !!window.__term.id;`, `${label}'s own screen`, 60000);
  await sleep(6000);
  const r = {
    banner: await cdp.evaluate(`return document.querySelector(".outside-cli-banner")?.innerText ?? null;`),
    placeholder: await cdp.evaluate(`return document.querySelector(".composer textarea")?.placeholder ?? null;`),
    screenBytes: await cdp.evaluate(`return window.__term.out.length;`),
  };
  await shot(`${key}-07-open-in-cli`);
  await click(`document.querySelector(".outside-cli-banner button")`);
  await cdp.waitFor(`return !document.querySelector(".outside-cli-banner") && window.__term.closed === true;`, "back to the chat", 60000);
  await sleep(1500);
  r.after = await cdp.evaluate(`return document.querySelector(".session-notice, .outside-chat-note")?.innerText ?? null;`);
  await shot(`${key}-08-back-to-chat`);
  results[`${key}-open-in-cli`] = r;
  note(`${key} open in the CLI: ${JSON.stringify(r)}`);
}

/**
 * The Usage row (cx-usage): the picker's row for the account windows the CLI reported (the most limiting one,
 * its reset time in the tooltip), and the chat's context bar. It opens a list only for a reset the CLI counts.
 */
async function usageRow(key) {
  await click(`document.querySelector(".outside-model-pill")`);
  await cdp.waitFor(`return [...document.querySelectorAll(".outside-model-menu .mep-row-label")].some(l => l.textContent === "Model");`, "the outside menu", 30000);
  // A CLI's account windows can arrive a moment after its turn.
  const has = await cdp.waitFor(`return [...document.querySelectorAll(".outside-model-menu .mep-row-label")].some(l => l.textContent === "Usage");`, "the Usage row", 20000)
    .then(() => true, () => false);
  results[`${key}-usage-row`] = has;
  results[`${key}-menu-rows`] = await cdp.evaluate(`return [...document.querySelectorAll(".outside-model-menu .mep-row")].map(r => r.innerText.replace(/\\s+/g, " ").trim());`);
  results[`${key}-context-bar`] = await cdp.evaluate(`return document.querySelector(".chat-context")?.getAttribute("aria-label") ?? null;`);
  if (has) {
    results[`${key}-usage-windows`] = await cdp.evaluate(`const row = [...document.querySelectorAll(".outside-model-menu .mep-row")].find(r => r.querySelector(".mep-row-label")?.textContent === "Usage");
      return { value: row.querySelector(".mep-row-value")?.textContent ?? null, title: row.title || row.querySelector("button")?.title || null,
        opensList: !!row.querySelector("button[aria-haspopup]") };`);
  }
  note(`usage: row ${has}, rows ${JSON.stringify(results[`${key}-menu-rows`])}, windows ${JSON.stringify(results[`${key}-usage-windows`] ?? null)}, context ${JSON.stringify(results[`${key}-context-bar`])}`);
  for (const name of ["light", "dark", "glass"]) { await theme(name); await shot(`${key}-06b-usage-row-${name}`); }
  await theme("light");
  await cdp.evaluate(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); return true;`);
  await sleep(300);
}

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
      if (!liveShot && text.length > 0) { liveShot = true; await shot(`${key}-01-running-live-step`); }
    }
    if (state.plan.includes("Implement plan")) {
      // Claude Code's plan approval: the sheet shows the plan; approve exactly it.
      approvals += 1;
      await shot(`${key}-02-plan-approval`);
      await cdp.evaluate(`[...document.querySelectorAll(".tl-plan-actions button")].find(b => b.innerText.includes("Implement plan")).click(); return true;`);
      await sleep(1200);
      continue;
    }
    if (state.card.length > 0) {
      approvals += 1;
      if (approvals === 1) await shot(`${key}-02-approval-card`);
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
  folds: [...document.querySelectorAll("[data-timeline='fold'] .tl-work-head")].map(h => h.innerText.replace(/\\n+/g, " | ")),
  plans: [...document.querySelectorAll("[data-timeline='turn-cards'] [aria-label='Plan']")].map(p => p.innerText.replace(/\\n+/g, " | ")),
  changes: [...document.querySelectorAll(".tl-changes .tl-file")].map(f => f.innerText.replace(/\\n+/g, " ")),
  pictures: [...document.querySelectorAll("[data-timeline='turn-cards'] img")].map(i => decodeURIComponent(i.src).split("/").pop()),
  usage: [...document.querySelectorAll(".tl-usage")].map(u => u.innerText.replace(/\\n+/g, " | ")),
  ends: [...document.querySelectorAll(".tl-end")].map(e => e.innerText.replace(/\\n+/g, " | ")),
  answers: [...document.querySelectorAll(".msg-assistant")].map(m => m.innerText),
  pill: document.querySelector(".outside-model-pill")?.innerText?.replace(/\\s+/g, " ").trim() ?? null,
};`;

async function checkTurn(key) {
  const f = await cdp.evaluate(facts);
  results[`${key}-after`] = f;
  note(`${key} after: ${JSON.stringify(f)}`);
  // No text twice: every answer bubble's text is unique.
  results[`${key}-duplicateAnswers`] = f.answers.length - new Set(f.answers).size;
  for (const name of ["light", "dark", "glass"]) {
    await theme(name);
    await scrollTo(`document.querySelector("[data-timeline='fold']")`);
    await sleep(300);
    await shot(`${key}-03-turn-${name}`);
    await click(`document.querySelector("[data-timeline='fold'] .tl-work-head")`);
    await sleep(400);
    await click(`[...document.querySelectorAll("[data-timeline='fold'] .ag-step-head")].find(h => /^Ran cat/.test(h.innerText))`);
    await sleep(400);
    await scrollTo(`document.querySelector("[data-timeline='fold']")`);
    await shot(`${key}-04-expanded-${name}`);
    if (name === "light") {
      results[`${key}-expanded`] = await cdp.evaluate(`return [...document.querySelectorAll("[data-timeline='fold'] .tl-work-steps > *")].map(s => s.innerText.split("\\n")[0]);`);
      note(`${key} expanded: ${JSON.stringify(results[`${key}-expanded`])}`);
    }
    await click(`document.querySelector("[data-timeline='fold'] .tl-work-head")`);
    await sleep(300);
    await click(`document.querySelector(".tl-changes .tl-file")`);
    await sleep(300);
    // The plan card starts closed (the turn's record); open it for the capture.
    await click(`document.querySelector("[data-timeline='turn-cards'] [aria-label='Plan'] button")`);
    await sleep(400);
    await scrollTo(`document.querySelector("[data-timeline='turn-cards']")`);
    await shot(`${key}-05-cards-${name}`);
    await click(`document.querySelector("[data-timeline='turn-cards'] [aria-label='Plan'] button")`);
    await click(`document.querySelector(".tl-changes .tl-file")`);
    await sleep(200);
  }
  await theme("light");
}

try {
  cdp = await connect(port, { timeoutMs: 90000 });
  await cdp.send("Page.enable");
  note("connected to the window");
  await cdp.waitFor(`return document.readyState === "complete" && !!document.querySelector("#root")?.children.length;`, "the app", 90000);
  await cdp.evaluate(`localStorage.setItem("agenc-desktop:last-cwd", ${JSON.stringify(project)}); localStorage.setItem("agenc-desktop:default-project-mode", "project");
    localStorage.setItem("agenc-desktop:app-theme", "light"); localStorage.setItem("agenc-desktop:theme-glass", "false"); location.reload(); return true;`);
  await sleep(2500);
  await cdp.waitFor(`return !!document.querySelector(".composer textarea");`, "the composer", 90000);
  await sleep(1500);
  await openAnyway();

  if (process.env.E2E_PICTURES) {
    const { pictures } = await import("./pictures.mjs");
    results.answer = await pictures({ cdp, project, pickAgent, chooseIn, type, theme, shot, runTurn, label: process.env.E2E_PICTURES });
    await usageRow(process.env.E2E_PICTURES.split(" ")[0].toLowerCase());
  } else {
    // Claude Code.
    await pickAgent("Claude Code");
    await chooseIn("model", "haiku 5.5");
    await chooseIn("effort", "medium");
    results["claude-pill-pick"] = await cdp.evaluate(`return document.querySelector(".outside-model-pill")?.innerText?.replace(/\\s+/g, " ").trim();`);
    results.claude = await runTurn("claude", PROMPT.claude);
    note(`claude turn: ${JSON.stringify(results.claude)}`);
    await sleep(1500);
    await checkTurn("claude");
    await usageRow("claude");
    // The one picker in an outside chat: Agent, Model and Effort rows, the Agent row's list open.
    await click(`document.querySelector(".outside-model-pill")`);
    await cdp.waitFor(`return [...document.querySelectorAll(".outside-model-menu .mep-row-label")].some(l => l.textContent === "Agent");`, "the Agent row in the outside menu");
    await cdp.evaluate(`[...document.querySelectorAll(".outside-model-menu .mep-row")].find(r => r.querySelector(".mep-row-label")?.textContent === "Agent").querySelector("button").click(); return true;`);
    await cdp.waitFor(`return !!document.querySelector(".mep-submenu .agent-sub-item");`, "the agent list in the outside menu");
    await sleep(300);
    await shot("claude-06-one-picker-in-outside-chat");
    await cdp.evaluate(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); return true;`);
    await sleep(300);
    await openInCliAndBack("claude", "Claude Code");

    // Codex: picked from Claude Code's chat, which starts a new chat with Codex. E2E_AGENTS=claude stops before it.
    if (process.env.E2E_AGENTS !== "claude") {
      await pickAgent("Codex");
      await chooseIn("model", "gpt 6 luna");
      await chooseIn("effort", "low");
      results["codex-pill-pick"] = await cdp.evaluate(`return document.querySelector(".outside-model-pill")?.innerText?.replace(/\\s+/g, " ").trim();`);
      results.codex = await runTurn("codex", PROMPT.codex);
      note(`codex turn: ${JSON.stringify(results.codex)}`);
      await sleep(1500);
      await checkTurn("codex");
      await openInCliAndBack("codex", "Codex");
    }
  }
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
    turns: (c.turns ?? []).length, parts: (c.turns ?? []).at(-1)?.parts?.map(p => p.type === "step" ? `step:${p.kind}` : p.type) ?? null,
    model: c.model, pick: c.pick ?? null })) : null;
  results.projectFiles = existsSync(project) ? ["notes.txt", "notes2.txt"].map(f => existsSync(join(project, f)) ? `${f}: ${readFileSync(join(project, f), "utf8").trim()}` : `${f}: absent`) : null;
  const home = process.env.HOME;
  writeFileSync(join(captures, "e2e-result.json"), JSON.stringify(results, null, 2).split(home).join("~"));
  writeFileSync(join(captures, "e2e-steps.log"), log.join("\n").split(home).join("~"));
  writeFileSync(join(captures, "e2e-main.log"), mainLog.split(home).join("~").slice(-200000));
  process.exit(results.ok ? 0 : 1);
}
