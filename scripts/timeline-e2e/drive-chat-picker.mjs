// Run against a built Desktop checkout with a signed-in Claude Code and Codex:
// E2E_ROOT=<private output dir> E2E_AGENC_BIN=<Core launcher> E2E_PROXY_URL=<local recorder URL>
// node scripts/timeline-e2e/drive-chat-picker.mjs <built repo> [before|after]
// The before mode records failed checks on the audited build, where transfers discard history.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect } from "./cdp.mjs";
import { chooseOption } from "../outside-chat-e2e/picker.mjs";
const { E2E_ROOT, E2E_AGENC_BIN, E2E_PROXY_URL } = process.env;
if (!E2E_ROOT || !E2E_AGENC_BIN || !E2E_PROXY_URL)
  throw new Error("Set E2E_ROOT, E2E_AGENC_BIN and E2E_PROXY_URL.");
const job = resolve(E2E_ROOT), repo = resolve(process.argv[2] ?? "."), comparison = process.argv[3] === "before";
process.umask(0o077);
const root = mkdtempSync(join(job, "app-")), project = join(root, "garden"), home = join(root, "core"), data = join(root, "profile");
for (const dir of [home, project, data])
  mkdirSync(dir);
const bin = resolve(E2E_AGENC_BIN);
const env = { HOME: process.env.HOME, USER: process.env.USER, LOGNAME: process.env.USER, SHELL: "/bin/bash", LANG: "en_US.UTF-8",
  PATH: bin.split("/node_modules/")[0] + "/node_modules/.agenc-node/bin:" + process.env.PATH,
  AGENC_HOME: home, AGENC_BIN: bin, DEEPSEEK_API_KEY: "via-recorder", DEEPSEEK_BASE_URL: E2E_PROXY_URL,
  AGENC_DESKTOP_TIMELINE: "1", AGENC_DESKTOP_OUTSIDE_AGENTS: "1", ELECTRON_DISABLE_SANDBOX: "1", ELECTRON_OZONE_PLATFORM_HINT: "headless" };
writeFileSync(join(home, "config.toml"), 'config_version = 2\nmodel = "deepseek-flash"\nmodel_provider = "deepseek"\nreasoning_effort = "low"\nmax_output_tokens = 512\n');
writeFileSync(join(data, "first-run.json"), JSON.stringify({ schemaVersion: 1, status: "completed", completedAt: new Date().toISOString(), source: "onboarding" }));
execFileSync("git", ["init", "-q", project]);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let c, app;
const results = {};
const active = 'document.querySelector(".session-item.active")?.dataset.sessionId';
const pill = 'document.querySelector(".composer .mep-pill:not(.agent-pill)")';
const name = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
const read = expr => c.evaluate('return ' + expr);
const wait = (expr, label, time = 30000) => c.waitFor('return Boolean(' + expr + ')', label, time);
const click = async (expr) => { assert(await c.evaluate('const el=' + expr + ';el?.click();return !!el;'), expr); await sleep(250); };
const selectText = (selector, text) => '[...document.querySelectorAll(' + JSON.stringify(selector) + ')].find(el=>el.innerText.trim().toLowerCase().includes(' + JSON.stringify(text.toLowerCase()) + '))';
const close = async () => {
  if (await read('!!document.querySelector(".mep-menu")')) await click(pill);
  else await c.evaluate('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));');
  await sleep(260);
};
async function menu(row) {
  await close();
  await click(pill);
  await wait(selectText(".mep-row-main", row), row);
  await click(selectText(".mep-row-main", row));
  await sleep(250);
}
async function pickAgent(agent) {
  await menu("Agent");
  const el = selectText(".agent-sub-item", agent);
  await wait(el, agent);
  await click(el);
  await wait('!document.querySelector(".mep-menu")', "agent switch");
  await sleep(700);
}
async function pickModel(model) {
  await menu("Model");
  const el = selectText(".mep-sub-item", model);
  await wait(el, model);
  await click(el);
  await sleep(600);
}
async function send(text) {
  await c.evaluate('document.querySelector(".composer textarea").focus();return true;');
  await c.send("Input.insertText", { text });
  await sleep(100);
  for (const type of ["keyDown", "keyUp"])
    await c.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
}
async function launch() {
  const port = 20000 + Math.floor(Math.random() * 25000);
  app = spawn(join(repo, "node_modules/electron/dist/electron"), [repo, "--no-sandbox", "--use-mock-keychain", "--window-size=1440,900", "--user-data-dir=" + data, "--remote-debugging-port=" + port], { env, stdio: "ignore" });
  c = await connect(port, { timeoutMs: 45000 });
  await wait('document.querySelector(".composer")', "composer", 45000);
}
async function quit() {
  c?.close();
  if (!app || app.exitCode !== null) return;
  app.kill("SIGTERM");
  for (let i = 0; i < 30 && app.exitCode === null && app.signalCode === null; i++) await sleep(100);
}
async function shots(key, setup) {
  for (const [width, height] of [[1440, 900], [1024, 700]]) {
    await c.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    if (setup)
      await setup();
    if (comparison)
      continue;
    for (const theme of ["light", "dark", "glass"]) {
      await c.evaluate('const r=document.documentElement;r.classList.toggle("theme-dark",' + (theme !== "light") + ');r.classList.toggle("theme-glass",' + (theme === "glass") + ');return true;');
      await sleep(280);
      const path = join(job, "captures", key);
      mkdirSync(path, { recursive: true });
      const image = await c.send("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(path, `after-${width}-${theme}.png`), Buffer.from(image.data, "base64"));
    }
  }
  await c.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
}
async function check(id, ok, facts) {
  results[id] = { pass: Boolean(ok), facts };
  console.log(id, JSON.stringify(results[id]));
}
try {
  await launch();
  await c.evaluate('for(const [k,v] of Object.entries(' + JSON.stringify({ "last-cwd": project, "default-project-mode": "project", "last-provider": "deepseek", "default-model": "deepseek-flash", "app-theme": "light", "theme-glass": "false" }) + '))localStorage.setItem("agenc-desktop:"+k,v);location.reload();return true;');
  await sleep(2800);
  await wait('(await window.agenc.getState()).status==="connected"', "private Core", 60000);
  await wait(pill, "Core pill");
  await sleep(2000);
  const rest = await read(pill + '.getBoundingClientRect().width');
  await shots("37-agent-list", () => menu("Agent"));
  const width = await read(pill + '.getBoundingClientRect().width');
  const menuWidth = await read(name(".mep-menu") + '.getBoundingClientRect().width');
  const toggles = await read('[...document.querySelectorAll(".agent-recipient-toggle")].map(b=>[b.textContent,b.disabled])');
  await check(37, width >= rest && Math.abs(menuWidth - width) < 2 && toggles.length === 0, { rest, width, menuWidth, toggles });
  await shots("36-core-models", () => menu("Model"));
  const modal = await read('!!document.querySelector(".mep-all-models")');
  const clips = await read('[...document.querySelectorAll(".mep-row-value")].some(e=>e.scrollWidth>e.clientWidth+1)');
  let searchWorks = false;
  if (!comparison) {
    await close();
    await click(name(".search-button"));
    await wait(name(".search-box input"), "existing search");
    await c.send("Input.insertText", { text: "DeepSeek" });
    await sleep(250);
    searchWorks = await read('[...document.querySelectorAll(".search-results .search-title")].some(el=>el.innerText.includes("Pro"))');
    await close();
    await menu("Model");
  }
  await check(36, !modal && !clips && (comparison || searchWorks), { modal, clips, searchWorks, labels: await read('[...document.querySelectorAll(".mep-sub-item")].map(e=>e.innerText)') });
  await close();
  await click(name(".permission-trigger"));
  await click(selectText(".permission-options button", "plan"));
  await send("The flower for this conversation is LARKSPUR. Reply exactly READY.");
  await wait(active, "first session", 60000);
  const a = await read(active);
  await wait('([...document.querySelectorAll(".msg-assistant")].some(el=>el.innerText.trim().length>0)&&!document.querySelector(".composer [title=\'Stop turn\']")) || document.querySelector(".tl-ask button:not(:disabled),.permission-decision:not(:disabled)")', "Core answer or plan decision", 100000);
  if (await read('!!document.querySelector(".composer [title=\'Stop turn\']")')) {
    await click(name(".composer [title='Stop turn']"));
    await wait('!document.querySelector(".composer [title=\'Stop turn\']")', "stopped");
  }
  await sleep(700);
  const modeA = await read(name(".permission-trigger") + '.innerText');
  const reportedMode = await read('(await window.agenc.getState()).sessions.find(s=>s.sessionId===' + JSON.stringify(a) + ')?.permissionMode');
  await shots("21-first-turn");
  await pickModel("pro");
  await wait(pill + '.innerText.toLowerCase().includes("pro")', "chat A on Pro");
  await click(name(".side-primary-new-session"));
  await sleep(350);
  const homeModel = await read(pill + '.innerText');
  const homeMode = await read(name(".permission-trigger") + '.innerText');
  if (!/flash/i.test(homeModel))
    await pickModel("flash");
  await send("Reply exactly READY.");
  await wait('(' + active + ')&&(' + active + ')!== ' + JSON.stringify(a), "chat B");
  await wait('!document.querySelector(".composer [title=\'Stop turn\']")', "chat B done", 90000);
  await sleep(900);
  const bModel = await read(pill + '.innerText');
  await shots("03-new-chat-default");
  await click(name(".side-primary-new-session"));
  await pickModel("pro");
  const globalAfterDraft = await read('localStorage.getItem("agenc-desktop:default-model")');
  await click(name(".side-primary-new-session"));
  await sleep(250);
  await check(3, /flash/i.test(homeModel) && /flash/i.test(bModel) && globalAfterDraft === "deepseek-flash" && /flash/i.test(await read(pill + '.innerText')), { homeModel, bModel, globalAfterDraft });
  if (comparison && globalAfterDraft !== "deepseek-flash")
    await pickModel("flash");
  await check(21, /plan/i.test(modeA) && /ask/i.test(homeMode) && reportedMode === "plan", { modeA, homeMode, reportedMode });
  await click(name('.session-item[data-session-id="' + a + '"] .session-item-main'));
  await sleep(600);
  await pickAgent("Claude Code");
  const claude = await read(active);
  const history = await read(name(".transcript") + '.innerText');
  await shots("01-agent-transfer");
  await menu("Model");
  await wait(selectText(".mep-sub-item", "haiku"), "Claude catalog");
  const catalog = await read('[...document.querySelectorAll(".mep-sub-item")].map(e=>e.innerText)');
  await check(35, !await read('!!document.querySelector(".mep-sub-note")') && catalog.indexOf("haiku 5.5") < catalog.indexOf("haiku 4.5"), catalog);
  await shots("35-claude-models", () => menu("Model"));
  await close();
  const defaultClaude = await read(pill + '.innerText');
  // A new Claude chat runs the CLI's own setting: the pill names it as the list's default row does.
  const ownDefault = (catalog.find(text => text.startsWith("default · ")) ?? "").slice("default · ".length).trim();
  await chooseOption(c, "model", "haiku 5.5");
  await chooseOption(c, "effort", "low");
  const choice = await read(pill + '.innerText');
  await shots("38-claude-pick");
  const claudeControls = await read('({permission:document.querySelector(".permission-trigger")?.innerText, coreDetail:!!document.querySelector(".response-detail-trigger"), composerCli:!!document.querySelector(".composer .outside-open-cli")})');
  await shots("39-outside-controls");
  await send("What was the codeword from earlier in this chat? Reply with just the codeword.");
  await wait('document.querySelector(".msg-user-text:last-of-type") && [...document.querySelectorAll(".msg-user-text")].some(el=>el.innerText.includes("codeword from earlier")) && [...document.querySelectorAll(".msg-assistant")].length > ' + (comparison ? 0 : 1) + ' && !document.querySelector(".composer [title=\'Stop turn\']")', "Claude recall", 120000);
  await sleep(1000);
  const answer = await read(name(".transcript") + '.innerText');
  const headerCli = await read('!!document.querySelector("button[aria-label=\'Open in Claude Code\']:not(:disabled)")');
  await check("39-claude", claudeControls.permission && !claudeControls.coreDetail && !claudeControls.composerCli && headerCli, { ...claudeControls, headerCli });
  await check(1, history.includes("The flower for this conversation") && answer.split("codeword from earlier").at(-1).includes("LARKSPUR"), { history, reply: answer.slice(-260) });
  await quit();
  await launch();
  await click(name('.session-item[data-session-id="' + claude + '"] .session-item-main'));
  await sleep(400);
  await click(pill);
  const usage = await read('Array.from(document.querySelectorAll(".mep-row-label")).some(e=>e.textContent==="Usage")');
  await check(64, usage, { usage });
  // The Usage row only informs (no list without a reset to use): the open menu shows it.
  if (usage) await shots("64-restart-usage", async () => { await close(); await click(pill); await sleep(250); });
  await close();
  await click(name(".side-primary-new-session"));
  await pickAgent("Codex");
  await sleep(2300);
  const codexName = await read(pill + '.innerText');
  const empty = await read(name(".transcript") + '.innerText');
  await check(38, ownDefault.length > 0 && defaultClaude.includes(ownDefault) && /haiku/i.test(choice) && !choice.includes("next") && /gpt/i.test(codexName), { defaultClaude, ownDefault, choice, codexName });
  await check(40, /codex/i.test(empty) && /garden/i.test(empty), { empty });
  await shots("40-empty-codex");
  const mode = await read('document.querySelector(".permission-trigger")?.innerText');
  await click(name(".permission-trigger"));
  const permissions = await read('[...document.querySelectorAll(".permission-options button")].map(b => b.innerText.toLowerCase())');
  await click(name(".permission-trigger"));
  await click(name(".composer .add-btn"));
  const plan = selectText(".composer-add-menu button", "plan");
  await wait(plan, "Codex Plan preset");
  await click(plan);
  await wait('document.querySelector(".mode-chip[aria-label*=\'Plan\' i]")', "Codex Plan chip");
  const modeAfter = await read(name(".permission-trigger") + '.innerText');
  await check(24, mode && mode === modeAfter && !permissions.includes("plan"), { mode, modeAfter, permissions });
  await shots("24-codex-mode");
  await shots("38-codex-models", () => menu("Model"));
  if (!comparison) {
    await close();
    await click(name('.session-item[data-session-id="' + claude + '"] .session-item-main'));
    await wait('document.querySelector(".transcript")?.innerText.includes("LARKSPUR")', "restored transfer");
    await pickAgent("AgenC");
    await wait('!document.querySelector(".outside-model-pill")&&document.querySelector(".transcript")?.innerText.includes("LARKSPUR")', "continued with Core");
    await send("Which flower name appeared earlier in this conversation? Reply with the name alone.");
    await wait('[...document.querySelectorAll(".msg-assistant")].at(-1)?.innerText.toUpperCase().includes("LARKSPUR") && [...document.querySelectorAll(".msg-assistant")].length>=3 && !document.querySelector(".composer [title=\'Stop turn\']")', "return to Core", 90000);
    await check("return-to-core", true, { answers: await read('[...document.querySelectorAll(".msg-assistant")].map(el=>el.innerText.trim())') });
    await shots("01-return-to-core");
  }
  await check(39, results["39-claude"].pass && !!mode, { claude: results["39-claude"], codexMode: mode });
}
catch (e) {
  console.error(e.message);
  if (c)
    console.log("screen", String(await read('document.body.innerText').catch(() => "")).slice(-1200));
  process.exitCode = 1;
}
finally {
  await quit().catch(() => { });
  try {
    execFileSync(bin, ["daemon", "stop"], { env, stdio: "ignore", timeout: 10000 });
  }
  catch { }
  writeFileSync(join(job, (comparison ? "before" : "after") + "-results.json"), JSON.stringify(results, null, 2));
}
const auditIds = [1, 3, 21, 24, 35, 36, 37, 38, 39, 40, 64];
if (auditIds.some(id => !results[id]?.pass) || (!comparison && !results["return-to-core"]?.pass))
  process.exitCode = 1;
