// Headless end to end: Core chats through daemon restarts. The real built app (out/), its own Core daemon in a private
// AGENC_HOME and HOME (never ~/.agenc), real turns on DeepSeek Flash at Low through a local recording proxy that alone
// holds the key (Core sees a placeholder).
//
// One chat in site/app, a folder with no project root marker. Turn 1 runs with the timeline switch OFF (a turn made
// before Desktop kept Core work), turns 2 and 3 with it ON. Checkpoints after each turn, after Desktop's own Restart
// daemon, after a daemon crash (SIGKILL) and after an app restart. Each checkpoint records the work lines on screen,
// what Core's transcript and Desktop's kept work hold, the usage snapshot and the session context panel, and the
// effect review read (agenc:effectReviews). With E2E_MARKER=1 a package.json appears in site/ before the first
// restart, which moves the chat's project root as Core detects it: before agenc-core's fix the effect review read
// then failed with RUN_ID_AMBIGUOUS and the chat could not be reopened after an app restart.
//
//   npx electron-vite build
//   E2E_ROOT=<private folder> E2E_AGENC_BIN=<runtime>/bin/agenc E2E_PROXY_URL=http://127.0.0.1:<port>/v1 [E2E_MARKER=1] \
//     node scripts/timeline-e2e/drive-restart.mjs "$PWD" <captures dir> <label>
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { once } from "node:events";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { connect } from "./cdp.mjs";

const [repo, captures, label = "restart"] = process.argv.slice(2);
if (!repo || !captures || !process.env.E2E_ROOT || !process.env.E2E_AGENC_BIN || !process.env.E2E_PROXY_URL) {
  throw new Error("usage: E2E_ROOT=... E2E_AGENC_BIN=... E2E_PROXY_URL=... drive-restart.mjs <repo> <captures> [label]");
}
const marker = process.env.E2E_MARKER === "1";
const bin = resolve(process.env.E2E_AGENC_BIN);
process.umask(0o077);
mkdirSync(resolve(process.env.E2E_ROOT), { recursive: true, mode: 0o700 });
const root = mkdtempSync(join(resolve(process.env.E2E_ROOT), `restart-${label}-`));
const profile = join(root, "userdata"), home = join(root, "home"), core = join(root, "agenc-home");
const daemonCwd = join(root, "daemon-cwd"), site = join(root, "site"), chatDir = join(site, "app");
for (const dir of [profile, home, core, daemonCwd, chatDir, captures]) mkdirSync(dir, { recursive: true, mode: 0o700 });
writeFileSync(join(core, "config.toml"), 'config_version = 2\nmodel = "deepseek-flash"\nmodel_provider = "deepseek"\nreasoning_effort = "low"\nmax_output_tokens = 1200\n');
writeFileSync(join(profile, "first-run.json"), JSON.stringify({ schemaVersion: 1, status: "completed", completedAt: new Date().toISOString(), source: "onboarding" }));
writeFileSync(join(chatDir, "notes.txt"), "alpha\nbeta\ngamma\n");
// The node that runs this script also runs the Core launcher.
const nodeBin = dirname(process.execPath);
const env = { HOME: home, USER: "tester", LOGNAME: "tester", LANG: "C.UTF-8", SHELL: "/bin/bash",
  PATH: `${nodeBin}:/usr/local/bin:/usr/bin:/bin`, AGENC_HOME: core, AGENC_BIN: bin,
  DEEPSEEK_API_KEY: "via-recorder", DEEPSEEK_BASE_URL: process.env.E2E_PROXY_URL,
  ELECTRON_DISABLE_SANDBOX: "1", ELECTRON_OZONE_PLATFORM_HINT: "headless",
  AGENC_WALLET_SERVICE: join(root, "absent.mjs"), AGENC_DESKTOP_TURN_RECORD: join(root, "turns.jsonl") };
const port = Number(process.env.E2E_PORT ?? 9332);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, what, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await sleep(250); }
  throw new Error(`Timed out waiting for ${what}`);
}
const log = openSync(join(root, "desktop.log"), "a", 0o600);
const steps = [];
const note = (line) => { const l = `${new Date().toISOString()} ${line}`; steps.push(l); console.log(l); };
const evidence = { label, bin: bin.split(process.env.HOME).join("~"), marker, checkpoints: [], apps: [] };
let app, cdp, sid;
const running = (pid) => { try { return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1].split(" ")[0] !== "Z"; } catch { return false; } };
const daemonPid = () => existsSync(join(core, "daemon-runtime.json")) ? JSON.parse(readFileSync(join(core, "daemon-runtime.json"), "utf8")).pid : undefined;
const ownsHome = (pid) => { try { return readFileSync(`/proc/${pid}/environ`, "latin1").split("\0").includes(`AGENC_HOME=${core}`); } catch { return false; } };

async function stopApp() {
  if (!app) return;
  const pid = app.pid;
  const exited = once(app, "exit").catch(() => {});
  if (cdp) {
    await Promise.race([cdp.evaluate('setTimeout(()=>window.agenc.windowControl("close"),100);return true;').catch(() => {}), sleep(800)]);
    cdp.close(); cdp = undefined;
  }
  if (running(pid)) {
    await until(() => !running(pid), "Desktop exit", 18000).catch(() => app.kill("SIGTERM"));
    await until(() => !running(pid), "Desktop TERM", 6000).catch(() => app.kill("SIGKILL"));
  }
  if (app.signalCode === null && app.exitCode === null) await exited;
  app = undefined;
}
async function shot(name) {
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(captures, `${name}.png`), Buffer.from(data, "base64"));
}
async function launch(timeline) {
  await until(() => spawnSync("/usr/bin/python3", ["-I", "-c", `import socket; s=socket.socket(); s.bind(('127.0.0.1',${port})); s.close()`], { stdio: "ignore" }).status === 0, "debug port", 90000);
  app = spawn(join(repo, "node_modules/electron/dist/electron"),
    [repo, "--no-sandbox", "--use-mock-keychain", "--ozone-platform=headless", "--window-size=1480,1050",
      `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`],
    { cwd: repo, env: { ...env, ...(timeline ? { AGENC_DESKTOP_TIMELINE: "1" } : {}) }, stdio: ["ignore", log, log] });
  evidence.apps.push(app.pid);
  cdp = await connect(port, { timeoutMs: 60000 });
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await cdp.waitFor('return document.querySelector(".composer textarea") && (await window.agenc.getState()).status === "connected"', "composer and daemon", 90000);
  note(`launched timeline=${timeline} pid=${app.pid}`);
}
async function connected() {
  await cdp.waitFor('return (await window.agenc.getState()).status === "connected"', "daemon connection", 120000);
}
async function openChat() {
  await cdp.waitFor(`const row=[...document.querySelectorAll(".session-item")].find(x=>x.dataset.sessionId===${JSON.stringify(sid)});const b=row?.querySelector(".session-item-main");if(!b)return false;b.click();return true;`, "the chat in the sidebar", 30000);
  await cdp.waitFor('return document.querySelectorAll(".msg-user").length > 0 && !!document.querySelector(".composer textarea");', "the reopened chat", 60000);
  await sleep(2500);
}
async function turn(n) {
  const before = await cdp.evaluate('return document.querySelectorAll(".msg-user").length;');
  await cdp.evaluate('document.querySelector(".composer textarea").focus();return true;');
  await cdp.send("Input.insertText", { text: `Turn ${n}. Use your shell tool to run \`ls\` and then \`cat notes.txt\` in this folder. Then reply with one short sentence. Do not edit anything.` });
  for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp.waitFor(`return document.querySelectorAll(".msg-user").length > ${before} && (await window.agenc.getState()).activeTurns.length > 0;`, `turn ${n} start`, 45000).catch((e) => note(`turn ${n} start: ${e.message}`));
  await cdp.waitFor(`const a=document.querySelector(".permission-decision.primary:not(:disabled)");if(a)a.click();return (await window.agenc.getState()).activeTurns.length===0 && document.querySelectorAll(".msg-user").length > ${before};`, `turn ${n} end`, 240000);
  await sleep(2000);
  note(`turn ${n} finished`);
}
async function effectReviews() {
  return cdp.evaluate(`try { const r = await window.agenc.effectReviews(${JSON.stringify(sid)}); return { ok: true, reviews: r === null ? null : r.length }; } catch (e) { return { ok: false, error: String(e?.message ?? e).slice(0, 300) }; }`);
}
async function usagePanel() {
  const opened = await cdp.evaluate('const b=document.querySelector("button.chat-context");if(!b)return false;b.click();return true;');
  if (!opened) return null;
  await cdp.waitFor('return document.querySelectorAll(".tcore-metrics article").length===2 && !/Refreshing/.test(document.querySelector(".tcore-status")?.innerText ?? "");', "the usage panel", 20000).catch(() => {});
  await sleep(800);
  const text = await cdp.evaluate('return [...document.querySelectorAll(".tcore-metrics article")].map(a=>a.innerText.replace(/\\n+/g," | "));');
  return text;
}
async function closePanel() {
  await cdp.evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));return true;');
  await sleep(300);
}
async function checkpoint(name) {
  const timeline = await cdp.evaluate("return window.agenc.timeline === true;");
  const screen = await cdp.evaluate(`return {
    workLines: [...document.querySelectorAll("[data-timeline=fold] .tl-work-head-label")].map(x=>x.textContent),
    folds: document.querySelectorAll("[data-timeline=fold]").length,
    answers: document.querySelectorAll(".msg-assistant").length,
    users: [...document.querySelectorAll(".msg-user")].map(x=>x.innerText.slice(0,8)),
    errors: [...document.querySelectorAll(".notice-line.err,.tl-error")].map(e=>e.innerText.slice(0,200)),
  };`);
  const transcript = await cdp.evaluate(`const s=await window.agenc.transcript(${JSON.stringify(sid)});return {schema:s.schemaVersion,coreTimelineTurns:(s.timelineTurns??[]).length,turnIds:(s.turnResults??[]).map(r=>r.turnId),kept:(s.keptTurnWork??[]).map(t=>({id:t.turnId,calls:t.events.filter(r=>r.event.type==="tool_call").map(r=>r.event.toolName)}))};`).catch((e) => ({ error: String(e.message).slice(0, 200) }));
  const usage = await cdp.evaluate(`try { return await window.agenc.usage(${JSON.stringify(sid)}); } catch (e) { return { error: String(e?.message ?? e).slice(0, 200) }; }`);
  const reviews = await effectReviews();
  const panel = timeline ? await usagePanel() : null;
  if (timeline) await shot(`${name}-panel`);
  if (timeline) await closePanel();
  await shot(name);
  const point = { name, at: new Date().toISOString(), timeline, screen, transcript, usage: usage && { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, totalTokens: usage.totalTokens, costUsd: usage.costUsd, costKnown: usage.costKnown, turnCount: usage.turnCount, error: usage.error }, panel, reviews };
  evidence.checkpoints.push(point);
  note(`checkpoint ${name}: ${JSON.stringify(point)}`);
}

try {
  execFileSync(bin, ["daemon", "start"], { cwd: daemonCwd, env: { ...env, PWD: daemonCwd }, stdio: ["ignore", log, log], timeout: 60000 });
  await until(() => daemonPid() !== undefined && running(daemonPid()), "private daemon", 30000);
  note(`daemon pid=${daemonPid()}`);

  // Turn 1 with the timeline switch off: Desktop keeps no Core work for it.
  await launch(false);
  const settings = { "last-cwd": chatDir, "default-project-mode": "project", "last-provider": "deepseek",
    "default-model": "deepseek-flash", "app-theme": "light", "theme-glass": "false" };
  await cdp.evaluate(`for(const [k,v] of Object.entries(${JSON.stringify(settings)}))localStorage.setItem("agenc-desktop:"+k,v);setTimeout(()=>location.reload(),50);return true;`);
  await sleep(1500);
  await cdp.waitFor('return !!document.querySelector(".composer textarea")', "composer after project selection", 40000);
  await cdp.evaluate('document.querySelector(".mep-pill-effort")?.closest("button")?.click();return true;');
  await cdp.waitFor('const b=[...document.querySelectorAll(".mep-row-main")].find(x=>/effort/i.test(x.innerText));if(!b)return false;b.click();return true;', "effort menu", 7000).catch((e) => note(`effort menu: ${e.message}`));
  await cdp.waitFor('const b=[...document.querySelectorAll(".mep-sub-item")].find(x=>x.querySelector(".mep-sub-title")?.textContent==="Low");if(!b)return false;b.click();return true;', "choose Low", 7000).catch((e) => note(`choose Low: ${e.message}`));
  await cdp.evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));return true;');
  evidence.effort = await cdp.evaluate('return document.querySelector(".mep-pill-effort")?.textContent ?? null;');
  await turn(1);
  sid = await cdp.evaluate('return document.querySelector(".session-item.active")?.dataset.sessionId ?? document.querySelector(".session-item[data-session-id]")?.dataset.sessionId;');
  if (!sid) throw new Error("no chat id in the sidebar");
  evidence.sessionId = sid;
  await checkpoint("01-turn1-switch-off");
  await stopApp();

  // Timeline on from here.
  await launch(true);
  await openChat();
  await checkpoint("02-reopened-switch-on");
  await turn(2);
  await checkpoint("03-turn2");

  if (marker) {
    writeFileSync(join(site, "package.json"), JSON.stringify({ name: "site", version: "1.0.0" }, null, 2) + "\n");
    note("created site/package.json above the chat's folder");
  }
  // Desktop's own "Restart daemon" (agenc daemon restart).
  const beforeRestart = daemonPid();
  await cdp.evaluate("await window.agenc.restartDaemon(); return true;");
  await connected();
  note(`restarted daemon ${beforeRestart} -> ${daemonPid()}`);
  await openChat();
  await checkpoint("04-after-desktop-restart");
  await turn(3);
  await checkpoint("05-turn3-after-restart");

  // A crash: SIGKILL. Desktop reconnects and starts a daemon again.
  const crashed = daemonPid();
  if (crashed && ownsHome(crashed)) process.kill(crashed, "SIGKILL");
  await until(() => daemonPid() !== crashed && daemonPid() !== undefined && running(daemonPid()), "a new daemon after the crash", 120000).catch((e) => note(e.message));
  await connected();
  note(`daemon after crash ${crashed} -> ${daemonPid()}`);
  await openChat();
  await checkpoint("06-after-crash");

  // App restart on the same Core.
  await stopApp();
  await launch(true);
  await openChat();
  await checkpoint("07-after-app-restart");
  evidence.pass = true;
} catch (error) {
  evidence.pass = false;
  evidence.error = String(error?.stack ?? error).slice(0, 2000);
  note(`FAILED ${evidence.error}`);
  if (cdp) await shot("zz-failure").catch(() => {});
} finally {
  await stopApp().catch(() => {});
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) if (ownsHome(Number(pid))) { try { process.kill(Number(pid), "SIGTERM"); } catch {} }
  await sleep(2500);
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) if (ownsHome(Number(pid))) { try { process.kill(Number(pid), "SIGKILL"); } catch {} }
  closeSync(log);
  const mainLog = readFileSync(join(root, "desktop.log"), "utf8");
  evidence.effectReviewHandlerErrors = mainLog.split("\n").filter((line) => line.includes("agenc:effectReviews")).map((line) => line.slice(0, 300));
  const scrub = (text) => text.split(root).join("<run>").split(process.env.HOME).join("~");
  writeFileSync(join(captures, "result.json"), scrub(JSON.stringify(evidence, null, 2)) + "\n");
  writeFileSync(join(captures, "steps.log"), scrub(steps.join("\n")) + "\n");
  writeFileSync(join(captures, "desktop.log"), scrub(mainLog));
  console.log(JSON.stringify({ pass: evidence.pass, captures }));
  if (process.env.E2E_KEEP !== "1") rmSync(root, { recursive: true, force: true });
  process.exitCode = evidence.pass ? 0 : 1;
}
