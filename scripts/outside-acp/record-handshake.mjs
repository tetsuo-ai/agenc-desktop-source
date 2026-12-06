#!/usr/bin/env node
// Records an ACP agent's handshake without signing in: initialize, then
// session/new in an empty folder, then (if a session came back) nothing more.
// Usage: node record-handshake.mjs <out.jsonl> <home> <cwd> -- <binary> [args...]
// Every line both ways goes to <out.jsonl> as {dir:"out"|"in"|"err", line}.
// With RECORD_PROMPT set, it also sends that prompt in the new session and
// answers each permission request with the agent's "allow once" choice
// (never wider), then waits for the turn to end. Use only a free model.
// HOME and the agent's own home variables point at <home>, a throwaway folder.
import { spawn } from "node:child_process";
import { writeFileSync, appendFileSync, mkdirSync } from "node:fs";

const [out, home, cwd, sep, bin, ...args] = process.argv.slice(2);
if (sep !== "--" || !bin) { console.error("usage: record-handshake.mjs out home cwd -- bin args"); process.exit(2); }
mkdirSync(home, { recursive: true });
mkdirSync(cwd, { recursive: true });
writeFileSync(out, "");
const env = {
  PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: `${home}/.config`, XDG_DATA_HOME: `${home}/.local/share`,
  XDG_CACHE_HOME: `${home}/.cache`, XDG_STATE_HOME: `${home}/.local/state`, GROK_HOME: `${home}/.grok`,
  GEMINI_CLI_HOME: home, HERMES_HOME: `${home}/.hermes`, PI_CODING_AGENT_DIR: `${home}/.pi/agent`, TERM: "dumb",
  NO_COLOR: "1", LANG: "C.UTF-8",
};
const child = spawn(bin, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
const log = (dir, line) => appendFileSync(out, `${JSON.stringify({ dir, line })}\n`);
let buffer = "";
let nextId = 1;
const waiting = new Map();
const send = (method, params) => new Promise((resolve) => {
  const id = nextId++;
  const line = JSON.stringify({ jsonrpc: "2.0", id, method, params });
  log("out", line);
  waiting.set(id, resolve);
  child.stdin.write(`${line}\n`);
  setTimeout(() => { if (waiting.delete(id)) resolve({ timeout: true }); }, Number(process.env.RECORD_TIMEOUT_MS ?? 45000));
});
child.stdout.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  let at;
  while ((at = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, at).trim();
    buffer = buffer.slice(at + 1);
    if (!line) continue;
    log("in", line);
    try {
      const msg = JSON.parse(line);
      if (msg.id !== undefined && msg.method === undefined && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
      else if (msg.id !== undefined && msg.method === "session/request_permission" && process.env.RECORD_PROMPT) {
        const once = (msg.params?.options ?? []).find((o) => o.kind === "allow_once");
        const reply = JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { outcome: once ? { outcome: "selected", optionId: once.optionId } : { outcome: "cancelled" } } });
        log("out", reply); child.stdin.write(`${reply}\n`);
      }
      else if (msg.id !== undefined && msg.method !== undefined) {
        // A request from the agent: refuse it, never grant anything.
        const reply = JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "not offered by the recorder" } });
        log("out", reply); child.stdin.write(`${reply}\n`);
      }
    } catch { /* not JSON */ }
  }
});
child.stderr.on("data", (chunk) => { for (const l of chunk.toString("utf8").split("\n")) if (l.trim()) log("err", l.slice(0, 400)); });
child.on("exit", (code) => { log("exit", String(code)); });
const init = await send("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  clientInfo: { name: "agenc_desktop", title: "AgenC Desktop", version: "0.1.12" } });
if (!init.timeout && init.result) {
  const session = await send("session/new", { cwd, mcpServers: [] });
  if (process.env.RECORD_PROMPT && session.result?.sessionId) {
    await send("session/prompt", { sessionId: session.result.sessionId, prompt: [{ type: "text", text: process.env.RECORD_PROMPT }] });
  }
}
setTimeout(() => { child.kill("SIGTERM"); setTimeout(() => process.exit(0), 500); }, 1500);
