// Headless end to end of delegation (feat/parity-delegate). The real built app (out/), its own Core daemon in a
// private AGENC_HOME, the parent chat on DeepSeek Flash at low effort through a local recording proxy that alone holds
// the key, and the stub wallet (practice money, no key, no money). The parent hands a small job to Claude Code on
// haiku with market_delegate; the delegation ask shows in the parent turn and is approved; the child's asks stack on
// the parent and are allowed once; the job card shows the state, spend and result; the result and the child's
// worktree changes come back to the parent turn; "Bring in" puts the changes in the project, uncommitted.
// Every view in light, dark and glass.
//
//   npx electron-vite build
//   E2E_ROOT=<private folder> E2E_AGENC_BIN=<runtime>/node_modules/@tetsuo-ai/runtime/bin/agenc E2E_PROXY_URL=http://127.0.0.1:<port>/v1 \
//     node scripts/delegation-e2e/drive-delegate.mjs "$PWD" <captures dir> [label]
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect } from "../timeline-e2e/cdp.mjs";

const [repo, captures, label = "delegate"] = process.argv.slice(2);
if (!process.env.E2E_ROOT || !process.env.E2E_AGENC_BIN || !process.env.E2E_PROXY_URL) {
  throw new Error("E2E_ROOT, E2E_AGENC_BIN and E2E_PROXY_URL are required");
}
const themes = ["light", "dark", "glass"];
mkdirSync(captures, { recursive: true });
process.umask(0o077);
const root = mkdtempSync(join(resolve(process.env.E2E_ROOT), `dlg-${label}-`));
const home = join(root, "agenc-home");
mkdirSync(home, { mode: 0o700 });
writeFileSync(join(home, "config.toml"),
  'config_version = 2\nmodel = "deepseek-flash"\nmodel_provider = "deepseek"\nreasoning_effort = "low"\nmax_output_tokens = 2048\n');
const userData = join(root, "userdata");
mkdirSync(join(userData, "wallet"), { recursive: true, mode: 0o700 });
writeFileSync(join(userData, "first-run.json"), JSON.stringify({ schemaVersion: 1, status: "completed", completedAt: new Date().toISOString(), source: "onboarding" }));
// Practice money: the stub wallet says "sandbox".
writeFileSync(join(userData, "wallet", "desktop.json"), JSON.stringify({ network: "sandbox" }) + "\n");
const project = join(root, "math-project");
mkdirSync(join(project, "src"), { recursive: true });
writeFileSync(join(project, "README.md"), "# math\n\nA tiny library with one function, add.\n");
writeFileSync(join(project, "src", "math.js"), "export function add(a, b) {\n  return a - b;\n}\n");
writeFileSync(join(project, "src", "math.test.js"), "import { add } from './math.js';\nif (add(2, 3) !== 5) throw new Error('add is wrong');\nconsole.log('ok');\n");
writeFileSync(join(project, "package.json"), JSON.stringify({ name: "math", version: "1.0.0", type: "module" }, null, 2) + "\n");
const git = (...args) => execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", "-c", "init.defaultBranch=main", ...args], { cwd: project, encoding: "utf8" });
git("init", "-q");
git("add", ".");
git("commit", "-q", "-m", "Start the math library");

const log = [];
const note = (line) => { const l = `${new Date().toISOString()} ${line}`; log.push(l); console.log(l); };
const record = join(root, "turn-record.jsonl");
const runtimeNode = join(process.env.E2E_AGENC_BIN.split("/node_modules/")[0], "node_modules", ".agenc-node", "bin");
const env = {
  HOME: process.env.HOME, USER: process.env.USER, LOGNAME: process.env.USER, SHELL: "/bin/bash", LANG: "en_US.UTF-8",
  // Claude Code is the person's own, signed in on this PC.
  PATH: `${process.env.HOME}/.local/bin:${runtimeNode}:/usr/local/bin:/usr/bin:/bin`,
  AGENC_HOME: home, AGENC_BIN: process.env.E2E_AGENC_BIN,
  DEEPSEEK_API_KEY: "via-recorder", DEEPSEEK_BASE_URL: process.env.E2E_PROXY_URL,
  ELECTRON_DISABLE_SANDBOX: "1", ELECTRON_OZONE_PLATFORM_HINT: "headless",
  AGENC_DESKTOP_TURN_RECORD: record,
  AGENC_DESKTOP_TIMELINE: "1", AGENC_DESKTOP_OUTSIDE_AGENTS: "1",
  AGENC_WALLET_SERVICE: join(repo, "scripts", "delegation-e2e", "stub-wallet.cjs"),
  STUB_WALLET_BUDGET_CENTS: "0",
};
const electron = join(repo, "node_modules", "electron", "dist", "electron");
let child;
let cdp;
let mainLog = "";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch() {
  const port = 9400 + Math.floor(Math.random() * 400);
  child = spawn(electron, [repo, `--user-data-dir=${userData}`, `--remote-debugging-port=${port}`, "--window-size=1360,1000", "--use-mock-keychain"],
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

const results = { label, bin: process.env.E2E_AGENC_BIN.split(process.env.HOME).join("~") };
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
async function threeThemes(name, selector) {
  for (const t of themes) {
    await theme(t);
    if (selector) await cdp.evaluate(`const el = ${selector}; el?.scrollIntoView({ block: "center" }); return !!el;`);
    await sleep(200);
    await shot(`${name}-${t}`);
  }
  await theme("light");
}
const click = (selector) => cdp.evaluate(`const el = ${selector}; el?.click(); return !!el;`);
async function typeText(text) {
  await cdp.evaluate(`document.querySelector(".composer textarea").focus(); return true;`);
  await cdp.send("Input.insertText", { text });
  await sleep(300);
}
async function key(name, code = name, vk = 0) {
  for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await sleep(200);
}

const JOB = "In src/math.js, the function add subtracts instead of adding. Fix it so add returns a + b. Change no other file.";
const PROMPT = "Call the market_delegate tool exactly once with agent \"claude-code\", model \"haiku\", max_price_usd 0.5, wait true, " +
  `and job ${JSON.stringify(JOB)} ` +
  "Do not edit any file yourself. When the tool returns, answer in one short sentence: what the job delivered and which files it changed.";

const jobFacts = `return [...document.querySelectorAll(".tl-job")].map(j => ({ id: j.dataset.jobId, state: j.dataset.jobState,
  inTranscript: !!j.closest(".transcript"), text: j.innerText.replace(/\\n+/g, " | ").slice(0, 900) }));`;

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
  await typeText(PROMPT);
  await key("Enter", "Enter", 13);
  const started = Date.now();
  await cdp.waitFor(`return !!document.querySelector(".composer [title='Stop turn']");`, "the turn to start", 30000).catch((e) => note(`start wait: ${e.message}`));
  results.asks = [];
  const shots = new Set();
  while (Date.now() - started < 600000) {
    const state = await cdp.evaluate(`return {
      busy: !!document.querySelector(".composer [title='Stop turn']"),
      delegationAsk: !!document.querySelector(".tl-ask[data-ask-state='pending'] .tl-job-ask"),
      allow: !!document.querySelector(".tl-ask[data-ask-state='pending'] .permission-decision.primary:not(:disabled)"),
      sheet: !!document.querySelector(".perm-sheet .permission-decision.primary:not(:disabled)"),
      jobs: [...document.querySelectorAll(".tl-job")].map(j => j.dataset.jobState),
    };`);
    if (state.delegationAsk) {
      const facts = await cdp.evaluate(`const c = document.querySelector(".tl-ask[data-ask-state='pending']");
        return { inTranscript: !!c.closest(".transcript"), label: c.querySelector(".tl-ask-label")?.innerText, text: c.innerText.replace(/\\n+/g, " | ") };`);
      note(`delegation ask: ${JSON.stringify(facts)}`);
      results.asks.push({ kind: "delegation", ...facts });
      await threeThemes("01-delegation-ask-in-turn", `document.querySelector(".tl-ask[data-ask-state='pending']")`);
      await click(`document.querySelector(".tl-ask[data-ask-state='pending'] .market-button-primary")`);
      await sleep(1500);
      continue;
    }
    if (state.allow || state.sheet) {
      const facts = await cdp.evaluate(`const b = document.querySelector(".tl-ask[data-ask-state='pending'] .permission-decision.primary:not(:disabled)") ?? document.querySelector(".perm-sheet .permission-decision.primary:not(:disabled)");
        const c = b.closest(".tl-ask") ?? b.closest(".perm-sheet");
        return { inTranscript: !!c.closest(".transcript"), title: c.querySelector("h2, .tl-ask-label")?.innerText ?? null, text: c.innerText.replace(/\\n+/g, " | ").slice(0, 400) };`);
      const fromChild = /Sub-agent .* job/.test(facts.text);
      note(`${fromChild ? "child" : "core"} ask: ${JSON.stringify(facts)}`);
      results.asks.push({ kind: fromChild ? "child" : "core", ...facts });
      if (fromChild && !shots.has("child-ask")) { shots.add("child-ask"); await threeThemes("03-child-ask-on-parent", `document.querySelector(".tl-ask[data-ask-state='pending']") ?? document.querySelector(".perm-sheet")`); }
      await click(`document.querySelector(".tl-ask[data-ask-state='pending'] .permission-decision.primary:not(:disabled)") ?? document.querySelector(".perm-sheet .permission-decision.primary:not(:disabled)")`);
      await sleep(1200);
      continue;
    }
    if (state.jobs.includes("working") && !shots.has("working")) {
      shots.add("working");
      results.working = await cdp.evaluate(jobFacts);
      note(`working: ${JSON.stringify(results.working)}`);
      await threeThemes("02-job-working", `document.querySelector(".tl-job")`);
    }
    if (!state.busy && Date.now() - started > 5000) break;
    await sleep(500);
  }
  results.seconds = Math.round((Date.now() - started) / 1000);
  await sleep(2500);
  results.jobs = await cdp.evaluate(jobFacts);
  note(`jobs after the turn: ${JSON.stringify(results.jobs)}`);
  results.answer = await cdp.evaluate(`return [...document.querySelectorAll(".msg-assistant")].map(m => m.innerText).at(-1) ?? null;`);
  note(`answer: ${JSON.stringify(results.answer)}`);
  results.store = await cdp.evaluate(`return window.agenc.delegationJobs().then(list => list.map(j => ({ id: j.id, state: j.state, agent: j.agent, spend: j.spend,
    files: j.result?.files ?? null, result: j.result?.text ?? null, branch: j.branch, parentCallId: j.parentCallId, parentTurnId: j.parentTurnId, child: j.childSessionId })));`);
  note(`store: ${JSON.stringify(results.store)}`);
  results.projectBefore = readFileSync(join(project, "src", "math.js"), "utf8");
  await threeThemes("04-job-delivered", `document.querySelector(".tl-job")`);
  await click(`document.querySelector(".tl-job .tl-file")`);
  await sleep(800);
  await threeThemes("05-job-changes-diff", `document.querySelector(".tl-job .tl-diff") ?? document.querySelector(".tl-job")`);
  results.bringIn = await click(`[...document.querySelectorAll(".tl-job .tl-job-button")].find(b => b.innerText === "Bring in")`);
  await sleep(2500);
  results.projectAfter = readFileSync(join(project, "src", "math.js"), "utf8");
  results.gitStatus = git("status", "--porcelain");
  results.commits = git("log", "--oneline").trim().split("\n").length;
  results.afterBringIn = await cdp.evaluate(jobFacts);
  note(`after bring in: ${JSON.stringify({ file: results.projectAfter, status: results.gitStatus, commits: results.commits })}`);
  await threeThemes("06-brought-in", `document.querySelector(".tl-job")`);
  results.opened = await click(`[...document.querySelectorAll(".tl-job .tl-job-button")].find(b => b.innerText === "Open")`);
  await sleep(3000);
  results.sidebar = await cdp.evaluate(`return document.querySelector(".side-scroll")?.innerText.replace(/\\n+/g, " | ") ?? null;`);
  note(`sidebar: ${JSON.stringify(results.sidebar)}`);
  results.childChat = await cdp.evaluate(`return { messages: [...document.querySelectorAll(".msg-assistant, .msg-user")].map(m => m.innerText.slice(0, 200)) };`);
  note(`child chat: ${JSON.stringify(results.childChat)}`);
  await threeThemes("07-child-chat", null);
  // Cancel: back in the parent chat, a second job started without waiting, stopped from its card.
  await click(`[...document.querySelectorAll(".side-scroll [class*='row'], .side-scroll button, .side-scroll a")].find(r => /Call the market_delegate tool/.test(r.innerText))`);
  await sleep(2500);
  await typeText("Call the market_delegate tool exactly once with agent \"claude-code\", model \"haiku\", max_price_usd 0.5, wait false, " +
    "and job \"Write a 2000 word essay about the history of addition into notes/essay.md.\" Then answer with only the job id.");
  await key("Enter", "Enter", 13);
  const second = Date.now();
  while (Date.now() - second < 240000) {
    const s2 = await cdp.evaluate(`return { ask: !!document.querySelector(".tl-ask[data-ask-state='pending'] .tl-job-ask"),
      core: !!document.querySelector(".tl-ask[data-ask-state='pending'] .permission-decision.primary:not(:disabled)") && !document.querySelector(".tl-ask[data-ask-state='pending']")?.innerText.includes("Sub-agent"),
      working: [...document.querySelectorAll(".tl-job")].filter(j => j.dataset.jobState === "working").length };`);
    if (s2.ask) { await click(`document.querySelector(".tl-ask[data-ask-state='pending'] .market-button-primary")`); await sleep(1200); continue; }
    if (s2.core) { await click(`document.querySelector(".tl-ask[data-ask-state='pending'] .permission-decision.primary:not(:disabled)")`); await sleep(1200); continue; }
    if (s2.working > 0) break;
    await sleep(500);
  }
  await sleep(2000);
  await threeThemes("08-second-job-working", `[...document.querySelectorAll(".tl-job")].find(j => j.dataset.jobState === "working")`);
  results.cancelClicked = await click(`[...document.querySelectorAll(".tl-job")].find(j => j.dataset.jobState === "working")?.querySelector(".tl-job-actions button:nth-child(2)")`);
  await cdp.waitFor(`return [...document.querySelectorAll(".tl-job")].some(j => j.dataset.jobState === "cancelled");`, "the job to read cancelled", 30000).catch((e) => note(`cancel wait: ${e.message}`));
  await sleep(1500);
  results.afterCancel = await cdp.evaluate(jobFacts);
  note(`after cancel: ${JSON.stringify(results.afterCancel)}`);
  await threeThemes("09-job-cancelled", `[...document.querySelectorAll(".tl-job")].find(j => j.dataset.jobState === "cancelled")`);
  results.cancelStore = await cdp.evaluate(`return window.agenc.delegationJobs().then(list => list.map(j => ({ id: j.id, state: j.state, child: j.childSessionId })));`);
  await cdp.waitFor(`return !document.querySelector(".composer [title='Stop turn']");`, "the parent turn to end", 120000).catch((e) => note(`parent end: ${e.message}`));
  await sleep(2000);
  try { results.worktreesLeft = readdirSync(join(root, "userdata-jobs", "worktrees")); } catch { results.worktreesLeft = []; }
  results.branches = git("branch", "--format=%(refname:short)").trim().split("\n");
  note(`worktrees left: ${JSON.stringify(results.worktreesLeft)}, branches: ${JSON.stringify(results.branches)}`);
  results.emDash = await cdp.evaluate(`return document.body.innerText.includes("\\u2014");`);
  results.ok = results.store?.[0]?.state === "delivered" && results.projectAfter.includes("a + b") &&
    (results.cancelStore ?? []).some(j => j.state === "cancelled");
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
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      if (readFileSync(`/proc/${pid}/environ`, "latin1").split("\0").includes(`AGENC_HOME=${home}`)) process.kill(Number(pid), "SIGTERM");
    } catch {}
  }
  await sleep(1500);
  if (process.env.E2E_KEEP !== "1") rmSync(root, { recursive: true, force: true });
}
