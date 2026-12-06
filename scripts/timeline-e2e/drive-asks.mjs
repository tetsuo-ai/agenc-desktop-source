// Headless check of the built Desktop against its own Core daemon and recording proxy.
// AGENC_HOME and the Chromium profile are private; the proxy alone holds a provider key.
// The edit and question turns are small. "smoke" launches the app without model calls.
// Acquire a HEAVY slot before building or running this harness.
// E2E_ROOT=<private folder> E2E_AGENC_BIN=<agenc> E2E_PROXY_URL=<recording proxy> \
//   node scripts/timeline-e2e/drive-asks.mjs "$PWD" <captures> on|smoke
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { connect } from "./cdp.mjs";

const [repo, captures, mode = "on"] = process.argv.slice(2);
const timeline = mode !== "off";
if (!process.env.E2E_ROOT || !process.env.E2E_AGENC_BIN || !process.env.E2E_PROXY_URL) {
  throw new Error("E2E_ROOT, E2E_AGENC_BIN and E2E_PROXY_URL are required");
}
mkdirSync(captures, { recursive: true });
process.umask(0o077);
const root = mkdtempSync(join(process.env.E2E_ROOT, `asks-${mode}-`));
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
  PATH: "/usr/local/bin:/usr/bin:/bin",
  AGENC_HOME: home, AGENC_BIN: process.env.E2E_AGENC_BIN,
  // Placeholder only: the recording proxy adds the real key upstream.
  DEEPSEEK_API_KEY: "via-recorder", DEEPSEEK_BASE_URL: process.env.E2E_PROXY_URL,
  ELECTRON_DISABLE_SANDBOX: "1", ELECTRON_OZONE_PLATFORM_HINT: "headless",
  AGENC_DESKTOP_TURN_RECORD: record,
  ...(timeline ? { AGENC_DESKTOP_TIMELINE: "1" } : {}),
};
const electron = join(repo, "node_modules", "electron", "dist", "electron");
const port = 9400 + Math.floor(Math.random() * 400);
const child = spawn(electron, [repo, `--user-data-dir=${join(root, "userdata")}`, `--remote-debugging-port=${port}`, "--window-size=1280,1000"],
  { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
let mainLog = "";
child.stdout.on("data", (d) => { mainLog += d; });
child.stderr.on("data", (d) => { mainLog += d; });

const results = { mode };
let cdp;
let monitor;
const rendererErrors = [];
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
const PROMPT = "Read src/math.js. Use apply_patch to fix the addition bug. Then answer in one sentence. Do not run other tools.";
const QUESTION = "Before doing anything else, use your request_user_input or AskUserQuestion tool to ask me which report format I want, with choices Short summary and Detailed report. Wait for my answer, then acknowledge it in one sentence. Do not ask in plain chat text.";
async function runTurn(prompt, kind) {
  await type(prompt);
  const start = Date.now(); let sawBusy = false; let approvals = 0; let questions = 0;
  while (Date.now()-start < 150000) {
    const view = await cdp.evaluate(`return {
      busy: !!document.querySelector(".composer [title='Stop turn']") || !!document.querySelector('.tl-ask-panel'),
      approval: !!document.querySelector('.permission-decision.primary:not(:disabled)'),
      question: !!document.querySelector('.tl-ask-panel .ask-question'),
      ended: !!document.querySelector('[data-timeline="turn-cards"]'),
    };`);
    sawBusy ||= view.busy;
    if (view.approval) {
      approvals++;
      for (const name of ['light','dark','glass']) {
        await theme(name);
        await scrollTo(`document.querySelector('.tl-ask[data-ask-state="pending"]')`);
        await shot(`real-${mode}-${kind}-approval-${name}`);
      }
      const facts = await cdp.evaluate(`const c=document.querySelector('.permission-decision.primary').closest('.tl-ask');return {inTranscript:!!c?.closest('.transcript'), choices:[...c.querySelectorAll('.permission-decision')].map(b=>b.innerText), overlap:getComputedStyle(c.closest('.transcript-zone')).getPropertyValue('--sheet-overlap'), visible:[...c.querySelectorAll('.permission-decision')].every(b=>{const r=b.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return hit===b||b.contains(hit)}), text:c.innerText};`);
      if (!facts.visible || parseFloat(facts.overlap)>0 || !facts.inTranscript || facts.choices.some(t=>t.includes('session'))) throw Error('Approval placement or scope failed');
      results.approval = facts;
      await click(`document.querySelector('.permission-decision.primary:not(:disabled)')`);
    }
    if (view.question) {
      questions++;
      const facts = await cdp.evaluate(`return {composer:!!document.querySelector('.composer textarea'),text:document.querySelector('.tl-ask-panel').innerText};`);
      if (facts.composer) throw Error('Question did not replace composer');
      results.question = facts;
      for (const name of ['light','dark','glass']) { await theme(name); await shot(`real-${mode}-question-${name}`); }
      await click(`document.querySelector('.tl-ask-panel .perm-choice')`);
      await sleep(200);
      await click(`document.querySelector('.tl-ask-panel .ask-send:not(:disabled)')`);
    }
    if (sawBusy && !view.busy && Date.now()-start > 2000) { await sleep(500); return {approvals,questions}; }
    await sleep(250);
  }
  throw Error(`Turn ${kind} timed out`);
}
try {
  cdp = await connect(port, { timeoutMs: 90000 }); await cdp.send('Page.enable');
  const targets=await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const target=targets.find(t=>t.type==='page'&&!t.url.startsWith('devtools'));
  monitor=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(resolve=>monitor.onopen=resolve);
  monitor.onmessage=event=>{const m=JSON.parse(event.data); if(m.method==='Runtime.exceptionThrown'||m.method==='Console.messageAdded'){rendererErrors.push(m.params);note(m.params.exceptionDetails?.exception?.description?.split("\n")[0] ?? m.params.message?.text ?? "Renderer error");}};
  monitor.send(JSON.stringify({id:1,method:'Runtime.enable'})); monitor.send(JSON.stringify({id:2,method:'Console.enable'}));
  note(JSON.stringify(await cdp.evaluate('return {url:location.href,ready:document.readyState,body:document.body.innerText.slice(0,500)};')));
  await cdp.waitFor(`return document.readyState === "complete" && !!document.querySelector("#root")?.children.length;`, 'app', 15000);
  await cdp.evaluate(`localStorage.setItem("agenc-desktop:last-cwd", ${JSON.stringify(project)});
    localStorage.setItem("agenc-desktop:default-project-mode", "project");
    localStorage.setItem("agenc-desktop:app-theme", "light");
    localStorage.setItem("agenc-desktop:theme-glass", "false"); location.reload(); return true;`);
  await sleep(2500);
  await cdp.waitFor(`return !!document.querySelector('.composer textarea');`, 'composer',90000); await sleep(3000);
  if (mode !== "smoke") {
  results.turn1 = await runTurn(PROMPT, 'edit');
  if (!results.turn1.approvals) throw Error('Core did not ask for permission');
  await sleep(500);
  await cdp.evaluate(`document.querySelectorAll('.tl-work-head').forEach(b=>{if(b.getAttribute('aria-expanded')==='false')b.click()});return true;`);
  await sleep(300);
  results.answerLine = await cdp.evaluate(`return [...document.querySelectorAll('.tl-ask-line')].map(e=>e.innerText);`);
  if (!results.answerLine.some(t=>t.includes('Allowed once'))) throw Error('Answered permission missing from work fold');
  for (const name of ['light','dark','glass']) { await theme(name); await scrollTo(`document.querySelector('.tl-ask-line')`); await shot(`real-${mode}-answered-${name}`); }
  results.turn2 = await runTurn(QUESTION, 'question');
  if (!results.turn2.questions) throw Error('Core did not ask a structured question');
  await sleep(500);
  await cdp.evaluate(`document.querySelectorAll('.tl-work-head').forEach(b=>{if(b.getAttribute('aria-expanded')==='false')b.click()});return true;`);
  await sleep(300); await shot(`real-${mode}-question-answered`);
  results.answers = await cdp.evaluate(`return [...document.querySelectorAll('.tl-ask-line')].map(e=>e.innerText);`);
  } else { await shot("real-smoke-started"); }
  results.ok = true;
} catch(error) {
  results.ok=false; results.error=String(error); results.rendererErrors=rendererErrors; note(results.error);
  if(cdp) await shot(`real-${mode}-failure`).catch(()=>{});
} finally {
  monitor?.close(); cdp?.close(); child.kill('SIGTERM'); await sleep(1000);
  if(child.exitCode===null)child.kill('SIGKILL');
  // Only this harness's private daemon, selected by its explicit AGENC_HOME.
  const stop=spawn(process.env.E2E_AGENC_BIN,['daemon','stop'],{cwd:root,env,stdio:'ignore'});
  await Promise.race([new Promise(resolve=>stop.on('exit',resolve)),sleep(5000)]);
  if(stop.exitCode===null)stop.kill('SIGTERM');
  const scrub=text=>text.split(root).join('<e2e-root>').split(process.env.HOME).join('~');
  try {writeFileSync(join(captures,`asks-${mode}-turns.jsonl`),scrub(readFileSync(record,'utf8')));}catch{}
  writeFileSync(join(captures,`asks-${mode}-main.log`),scrub(mainLog));
  writeFileSync(join(captures,`asks-${mode}-result.json`),scrub(JSON.stringify(results,null,2)));
  console.log(JSON.stringify(results,null,2));
  if(process.env.E2E_KEEP!=='1')rmSync(root,{recursive:true,force:true});
  process.exitCode=results.ok?0:1;
}
