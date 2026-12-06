/**
 * The installed broker keeps one purchase per durable key across reconnects:
 * a paired stdio bridge hires with the agent's allowance on, the wallet's
 * reply is dropped after the hire, the client reconnects through a new bridge
 * process, and the wallet holds exactly one job and one debit. Real wallet
 * service on practice money; skipped without a built agenc-protocol checkout
 * (AGENC_PROTOCOL_DIR).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, expect, it } from "vitest";
import { connectWallet } from "../../../vendor/agenc-wallet/socket-client.js";
import { openBackgroundWallet } from "../../../vendor/agenc-wallet/unlock.js";
import { findOnPath } from "../../../shared/commandLaunch.js";

const service = resolve(process.env.AGENC_PROTOCOL_DIR ?? join(__dirname, "..", "..", "..", "..", "..", "agenc-protocol"),
  "packages", "agenc-wallet", "dist", "cli.js");
const bridge = resolve(__dirname, "..", "market-bridge.mjs");
const node = findOnPath("node", process.env);
const live = existsSync(service) && node !== null && process.platform !== "win32";

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

/** A relay in front of the wallet's broker socket that can drop the answer to the next market_hire dispatch. */
function relay(target: string, at: string) {
  const state = { dropNextHire: false, dropped: 0, hireDispatches: 0, hireLookups: 0 };
  const server: Server = createServer((client: Socket) => {
    const upstream = connect(target);
    let pendingHire = false;
    let fromClient = "";
    client.on("data", (chunk) => {
      fromClient += chunk.toString("utf8");
      let end: number;
      while ((end = fromClient.indexOf("\n")) !== -1) {
        const line = fromClient.slice(0, end);
        fromClient = fromClient.slice(end + 1);
        try {
          const message = JSON.parse(line) as { method?: string; params?: { name?: string; lookup?: boolean } };
          if (message.method === "connections.tool" && message.params?.name === "market_hire") {
            if (message.params.lookup) state.hireLookups += 1;
            else {
              state.hireDispatches += 1;
              if (state.dropNextHire) pendingHire = true;
            }
          }
        } catch { /* the hello lines */ }
        upstream.write(line + "\n");
      }
    });
    upstream.on("data", (chunk) => {
      if (pendingHire) {
        // The wallet answered the hire: the reply never reaches the bridge.
        state.dropNextHire = false;
        state.dropped += 1;
        client.destroy();
        upstream.destroy();
        return;
      }
      client.write(chunk);
    });
    const close = () => { client.destroy(); upstream.destroy(); };
    client.on("error", close); upstream.on("error", close); client.on("close", close); upstream.on("close", close);
  });
  server.listen(at);
  cleanup.push(() => new Promise<void>((done) => server.close(() => done())));
  return state;
}

async function bridgeClient(profile: string, code: string) {
  const client = new Client({ name: "generic-client", version: "1" });
  await client.connect(new StdioClientTransport({
    command: node!, args: [bridge, "--paired", profile],
    env: { AGENC_MARKET_PAIR_CODE: code, PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", TMPDIR: process.env.TMPDIR ?? "" },
  }));
  return client;
}

const parsed = (answer: Awaited<ReturnType<Client["callTool"]>>) => JSON.parse((answer.content as { text: string }[])[0]!.text) as Record<string, unknown>;

it.skipIf(!live)("returns the first job and debit when the client reconnects after the hire's reply was dropped", async () => {
  const root = mkdtempSync(join(tmpdir(), "agenc-paired-hire-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const socketPath = join(root, "wallet.sock");
  const unlock = join(root, "wallet.unlock.sock");
  const child: ChildProcess = spawn(node!, [service, "serve", "--network", "sandbox", "--data-dir", root, "--socket", socketPath, "--unlock-socket", unlock],
    { stdio: ["ignore", "ignore", "pipe"], env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR } });
  cleanup.push(() => { child.kill("SIGTERM"); });
  const secret = randomBytes(32), token = randomBytes(32).toString("hex");
  const options = { socketPath: unlock, unlockSecret: secret,
    startup: () => ({ ownerToken: token, unlockSecret: secret.toString("base64"), practiceLamports: "5000000000" }) };
  let opened = false;
  for (let i = 0; i < 120 && !opened; i++) {
    try { await openBackgroundWallet(options); opened = true; } catch { await new Promise((done) => setTimeout(done, 250)); }
  }
  expect(opened).toBe(true);
  const owner = await connectWallet({ socketPath, token });
  cleanup.push(() => owner.close());
  const buyer = await owner.call("agents.create", { name: "Connected buyer" }) as { id: string };
  // The allowance is on: a hire within it goes without asking.
  await owner.call("agents.fund", { agentId: buyer.id, amount: { usdCents: 300 } });
  await owner.call("agents.setBudget", { agentId: buyer.id, perDayCents: 500 });
  const before = (await owner.call("overview", {}) as { agents: { id: string; balance: { lamports: string } }[] }).agents.find((a) => a.id === buyer.id)!.balance;
  const balance = async () => BigInt((await owner.call("overview", {}) as { agents: { id: string; balance: { lamports: string } }[] }).agents.find((a) => a.id === buyer.id)!.balance.lamports);
  const found = await owner.call("market.find", { query: "haiku" }) as { services: { listing: string }[] };
  const listing = found.services[0]!.listing;
  const { code, ...invitation } = await owner.call("connections.invite", {
    agentId: buyer.id, project: "Reconnect fixture", label: "Local fixture", access: "trade",
  }) as { code: string; socket: string };
  const relayed = join(root, "relay.sock");
  const wire = relay(invitation.socket, relayed);
  const profileDir = join(root, "client");
  rmSync(profileDir, { recursive: true, force: true });
  const { mkdirSync } = await import("node:fs");
  mkdirSync(profileDir, { mode: 0o700 });
  const profile = join(profileDir, "fixture.json");
  writeFileSync(profile, JSON.stringify({ ...invitation, socket: relayed }), { mode: 0o600 });
  const args = { service: listing, request: "A haiku about the harbour." };

  // First bridge process: the hire goes out, and its reply is lost.
  wire.dropNextHire = true;
  const first = await bridgeClient(profile, code);
  const lost = await first.callTool({ name: "market_hire", arguments: args });
  expect(lost.isError).toBe(true);
  expect(wire.dropped).toBe(1);
  await first.close();
  const afterDrop = await balance();
  // The purchase key was kept before the first dispatch.
  expect(readdirSync(join(profileDir, "purchase-intents")).some((name) => name.startsWith("id-"))).toBe(true);

  // A new bridge process, the same call with no Core metadata and no operation_id.
  const second = await bridgeClient(profile, code);
  cleanup.push(() => second.close());
  const again = await second.callTool({ name: "market_hire", arguments: args });
  expect(again.isError).toBeFalsy();
  const answer = parsed(again);
  expect(answer.operation_id).toMatch(/^[0-9a-f-]{36}$/);
  // Looked up first, never sent a second time.
  expect(wire.hireLookups).toBeGreaterThanOrEqual(1);
  expect(wire.hireDispatches).toBe(1);

  const jobs = (await owner.call("jobs.list", { role: "buying", limit: 50 }) as { jobs: { id: string; agentId?: string; request?: string; kind?: string }[] }).jobs
    .filter((job) => job.request === args.request);
  expect(jobs).toHaveLength(1);
  const outcome = await owner.call("jobs.callOutcome", { agentId: buyer.id, kind: "hire", key: String(answer.operation_id) }) as
    { job: { id: string }; receipt: { jobId: string; signatures: Record<string, string> } | null };
  expect(outcome.job.id).toBe(jobs[0]!.id);
  expect(JSON.stringify(answer)).toContain(jobs[0]!.id);
  // One debit: the dropped hire took the agent's money once, and the reconnect moved none.
  expect(BigInt(before.lamports) - afterDrop).toBeGreaterThan(0n);
  expect(await balance()).toBe(afterDrop);
  expect(outcome.receipt?.signatures.hire).toBeTruthy();
}, 180_000);
