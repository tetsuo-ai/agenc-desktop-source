import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, openSync, rmSync, closeSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { connect } from "./cdp.mjs";
// Run against a built Desktop and a private Core. The recording proxy owns
// the credential. Only a placeholder enters the disposable Desktop profile.
const captures = process.argv[2];
process.umask(0o077);
const bin = process.env.E2E_AGENC_BIN;
const proxy = process.env.E2E_PROXY_URL;
if (!captures || !bin || !proxy)
  throw Error("Pass a capture directory and set E2E_AGENC_BIN and E2E_PROXY_URL.");
const repo = resolve(import.meta.dirname, "../..");
const root = mkdtempSync(join(process.env.E2E_ROOT ?? tmpdir(), "check-chat-"));
const home = join(root, "home");
const core = join(root, "core");
const project = join(root, "cart");
for (const p of [home, core, project])
  mkdirSync(p, { mode: 0o700 });
const runtimeNode = bin.split("/node_modules/")[0] + "/node_modules/.agenc-node/bin";
const env = { HOME: home, USER: process.env.USER, LOGNAME: process.env.USER, SHELL: "/bin/bash", LANG: "C.UTF-8",
  PATH: runtimeNode + ":" + process.env.PATH, AGENC_HOME: core, AGENC_BIN: bin,
  AGENC_DESKTOP_TIMELINE: "1", AGENC_DESKTOP_OUTSIDE_AGENTS: "1", ELECTRON_DISABLE_SANDBOX: "1", ELECTRON_OZONE_PLATFORM_HINT: "headless",
  DEEPSEEK_API_KEY: "via-recorder", DEEPSEEK_BASE_URL: proxy,
  AGENC_WALLET_SERVICE: join(root, "absent.mjs") };
writeFileSync(join(core, "config.toml"), 'config_version = 2\nmodel = "deepseek-flash"\nmodel_provider = "deepseek"\nreasoning_effort = "low"\nmax_output_tokens = 2048\n');
const git = (...args) => execFileSync("git", ["-c", "user.email=qa@example.invalid", "-c", "user.name=QA", ...args], { cwd: project, env, encoding: "utf8" });
git("init", "-q", "-b", "main");
writeFileSync(join(project, "cart.js"), "export const add = (a, b) => a - b;\n");
writeFileSync(join(project, "README.md"), "# Cart\n");
git("add", ".");
git("commit", "-qm", "Start");
const wait = ms => new Promise(r => setTimeout(r, ms));
const port = 12000 + Math.floor(Math.random() * 20000);
const log = openSync(join(root, "desktop.log"), "a");
const app = spawn(join(repo, "node_modules/electron/dist/electron"), [repo, "--use-mock-keychain", "--user-data-dir=" + join(root, "profile"), "--remote-debugging-port=" + port], { env, cwd: repo, stdio: ["ignore", log, log], detached: true });
console.log("Private test root", root);
let cdp;
async function dimensions(width, height) { await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }); }
async function shots(folder, label, selector) {
  const target = join(captures, folder);
  mkdirSync(target, { recursive: true });
  for (const [width, height] of [[1440, 900], [1024, 700]]) {
    await dimensions(width, height);
    for (const theme of ["light", "dark", "glass"]) {
      await cdp.evaluate(`document.documentElement.classList.toggle("theme-dark",${theme !== "light"});document.documentElement.classList.toggle("theme-glass",${theme === "glass"}); ${selector ? 'document.querySelector(' + JSON.stringify(selector) + ')?.scrollIntoView({block:"center"});' : ''}return true;`);
      await wait(200);
      const result = await cdp.send("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(target, label + "-" + width + "-" + theme + ".png"), Buffer.from(result.data, "base64"));
    }
  }
  await dimensions(1440, 900);
  console.log("Captured", label);
}
async function prompt(text) {
  await cdp.evaluate('const t=document.querySelector(".composer textarea"); t.focus();return true;');
  await cdp.send("Input.insertText", { text });
  await wait(200);
  for (const type of ["keyDown", "keyUp"])
    await cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp.waitFor('return !!document.querySelector(".msg-user")', "sent prompt", 35000);
  const end = Date.now() + 90000;
  while (Date.now() < end) {
    const done = await cdp.evaluate('document.querySelector(".permission-decision.primary:not(:disabled)")?.click();return !(await window.agenc.getState()).activeTurns.length && !!document.querySelector(".msg-assistant");');
    if (done)
      return;
    await wait(350);
  }
  throw Error("Turn did not finish");
}
try {
  cdp = await connect(port, { timeoutMs: 45000 });
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await cdp.waitFor('return document.querySelector(".first-run-root") !== null', "fresh onboarding", 25000);
  const voice = await cdp.evaluate('return (await window.agenc.whisper.status()).available');
  assert.equal(voice, false);
  await cdp.waitFor('return !!document.querySelector(".first-run-root.phase-ready")', "onboarding ready", 90000);
  await shots("01-first", "59-setup-ready");
  await cdp.waitFor('return !!document.querySelector(".composer textarea")', "first run with no Whisper", 90000);
  assert.equal(await cdp.evaluate('return (await window.agenc.firstRunState()).needsOnboarding'), false);
  await shots("01-first", "59-first-run-completed");
  assert.deepEqual(await cdp.evaluate('return [...document.querySelectorAll(".topbar-pane-tools button")].map(b=>b.innerText.trim())'), ["Whisper", "Terminal", "Browser"]);
  assert.equal(await cdp.evaluate('return document.querySelector(".profile-trigger-name")?.innerText'), "Account");
  await shots("01-first", "70-pane-labels");
  await cdp.evaluate(`localStorage.setItem("agenc-desktop:last-cwd",${JSON.stringify(project)});localStorage.setItem("agenc-desktop:default-project-mode","project");location.reload();return true`);
  await wait(1600);
  await cdp.waitFor('return !!document.querySelector(".composer textarea")', "workspace");
  const first = "Fix add in cart.js so it adds the two numbers. Use the file edit tool. Reply in one sentence.";
  await prompt(first);
  assert.match(readFileSync(join(project, "cart.js"), "utf8"), /a \+ b/);
  const chatB = await cdp.evaluate(`return (await window.agenc.createSession({cwd:${JSON.stringify(project)},permissionMode:"acceptEdits",provider:"deepseek",model:"deepseek-flash"})).sessionId`);
  const accepted = await cdp.evaluate(`return window.agenc.prompt({sessionId:${JSON.stringify(chatB)},content:"Append the sentence 'Cart totals are documented here.' to README.md. Use the file edit tool. Reply with Done.",operationId:crypto.randomUUID(),clientMessageId:crypto.randomUUID()})`);
  assert.ok(accepted.accepted);
  await cdp.waitFor(`const s=await window.agenc.getState();for(const p of s.pendingPermissions??[]) {if(p.sessionId===${JSON.stringify(chatB)}) await window.agenc.permissionRespond(p.pendingId,{behavior:"allow",scope:"once"});}return !s.activeTurns.some(t=>t.sessionId===${JSON.stringify(chatB)});`, "chat B", 120000);
  assert.match(readFileSync(join(project, "README.md"), "utf8"), /Cart totals/);
  const before = git("diff");
  const otherChatDiff = git("diff", "--", "README.md");
  writeFileSync(join(captures, "before.diff"), before);
  await cdp.waitFor('return !!document.querySelector(".tl-restore-button")', "restore button");
  await cdp.evaluate('const b=document.querySelector(".tl-restore-button"); b.focus(); return true');
  await wait(250);
  assert.ok(await cdp.evaluate('const b=document.querySelector(".msg-user").getBoundingClientRect(),r=document.querySelector(".tl-restore-button").getBoundingClientRect();return r.top>=b.bottom-1 && r.left>b.left && r.right>=b.right-1 && r.right-b.right<=10 && getComputedStyle(document.activeElement).opacity==="1" && getComputedStyle(document.activeElement.closest(".tl-person-actions")).opacity==="1"'));
  await shots("13-rollback", "20-restore-focus", ".tl-restore-button");
  await cdp.evaluate('document.querySelector(".tl-restore-button").click();return true;');
  await cdp.waitFor('return !!document.querySelector(".tl-restore-other input")', "other changes");
  assert.deepEqual(await cdp.evaluate('return [...document.querySelectorAll(".tl-restore-files .tl-restore-path")].map(x=>x.innerText)'), ["cart.js"]);
  assert.equal(await cdp.evaluate('return document.querySelector(".tl-restore-other input").checked'), false);
  assert.equal(await cdp.evaluate('return document.querySelector(".tl-restore-other .tl-restore-chip").textContent'), "kept");
  assert.match(await cdp.evaluate('return document.querySelector(".tl-restore-pop").innerText'), /Undo can only bring back files/);
  await shots("13-rollback", "02-protect-other-chat", ".tl-restore-pop");
  await cdp.evaluate('document.querySelector(".tl-restore-go").click();return true');
  await cdp.waitFor(`return document.querySelector(".composer textarea")?.value===${JSON.stringify(first)} && !!document.querySelector(".tl-restore-undo")`, "prompt recovered", 30000);
  assert.equal(readFileSync(join(project, "cart.js"), "utf8"), "export const add = (a, b) => a - b;\n");
  assert.match(readFileSync(join(project, "README.md"), "utf8"), /Cart totals/);
  assert.equal(git("diff"), otherChatDiff);
  writeFileSync(join(captures, "after.diff"), git("diff"));
  await shots("13-rollback", "19-restored-prompt");
  await cdp.evaluate('document.querySelector(".tl-restore-undo button").click();return true');
  await cdp.waitFor('return !document.querySelector(".tl-restore-undo")', "undo");
  assert.equal(git("diff"), before);
  // New conversation via the sidebar. Discovery exercises the real no-Market tool server.
  await cdp.evaluate('const b=[...document.querySelectorAll("button")].find(b=>b.innerText.trim()==="New session"); b.click();return true');
  await wait(500);
  await prompt("Check your available tools for market_delegate. Without calling it or handing off a job, say in one sentence whether this chat can delegate a Market job.");
  const reply = await cdp.evaluate('return [...document.querySelectorAll(".msg-assistant")].at(-1).innerText;');
  console.log("No-Market answer", reply);
  assert.match(reply, /unavailable|not |no |can.t|cannot|can’t/i);
  await shots("12-delegate", "49-no-market");
  console.log("PASS");
}
catch (error) {
  if (cdp)
    console.log("Visible state", await cdp.evaluate('return document.body.innerText.slice(-2400)').catch(() => "closed"));
  console.error(error.message);
  process.exitCode = 1;
}
finally {
  cdp?.close();
  try {
    process.kill(-app.pid, "SIGTERM");
  }
  catch { }
  closeSync(log);
  try {
    execFileSync(bin, ["daemon", "stop"], { env, stdio: "ignore", timeout: 10000 });
  }
  catch { }
  if (process.env.E2E_KEEP !== "1" && !process.exitCode)
    rmSync(root, { recursive: true, force: true });
}
