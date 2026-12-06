// Headless end to end for byoa5, "Connect your agent", in the real app (out/) on practice money:
// Market shows "Connect your agent" in Add an agent; Connect runs Claude Code's and Codex's own
// `mcp add` against throwaway config folders (CLAUDE_CONFIG_DIR, CODEX_HOME given to the app only);
// each agent line appears with "Asks you every time" and no Earns switch; the person's real CLIs then
// run one turn each with the exact entry Connect wrote (as one-off settings, never their own config),
// calling market_find through this Desktop; a hire from Claude Code waits for the click in Market
// (answered "No thanks"); Disconnect runs their own `mcp remove`. No real money anywhere.
//
//   npx electron-vite build
//   E2E_ROOT=<a folder only you can write to> E2E_WALLET_SERVICE=<agenc-protocol>/packages/agenc-wallet/dist/cli.js \
//     node scripts/outside-chat-e2e/drive-byoa5.mjs "$PWD" <captures dir>
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "./cdp.mjs";

const [repo, captures] = process.argv.slice(2);
mkdirSync(captures, { recursive: true });
const root = mkdtempSync(join(process.env.E2E_ROOT ?? tmpdir(), "run-"));
process.umask(0o022);
mkdirSync(join(root, "agenc-home"), { mode: 0o700 });
const userData = join(root, "userdata");
mkdirSync(userData, { mode: 0o700 });
writeFileSync(join(userData, "first-run.json"), JSON.stringify({ schemaVersion: 1, status: "completed", completedAt: new Date().toISOString(), source: "onboarding" }));
// Practice money only.
mkdirSync(join(userData, "wallet"), { mode: 0o700 });
writeFileSync(join(userData, "wallet", "desktop.json"), `${JSON.stringify({ network: "sandbox" })}\n`, { mode: 0o600 });
// Throwaway config homes for the CLIs' own mcp add / remove, given to the app only.
const claudeConfig = join(root, "claude-config");
const codexHome = join(root, "codex-home");
mkdirSync(claudeConfig, { mode: 0o700 });
mkdirSync(codexHome, { mode: 0o700 });
const project = mkdtempSync(join(process.env.E2E_ROOT ?? tmpdir(), "project-"));
const stub = join(root, "agenc-stub");
writeFileSync(stub, "#!/bin/sh\necho 'AgenC Core is not part of this test' >&2\nexit 1\n");
chmodSync(stub, 0o755);
const log = [];
const note = (line) => { const l = `${new Date().toISOString()} ${line}`; log.push(l); console.log(l); };
const home = process.env.HOME;
const tidy = (text) => String(text).split(root).join("<run>").split(repo).join("<repo>").split(home).join("~");

const env = {
  HOME: home, USER: process.env.USER, LOGNAME: process.env.USER, SHELL: "/bin/bash", LANG: "en_US.UTF-8",
  PATH: "/usr/local/bin:/usr/bin:/bin",
  AGENC_HOME: join(root, "agenc-home"), AGENC_BIN: stub, AGENC_DESKTOP_OUTSIDE_AGENTS: process.env.E2E_SWITCH ?? "1",
  ...(process.env.E2E_WALLET_SERVICE ? { AGENC_WALLET_SERVICE: process.env.E2E_WALLET_SERVICE } : {}),
  CLAUDE_CONFIG_DIR: claudeConfig, CODEX_HOME: codexHome,
  ELECTRON_DISABLE_SANDBOX: "1", ELECTRON_OZONE_PLATFORM_HINT: "headless",
};
const electron = join(repo, "node_modules", "electron", "dist", "electron");
const port = 9400 + Math.floor(Math.random() * 400);
const child = spawn(electron, [repo, `--user-data-dir=${userData}`, `--remote-debugging-port=${port}`, "--window-size=1440,960", "--use-mock-keychain"],
  { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
let mainLog = "";
child.stdout.on("data", d => { mainLog += d; });
child.stderr.on("data", d => { mainLog += d; });

const results = { switch: env.AGENC_DESKTOP_OUTSIDE_AGENTS };
let cdp;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function shot(name) {
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(captures, `${name}.png`), Buffer.from(data, "base64"));
  note(`capture ${name}.png`);
}
function run(file, args, cwd, ms = 240000) {
  return new Promise((resolve) => {
    const started = Date.now();
    // The person's own environment and login: not the app's throwaway config homes.
    const c = spawn(file, args, { cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = ""; let stderr = "";
    c.stdout.on("data", d => { stdout += d; });
    c.stderr.on("data", d => { stderr += d; });
    const timer = setTimeout(() => c.kill("SIGTERM"), ms);
    c.on("close", code => { clearTimeout(timer); resolve({ code, stdout, stderr, seconds: Math.round((Date.now() - started) / 1000) }); });
  });
}
const rowOf = (name) => `[...document.querySelectorAll(".market-agent")].find(r => r.querySelector(".market-agent-name strong")?.textContent === ${JSON.stringify(name)})`;
async function line(name) {
  return cdp.evaluate(`const row = ${rowOf(name)}; if (!row) return null;
    const select = row.querySelector("select");
    return { chip: row.querySelector(".market-chip")?.textContent ?? null,
      budget: select ? select.options[select.selectedIndex]?.textContent : null,
      earns: !!row.querySelector(".market-toggle"), text: row.querySelector(".market-agent-row").innerText.replace(/\\s+/g, " ").trim() };`);
}
async function clickButton(scope, label) {
  await cdp.evaluate(`const scope = ${scope}; if (!scope) throw new Error("no scope for ${label}");
    const b = [...scope.querySelectorAll("button")].find(e => e.innerText.trim().startsWith(${JSON.stringify(label)}) && !e.disabled);
    if (!b) throw new Error("no enabled button ${label}"); b.click(); return true;`);
}
const FORBIDDEN = /\b(escrow|lamports?|blockchain|on-chain|signature|transaction|rpc|pda|mainnet|devnet|keypair|private key|smart contract|token account)\b/i;
async function wordsCheck(label) {
  const text = await cdp.evaluate(`return document.querySelector(".market-workspace")?.innerText ?? "";`);
  const hit = FORBIDDEN.exec(text);
  const dash = text.includes("—");
  (results.words ??= []).push({ label, forbidden: hit?.[0] ?? null, longDash: dash });
  if (hit || dash) throw new Error(`${label}: forbidden word ${hit?.[0] ?? "long dash"} on screen`);
}
function entryFrom(agent) {
  if (agent === "claude-code") {
    const parsed = JSON.parse(readFileSync(join(claudeConfig, ".claude.json"), "utf8"));
    return parsed.mcpServers?.agenc_market ?? null;
  }
  const text = existsSync(join(codexHome, "config.toml")) ? readFileSync(join(codexHome, "config.toml"), "utf8") : "";
  if (!text.includes("[mcp_servers.agenc_market]")) return null;
  const command = /command = "([^"]+)"/.exec(text)?.[1];
  const args = JSON.parse(/args = (\[[^\]]*\])/.exec(text)?.[1] ?? "[]");
  return { command, args, env: { ELECTRON_RUN_AS_NODE: "1" }, raw: text };
}
const FIND = "Call the market_find tool exactly once with an empty query. Then reply with only the name of the first service it returned. Do not call any other tool.";

try {
  cdp = await connect(port, { timeoutMs: 90000 });
  await cdp.send("Page.enable");
  note("connected to the window");
  await cdp.waitFor(`return document.readyState === "complete" && !!document.querySelector("#root")?.children.length;`, "the app", 90000);
  // Core is a stub here: its start screen offers "Open anyway".
  await cdp.waitFor(`return [...document.querySelectorAll("button")].some(e => e.innerText.trim() === "Open anyway" || e.innerText.trim() === "Market");`, "the start screen", 60000);
  await cdp.evaluate(`const b = [...document.querySelectorAll("button")].find(e => e.innerText.trim() === "Open anyway"); b?.click(); return true;`);
  await sleep(1500);
  await cdp.evaluate(`const b = [...document.querySelectorAll("button")].find(e => e.innerText.trim() === "Market"); if (!b) throw new Error("no Market button"); b.click(); return true;`);
  await cdp.waitFor(`return !!document.querySelector(".market-agents") || !!document.querySelector(".market-notice p");`, "Market's Home", 180000);
  const notice = await cdp.evaluate(`return document.querySelector(".market-notice")?.innerText ?? null;`);
  if (notice !== null && !(await cdp.evaluate(`return !!document.querySelector(".market-agents");`))) throw new Error(`Market did not open: ${notice}`);
  await sleep(1000);
  await shot("market-01-home");
  results.agentsAtStart = await cdp.evaluate(`return [...document.querySelectorAll(".market-agent-name strong")].map(e => e.textContent);`);

  // Add an agent: the person's projects (none here) and "Connect your agent".
  await clickButton(`document.querySelector("#market-agents-title").closest("section")`, "Add an agent");
  const offered = await cdp.waitFor(`return document.querySelector(".market-connect")?.innerText ?? false;`, "Connect your agent", 10000).catch(() => null);
  results.connectOffered = offered;
  note(`Add an agent shows: ${JSON.stringify(offered)}`);
  if (env.AGENC_DESKTOP_OUTSIDE_AGENTS !== "1") {
    await shot("switch-off-add-an-agent");
    results.ok = offered === null;
    throw new Error(results.ok ? "switch off: no Connect your agent (expected)" : "switch off but Connect your agent is shown");
  }
  await wordsCheck("add an agent");
  await shot("market-02-connect-your-agent");

  for (const [agent, label] of [["claude-code", "Claude Code"], ["codex", "Codex"]]) {
    const r = results[agent] = {};
    if (agent === "codex") {
      await clickButton(`document.querySelector("#market-agents-title").closest("section")`, "Add an agent");
      await cdp.waitFor(`return !!document.querySelector(".market-connect");`, "Connect your agent", 10000);
    }
    await clickButton(`document.querySelector(".market-connect")`, label);
    r.sentence = await cdp.waitFor(`return document.querySelector(".market-connect-confirm span")?.textContent ?? false;`, "the sentence", 10000);
    note(`${label}: before Connect the screen says ${JSON.stringify(r.sentence)}`);
    await shot(`market-03-${agent}-before-connect`);
    await clickButton(`document.querySelector(".market-connect-confirm")`, "Connect");
    r.line = await cdp.waitFor(`const row = ${rowOf(label)}; return row && row.querySelector(".market-chip")?.textContent?.startsWith("in ") ? true : false;`, `${label}'s line`, 90000)
      .then(() => line(label));
    note(`${label}: line ${JSON.stringify(r.line)}`);
    const entry = entryFrom(agent);
    r.entry = entry === null ? null : { command: tidy(entry.command), args: entry.args.map(tidy), env: entry.env };
    note(`${label}: its own mcp add wrote ${JSON.stringify(r.entry)}`);
    if (entry === null) throw new Error(`${label}: no entry in the throwaway config`);
    await wordsCheck(`${label} connected`);
    await shot(`market-04-${agent}-connected`);

    // The person's real CLI, own login, one-off settings equal to the entry Connect wrote.
    const cli = agent === "claude-code" ? join(home, ".local", "bin", "claude") : join(home, ".local", "bin", "codex");
    let turn;
    if (agent === "claude-code") {
      const config = join(root, "claude-oneoff.json");
      writeFileSync(config, JSON.stringify({ mcpServers: { agenc_market: { type: "stdio", command: entry.command, args: entry.args, env: entry.env } } }), { mode: 0o600 });
      turn = await run(cli, ["-p", FIND, "--mcp-config", config, "--allowedTools", "mcp__agenc_market__market_find"], project);
    } else {
      const q = (v) => JSON.stringify(v);
      turn = await run(cli, ["-c", `mcp_servers.agenc_market.command=${q(entry.command)}`, "-c", `mcp_servers.agenc_market.args=[${entry.args.map(q).join(", ")}]`,
        "-c", `mcp_servers.agenc_market.env={ ELECTRON_RUN_AS_NODE = "1" }`, "-c", `mcp_servers.agenc_market.tools.market_find.approval_mode="approve"`,
        "exec", "--skip-git-repo-check", FIND], project);
    }
    r.turn = { code: turn.code, seconds: turn.seconds, answer: turn.stdout.trim().split("\n").pop() };
    note(`${label}: real turn exit ${turn.code} in ${turn.seconds} s, answer ${JSON.stringify(r.turn.answer)}`);
    r.lineAfterUse = await cdp.waitFor(`const row = ${rowOf(label)}; const chip = row?.querySelector(".market-chip")?.textContent ?? ""; return chip.includes("used") && !chip.includes("not used") ? chip : false;`, `${label} last used`, 30000)
      .catch(() => null);
    note(`${label}: chip after use ${JSON.stringify(r.lineAfterUse)}`);
    await shot(`market-05-${agent}-used`);
  }

  // A hire above Claude Code's budget (0: asks every time) waits for the person's click in Market.
  const config = join(root, "claude-oneoff.json");
  const hire = run(join(home, ".local", "bin", "claude"), ["-p",
    "Call market_find once with an empty query. Then call market_hire once to hire the first service it returned, with the request \"One short line about the sea\". Then reply with only the status market_hire returned, in a few words. Do not call any other tool.",
    "--mcp-config", config, "--allowedTools", "mcp__agenc_market__market_find,mcp__agenc_market__market_hire"], project, 300000);
  results.approval = await cdp.waitFor(`return document.querySelector(".market-approval .market-approval-ask")?.innerText ?? false;`, "the approval card", 180000);
  note(`approval card: ${JSON.stringify(results.approval)}`);
  await sleep(800);
  await shot("market-06-hire-waits-for-you");
  await clickButton(`document.querySelector(".market-approval")`, "No thanks");
  const hired = await hire;
  results.hireTurn = { code: hired.code, seconds: hired.seconds, answer: hired.stdout.trim().split("\n").slice(-3).join(" ") };
  note(`hire turn after "No thanks": exit ${hired.code} in ${hired.seconds} s, ${JSON.stringify(results.hireTurn.answer)}`);
  await sleep(1500);
  await shot("market-07-after-no-thanks");

  // Disconnect Claude Code: behind More, with the sentence first.
  await clickButton(rowOf("Claude Code"), "More");
  await cdp.waitFor(`return [...document.querySelectorAll(".market-agent-panel span")].some(e => e.textContent === "Its connection");`, "Its connection", 10000);
  results.moreHasPaidJobs = await cdp.evaluate(`const row = ${rowOf("Claude Code")}; return [...row.querySelectorAll(".market-setting span")].some(e => e.textContent === "Paid jobs");`);
  await shot("market-08-claude-more");
  await clickButton(rowOf("Claude Code"), "Disconnect");
  results.disconnectSentence = await cdp.evaluate(`const row = ${rowOf("Claude Code")}; return [...row.querySelectorAll(".market-setting small")].map(e => e.textContent).find(t => t.startsWith("Removes")) ?? null;`);
  await shot("market-09-claude-disconnect-ask");
  await clickButton(rowOf("Claude Code"), "Yes, disconnect");
  await cdp.waitFor(`const row = ${rowOf("Claude Code")}; return row && [...row.querySelectorAll("button")].some(b => b.innerText.trim() === "Connect again");`, "Connect again", 60000);
  await sleep(500);
  results.afterDisconnect = { line: await line("Claude Code"), entry: entryFrom("claude-code") };
  note(`after Disconnect: ${JSON.stringify(results.afterDisconnect)}`);
  await wordsCheck("after disconnect");
  await shot("market-10-claude-disconnected");
  // Its old entry, used again by hand, is refused.
  const again = await run(join(home, ".local", "bin", "claude"), ["-p",
    "Call the market_find tool exactly once with an empty query. Then reply with only the exact text the tool returned. Do not call any other tool.",
    "--mcp-config", config, "--allowedTools", "mcp__agenc_market__market_find"], project);
  results.afterDisconnectTurn = again.stdout.trim();
  note(`Claude Code with its old entry after Disconnect: ${JSON.stringify(results.afterDisconnectTurn)}`);
  results.ok = true;
} catch (error) {
  results.ok ??= false;
  results.error = error instanceof Error ? error.message : String(error);
  note(`${results.ok ? "STOP" : "FAILED"}: ${results.error}`);
  if (cdp && !results.ok) await shot("zz-failure").catch(() => {});
} finally {
  cdp?.close();
  child.kill("SIGTERM");
  await sleep(3000);
  if (child.exitCode === null) child.kill("SIGKILL");
  results.desktopJsonAfterQuit = existsSync(join(userData, "market-connect", "desktop.json"));
  results.connectFiles = existsSync(join(userData, "market-connect")) ? readFileSync(join(userData, "market-connect", "agents.json"), "utf8") : null;
  writeFileSync(join(captures, "e2e-result.json"), tidy(JSON.stringify(results, null, 2)));
  writeFileSync(join(captures, "e2e-main.log"), tidy(mainLog));
  writeFileSync(join(captures, "e2e-steps.log"), tidy(log.join("\n")) + "\n");
  console.log(tidy(JSON.stringify(results, null, 2)));
  rmSync(root, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
}
