// Headless end to end: the real app (out/), its real main process, preload and renderer, with
// AGENC_DESKTOP_OUTSIDE_AGENTS=1 and an isolated profile. Core runs as a daemon of its own in a private
// AGENC_HOME under E2E_ROOT (never ~/.agenc, so nothing reaches the person's Core daemon); without
// E2E_AGENC_BIN, AGENC_BIN is a stub that fails and the app stays on its startup screen. The person's own
// claude and codex answer. The window is driven over the DevTools protocol. No market tool is called.
//
//   npx electron-vite build
//   E2E_ROOT=<a folder only you can write to, not under /tmp> E2E_AGENC_BIN=~/.local/bin/agenc \
//     node scripts/outside-chat-e2e/drive.mjs "$PWD" <captures dir> both --permission
//
// Core refuses a home whose parent folders others may write to, hence E2E_ROOT. On Linux without a
// display add ELECTRON_OZONE_PLATFORM_HINT=headless (set here) and ELECTRON_DISABLE_SANDBOX=1 when
// chrome-sandbox is not root-owned (set here too).
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "./cdp.mjs";
import { openAgentList, pickAgent as selectAgent } from "./picker.mjs";

const [repo, captures, which = "both", ...flags] = process.argv.slice(2);
const permissionCheck = flags.includes("--permission");
// Core refuses a home whose folders others may write to, so not /tmp.
const root = mkdtempSync(join(process.env.E2E_ROOT ?? tmpdir(), "run-"));
process.umask(0o022);
mkdirSync(join(root, "agenc-home"), { mode: 0o700 });
// A profile that finished setup before: the first-run screens (Whisper download) are not what this checks.
mkdirSync(join(root, "userdata"), { mode: 0o700 });
writeFileSync(join(root, "userdata", "first-run.json"), JSON.stringify({ schemaVersion: 1, status: "completed", completedAt: new Date().toISOString(), source: "onboarding" }));
const project = join(process.env.E2E_PROJECT_ROOT ?? join(repo, "tmp"), `e2e-project-${Date.now().toString(36)}`);
mkdirSync(project, { recursive: true });
writeFileSync(join(project, "README.md"), "# A test project\n");
const stub = join(root, "agenc-stub");
writeFileSync(stub, "#!/bin/sh\necho 'AgenC Core is not part of this test' >&2\nexit 1\n");
chmodSync(stub, 0o755);
const log = [];
const note = (line) => { const l = `${new Date().toISOString()} ${line}`; log.push(l); console.log(l); };

const env = {
  HOME: process.env.HOME, USER: process.env.USER, LOGNAME: process.env.USER, SHELL: "/bin/bash", LANG: "en_US.UTF-8",
  PATH: "/usr/local/bin:/usr/bin:/bin",
  // A Core of its own: the person's agenc binary with an empty, private AGENC_HOME (never ~/.agenc).
  AGENC_HOME: join(root, "agenc-home"), AGENC_BIN: process.env.E2E_AGENC_BIN ?? stub, AGENC_DESKTOP_OUTSIDE_AGENTS: process.env.E2E_SWITCH ?? "1",
  AGENC_DESKTOP_TIMELINE: process.env.E2E_TIMELINE ?? "1",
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
async function shot(name) {
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(captures, `${name}.png`), Buffer.from(data, "base64"));
  note(`capture ${name}.png`);
}
async function type(text) {
  await cdp.evaluate(`document.querySelector(".composer textarea").focus(); return true;`);
  await cdp.send("Input.insertText", { text });
  await new Promise(r => setTimeout(r, 200));
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
}
const pillText = `return document.querySelector(".agent-pill")?.textContent?.trim()
    ?? document.querySelector(".session-item.active .session-agent-mark")?.getAttribute("aria-label")
    ?? document.querySelector(".composer .mep-pill")?.innerText.trim() ?? null;`;
const pick = label => selectAgent(cdp, label, () => shot(`menu-${label.replace(/\s+/g, "-").toLowerCase()}`));
const transcriptText = `return document.querySelector(".transcript, .session-transcript, main")?.innerText ?? document.body.innerText;`;
async function waitIdle(ms) {
  // The turn has ended when the composer's action is no longer "Stop turn".
  await new Promise(r => setTimeout(r, 800));
  await cdp.waitFor(`return !document.querySelector(".composer [title='Stop turn']");`, "the turn to end", ms);
}
const assistantHas = (word) => `return [...document.querySelectorAll(".msg-assistant")].some(m => m.innerText.includes(${JSON.stringify(word)}));`;

try {
  cdp = await connect(port, { timeoutMs: 90000 });
  await cdp.send("Page.enable");
  note("connected to the window");
  await cdp.waitFor(`return document.readyState === "complete" && !!document.querySelector("#root")?.children.length;`, "the app", 90000);
  await cdp.evaluate(`localStorage.setItem("agenc-desktop:last-cwd", ${JSON.stringify(project)}); localStorage.setItem("agenc-desktop:default-project-mode", "project"); location.reload(); return true;`);
  await new Promise(r => setTimeout(r, 2500));
  await cdp.waitFor(`return !!document.querySelector(".composer textarea");`, "the composer", 90000);
  await new Promise(r => setTimeout(r, 1500));
  await shot("01-welcome-agenc");
  results.welcomePill = await cdp.evaluate(pillText);
  note(`welcome pill: ${results.welcomePill}`);

  for (const harness of which === "both" ? ["Claude Code", "Codex"] : [which === "codex" ? "Codex" : "Claude Code"]) {
    const key = harness === "Codex" ? "codex" : "claude";
    const hadChat = await cdp.evaluate(`return document.querySelectorAll(".transcript .msg, .message, [data-role='user']").length > 0;`);
    await pick(harness);
    results[`${key}Pill`] = await cdp.evaluate(pillText);
    results[`${key}Notice`] = await cdp.evaluate(`return document.querySelector(".session-notice")?.innerText ?? null;`);
    results[`${key}SidebarMark`] = await cdp.evaluate(`return [...document.querySelectorAll(".session-agent-mark")].map(m => m.getAttribute("aria-label") ?? m.title);`);
    results[`${key}ChipsHidden`] = await cdp.evaluate(`return document.querySelectorAll(".composer .mep-pill").length;`);
    note(`${harness}: pill ${results[`${key}Pill`]}, notice ${results[`${key}Notice`]}, marks ${JSON.stringify(results[`${key}SidebarMark`])}, pills in composer ${results[`${key}ChipsHidden`]} (had chat before: ${hadChat})`);
    await shot(`02-${key}-empty-chat`);
    const word = key === "codex" ? "ORCHID" : "LANTERN";
    const started = Date.now();
    await type(`Reply with exactly the word ${word} and nothing else. Do not use any tool.`);
    await cdp.waitFor(`return document.body.innerText.includes("Reply with exactly the word ${word}");`, "the user message", 20000);
    await new Promise(r => setTimeout(r, 800));
    await shot(`03-${key}-streaming`);
    await cdp.waitFor(assistantHas(word), `${harness}'s reply in the transcript`, 240000);
    await waitIdle(120000).catch(e => note(`idle wait: ${e.message}`));
    results[`${key}Seconds`] = Math.round((Date.now() - started) / 1000);
    await shot(`04-${key}-reply`);
    note(`${harness} replied in ${results[`${key}Seconds`]} s`);
    if (key === "claude" && permissionCheck) {
      await type("Create a file named allowed.txt in this folder containing the word yes. Use your file writing tool, not the shell.");
      await cdp.waitFor(`return !!document.querySelector(".permission-decision");`, "the permission card", 180000);
      await shot("05-claude-permission-card");
      results.cardChoices = await cdp.evaluate(`return [...document.querySelectorAll(".permission-decision")].map(b => b.innerText.split("\\n")[0]);`);
      note(`card choices: ${JSON.stringify(results.cardChoices)}`);
      await cdp.evaluate(`[...document.querySelectorAll(".permission-decision")].find(b => b.innerText.startsWith("Allow once")).click(); return true;`);
      await cdp.waitFor(`return !document.querySelector(".permission-decision");`, "the card to close", 30000);
      await waitIdle(180000).catch(e => note(`idle wait: ${e.message}`));
      results.allowedFile = existsSync(join(project, "allowed.txt")) ? readFileSync(join(project, "allowed.txt"), "utf8").trim() : null;
      await shot("06-claude-after-allow");
      await type("Now create a file named denied.txt containing no. Use your file writing tool, not the shell.");
      await cdp.waitFor(`return !!document.querySelector(".permission-decision");`, "the second card", 180000);
      await cdp.evaluate(`[...document.querySelectorAll(".permission-decision")].find(b => b.innerText.startsWith("Deny")).click(); return true;`);
      await waitIdle(180000).catch(e => note(`idle wait: ${e.message}`));
      results.deniedFileExists = existsSync(join(project, "denied.txt"));
      await shot("07-claude-after-deny");
      note(`allowed.txt: ${results.allowedFile}; denied.txt exists: ${results.deniedFileExists}`);
    }
  }
  // Back to AgenC from a chat with messages: a new AgenC chat, and it says so.
  await pick("AgenC");
  results.agencNotice = await cdp.evaluate(`return document.querySelector(".session-notice")?.innerText ?? null;`);
  results.agencComposerPills = await cdp.evaluate(`return [...document.querySelectorAll(".composer .mep-pill, .composer .mep-wrap button")].map(b => b.innerText.trim()).filter(Boolean);`);
  await shot("09-back-to-agenc");
  note(`back to AgenC: notice ${results.agencNotice}`);
  results.sidebarMarks = await cdp.evaluate(`return [...document.querySelectorAll(".session-agent-mark")].map(m => m.getAttribute("aria-label") ?? m.title);`);
  // Dark theme capture of the last chat with its menu open.
  await cdp.evaluate(`document.documentElement.classList.add("theme-dark"); return true;`);
  await openAgentList(cdp);
  await new Promise(r => setTimeout(r, 500));
  await shot("08-dark-menu");
  results.ok = true;
} catch (error) {
  results.ok = false;
  results.error = error instanceof Error ? error.message : String(error);
  note(`FAILED: ${results.error}`);
  if (cdp) await shot("zz-failure").catch(() => {});
} finally {
  cdp?.close();
  child.kill("SIGTERM");
  await new Promise(r => setTimeout(r, 2500));
  if (child.exitCode === null) child.kill("SIGKILL");
  const chats = join(root, "userdata", "outside-chats.json");
  results.savedChats = existsSync(chats) ? JSON.parse(readFileSync(chats, "utf8")).chats.map(c => ({ harness: c.harness, entries: c.entries.length, agentSession: c.agentSessionId !== null })) : null;
  writeFileSync(join(captures, "e2e-result.json"), JSON.stringify(results, null, 2));
  writeFileSync(join(captures, "e2e-main.log"), mainLog.split(process.env.HOME).join("~"));
  writeFileSync(join(captures, "e2e-steps.log"), log.join("\n") + "\n");
  console.log(JSON.stringify(results, null, 2));
  rmSync(root, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
}
