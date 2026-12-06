// Headless end to end for pw-lineage, in the real built app (out/), with both switches on: Claude Code in the main
// chat (haiku 5.5, low) runs one foreground sub-agent with its Agent tool. Checked and captured in light, dark and
// glass: the child card in the turn (live step line while it runs, then its result and usage), the child view with
// its own timeline, the lineage panel (the chat and its sub-agent), a row opening its node, and a transfer (the chat
// moved to Codex starts a new chat whose tree shows where it came from). E2E_TIMELINE=0 runs the switch-off check.
// Core is a stub (outside chats do not use it). The stub wallet: no Market tool is called.
//
//   npx electron-vite build
//   E2E_ROOT=<a folder only you can write to> node scripts/outside-chat-e2e/drive-lineage.mjs "$PWD" <captures dir>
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
const project = join(process.env.E2E_PROJECT_ROOT ?? join(repo, "tmp"), `e2e-lineage-${Date.now().toString(36)}`);
mkdirSync(project, { recursive: true });
writeFileSync(join(project, "README.md"), "# A test project\n");
writeFileSync(join(project, "notes.txt"), "kestrel over the harbour\nsecond line\n");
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
  const picker = await selectAgent(cdp, label);
  note(`picked ${label} in the ${picker}`);
  results[`picked-${label}`] = picker;
}
const chooseIn = (row, item) => chooseOption(cdp, row, item);

async function runTurn(key, prompt) {
  const started = Date.now();
  await type(prompt);
  await cdp.waitFor(`return !!document.querySelector(".composer [title='Stop turn']");`, "the turn to start", 30000).catch(e => note(`start wait: ${e.message}`));
  let approvals = 0;
  const groups = [];
  const children = [];
  let childShot = false;
  while (Date.now() - started < 300000) {
    const state = await cdp.evaluate(`return {
      busy: !!document.querySelector(".composer [title='Stop turn']"),
      card: [...document.querySelectorAll(".permission-decision")].map(b => b.innerText.split("\\n")[0]),
      plan: [...document.querySelectorAll(".tl-plan-actions button")].map(b => b.innerText.trim()),
      group: [...document.querySelectorAll("[data-timeline='group']")].map(g => g.innerText.replace(/\\n+/g, " | ")),
    };`);
    await cdp.evaluate(`document.querySelector("[data-timeline='group'] .tl-work-head[aria-expanded='false']")?.click();`);
    const child = await cdp.evaluate(`const c = document.querySelector("[data-timeline='child'][data-child-state='running']");
      return c ? (c.querySelector(".tl-child-step") ? "step: " : "") + c.innerText.replace(/\\n+/g, " | ") : null;`);
    if (child !== null) {
      children.push(child);
      if (!childShot && child.startsWith("step: ")) { childShot = true; await shot(`${key}-01-child-running`); }
    }
    if (state.group.length > 0) {
      const text = state.group.join(" || ");
      if (groups.at(-1) !== text) groups.push(text);
      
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
  return { seconds: Math.round((Date.now() - started) / 1000), approvals, groups, liveChild: [...new Set(children)] };
}


const PROMPT = "Use your Agent tool exactly once, with run_in_background set to false, to start one general-purpose "
  + "sub-agent with this task: \"Read notes.txt and reply with its first line only.\" Do not read the file yourself. "
  + "When the sub-agent answers, reply with one short sentence that quotes its answer.";
const CODEX_PROMPT = "Spawn exactly one sub-agent with your agent tools and give it this task: "
  + "\"Read notes.txt and reply with its first line only.\" Wait for it to finish. Do not read the file yourself. "
  + "Then reply with one short sentence that quotes its answer.";
const themes = ["light", "dark", "glass"];
const timelineOn = (process.env.E2E_TIMELINE ?? "1") === "1";

const childFacts = `return {
  cards: [...document.querySelectorAll("[data-timeline='child']")].map(c => ({ state: c.dataset.childState, text: c.innerText.replace(/\\n+/g, " | ") })),
  answers: [...document.querySelectorAll(".msg-assistant")].map(m => m.innerText),
  folds: [...document.querySelectorAll("[data-timeline='fold'] .tl-work-head")].map(h => h.innerText.replace(/\\n+/g, " | ")),
  lineageButton: !!document.querySelector(".lineage-toggle"),
  anyChildMarkup: !!document.querySelector(".tl-child, .tl-child-view, .lineage-panel"),
};`;

async function lineageRows() {
  return cdp.evaluate(`return [...document.querySelectorAll(".lineage-row")].map(r => ({ kind: r.dataset.kind, current: r.getAttribute("aria-current") === "true",
    indent: r.querySelector(".lineage-indent")?.style.width, text: r.innerText.replace(/\\n+/g, " | ") }));`);
}

try {
  cdp = await connect(port, { timeoutMs: 90000 });
  await cdp.send("Page.enable");
  note(`connected to the window (timeline ${timelineOn ? "on" : "off"})`);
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
  results.pill = await cdp.evaluate(`return document.querySelector(".outside-model-pill")?.innerText?.replace(/\\s+/g, " ").trim();`);
  results.turn = await runTurn("claude", PROMPT);
  note(`turn: ${JSON.stringify(results.turn)}`);
  await sleep(2000);
  if (timelineOn) await click(`document.querySelector("[data-timeline='fold'] .tl-work-head[aria-expanded='false']")`);
  results.after = await cdp.evaluate(childFacts);
  note(`after: ${JSON.stringify(results.after)}`);
  results.duplicateAnswers = results.after.answers.length - new Set(results.after.answers).size;

  if (!timelineOn) {
    // Switch off: no child card, no child view, no lineage button; the chat renders as before.
    await shot("off-01-turn");
    if (results.after.anyChildMarkup || results.after.lineageButton) throw new Error("lineage markup with the switch off");
  } else {
    if (results.after.cards.length !== 1) throw new Error(`expected one child card, saw ${results.after.cards.length}`);
    for (const name of themes) {
      await theme(name);
      await scrollTo(`document.querySelector("[data-timeline='child']")`);
      await sleep(300);
      await shot(`claude-02-child-card-${name}`);
    }
    await theme("light");
    // Open: the child's whole timeline beside the chat.
    await click(`document.querySelector("[data-timeline='child'] .tl-child-open")`);
    await cdp.waitFor(`return !!document.querySelector("[data-timeline='child-view']");`, "the child view");
    await sleep(400);
    results.childView = await cdp.evaluate(`const v = document.querySelector("[data-timeline='child-view']");
      return { text: v.innerText.replace(/\\n+/g, " | "), steps: [...v.querySelectorAll(".ag-step")].map(s => s.innerText.split("\\n")[0]),
        prompt: v.querySelector(".tl-child-prompt")?.innerText ?? null, usage: v.querySelector(".tl-child-view-usage")?.innerText?.replace(/\\n+/g, " | ") ?? null };`);
    note(`child view: ${JSON.stringify(results.childView)}`);
    for (const name of themes) {
      await theme(name);
      await shot(`claude-03-child-view-${name}`);
    }
    await theme("light");
    await click(`document.querySelector(".tl-child-view-back")`);
    await cdp.waitFor(`return !document.querySelector("[data-timeline='child-view']");`, "the child view to close");

    // The lineage panel: the chat and its sub-agent.
    await cdp.waitFor(`return !!document.querySelector(".lineage-toggle");`, "the lineage button");
    await click(`document.querySelector(".lineage-toggle")`);
    await cdp.waitFor(`return !!document.querySelector("[data-timeline='lineage']");`, "the lineage panel");
    await sleep(400);
    results.lineage = await lineageRows();
    note(`lineage: ${JSON.stringify(results.lineage)}`);
    for (const name of themes) {
      await theme(name);
      await shot(`claude-04-lineage-${name}`);
    }
    await theme("light");
    // A row opens its node: the sub-agent's row opens its child view.
    await click(`document.querySelector(".lineage-row[data-kind='child']")`);
    await cdp.waitFor(`return !!document.querySelector("[data-timeline='child-view']");`, "the child view from the lineage row");
    results.lineageOpensChild = true;
    await shot("claude-05-lineage-opens-child");
    await click(`document.querySelector(".tl-child-view-back")`);
    await sleep(300);

    // A transfer: the chat picked another agent, so a new chat with Codex starts; its tree shows where it came from.
    await pickAgent("Codex");
    await sleep(1200);
    if (!(await cdp.evaluate(`return !!document.querySelector("[data-timeline='lineage']");`))) {
      await cdp.waitFor(`return !!document.querySelector(".lineage-toggle");`, "the lineage button in the Codex chat");
      await click(`document.querySelector(".lineage-toggle")`);
      await cdp.waitFor(`return !!document.querySelector("[data-timeline='lineage']");`, "the lineage panel in the Codex chat");
    }
    await sleep(500);
    results.transfer = await lineageRows();
    note(`transfer: ${JSON.stringify(results.transfer)}`);
    for (const name of themes) {
      await theme(name);
      await shot(`claude-06-lineage-transfer-${name}`);
    }
    await theme("light");
    // Optional: Codex's own sub-agent, live, in this chat (gpt 6 luna, low).
    if (process.env.E2E_CODEX_CHILD === "1") {
      await click(`document.querySelector(".lineage-close")`);
      await chooseIn("model", "gpt 6 luna");
      await chooseIn("effort", "low");
      results.codex = await runTurn("codex", CODEX_PROMPT);
      note(`codex turn: ${JSON.stringify(results.codex)}`);
      await sleep(2000);
      await cdp.evaluate(`const head = [...document.querySelectorAll("[data-timeline='fold'] .tl-work-head")].at(-1);
        if (head?.getAttribute("aria-expanded") === "false") head.click();`);
      results.codexAfter = await cdp.evaluate(childFacts);
      note(`codex after: ${JSON.stringify(results.codexAfter)}`);
      if (results.codexAfter.cards.length < 1) throw new Error("no child card for Codex's sub-agent");
      for (const name of themes) {
        await theme(name);
        await scrollTo(`document.querySelector("[data-timeline='child']")`);
        await sleep(300);
        await shot(`codex-02-child-card-${name}`);
      }
      await theme("light");
      await click(`document.querySelector("[data-timeline='child'] .tl-child-open")`);
      await cdp.waitFor(`return !!document.querySelector("[data-timeline='child-view']");`, "Codex's child view");
      await sleep(400);
      results.codexChildView = await cdp.evaluate(`const v = document.querySelector("[data-timeline='child-view']");
        return { text: v.innerText.replace(/\\n+/g, " | "), steps: [...v.querySelectorAll(".ag-step")].map(s => s.innerText.split("\\n")[0]) };`);
      note(`codex child view: ${JSON.stringify(results.codexChildView)}`);
      await shot("codex-03-child-view-light");
      await click(`document.querySelector(".tl-child-view-back")`);
      await click(`document.querySelector(".lineage-toggle")`);
      await cdp.waitFor(`return !!document.querySelector("[data-timeline='lineage']");`, "the lineage panel after Codex's turn");
      await sleep(400);
      results.transferAfterCodex = await lineageRows();
      await shot("codex-04-lineage-light");
    }
    // The root row opens the Claude Code chat again.
    await click(`document.querySelector(".lineage-row[data-kind='chat']")`);
    await cdp.waitFor(`return document.querySelector(".session-item.active .session-agent-mark")?.getAttribute("aria-label") === "Claude Code";`, "the Claude Code chat from its row", 30000);
    results.lineageOpensChat = true;
    await sleep(600);
    await shot("claude-07-lineage-back-to-root");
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
    turns: (c.turns ?? []).length, parts: (c.turns ?? []).at(-1)?.parts?.map(p => p.type === "step" ? `step:${p.kind}` : p.type === "child" ? `child:${p.state}` : p.type) ?? null })) : null;
  const home = process.env.HOME;
  writeFileSync(join(captures, `e2e-${timelineOn ? "on" : "off"}-result.json`), JSON.stringify(results, null, 2).split(home).join("~"));
  writeFileSync(join(captures, `e2e-${timelineOn ? "on" : "off"}-steps.log`), log.join("\n").split(home).join("~"));
  writeFileSync(join(captures, `e2e-${timelineOn ? "on" : "off"}-main.log`), mainLog.split(home).join("~").slice(-200000));
  process.exit(results.ok ? 0 : 1);
}
