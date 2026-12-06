// Headless end to end for OpenCode and Pi permission choices in the real built app (out/), with both switches on.
// Each agent runs its real binary in Desktop's wall against a local OpenAI-compatible model (chat/stubModel.ts), from
// a private home made here, so no key and nothing of the person's is used. For each agent: the composer's permission
// control (closed and open), then on Ask an edit (the card, Deny) and a command (the card, Allow once), then Full
// access and a command that runs without a card. Captures go to <captures dir>; files made in the project are listed.
// Works on a build without the choices too (no control: no card), for a before capture.
//   npx electron-vite build
//   E2E_ROOT=<a folder only you can write to> E2E_AGENT_PATH=<folder with opencode and pi> \
//     node scripts/outside-chat-e2e/drive-permissions.mjs "$PWD" <captures dir>
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { connect } from "./cdp.mjs";
import { pickAgent } from "./picker.mjs";
import { startStubModel } from "../../src/main/outsideAgents/chat/stubModel.ts";

const [repo, captures] = process.argv.slice(2);
mkdirSync(captures, { recursive: true });
const root = mkdtempSync(join(process.env.E2E_ROOT ?? tmpdir(), "perm-"));
process.umask(0o022);
const home = join(root, "home");
for (const dir of [join(home, ".pi", "agent"), join(home, ".config", "opencode"), join(root, "agenc-home"), join(root, "userdata")]) mkdirSync(dir, { recursive: true, mode: 0o700 });
writeFileSync(join(root, "userdata", "first-run.json"), JSON.stringify({ schemaVersion: 1, status: "completed", completedAt: new Date().toISOString(), source: "onboarding" }));
const project = join(root, "project");
mkdirSync(project);
writeFileSync(join(project, "README.md"), "# A test project\n");
const model = await startStubModel();
writeFileSync(join(home, ".pi", "agent", "models.json"), JSON.stringify({ providers: { stub: { baseUrl: model.url, api: "openai-completions", apiKey: "none", models: [{ id: "stub-1", name: "Stub" }] } } }));
writeFileSync(join(home, ".pi", "agent", "settings.json"), JSON.stringify({ defaultProvider: "stub", defaultModel: "stub-1" }));
writeFileSync(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ autoupdate: false, share: "disabled", model: "stub/stub-1", small_model: "stub/stub-1",
  provider: { stub: { npm: "@ai-sdk/openai-compatible", name: "Stub", options: { baseURL: model.url, apiKey: "none" }, models: { "stub-1": { name: "Stub" } } } } }));
const stub = join(root, "agenc-stub");
writeFileSync(stub, "#!/bin/sh\necho 'AgenC Core is not part of this test' >&2\nexit 1\n");
chmodSync(stub, 0o755);
const log = [];
const note = (line) => { const l = `${new Date().toISOString()} ${line}`; log.push(l); console.log(l); };

const env = {
  HOME: home, USER: process.env.USER, LOGNAME: process.env.USER, SHELL: "/bin/bash", LANG: "en_US.UTF-8", TMPDIR: process.env.TMPDIR ?? "/tmp",
  PATH: `${process.env.E2E_AGENT_PATH ?? ""}:${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
  AGENC_HOME: join(root, "agenc-home"), AGENC_BIN: stub,
  AGENC_DESKTOP_OUTSIDE_AGENTS: "1", AGENC_DESKTOP_TIMELINE: "1",
  ELECTRON_DISABLE_SANDBOX: "1", ELECTRON_OZONE_PLATFORM_HINT: "headless",
};
const electron = join(repo, "node_modules", "electron", "dist", "electron");
const port = 9400 + Math.floor(Math.random() * 400);
const child = spawn(electron, [repo, `--user-data-dir=${join(root, "userdata")}`, `--remote-debugging-port=${port}`, "--window-size=1280,860"],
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
  for (const t of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type: t, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
}
const control = () => cdp.evaluate(`const chip = document.querySelector(".composer-permission");
  return chip ? { label: chip.querySelector(".permission-trigger")?.innerText.trim() ?? null,
    options: [...chip.querySelectorAll("[role=menuitemradio]")].map(i => i.innerText.trim() + (i.getAttribute("aria-checked") === "true" ? " (on)" : "")) } : null;`);

async function openAnyway() {
  const t0 = Date.now();
  while (Date.now() - t0 < 25000) {
    const pressed = await cdp.evaluate(`const b = [...document.querySelectorAll("button")].find(x => x.innerText.trim() === "Open anyway"); b?.click(); return !!b;`);
    if (pressed) { note("pressed Open anyway (Core is a stub)"); await sleep(800); return; }
    await sleep(1000);
  }
}

/** One message; each card is captured once and answered with `answer` ("Allow once" or "Deny"). */
async function turn(key, prompt, answer) {
  const started = Date.now();
  await type(prompt);
  await cdp.waitFor(`return !!document.querySelector(".composer [title='Stop turn']");`, "the turn to start", 30000).catch(e => note(`start wait: ${e.message}`));
  const cards = [];
  while (Date.now() - started < 180000) {
    const state = await cdp.evaluate(`return { busy: !!document.querySelector(".composer [title='Stop turn']"),
      card: [...document.querySelectorAll(".permission-decision")].map(b => b.innerText.split("\\n")[0].trim()),
      text: document.querySelector(".permission-card, .permission-dialog, [role=dialog]")?.innerText?.replace(/\\s+/g, " ").slice(0, 300) ?? null };`);
    if (state.card.length > 0) {
      cards.push({ buttons: state.card, text: state.text });
      await shot(`${key}-card`);
      await cdp.evaluate(`[...document.querySelectorAll(".permission-decision")].find(b => b.innerText.trim().startsWith(${JSON.stringify(answer)})).click(); return true;`);
      await sleep(1200);
      continue;
    }
    if (!state.busy && Date.now() - started > 3000) break;
    await sleep(300);
  }
  await sleep(800);
  await shot(`${key}-after`);
  return { seconds: Math.round((Date.now() - started) / 1000), cards };
}

async function pickMode(label) {
  await cdp.evaluate(`document.querySelector(".composer-permission .permission-trigger").click(); return true;`);
  await sleep(400);
  const found = await cdp.evaluate(`const item = [...document.querySelectorAll(".composer-permission [role=menuitemradio]")].find(i => i.innerText.trim() === ${JSON.stringify(label)});
    if (item) item.click(); else document.querySelector(".composer-permission .permission-trigger").click();
    return !!item;`);
  await sleep(600);
  if (!found) { note(`no ${label} on the control (a build without the choice)`); return false; }
  note(`picked ${label}: control ${JSON.stringify(await control())}, notice ${JSON.stringify(await cdp.evaluate(`return document.querySelector(".session-notice")?.innerText ?? null;`))}`);
  return true;
}

async function agent(key, label) {
  await pickAgent(cdp, label);
  await sleep(2000);
  // A chat moved from another agent keeps that chat's choice: put this one on Ask first.
  if ((await control()) !== null) {
    await sleep(1500);
    if (await pickMode("Ask for every tool") !== false) await cdp.waitFor(`return document.querySelector(".composer-permission .permission-trigger")?.innerText.trim() === "Ask";`, "Ask on the control", 15000);
  }
  const closed = await control();
  results[`${key}-control`] = closed;
  await shot(`${key}-1-composer`);
  if (closed !== null) {
    await cdp.evaluate(`document.querySelector(".composer-permission .permission-trigger").click(); return true;`);
    await sleep(500);
    results[`${key}-control-open`] = await control();
    await shot(`${key}-2-control-open`);
    await cdp.evaluate(`document.querySelector(".composer-permission .permission-trigger").click(); return true;`);
    await sleep(300);
  }
  results[`${key}-ask-edit-deny`] = await turn(`${key}-3-ask-edit`, `WRITE_FILE ${join(project, `${key}-ask-edit.txt`)}`, "Deny");
  results[`${key}-ask-run-allow`] = await turn(`${key}-4-ask-command`, `RUN_COMMAND ${join(project, `${key}-ask-run.txt`)}`, "Allow once");
  if (closed !== null && await pickMode("Bypass permissions") !== false) {
    results[`${key}-control-full`] = await control();
    results[`${key}-full-run`] = await turn(`${key}-5-full-access`, `RUN_COMMAND ${join(project, `${key}-full-run.txt`)}`, "Allow once");
  }
  note(`${key}: ${JSON.stringify(Object.fromEntries(Object.entries(results).filter(([k]) => k.startsWith(key))))}`);
}

try {
  cdp = await connect(port, { timeoutMs: 90000 });
  await cdp.send("Page.enable");
  await cdp.waitFor(`return document.readyState === "complete" && !!document.querySelector("#root")?.children.length;`, "the app", 90000);
  await cdp.evaluate(`localStorage.setItem("agenc-desktop:last-cwd", ${JSON.stringify(project)}); localStorage.setItem("agenc-desktop:default-project-mode", "project");
    localStorage.setItem("agenc-desktop:app-theme", "dark"); localStorage.setItem("agenc-desktop:default-permission-mode", "default"); location.reload(); return true;`);
  await sleep(2500);
  await cdp.waitFor(`return !!document.querySelector(".composer textarea");`, "the composer", 90000);
  await sleep(1500);
  await openAnyway();
  for (const [key, label] of (process.env.E2E_AGENTS ?? "opencode:OpenCode,pi:Pi").split(",").map(entry => entry.split(":"))) await agent(key, label);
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
  await model.close();
  results.projectFiles = existsSync(project) ? readdirSync(project).sort() : null;
  results.modelRequests = model.requests.length;
  // What the model was asked last: who spoke last and the start of it, and the tools it was offered.
  results.lastModelRequests = model.requests.slice(-8).map(request => {
    const last = Array.isArray(request.messages) ? request.messages.at(-1) : null;
    const text = typeof last?.content === "string" ? last.content : JSON.stringify(last?.content ?? null);
    return { role: last?.role ?? null, start: text.slice(0, 120), tools: Array.isArray(request.tools) ? request.tools.length : 0 };
  });
  const clean = (text) => text.split(root).join("<run>").split(process.env.HOME ?? "~").join("~");
  writeFileSync(join(captures, "e2e-result.json"), clean(JSON.stringify(results, null, 2)));
  writeFileSync(join(captures, "e2e-steps.log"), clean(log.join("\n")));
  writeFileSync(join(captures, "e2e-main.log"), clean(mainLog).slice(-200000));
  process.exit(results.ok ? 0 : 1);
}
