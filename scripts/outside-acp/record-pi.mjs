#!/usr/bin/env node
// Records Pi's RPC mode without a key or sign-in: get_state, the model and thinking lists, one prompt (which
// Pi refuses or fails without a model). Usage: node record-pi.mjs <out.jsonl> <home> <cwd> -- <pi> [args...]
// Lines both ways go to <out.jsonl> as {dir, line}. HOME and PI_CODING_AGENT_DIR point into <home>.
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";

const [out, home, cwd, sep, bin, ...args] = process.argv.slice(2);
if (sep !== "--" || !bin) { console.error("usage: record-pi.mjs out home cwd -- pi args"); process.exit(2); }
mkdirSync(home, { recursive: true });
mkdirSync(cwd, { recursive: true });
writeFileSync(out, "");
const env = { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: `${home}/.pi/agent`, XDG_CONFIG_HOME: `${home}/.config`, TERM: "dumb", NO_COLOR: "1" };
const child = spawn(bin, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
const log = (dir, line) => appendFileSync(out, `${JSON.stringify({ dir, line })}\n`);
let buffer = "";
child.stdout.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  let at;
  while ((at = buffer.indexOf("\n")) >= 0) { const line = buffer.slice(0, at).replace(/\r$/, ""); buffer = buffer.slice(at + 1); if (line.trim()) log("in", line); }
});
child.stderr.on("data", (chunk) => { for (const l of chunk.toString("utf8").split("\n")) if (l.trim()) log("err", l.slice(0, 400)); });
child.on("exit", (code) => log("exit", String(code)));
const send = (record) => { const line = JSON.stringify(record); log("out", line); child.stdin.write(`${line}\n`); };
const wait = (ms) => new Promise(r => setTimeout(r, ms));
await wait(1500);
send({ id: "agenc-1", type: "get_state" });
await wait(800);
send({ id: "agenc-2", type: "get_available_models" });
await wait(800);
send({ id: "agenc-3", type: "get_available_thinking_levels" });
await wait(800);
send({ id: "agenc-4", type: "prompt", message: "Reply with OK." });
await wait(6000);
child.stdin.end();
await wait(2000);
child.kill("SIGTERM");
process.exit(0);
