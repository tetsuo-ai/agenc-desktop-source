// "/" in outside agents' chats, end to end in the built app (out/) with both switches on: each agent's own commands
// in the composer's one menu, and one command run. Claude Code: nothing before the first turn, /context, then its
// list (light, dark, glass), a project command with its hint (/greet Ada), /compact. Codex: its two app-server
// commands, /review on an uncommitted change, /compact. Then each further agent in SLASH_AGENTS: its menu once its
// session is open, or nothing when it never listed any (a signed-out agent).
// Core is a stub. Every CLI runs in SLASH_HOME, a folder made for the run (the person's real home is never used).
//   npx electron-vite build
//   SLASH_ROOT=<run folder> SLASH_HOME=<home for the CLIs> SLASH_PATH=<PATH with the CLIs> \
//     node scripts/outside-chat-e2e/drive-slash.mjs "$PWD" <captures dir>
// SLASH_AGENTS (default "claude,codex"), SLASH_PORT (default 9311). The project folder gets a git repository with one
// uncommitted change and one Claude Code project command (.claude/commands/greet.md).
import { spawn, execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connect } from "./cdp.mjs";

const [repo, captures] = process.argv.slice(2);
const root = mkdtempSync(join(process.env.SLASH_ROOT, "run-"));
const home = process.env.SLASH_HOME;
const port = Number(process.env.SLASH_PORT ?? 9311);
const agents = (process.env.SLASH_AGENTS ?? "claude,codex").split(",");
mkdirSync(captures, { recursive: true });
for (const dir of ["agenc-home", "userdata", "project", "xdg"]) mkdirSync(join(root, dir), { mode: 0o700 });
writeFileSync(join(root, "userdata", "first-run.json"), JSON.stringify({ schemaVersion: 1, status: "completed", completedAt: new Date().toISOString(), source: "onboarding" }));
const project = process.env.SLASH_PROJECT ?? join(root, "project");
mkdirSync(join(project, ".claude", "commands"), { recursive: true });
writeFileSync(join(project, ".claude", "commands", "greet.md"),
  "---\ndescription: Say hello to someone by name\nargument-hint: <name>\n---\nReply with exactly: Hello, $ARGUMENTS!\n");
const git = (...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=slash", "-c", "user.email=slash@example.invalid", ...args], { cwd: project });
git("init", "-q");
writeFileSync(join(project, "math.js"), "export function add(a, b) {\n  return a + b;\n}\n");
git("add", "math.js", ".claude");
git("commit", "-q", "-m", "Add add");
writeFileSync(join(project, "math.js"), "export function add(a, b) {\n  return a - b;\n}\n");
const stub = join(root, "agenc-stub");
writeFileSync(stub, "#!/bin/sh\necho 'AgenC Core is not part of this test' >&2\nexit 1\n");
chmodSync(stub, 0o755);

const log = [];
const note = (line) => { const l = `${new Date().toISOString()} ${line}`; log.push(l); console.log(l); };
const env = {
  HOME: home, USER: process.env.USER, LOGNAME: process.env.USER, SHELL: "/bin/bash", LANG: "C.UTF-8", PATH: process.env.SLASH_PATH,
  XDG_RUNTIME_DIR: join(root, "xdg"), AGENC_HOME: join(root, "agenc-home"), AGENC_BIN: stub, DISABLE_AUTOUPDATER: "1",
  AGENC_DESKTOP_OUTSIDE_AGENTS: "1", AGENC_DESKTOP_TIMELINE: "1",
  ELECTRON_DISABLE_SANDBOX: "1", ELECTRON_OZONE_PLATFORM_HINT: "headless",
};
const electron = join(repo, "node_modules", "electron", "dist", "electron");
const child = spawn(electron, [repo, "--no-sandbox", "--use-mock-keychain", "--ozone-platform=headless", "--disable-gpu",
  `--user-data-dir=${join(root, "userdata")}`, `--remote-debugging-port=${port}`, "--window-size=1280,900"],
  { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
note(`electron pid ${child.pid}, run ${root}`);
let mainLog = "";
child.stdout.on("data", d => { mainLog = (mainLog + d).slice(-60000); });
child.stderr.on("data", d => { mainLog = (mainLog + d).slice(-60000); });
const exited = new Promise(resolve => child.once("exit", resolve));

const results = { agents: {} };
let cdp;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function shot(name) {
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(captures, `${name}.png`), Buffer.from(data, "base64"));
  note(`capture ${name}.png`);
}
async function theme(name) {
  await cdp.evaluate(`const r = document.documentElement; r.classList.toggle("theme-dark", ${JSON.stringify(name !== "light")});
    r.classList.toggle("theme-glass", ${JSON.stringify(name === "glass")}); return true;`);
  await sleep(400);
}
/** The composer holds exactly `text`, typed as a person types it. */
async function typeText(text) {
  await cdp.evaluate(`const t = document.querySelector(".composer textarea"); t.focus(); t.select(); return true;`);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  if (text) await cdp.send("Input.insertText", { text });
  await sleep(250);
}
async function key(name, code) {
  for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
  await sleep(250);
}
/** What the composer's menu shows now. */
const menu = () => cdp.evaluate(`const menu = document.querySelector(".composer-mention-menu");
  const rows = [...(menu?.querySelectorAll("[role=option]") ?? [])];
  return { open: !!menu, expanded: document.querySelector(".composer textarea")?.getAttribute("aria-expanded") ?? null,
    note: menu?.querySelector("[role=status]")?.textContent ?? null,
    rows: rows.map(row => ({ name: row.querySelector(".composer-catalog-label")?.textContent ?? row.innerText,
      description: row.querySelector(".composer-mention-menu-kind")?.textContent ?? null })),
    value: document.querySelector(".composer textarea")?.value ?? null,
    ghost: document.querySelector(".composer-mention-ghost")?.textContent ?? null };`);
const chatId = (harness) => cdp.evaluate(`return (await window.agenc.outsideChats()).filter(c => c.harness === ${JSON.stringify(harness)}).map(c => c.sessionId).at(-1) ?? null;`);
const turns = (sid) => cdp.evaluate(`return (await window.agenc.outsideChatTurns(${JSON.stringify(sid)})).map(t => ({ end: t.end ?? null,
  answer: t.parts.filter(p => p.type === "message" && p.role === "agent").map(p => p.text).join("\\n").slice(0, 600) }));`);

/** Sends `text` as a person would and waits for the turn it starts to end, answering an ask with Allow once. */
async function run(sid, text, ms = 240000) {
  const before = (await turns(sid)).length;
  await typeText(text);
  await key("Enter", 13);
  const started = Date.now();
  let allowed = 0;
  for (;;) {
    const all = await turns(sid);
    if (all.length > before && all.at(-1).end !== null) return { ...all.at(-1), allowed, seconds: Math.round((Date.now() - started) / 1000) };
    const pressed = await cdp.evaluate(`const b = [...document.querySelectorAll("button")].find(x => x.innerText.trim() === "Allow once"); b?.click(); return !!b;`);
    if (pressed) { allowed += 1; note(`allowed once in "${text}"`); }
    if (Date.now() - started > ms) throw new Error(`the turn for "${text}" did not end`);
    await sleep(800);
  }
}

async function openAnyway() {
  const t0 = Date.now();
  while (Date.now() - t0 < 25000) {
    const pressed = await cdp.evaluate(`const b = [...document.querySelectorAll("button")].find(x => x.innerText.trim().toLowerCase() === "open anyway"); b?.click(); return !!b || !!document.querySelector(".composer textarea");`);
    if (pressed) { await sleep(800); return; }
    await sleep(800);
  }
}

/** The chat's one picker: the pill, its Agent row, the agent by name. */
async function pickAgent(label) {
  await cdp.waitFor(`const b = document.querySelector(".agent-pill") ?? document.querySelector(".mep-pill"); b?.click(); return !!b;`, "the model pill", 30000);
  if (!await cdp.evaluate(`return !!document.querySelector(".agent-menu");`)) {
    await cdp.waitFor(`const r = [...document.querySelectorAll(".mep-row")].find(el => el.querySelector(".mep-row-label")?.textContent === "Agent"); const b = r?.querySelector("button"); b?.click(); return !!b;`, "the Agent row", 15000);
  }
  await cdp.waitFor(`const r = [...document.querySelectorAll(".agent-sub-item,.agent-row")].find(b => (b.querySelector(".agent-row-name")?.textContent ?? b.textContent).trim() === ${JSON.stringify(label)} && !b.disabled); r?.click(); return !!r;`, `the agent ${label}`, 30000);
  await cdp.waitFor(`return !!document.querySelector(".outside-model-pill") || !!document.querySelector(".outside-open-cli");`, `a chat with ${label}`, 30000);
  await sleep(500);
  await cdp.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); return true;`);
  await sleep(300);
}

/** The menu for "/" in three themes, kept in results. */
async function menuShots(key) {
  await typeText("/");
  const state = await cdp.waitFor(`return document.querySelector(".composer-mention-menu") ? true : null;`, `${key}'s menu`, 60000).then(menu);
  for (const name of ["light", "dark", "glass"]) { await theme(name); await shot(`${key}-menu-${name}`); }
  await theme("light");
  return state;
}

const LABEL = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode", gemini: "Gemini CLI", grok: "Grok Build", pi: "Pi",
  antigravity: "Antigravity CLI", hermes: "Hermes Agent" };
const HARNESS = { claude: "claude-code", codex: "codex", opencode: "opencode", gemini: "gemini", grok: "grok", pi: "pi",
  antigravity: "antigravity", hermes: "hermes" };
const PICK = { claude: { model: "haiku", effort: "low" }, codex: { model: "gpt-6-luna", effort: "low" } };

try {
  cdp = await connect(port, { timeoutMs: 30000 });
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.waitFor(`return !!document.querySelector("#root")?.children.length && !!window.agenc;`, "the app", 30000);
  await cdp.evaluate(`localStorage.setItem("agenc-desktop:last-cwd", ${JSON.stringify(project)}); localStorage.setItem("agenc-desktop:default-project-mode", "project"); location.reload(); return true;`);
  await sleep(1500);
  await openAnyway();
  await cdp.waitFor(`return !!document.querySelector(".composer textarea");`, "the composer", 20000);
  for (const agent of agents) {
    const r = results.agents[agent] = {};
    await pickAgent(LABEL[agent]);
    const sid = await cdp.waitFor(`return (await window.agenc.outsideChats()).filter(c => c.harness === ${JSON.stringify(HARNESS[agent])}).map(c => c.sessionId).at(-1) ?? null;`, `the ${agent} chat`, 20000);
    r.sessionId = sid;
    if (PICK[agent]) r.pick = await cdp.evaluate(`return await window.agenc.outsideChatPick(${JSON.stringify(sid)}, ${JSON.stringify(PICK[agent])});`);
    note(`${agent}: chat ${sid}`);
    if (agent === "claude") {
      // Before the first turn Claude Code has not said its list: the menu says nothing.
      await typeText("/");
      await sleep(2500);
      r.beforeFirstTurn = await menu();
      await shot("claude-00-slash-before-first-turn");
      r.context = await run(sid, "/context");
      await shot("claude-01-context-answer");
      r.menu = await menuShots("claude-02");
      await typeText("/gre");
      await key("Enter", 13);
      r.greetPicked = await menu();
      await shot("claude-03-greet-hint");
      r.greet = await run(sid, "/greet Ada");
      await shot("claude-04-greet-answer");
      r.compact = await run(sid, "/compact");
      await shot("claude-05-compact-answer");
    } else if (agent === "codex") {
      r.menu = await menuShots("codex-01");
      r.review = await run(sid, "/review");
      await shot("codex-02-review-answer");
      r.compact = await run(sid, "/compact");
      await shot("codex-03-compact-answer");
      r.after = await menuShots("codex-04");
    } else {
      // An ACP agent lists its commands once its session is open (a signed-out one never opens one); Pi as it starts.
      await typeText("/");
      r.menu = await cdp.waitFor(`return document.querySelector(".composer-mention-menu") ? true : null;`, `${agent}'s menu`, 25000).then(menu, async () => menu());
      for (const name of ["light", "dark", "glass"]) { await theme(name); await shot(`${agent}-menu-${name}`); }
      await theme("light");
    }
    await typeText("");
    note(`${agent}: ${JSON.stringify(r).slice(0, 1500)}`);
  }
  results.ok = true;
} catch (error) {
  results.ok = false;
  results.error = String(error?.stack ?? error);
  note(`failed: ${results.error}`);
  if (cdp) await shot("failure").catch(() => undefined);
} finally {
  writeFileSync(join(captures, "slash-result.json"), JSON.stringify(results, null, 2));
  writeFileSync(join(captures, "slash-steps.log"), log.join("\n") + "\n");
  writeFileSync(join(captures, "slash-main.log"), mainLog.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "user@example.com"));
  if (cdp) { await cdp.evaluate(`window.agenc.windowControl("close");`).catch(() => {}); cdp.close(); }
  await Promise.race([exited, sleep(3000)]);
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  await Promise.race([exited, sleep(3000)]);
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  await exited;
  note(`stopped electron ${child.pid}`);
  writeFileSync(join(captures, "slash-steps.log"), log.join("\n") + "\n");
  process.exitCode = results.ok ? 0 : 1;
}
