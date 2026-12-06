// Run against a built Desktop. Three local ACP peers, an isolated profile and a stub Core.
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { connect } from "./cdp.mjs";
import { openAgentList, pickAgent } from "./picker.mjs";

const repo = resolve(import.meta.dirname, "../..");
const captures = process.argv[2];
const root = mkdtempSync(join(process.env.E2E_ROOT ?? tmpdir(), "compare-"));
const profile = join(root, "profile"), project = join(root, "project");
for (const path of [profile, project, join(root, "core")]) mkdirSync(path, { mode: 0o700 });
writeFileSync(join(profile, "first-run.json"), JSON.stringify({ schemaVersion: 1, status: "completed", completedAt: new Date().toISOString(), source: "onboarding" }));
const bin = join(root, "bin");
mkdirSync(bin);
writeFileSync(join(bin, "grok"), "#!/bin/sh\n[ \"$1\" = --version ] && echo 'grok 1.99.0'\n", { mode: 0o700 });
const core = join(root, "core-stub");
writeFileSync(core, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
const peer = join(project, "peer with spaces.cjs");
writeFileSync(peer, `
const label = process.argv[2];
const sessionId = "session-" + label;
const emit = m => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") emit({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
  if (method === "session/new") emit({ id, result: { sessionId } });
  if (method === "session/prompt") {
    const text = label + " received " + params.prompt[0].text;
    emit({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
    emit({ id, result: { stopReason: "end_turn" } });
  }
});
`);
const child = spawn(join(repo, "node_modules/electron/dist/electron"), [repo, "--headless", "--no-sandbox",
  "--remote-debugging-port=0", "--window-size=1550,950", `--user-data-dir=${profile}`], {
  env: { HOME: root, USER: process.env.USER, PATH: bin + ":/usr/bin:/bin", LANG: "C.UTF-8", SHELL: "/bin/bash",
    AGENC_HOME: join(root, "core"), AGENC_BIN: core, AGENC_DESKTOP_OUTSIDE_AGENTS: "1", AGENC_DESKTOP_TIMELINE: "1",
    ELECTRON_DISABLE_SANDBOX: "1", ELECTRON_OZONE_PLATFORM_HINT: "headless" }, stdio: "ignore",
});
let cdp;
try {
  let port;
  for (let i = 0; i < 120 && !port; i++) {
    if (child.exitCode !== null) throw new Error("Desktop exited " + child.exitCode);
    try { port = Number(readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]); } catch {}
    if (!port) await sleep(250);
  }
  if (!port) throw new Error("Desktop did not start");
  cdp = await connect(port);
  const { evaluate, waitFor } = cdp;
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click();`);
  const byText = text => evaluate(`[...document.querySelectorAll("button")].find(b => b.textContent.trim() === ${JSON.stringify(text)}).click();`);
  const fill = (selector, value) => evaluate(`const input = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value").set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event("input", { bubbles: true }));`);
  await waitFor('return !!document.querySelector("#root")?.children.length', "app");
  await evaluate(`localStorage.setItem("agenc-desktop:last-cwd", ${JSON.stringify(project)});
    localStorage.setItem("agenc-desktop:default-project-mode", "project"); location.reload();`);
  await waitFor('return !!document.querySelector(".composer") || document.body.innerText.includes("Open anyway")', "welcome");
  await evaluate('const b = [...document.querySelectorAll("button")].find(b => b.textContent.trim() === "Open anyway"); b?.click();');
  await waitFor('return !!document.querySelector("button[aria-label^=\'Account menu\']")', "account menu");
  await click('button[aria-label^="Account menu"]'); await byText("Settings");
  await waitFor('return !!document.querySelector(".custom-agent-form")', "agent settings");
  async function capture(name) {
    if (!captures) return;
    mkdirSync(captures, { recursive: true });
    for (const theme of ["light", "dark", "glass"]) {
      await evaluate(`document.documentElement.classList.toggle("theme-dark", ${theme !== "light"});
        document.documentElement.classList.toggle("theme-glass", ${theme === "glass"});`);
      await sleep(200);
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(captures, name + "-" + theme + ".png"), Buffer.from(data, "base64"));
    }
  }
  for (const label of ["Cedar", "Linden", "Maple"]) {
    await fill('input[aria-label="Agent name"]', label);
    await fill('input[aria-label="ACP command"]', `"${process.execPath}" "${peer}" ${label}`);
    await byText("Add agent");
    await waitFor(`return [...document.querySelectorAll(".setting-row")].some(r => r.textContent === ${JSON.stringify(label)})`, label);
  }
  await capture("settings");
  await byText("Back to app");
  await openAgentList(cdp);
  await waitFor('return [...document.querySelectorAll(".agent-sub-item")].some(b => b.title.includes("Tested through") && !b.disabled)', "newer CLI tooltip");
  if (await evaluate('return !!document.querySelector(".agent-recipient-toggle")')) throw new Error("The picker offered a group send");
  await capture("picker");
  await click(".composer .mep-pill");

  async function say(label, message) {
    await click(".composer textarea");
    await cdp.send("Input.insertText", { text: message });
    for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await waitFor(`const answer = [...document.querySelectorAll(".msg-assistant")].at(-1)?.innerText.trim();
      return answer?.startsWith(${JSON.stringify(label + " received ")}) && answer.endsWith(${JSON.stringify(message)})
        && !document.querySelector(".composer [title='Stop turn']");`, label + " reply", 25000);
  }
  // The chat look sends to one recipient. Each configured ACP program answers in its own chat.
  const sessions = [];
  for (const label of ["Cedar", "Linden", "Maple"]) {
    await pickAgent(cdp, label);
    await say(label, "Hello " + label + ".");
    sessions.push(await evaluate('return document.querySelector(".session-item.active").dataset.sessionId;'));
    await capture(label.toLowerCase());
  }
  if (new Set(sessions).size !== 3) throw new Error("Expected three distinct chats");
  await click(`.session-item[data-session-id="${sessions[0]}"] .session-item-main`);
  await waitFor('return document.querySelector(".session-item.active .session-agent-mark")?.getAttribute("aria-label") === "Cedar"', "the first chat");
  await say("Cedar", "Again.");
  if (await evaluate('return (await window.agenc.outsideChats()).length !== 3')) throw new Error("Reopening a chat created a fourth one");
  console.log("Passed Settings, version tooltip, single recipient picker, three ACP chats and a follow-up.");

} catch (error) {
  if (cdp) console.error((await cdp.evaluate('return document.body.innerText;')).slice(-1800));
  throw error;
} finally {
  cdp?.close();
  child.kill();
  if (child.exitCode === null && child.signalCode === null) await new Promise(resolve => child.once("exit", resolve));
  rmSync(root, { recursive: true, force: true });
}
