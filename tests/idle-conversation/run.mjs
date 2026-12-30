// From desktop/ under the shared lock. --smoke uses Node pipes on the baseline.
// The default needs the integrated feature, local Electron and xvfb-run.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { access, constants, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { buildDesktop } from "./build.mjs";
import { side } from "./fixture.mjs";

const mode = process.argv[2] ?? "electron";
assert(["electron", "--node", "--smoke"].includes(mode) && process.argv.length <= 3);
const smoke = mode === "--smoke";
const electron = mode === "electron";
const executable = electron ? resolve(process.env.IDLE_QA_ELECTRON ??
  join(import.meta.dirname, "../../node_modules/electron/dist/electron")) : process.execPath;
const dir = await mkdtemp("/tmp/desktop-idle-");
const history = [], live = new Map(), pending = new Map(), sockets = new Set();
const server = createServer(socket => {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
  socket.on("error", () => socket.destroy());
  socket.setTimeout(5000, () => socket.destroy());
  socket.setNoDelay();
  listen(socket, socket);
});

let failure;
function listen(input, output) {
  let client;
  createInterface({ input }).on("line", raw => {
    try {
      const { kind, data } = JSON.parse(raw);
      if (!client) {
        assert(kind === "hello" && pending.has(data), "Unexpected handshake " + kind);
        client = pending.get(data);
        pending.delete(data);
        output.setTimeout?.(0);
        client.output = output;
        client.send("init", history);
        return;
      }
      if (client.quitting) {
        assert.equal(kind, "disconnected", "Unexpected activity during shutdown");
        return;
      }
      if (kind === "line") {
        const line = { id: history.length + 1, from: client.name, text: data, time: new Date().toISOString() };
        history.push(line);
        for (const other of live.values()) if (other.output && !other.quitting) other.send("deliver", line);
      }
      client.events.push({ kind, data });
    } catch (e) {
      if (client || !electron) failure ??= e;
      else output.destroy();
    }
  });
}

function environment(home) {
  return { HOME: home, TMPDIR: home, XDG_CONFIG_HOME: home, XDG_RUNTIME_DIR: home, XDG_CACHE_HOME: home,
    XDG_DATA_HOME: home, AGENC_HOME: join(home, "agenc"), LANG: "C.UTF-8", PATH: "/usr/bin:/bin",
    ...(electron && { DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY,
      QA_PORT: String(server.address().port), DBUS_SESSION_BUS_ADDRESS: "disabled:" }) };
}

async function start(name) {
  const home = join(dir, name);
  // Only the two synthetic profiles in this run opt in. Preserve them on restart.
  const profile = join(home, "profile");
  if (await mkdir(profile, { recursive: true, mode: 0o700 }))
    await writeFile(join(profile, "messages-agents"), "Let agents use Messages.\n", { mode: 0o600, flag: "wx" });
  const run = randomUUID();
  const child = spawn(executable, [...(electron ? [...(process.platform === "darwin" ? [] : ["--ozone-platform=x11"]), "--disable-gpu",
    "--disable-background-networking", "--password-store=basic", "--user-data-dir=" + join(home, "profile")]
    : ["--max-old-space-size=384"]), join(dir, "main/index.cjs")],
  { cwd: home, env: { ...environment(home), QA_SIDE: name, QA_RUN: run },
    stdio: electron ? ["ignore", "ignore", "inherit"] : ["pipe", "pipe", "inherit"] });
  const client = {
    ...side(name), child, events: [],
    send(kind, data) {
      this.output.write(JSON.stringify({ kind, data }) + "\n");
    },
    async next(expected, ms = 15000) {
      const until = performance.now() + ms;
      while (!this.events.length && !failure && performance.now() < until) await wait(20);
      if (failure) throw failure;
      const event = this.events.shift();
      assert(event, `${name} timed out waiting for ${expected} after ${history.length} lines`);
      assert.equal(event.kind, expected, `${name} expected ${expected}, got ${JSON.stringify(event)}`);
      return event.data;
    },
    async state(granted) {
      this.send("state");
      assert.deepEqual(await this.next("state"), [granted, granted], name + " grant and Ask hold");
    },
    async quit() {
      assert.deepEqual(this.events, []);
      this.quitting = true;
      this.send("quit");
      const [code] = await once(child, "exit", { signal: AbortSignal.timeout(8000) });
      assert.equal(code, 0);
      live.delete(name);
    },
  };
  child.on("error", e => { failure ??= e; });
  child.on("exit", (code, signal) => {
    if (!client.quitting) failure ??= Error(`${name} exited (${code ?? signal})`);
  });
  pending.set(run, client);
  live.set(name, client);
  if (!electron) listen(child.stdout, child.stdin);
  assert.equal(await client.next("connected"), 1);
  await client.state(false);
  return client;
}

const allow = "Allow conversation";
const labelled = (client, text) => `Claude Code for ${client.name}: ${text}`;
async function propose(client, button, text) {
  client.send("propose", { button, text });
  const preview = labelled(client, text);
  if (button !== "Cancel") assert.equal(await client.next("line"), preview);
  const box = await client.next("decision");
  assert.deepEqual(box.buttons, ["Cancel", "Send once", allow]);
  assert.equal(box.defaultId, 0);
  assert.equal(box.cancelId, 0);
  assert.equal(box.detail, preview);
  for (const part of [client.peer, side(client.peer).account, "Stop", "Ask"]) assert(box.message.includes(part), part);
  if (!smoke) assert.match(box.message, /idle|background|automatically|on its own|between turns|even when|while (?:you are )?away/i);
  assert.equal(box.result.status, button === "Cancel" ? "declined" : "submitted");
  assert.equal(!!box.result.continuing, button === allow);
  await client.state(button === allow);
}

// Only the integrated app can request an idle completion. No receive calls,
// fake ticks, repeated tool turns or manual grants drive the exchange.
async function model(client, inbound) {
  const prompt = await client.next("model", 80000);
  assert.equal(typeof prompt, "string");
  assert(prompt.includes(inbound), client.name + " missing new text " + inbound);
  assert(prompt.includes(client.goal), client.name + " missing local goal");
  assert(!prompt.includes(side(client.peer).goal), "The peer goal crossed the relay");
}
async function respond(client, text) {
  client.send("answer", text);
  assert.equal(await client.next("line", 80000), labelled(client, text));
  assert.equal(await client.next("mirror"), text);
}

async function exercise() {
  const a = await start("amber");
  let b = await start("indigo");
  await propose(a, "Cancel", "Discard this draft.");
  await propose(a, "Send once", "One sample only.");
  await propose(b, allow, "Ready for review.");
  await wait(smoke ? 350 : 2500);
  await a.state(false);
  await b.state(true);
  console.log("PASS Cancel, Send once and independent conversation approval");

  if (smoke) {
    b.send("sleep");
    await b.next("disconnected");
    b.send("wake");
    assert.equal(await b.next("connected"), 2);
    await b.state(true);
    await b.quit();
    b = await start("indigo");
    await propose(b, allow, "One more review.");
    b.send("stop");
    await b.next("stopped");
    await b.state(false);
    console.log("PASS baseline host suspend, resume, restart and Stop (Node only)");
  } else {
    await propose(a, allow, "Check the queue.");
    await model(b, "Check the queue.");
    await respond(b, "Is the sample ready?");
    await model(a, "Is the sample ready?");
    const before = history.length;
    a.send("stop");
    await a.next("aborted");
    await a.next("stopped");
    a.send("answer", "Late answer must be discarded.");
    await wait(2000);
    await a.state(false);
    assert.equal(history.length, before);
    console.log("PASS Stop aborted a pending model and discarded its late completion");

    await b.state(true);
    await b.quit();
    b = await start("indigo"); // Same synthetic storage, new process.
    await propose(a, allow, "Waiting for a fresh approval.");
    await wait(2500);
    await b.state(false);
    console.log("PASS restarted recipient stayed quiet until a fresh approval");

    let inbound = "Begin the inventory.";
    await propose(b, allow, inbound);
    const first = history.length;
    const began = performance.now();
    for (let round = 1; round <= 20; round++) {
      for (const speaker of [a, b]) {
        await model(speaker, inbound);
        // Keep real time, including the ten-per-minute rolling windows.
        await wait(3200);
        const sleep = speaker === a && round === 5;
        if (sleep) {
          b.send("sleep");
          await b.next("disconnected");
        }
        inbound = speaker.name + " lantern " + String(round).padStart(2, "0");
        await respond(speaker, inbound);
        if (sleep) {
          // A real gap also clears the initial foreground approval traffic.
          await wait(32000);
          assert.deepEqual(b.events, [], "Work dispatched while asleep");
          assert.equal(history.length, first + 9);
          b.send("wake");
          assert.equal(await b.next("connected"), 2);
          await b.state(true);
          console.log("PASS sleep held the new arrival. The next prompt must include it after rechecking the peer.");
        }
      }
      if (round % 5 === 0) console.log(`PASS ${round} idle messages each way`);
    }
    await model(a, inbound);
    a.send("answer", "NO_REPLY");
    await wait(4000);
    assert.deepEqual(a.events, []);
    assert.deepEqual(b.events, []);
    assert.equal(history.length, first + 40);
    assert(performance.now() - began >= 120000);
    console.log("PASS 40 ordered idle replies across multiple minutes, then silent NO_REPLY");
  }
  await a.quit();
  await b.quit();
  if (failure) throw failure;
}

try {
  await buildDesktop(dir, { electron, smoke });
  if (electron) {
    await access(executable, constants.X_OK);
    if (process.platform !== "darwin") assert(/^:\d+(\.\d+)?$/.test(process.env.DISPLAY) && process.env.XAUTHORITY?.includes("xvfb-run."),
      "Run inside a fresh xvfb-run -a");
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
  }
  console.log(electron ? "Desktop Messages • offscreen Electron • private loopback" : "Desktop Messages • Node host check • private pipes");
  await exercise();
} finally {
  for (const socket of sockets) socket.destroy();
  server.close();
  for (const { child } of live.values()) {
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      child.kill("SIGKILL");
      await once(child, "exit");
    }
  }
  await rm(dir, { recursive: true, force: true });
}
