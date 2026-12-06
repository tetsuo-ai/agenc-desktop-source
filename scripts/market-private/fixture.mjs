// Local two-wallet test process for the Electron panel checks. All chain
// reads and transactions use the protocol test suite's stock LiteSVM.
import { createRequire } from "node:module";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";

const w = resolve(process.env.AGENC_PROTOCOL_DIR, "packages/agenc-wallet");
const require = createRequire(import.meta.url);
const { startWorld, eventually, setEarnWithApproval, REVIEW_ALLOWANCE } = require(join(w, "tests-e2e/harness.ts"));
const { AgencWallet } = require(join(w, "src/wallet.ts"));
const { ExchangeRelay } = require(join(w, "src/exchange-relay.ts"));
const { stageInputSelection } = require(join(w, "src/client/job-exchange.ts"));
const { privateInputCriterion } = require(join(w, "src/private-inputs.ts"));
const { createPrivateJobRoomHooks } = require("../../src/main/market/jobRoom/jobExchange.ts");
const hash = data => createHash("sha256").update(data).digest("hex");
const root = mkdtempSync(join(tmpdir(), "private-panel-fixture-"));
const pointerFile = join(root, "pointer");
const world = await startWorld({ config: { now: Date.now } });
const { sandbox } = world;
let wallet = world.wallet;
const processing = "The isolated report model may read these files.";
const brief = "Prepare a report about the sample.";
const room = hash("named local room");
const program = "const fs=require('node:fs');const t=setInterval(()=>{if(fs.existsSync(process.argv[1])){clearInterval(t);process.stdout.write(fs.readFileSync(process.argv[1]))}},50)";
const seller = await AgencWallet.open({ dataDir: join(root, "provider"), unlockSecret: randomBytes(32), chain: sandbox.chain,
  services: sandbox.services, prices: sandbox.prices, earn: { checkExecutionReady: async () => {}, pollIntervalMs: 120,
    executor: { argv: [process.execPath, "-e", program, pointerFile, "{prompt}"], mode: "sandboxed", envAllowlist: [], timeoutMs: 90000 } } });
sandbox.fund(seller.mainAddress, 5000000000n);
const provider = await seller.createAgent("Provider"), buyer = await wallet.createAgent("Buyer");
await wallet.fundAgent(buyer.id, { usdCents: 900 });
await wallet.setPolicy(buyer.id, { askAboveCents: 500, refill: REVIEW_ALLOWANCE });
const events = [];
const relay = new ExchangeRelay("http://127.0.0.1", async (_, init) => {
  const packet = JSON.parse(init.body);
  if (packet.header.purpose === "collect") {
    const [hash] = JSON.parse(packet.payload);
    return Response.json({ packet: events.find(e => e.header.id === hash && e.header.purpose === "output") ?? null });
  }
  if (packet.header.purpose === "read") {
    const [cursor] = JSON.parse(packet.payload);
    return Response.json({ packet: events[cursor] ?? null, cursor: events[cursor] ? cursor + 1 : cursor });
  }
  if (!events.some(e => e.signature === packet.signature)) events.push(packet);
  return Response.json({ cursor: events.length });
});
const criteria = ["Include a sample table."];
let client, worker, hooks, job, workerJob, receipt, repairs = [], delivery, resumed = 0;
const agreement = { requiredFiles: ["report.csv"], allowTextOnly: false };
const resultBytes = Buffer.from("sample,34\n".repeat(6000));
async function snapshot() {
  const thread = await client?.status();
  return { brief, criteria, processing, me: buyer.address, recipient: provider.address, grant: receipt ? null : await client?.grantPreview(),
    receipt: thread?.receipt, workerReceipt: receipt, entries: thread?.entries ?? [], deadline: thread?.deadline ?? Date.now() + 60000,
    waiting: thread?.waiting ? "waitingForBuyer" : null, repairs, delivery, resumed };
}
async function call(op, arg) {
  switch (op) {
    case "stage": {
      const req = await stageInputSelection(arg, parts => wallet.stageJobInputs(parts, provider.address, processing, agreement));
      ({ job } = await wallet.post({ agentId: buyer.id, request: brief, reward: { usdCents: 45 }, acceptance: [...criteria, privateInputCriterion(req)] }));
      await setEarnWithApproval(seller, provider.id, true, 10);
      await eventually(async () => (await wallet.getJob(job.id, true)).status === "working");
      workerJob = "earn_" + provider.id + "_" + job.task;
      client = await wallet.jobExchangeSession(job.id, room, relay, buyer.id);
      worker = await seller.jobExchangeSession(workerJob, room, relay, provider.id);
      await client.join(); await worker.join(); await client.refresh(); await worker.refresh();
      break;
    }
    case "release": {
      await client.release(arg.parties, arg.keySignature); await worker.refresh();
      await assert.rejects(createPrivateJobRoomHooks(worker, hash("a different room"), processing));
      hooks = await createPrivateJobRoomHooks(worker, room, processing);
      writeFileSync(join(root, "disk"), hooks.privateInput.image);
      mkdirSync(join(root, "inbox"));
      const line = execFileSync("python3", ["-I", resolve("src/main/market/jobRoom/guest/inbox.py"), join(root, "disk"), join(root, "inbox")], { encoding: "utf8" });
      await assert.rejects(hooks.privateInput.acknowledge("imported wrong"));
      await hooks.privateInput.acknowledge(line);
      receipt = (await worker.status()).receipt;
      await client.refresh(); assert.deepEqual((await client.status()).receipt, receipt);
      await worker.send({ id: randomBytes(16).toString("hex"), kind: "question", parent: null, body: "Which sample period?" });
      await client.refresh(); assert.equal(await worker.roomTurnState(), "parked");
      repairs = (await hooks.delivery("Report complete.", "JOBROOM-EXPORT 1\nSKIP report.csv larger-than-256-kb\nDONE")).repairs;
      break;
    }
    case "restart":
      await wallet.close(); wallet = await world.reopen();
      client = await wallet.jobExchangeSession(job.id, room, relay, buyer.id);
      worker = await seller.jobExchangeSession(workerJob, room, relay, provider.id);
      hooks = await createPrivateJobRoomHooks(worker, room, processing);
      assert.equal(hooks.privateInput.expected.commitment, receipt.commitment);
      assert.equal(await worker.roomTurnState(), "parked");
      break;
    case "send":
      await client.send({ id: randomBytes(16).toString("hex"), ...arg }); await worker.refresh();
      await worker.conversation.resume(async () => { resumed++; });
      await client.refresh();
      break;
    case "repair": {
      assert.equal(resumed, 1);
      const exported = `JOBROOM-EXPORT 1\nFILE report.csv ${resultBytes.length}\n${resultBytes.toString("base64").match(/.{1,76}/g).join("\n")}\nEND\nDONE\n`;
      const result = await hooks.delivery("Sample report is ready.", exported);
      assert.deepEqual(result.files, []);
      const pointer = result.protectedPointer;
      assert.match(pointer, /^agenc\.private-output\.v2:[a-f0-9]{64}$/);
      assert.deepEqual(await hooks.delivery("Sample report is ready.", exported), result);
      writeFileSync(pointerFile, pointer);
      await eventually(async () => (await wallet.getJob(job.id, true)).status === "delivered");
      delivery = await wallet.collectJobOutput(job.id, relay, buyer.id);
      repairs = [];
      break;
    }
    case "file": {
      let offset = 0; const chunks = [];
      while (offset < arg.bytes) {
        const part = await wallet.readOwnerDeliveryChunk(job.id, arg.name, offset);
        const bytes = Buffer.from(part.base64, "base64");
        chunks.push(bytes); offset += bytes.length;
      }
      assert.deepEqual(Buffer.concat(chunks), resultBytes);
      return { bytes: offset, sha256: hash(Buffer.concat(chunks)) };
    }
    case "state": break;
    default: throw Error("Unknown fixture action.");
  }
  return snapshot();
}
process.on("message", async ({ id, op, arg }) => {
  try { process.send({ id, result: await call(op, arg) }); }
  catch (error) { process.send({ id, error: error.stack }); }
});
process.on("disconnect", async () => {
  await seller.close(); await wallet.close(); rmSync(root, { recursive: true, force: true }); rmSync(world.dataDir, { recursive: true, force: true });
});
