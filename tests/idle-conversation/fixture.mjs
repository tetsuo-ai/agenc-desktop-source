// Test doubles for the helper Session, saved synthetic identity and text model.
// Messages still owns review, grants, cursors, timing, filtering and dispatch.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

export const idleAvailable = () => true;
export function side(name) {
  const amber = name === "amber";
  assert(amber || name === "indigo");
  return {
    name, peer: amber ? "indigo" : "amber", account: "a_" + (amber ? "A" : "B").repeat(22),
    sessionId: name + "-chat", goal: amber ? "Catalogue the amber lanterns" : "Sort the indigo lanterns",
  };
}

export const relay = "idle-qa-loopback";
let me, peer, post, notify, turns, history;
export function seed(name, lines, send, currentTurn) {
  me = side(name);
  peer = side(me.peer);
  history = lines;
  post = send;
  turns = currentTurn;
}

export class Vault {
  file = join(process.env.HOME, "usage.json");
  exists() { return true; }
  profile() { return true; }
  deletion() { return false; }
  read() {
    return {
      owner: me.account, name: me.name, pending: "ready", discoverable: true, locked: false,
      local: "synthetic fixture only", peers: { [peer.account]: { accepted: true } },
      agentUsage: existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : undefined,
    };
  }
  write(state) {
    if (state.agentUsage) writeFileSync(this.file, JSON.stringify(state.agentUsage), { mode: 0o600 });
  }
}
export function newIdentity() { throw Error("No signup in QA"); }
export class SafeError extends Error {}
export class IdentityDiffers extends SafeError { code = "IDENTITY_DIFFERS"; }
export class LoginRefused extends SafeError {}
export class NameTaken extends SafeError {}
export class SignupBusy extends SafeError {}
export async function inspect() {}
export class MessageConnection {
  static bundled() { return new MessageConnection(); }
  state = "hidden";
  route() { return "onion:127.0.0.1:4141"; }
  stop() {}
}

export function deliver(line) {
  assert.equal(line.id, history.length + 1);
  history.push(line);
  notify?.("message");
}

let connections = 0, checked = 0;
export async function start(_setup, _local, create, signal, event) {
  assert.equal(create, false);
  assert(!notify);
  const generation = ++connections;
  notify = event;
  const stop = () => {
    if (notify === event) {
      notify = undefined;
      post("disconnected");
    }
  };
  signal.addEventListener("abort", stop, { once: true });
  let first = true;
  return { stop, async call(method, params) {
    signal.throwIfAborted();
    const chat = { id: 1, with: { person: peer.account }, unread: history.filter(x => x.from === peer.name).length,
      waiting: 0, state: "active", hold: null };
    switch (method) {
      case "settings": return { route: "onion:127.0.0.1:4141", relay };
      case "account": return { id: me.account, is_removed: false };
      case "stay_connected": return null;
      case "status": return { status: "online", has_chats: true, nickname: me.name };
      case "retention":
        if (first) {
          first = false;
          setImmediate(() => post("connected", generation));
        }
        return { retention: "forever" };
      case "chats": return [chat];
      case "chat": assert.equal(params.chat, 1); return chat;
      case "nicknames": return { [peer.account]: peer.name };
      case "person":
        assert.equal(params.account, peer.account);
        checked = generation;
        return { account: peer.account, nickname: peer.name, has_new_identity: false,
          is_verified: true, safety_number: "12345 67890 12345" };
      case "messages":
        assert.equal(params.chat, 1);
        return history.slice(-params.limit).map(({ id, from, text, time }) => ({
          id, chat: 1, account: side(from).account, time, status: from === me.name ? "sent" : "received",
          differs: false, body: { text },
        }));
      case "send":
        assert.equal(params.chat, 1);
        post("line", params.text);
        return null;
      default: throw Error("Unexpected helper method " + method);
    }
  } };
}

// Hold completion outside the inbox. Stop must abort the supplied signal AND
// discard a model that still returns a late answer after cancellation.
let pending;
export async function idleEngine(info, prompt, signal) {
  if (pending || turns() !== undefined || !notify || checked !== connections || info.sessionId !== me.sessionId ||
      info.permissionMode !== "default" || !(signal instanceof AbortSignal) || signal.aborted) {
    post("fatal", "Model called concurrently, outside an idle verified Ask session, or with an invalid signal");
    throw Error("Unexpected model invocation");
  }
  const abort = () => post("aborted");
  signal.addEventListener("abort", abort, { once: true });
  try {
    post("model", prompt);
    return await new Promise(resolve => { pending = resolve; });
  } finally {
    pending = undefined;
    signal.removeEventListener("abort", abort);
  }
}
export function answer(text) {
  assert(pending, "No model call to complete");
  pending(text);
}
