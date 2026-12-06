// Run after npm run build. Drives the built Desktop with recorded Codex stdio
// in a disposable home. Core and Market are never needed for this chat.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { connect } from "./cdp.mjs";

const repo = resolve(import.meta.dirname, "../..");
const captures = resolve(process.argv[2]);
const timeline = !process.argv.includes("--off");
const fixtures = join(repo, "src/main/outsideAgents/chat/fixtures");
const recording = name => readFileSync(join(fixtures, name), "utf8").trim().split("\n").map(line => JSON.parse(line));
const transcript = recording("codex-model-pick.jsonl");
const account = recording("codex-usage.jsonl")[0].result;
const usage = transcript.find(row => row.method === "thread/tokenUsage/updated").params.tokenUsage;
mkdirSync(join(repo, "tmp"), { recursive: true });
const root = mkdtempSync(join(repo, "tmp/usage-"));
const project = join(root, "usage-project");
const profile = join(root, "profile");
const bin = join(root, "bin");
const daemon = join(root, "core");
for (const dir of [project, profile, bin, daemon, captures]) mkdirSync(dir, { recursive: true });
writeFileSync(join(profile, "first-run.json"), JSON.stringify({ schemaVersion: 1, status: "completed", completedAt: new Date().toISOString(), source: "onboarding" }));
writeFileSync(join(bin, "agenc"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
const responses = Object.fromEntries(["initialize", "model/list", "thread/start", "turn/start"].map((key, i) =>
  [key, transcript.find(row => row.id === i + 1).result]));
responses["account/rateLimits/read"] = account;
const notifications = transcript.slice(transcript.findIndex(row => row.id === 4) + 1, transcript.findIndex(row => row.id === 5));
writeFileSync(join(bin, "codex"), `#!${process.execPath}
if (process.argv.includes("--version")) { console.log("codex-cli 0.169.0"); process.exit(); }
const replies = ${JSON.stringify(responses)};
const events = ${JSON.stringify(notifications)};
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  console.log(JSON.stringify(method in replies ? { id, result: replies[method] } : { id, error: { code: -32601, message: "Not recorded" } }));
  if (method === "turn/start") for (const event of events) console.log(JSON.stringify(event));
});
`, { mode: 0o700 });

const port = 20_000 + Math.floor(Math.random() * 20_000);
const child = spawn(join(repo, "node_modules/electron/dist/electron"), [repo, `--user-data-dir=${profile}`,
  `--remote-debugging-port=${port}`, "--window-size=1440,960", "--no-sandbox", "--ozone-platform=headless"], {
  cwd: repo, stdio: "ignore", env: {
    HOME: root, PATH: `${bin}:/usr/bin:/bin`, LANG: "en_US.UTF-8", SHELL: "/bin/bash",
    AGENC_BIN: join(bin, "agenc"), AGENC_HOME: daemon, AGENC_DESKTOP_OUTSIDE_AGENTS: "1",
    AGENC_DESKTOP_TIMELINE: timeline ? "1" : "0", ELECTRON_DISABLE_SANDBOX: "1", ELECTRON_OZONE_PLATFORM_HINT: "headless",
  },
});
const ended = once(child, "exit");
let cdp;
try {
  cdp = await connect(port);
  // Account fixtures expire. Replay the picker at the date of the recording.
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: "Date.now = () => 1794939900000 + performance.now()" });
  await cdp.waitFor('return !!window.agenc && !!document.querySelector("#root")?.children.length', "Desktop");
  await cdp.evaluate(`localStorage.setItem("agenc-desktop:last-cwd", ${JSON.stringify(project)});
    localStorage.setItem("agenc-desktop:default-project-mode","project"); location.reload();`);
  await cdp.waitFor(`const proceed = [...document.querySelectorAll("button")].find(b => b.innerText.trim() === "Open anyway");
    proceed?.click(); return !!document.querySelector(".composer textarea") && !proceed`, "composer");
  const row = label => `[...document.querySelectorAll(".mep-row")].find(r => r.querySelector(".mep-row-label")?.textContent === "${label}")?.querySelector("button")`;
  // Usage only informs (no button) unless the CLI counts a reset the account can use.
  const usageRow = `[...document.querySelectorAll(".mep-row")].find(r => r.querySelector(".mep-row-label")?.textContent === "Usage")`;
  await cdp.waitFor('return !!document.querySelector(".agent-pill,.mep-pill")', "picker");
  if (await cdp.evaluate('return !!document.querySelector(".agent-pill")')) {
    await cdp.evaluate('document.querySelector(".agent-pill").click()');
    await cdp.waitFor('const b=[...document.querySelectorAll(".agent-row")].find(r=>r.textContent.includes("Codex")); b?.click(); return !!b', "Codex");
  } else {
    await cdp.evaluate('document.querySelector(".mep-pill").click()');
    await cdp.evaluate(`${row("Agent")}.click()`);
    await cdp.waitFor('const b=[...document.querySelectorAll(".agent-sub-item")].find(r=>r.textContent.trim()==="Codex"); b?.click(); return !!b', "Codex");
  }
  await cdp.waitFor('return !!document.querySelector(".outside-model-pill")', "outside chat");
  await cdp.evaluate('document.querySelector(".outside-model-pill").click()');
  if (timeline) {
    await cdp.waitFor(`return !!${usageRow}`, "account reply before the first prompt");
    assert.equal(await cdp.evaluate('return document.querySelector(".chat-context").getAttribute("aria-label").includes("not reported")'), true);
  } else {
    await cdp.waitFor(`return !!${row("Effort")}`, "legacy menu");
    assert.equal(await cdp.evaluate(`return !!${usageRow} || !!document.querySelector(".chat-context")`), false);
    console.log("Switch-off picker passed");
  }
  if (timeline) {
    await cdp.evaluate('document.querySelector(".outside-model-pill").click(); document.querySelector(".composer textarea").focus()');
    await cdp.send("Input.insertText", { text: "Reply with one word." });
    for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await cdp.waitFor('return !!document.querySelector(".tl-answer-actions") && !!document.querySelector(".chat-context[data-window]")', "settled turn");
    assert.deepEqual(await cdp.evaluate('const m=document.querySelector(".chat-context"); return [Number(m.dataset.tokens),Number(m.dataset.window)]'), [usage.last.totalTokens, usage.modelContextWindow]);
    await cdp.evaluate('document.querySelector(".outside-model-pill").click()');
    await cdp.waitFor(`return ${usageRow}?.querySelector(".mep-row-value")?.textContent === "${account.rateLimits.primary.usedPercent}% used"`, "account usage");
    // The recording counts no reset for the account: the row has nothing to open, and its reset time is in the tooltip.
    assert.equal(await cdp.evaluate(`return !!${usageRow}.querySelector("button, .mep-row-chevron")`), false);
    assert.match(await cdp.evaluate(`return ${usageRow}.title`), /^Resets /);
    for (const theme of ["light", "dark", "glass"]) {
      await cdp.evaluate(`const r=document.documentElement; r.classList.toggle("theme-dark", ${theme !== "light"}); r.classList.toggle("theme-glass", ${theme === "glass"});`);
      await delay(300);
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(captures, `usage-${theme}.png`), Buffer.from(data, "base64"));
    }
    console.log("Recorded CLI to Desktop passed in light, dark and glass");
  }
} catch (error) {
  console.error(await cdp?.evaluate('return document.body.innerText.slice(-1500)').catch(() => ""));
  throw error;
} finally {
  cdp?.close();
  child.kill("SIGTERM");
  await Promise.race([ended, delay(2500)]);
  if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await ended; }
  rmSync(root, { force: true, recursive: true });
}
