// Run after npm run build:web. The fixture uses no installed wallet or display.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { helloNonce, helloProof } from "../src/vendor/agenc-wallet/hello-proof.ts";

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "market-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const file = join(root, "agenc-web", "market.mjs");
  for (const dir of [home, join(root, "agenc-web"), join(root, "agenc-wallet")]) mkdirSync(dir, { mode: 0o700 });
  copyFileSync(new URL("../out/agenc-web/market.mjs", import.meta.url), file);
  const env = { HOME: home, AGENC_MARKET_BRIDGE: "ignored", AGENC_MARKET_REAL_EARNING: "open" };
  function command(...args) {
    return spawnSync(process.execPath, [file, ...args], { env, encoding: "utf8", timeout: 5000 });
  }
  function launch(hasGrant = false) {
    const child = spawn(process.execPath, [file, ...(hasGrant ? ["--agent-channel"] : [])],
      { env, stdio: ["pipe", "pipe", "pipe", hasGrant ? "pipe" : "ignore"], timeout: 10_000 });
    t.after(() => child.kill());
    let errors = "";
    child.stderr.on("data", chunk => errors += chunk);
    const done = once(child, "close");
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    let seq = 0;
    async function rpc(method, params) {
      const id = ++seq;
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      for (;;) {
        const next = await lines.next();
        assert.equal(next.done, false, errors);
        const result = JSON.parse(next.value);
        if (result.id === id) return result;
      }
    }
    async function list() {
      const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fixture", version: "1" } });
      assert.equal(init.result.serverInfo.name, "agenc-market");
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
      return (await rpc("tools/list", {})).result.tools.map(tool => tool.name);
    }
    return { child, list, rpc, done, errors: () => errors };
  }
  return { home, root, command, launch };
}

test("starts without a display and ignores an unpinned catalog and ambient wallet settings", async t => {
  const { root, home, command, launch } = fixture(t);
  writeFileSync(join(root, "agenc-wallet", "service.mjs"), "throw Error('Unexpected catalog launch')");
  const check = command("--check");
  assert.equal(check.status, 0, check.stderr);
  assert.deepEqual(JSON.parse(check.stdout), {
    transport: "stdio", display: false, wallet: "unbound", publicCatalog: false, openTasks: true, paidWorker: false,
    requires: "An agent grant for wallet tools and an eligible isolated worker for paid jobs.",
  });
  const find = command("--find", "example");
  assert.equal(find.status, 1);
  assert.deepEqual(JSON.parse(find.stdout), { ok: false, error: "The pinned public catalog is unavailable." });
  const bot = launch();
  assert.deepEqual(await bot.list(), ["market_open_tasks"]);
  const blocked = await bot.rpc("tools/call", { name: "market_hire", arguments: {} });
  assert.ok(blocked.error || blocked.result?.isError);
  bot.child.stdin.end();
  assert.deepEqual(await bot.done, [0, null]);
  assert.deepEqual(readdirSync(home), []);
});

test("says where to search instead when it comes without the wallet part", t => {
  const { command } = fixture(t);
  const find = command("--find", "example");
  assert.equal(find.status, 1);
  assert.deepEqual(JSON.parse(find.stdout), { ok: false,
    error: "This version without a window cannot search services, so look for them in the AgenC Desktop app, in Market under Hire." });
  assert.deepEqual(JSON.parse(command("--check").stdout), {
    transport: "stdio", display: false, wallet: "not included", publicCatalog: false, openTasks: true, paidWorker: false,
    requires: "This version without a window has no wallet. It reads open jobs. To hire or to take paid jobs use the AgenC Desktop app or the command line tool.",
  });
});

test("rejects missing, oversized and malformed agent grants without echoing input", async t => {
  const { command, launch } = fixture(t);
  assert.equal(command("--agent-channel").status, 1);
  for (const value of ["", "invalid", "x".repeat(8200), JSON.stringify({ agentToken: "private-value" })]) {
    const bot = launch(true);
    bot.child.stdio[3].end(value);
    assert.deepEqual(await bot.done, [1, null]);
    assert.match(bot.errors(), /^AgenC Market could not start/);
    assert.doesNotMatch(bot.errors(), /invalid|xxxx|private-value/);
  }
});

async function bind(t, { role = "agent", access = "read", capabilities = [], other = false, lifetime = 60000, delivery = false, scope, changeHash = false } = {}) {
  const { root, home, launch } = fixture(t);
  const socketPath = join(root, "test.sock");
  const agentId = "practice";
  const agentToken = randomBytes(32).toString("hex");
  const requests = [];
  const server = createServer(socket => {
    let context;
    createInterface({ input: socket }).on("line", line => {
      const req = JSON.parse(line);
      const send = msg => socket.write(JSON.stringify(msg) + "\n");
      if (req.hello === 2 && req.nonce) {
        assert.equal(req.actAs, agentId);
        context = { serverNonce: helloNonce(), clientNonce: req.nonce, actAs: req.actAs, events: req.events };
        send({ hello: 2, nonce: context.serverNonce, proofs: [helloProof(agentToken, "server", context)] });
      } else if (req.hello === 2) {
        assert.equal(req.proof, helloProof(agentToken, "client", context));
        send({ hello: 1, ok: true, role, agentId: other ? "other" : agentId });
      } else {
        requests.push(req.method);
        if (scope && req.method === "work.list") {
          return send({ id: req.id, ok: true, result: { held: { task: scope.task, claimId: scope.claimId } } });
        }
        if (scope && req.method === "work.write") {
          assert.equal(req.params.claimId, scope.claimId);
          assert.equal(req.params.task, scope.task);
          return send({ id: req.id, ok: true, result: { hash: changeHash ? "0".repeat(64) : scope.textHash } });
        }
        if (scope && req.method === "work.quote") {
          assert.equal(req.params.agentId, agentId);
          assert.equal(req.params.task, scope.task);
          assert.equal(req.params.expectedResultHash, scope.textHash);
          return send({ id: req.id, ok: true, result: { action: scope.action, agentId, expiresAt: Date.now() + 30000,
            job: { task: scope.task, claimId: scope.claimId, resultHash: scope.textHash }, id: "owner-only-quote" } });
        }
        if (delivery && req.method === "jobs.readDeliveryChunk") {
          const { part, offset } = req.params;
          const data = part === "text" ? "Hello" : "world!";
          const base64 = Buffer.from(data.slice(offset, offset + 4)).toString("base64");
          return send({ id: req.id, ok: true, result: { part, offset, base64, totalBytes: data.length,
            manifest: "a".repeat(64), challenge: "fixture", inspected: false } });
        }
        if (delivery && req.method === "jobs.acknowledgeDeliveryChunk") {
          const { part, offset } = req.params.ack;
          return send({ id: req.id, ok: true, result: { inspected: part === "report.txt" && offset === 4 } });
        }
        assert.equal(req.params.agentId, agentId);
        send({ id: req.id, ok: true, result: { jobs: [], held: null, next: null } });
      }
    });
  });
  server.listen(socketPath);
  await once(server, "listening");
  t.after(() => server.close());
  const bot = launch(true);
  bot.child.stdio[3].write(JSON.stringify({ socketPath, agentId, agentToken, network: "sandbox", access, capabilities,
    expiresAt: Date.now() + lifetime, ...(scope ? { scope } : { installation: { id: randomUUID(), journal: home } }) }) + "\n");
  return { ...bot, requests };
}

test("refuses an owner or a different agent before sending wallet calls", async t => {
  for (const opts of [{ role: "owner" }, { other: true }]) {
    const bot = await bind(t, opts);
    assert.deepEqual(await bot.done, [1, null]);
    assert.deepEqual(bot.requests, []);
  }
});

test("a read grant can list its own work and cannot request a claim", async t => {
  const bot = await bind(t, { capabilities: ["chosen-work", "scoped-work"] });
  const tools = await bot.list();
  assert.ok(tools.includes("market_work"));
  assert.ok(!tools.includes("market_hire") && !tools.includes("market_offer"));
  const work = action => bot.rpc("tools/call", { name: "market_work", arguments: { action } });
  const page = await work("list");
  assert.equal(page.result.structuredContent.ok, true);
  assert.deepEqual(JSON.parse(page.result.content[0].text), page.result.structuredContent);
  assert.equal((await work("claim")).result.isError, true);
  assert.deepEqual(bot.requests, ["work.list"]);
  bot.child.stdin.end();
  assert.deepEqual(await bot.done, [0, null]);
});

test("a trade grant alone cannot enable a missing worker or seller controller", async t => {
  const bot = await bind(t, { access: "trade" });
  const names = await bot.list();
  assert.ok(names.includes("market_hire") && names.includes("market_post"));
  assert.ok(!names.includes("market_work") && !names.includes("market_offer"));
  bot.child.stdin.end();
  assert.deepEqual(await bot.done, [0, null]);
});

test("an expired grant never starts an agent session", async t => {
  const bot = await bind(t, { lifetime: -1 });
  assert.deepEqual(await bot.done, [1, null]);
  assert.deepEqual(bot.requests, []);
});

test("a connected agent stops at the host deadline even with MCP open", async t => {
  const bot = await bind(t, { lifetime: 2000 });
  assert.ok((await bot.list()).includes("market_status"));
  assert.deepEqual(await bot.done, [0, null]);
  assert.deepEqual(bot.requests, []);
});

test("losing the host or writing a second frame closes the session", async t => {
  for (const action of ["disconnect", "rewrite"]) {
    const bot = await bind(t, { access: "trade" });
    assert.ok((await bot.list()).includes("market_post"));
    if (action === "disconnect") bot.child.stdio[3].end();
    else bot.child.stdio[3].write("another-grant\n");
    assert.deepEqual(await bot.done, [0, null]);
    assert.deepEqual(bot.requests, []);
    assert.doesNotMatch(bot.errors(), /another-grant/);
  }
});

test("read grants advertise only available conversation and inquiry actions", async t => {
  const bot = await bind(t);
  await bot.list();
  const tools = (await bot.rpc("tools/list", {})).result.tools;
  const inputs = name => tools.find(tool => tool.name === name).inputSchema.properties;
  assert.deepEqual(inputs("market_job").action.enum, ["status", "history"]);
  assert.equal(inputs("market_job").message, undefined);
  assert.deepEqual(Object.keys(inputs("market_inquiry")).sort(), ["action", "listing"]);
  for (const [name, args] of [
    ["market_job", { jobId: "job", action: "readDeliveryChunk", part: "text", offset: 0 }],
    ["market_inquiry", { listing: "1".repeat(32), action: "ask", text: "Test" }],
  ]) assert.equal((await bot.rpc("tools/call", { name, arguments: args })).result.isError, true);
  assert.deepEqual(bot.requests, []);
  bot.child.stdin.end();
  assert.deepEqual(await bot.done, [0, null]);
});

test("a bot can follow delivery offsets and distinguish the last part from the last byte", async t => {
  const bot = await bind(t, { access: "trade", delivery: true });
  await bot.list();
  async function read(part, offset) {
    const value = (await bot.rpc("tools/call", { name: "market_job",
      arguments: { jobId: "job", action: "readDeliveryChunk", part, offset } })).result;
    assert.deepEqual(value.structuredContent, JSON.parse(value.content[0].text));
    return value.structuredContent;
  }
  for (const part of ["text", "report.txt"]) {
    const first = await read(part, 0);
    assert.equal(first.all_parts_received, false);
    assert.equal(first.next_offset, 4);
    const final = await read(part, first.next_offset);
    assert.equal(final.next_offset, null);
    assert.equal(final.all_parts_received, part === "report.txt");
  }
  const invalid = await read("report.txt", 7);
  assert.equal(invalid.ok, false);
  assert.equal(bot.requests.filter(name => name === "jobs.acknowledgeDeliveryChunk").length, 4);
  bot.child.stdin.end();
  assert.deepEqual(await bot.done, [0, null]);
});

const preselected = "A".repeat(43);
const work = { access: "work", capabilities: ["chosen-work", "scoped-work", "own-delivery-v2"] };
const claimScope = { task: preselected, action: "claim" };

test("the scoped worker can propose just one claim for one task", async t => {
  const bot = await bind(t, { ...work, scope: claimScope });
  assert.deepEqual(await bot.list(), ["market_work"]);
  const invoke = args => bot.rpc("tools/call", { name: "market_work", arguments: args });
  for (const args of [{ ...claimScope, task: "B".repeat(43) }, { ...claimScope, action: "release" },
      { ...claimScope, action: "submit", text: "unrequested" }, { ...claimScope, action: "list" }]) {
    const r = await invoke(args);
    assert.ok(r.error || r.result?.isError);
  }
  assert.deepEqual(bot.requests, []);
  const res = await invoke(claimScope);
  assert.equal(res.result.structuredContent.outcome, "waiting");
  assert.doesNotMatch(JSON.stringify(res), /owner-only-quote/);
  assert.equal((await invoke(claimScope)).result.structuredContent.outcome, "closed");
  assert.deepEqual(bot.requests, ["work.quote"]);
  bot.child.stdin.end();
  await bot.done;
});

test("a proposal binds the exact UTF-8 text and the saved digest", async t => {
  const text = "Welcome to the café!\n";
  const scope = { task: preselected, action: "submit", claimId: "chosen", textHash: createHash("sha256").update(text).digest("hex") };
  for (const changeHash of [false, true]) {
    const bot = await bind(t, { ...work, scope, changeHash });
    assert.deepEqual(await bot.list(), ["market_work"]);
    const submit = async text => (await bot.rpc("tools/call", { name: "market_work",
      arguments: { task: preselected, action: "submit", text } })).result.structuredContent;
    assert.equal((await submit(text.trim())).outcome, "refused");
    assert.deepEqual(bot.requests, []);
    assert.equal((await submit(text)).outcome, changeHash ? "unknown" : "waiting");
    assert.equal((await submit(text)).outcome, "closed");
    assert.deepEqual(bot.requests, changeHash ? ["work.list","work.write"] : ["work.list","work.write","work.quote"]);
    bot.child.stdin.end();
    await bot.done;
  }
});

test("a scoped worker refuses broad grants, incomplete scopes and long leases", async t => {
  const { launch, root, home } = fixture(t);
  for (const changes of [{ capabilities: [] }, { scope: { task: preselected, action: "release" } },
      { scope: { task: preselected, action: "submit" } }, { expiresAt: Date.now() + 600000 },
      { installation: { id: randomUUID(), journal: home } }]) {
    const bot = launch(true);
    bot.child.stdio[3].write(JSON.stringify({ ...work, agentId: "worker", agentToken: "a".repeat(64),
      socketPath: join(root, "missing.sock"), network: "sandbox", expiresAt: Date.now() + 20000,
      scope: claimScope, ...changes }) + "\n");
    assert.deepEqual(await bot.done, [1, null]);
    assert.doesNotMatch(bot.errors(), /aaaaaa|missing.sock/);
  }
});
