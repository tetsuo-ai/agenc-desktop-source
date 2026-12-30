import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { connect } from "node:net";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { app, powerMonitor, makeShell, focus, select, decision, clickStop, detach } from "./platform.mjs";
import { side, seed, relay, deliver, answer } from "./fixture.mjs";
import { register } from "qa:register";

const wire = __ELECTRON_QA__ ? connect(Number(process.env.QA_PORT), "127.0.0.1") : null;
const post = (kind, data) => (wire ?? process.stdout).write(JSON.stringify({ kind, data }) + "\n");
const me = side(process.env.QA_SIDE);
const { sessionId } = me;
const info = { sessionId, status: "active", permissionMode: "default", outsideAgent: "claude-code", provider: "anthropic",
  model: "scripted", objective: me.goal, cwd: process.env.HOME, agentId: "qa-" + me.name };
let turn, host, controls, shell;
const active = () => host.active(sessionId, "claude-code");
const bridge = {
  messageInfo: id => id === sessionId ? info : undefined,
  messageTurn: id => id === sessionId ? turn : false,
  showMessageReply: (id, text) => { assert.equal(id, sessionId); post("mirror", text); },
  messageGoal: id => id === sessionId ? me.goal : undefined,
  setMessageToolConfig() {},
  revokeMessageTools() {},
  setMessagesControls(value) { controls = value; },
};
async function init(history) {
  shell = await makeShell();
  seed(me.name, history, post, () => turn);
  register({
    bridge, outsideChats: bridge, mainWindow: shell, browserMcp: { setMessageHost(value) { host = value; } },
    desktopControl: { ui: async (windowId, id, request) =>
      windowId === shell.id && id === sessionId && request.action === "messages.active" && !!turn },
  }, { arc: "a".repeat(64), descriptor: createHash("sha256").update(relay).digest("hex") });
  assert(host && controls, "Desktop did not connect Messages to the chat");
}

let sequence = 0;
async function propose({ button, text }) {
  focus(true);
  select(button);
  turn = "local-" + ++sequence;
  const live = new AbortController();
  try {
    const result = await host({ sessionId, agent: "claude-code", windowId: shell.id,
      signal: live.signal, canShare: () => true, valid: () => !live.signal.aborted },
    { kind: "send", text, contact: "@" + me.peer });
    post("decision", { ...decision(), result });
  } finally {
    turn = undefined;
    focus(false);
    live.abort();
  }
}

async function stop() {
  focus(true);
  if (__ELECTRON_QA__) await clickStop(me.peer);
  else host.stop(sessionId);
  for (let i = 0; i < 80 && active(); i++) await wait(50);
  assert(!active() && !controls.holds(sessionId), "Stop did not release the session");
  if (__ELECTRON_QA__) detach();
  focus(false);
  post("stopped");
}

async function main() {
  const input = createInterface({ input: wire ?? process.stdin });
  post("hello", process.env.QA_RUN);
  for await (const raw of input) {
    const { kind, data } = JSON.parse(raw);
    switch (kind) {
      case "init": await init(data); break;
      case "deliver": deliver(data); break;
      case "propose": await propose(data); break;
      case "answer": answer(data); break;
      case "state": post("state", [active(), controls.holds(sessionId)]); break;
      case "stop": await stop(); break;
      case "sleep": powerMonitor.emit("suspend"); break;
      case "wake": powerMonitor.emit("resume"); break;
      case "quit":
        app.emit("will-quit");
        if (__ELECTRON_QA__) shell.destroy();
        return;
      default: throw Error("Unexpected QA command");
    }
  }
  throw Error("Relay closed");
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  wire?.end();
  if (__ELECTRON_QA__) app.exit(process.exitCode ?? 0);
  else process.exit(process.exitCode ?? 0);
});
