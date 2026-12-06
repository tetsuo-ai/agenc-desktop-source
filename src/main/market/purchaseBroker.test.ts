// The Desktop broker's purchase journal under attack, and owner-only fields in chat tool arguments:
// a corrupt, truncated or unwritable journal sends nothing, two bridges at once make one job, a reworded
// retry without its ID is refused, IDs cannot cross installations or payers, and one unnamed purchase slot
// shared by two projects of one installation never pays for the wrong terms.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { installDesktopSchemaBoundary } from "../desktopSchemaBoundary.js";
import { WalletClientError, type WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import { MarketCallBook } from "./marketCalls.js";
import { registerMarketTools, type MarketToolHost } from "./marketTools.js";

const LISTING = "FakeListing111111111111111111111111111111111";
const usd = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });
const closers: Array<() => unknown> = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

/** A wallet that keeps one job per (agent, key), as the real one does. */
function wallet() {
  const jobs = new Map<string, Record<string, unknown>>();
  const hires: Record<string, unknown>[] = [];
  let slow: Promise<void> | null = null;
  const callAs = (agentId: string) => async (method: string, params: unknown): Promise<unknown> => {
    const input = params as Record<string, unknown>;
    if (method === "market.hire") {
      hires.push(input);
      if (slow) await slow;
      const key = agentId + "\n" + String(input.idempotencyKey);
      if (!jobs.has(key)) jobs.set(key, { id: `job_${jobs.size + 1}`, kind: "hire", role: "buying", status: "starting", statusText: "Starting.", title: "Haiku",
        agentId, price: usd(20), request: input.request, acceptance: [], result: null, autoRefundAt: null, autoApproveAt: null, error: null });
      return { job: jobs.get(key), approval: null };
    }
    if (method === "jobs.callOutcome") {
      const found = jobs.get(agentId + "\n" + String(input.key));
      if (!found) throw new WalletClientError("NOT_FOUND", "Unknown call.");
      return { job: found, approval: null };
    }
    return {};
  };
  return { callAs, hires, jobs, hold() { let go!: () => void; slow = new Promise<void>(r => { go = r; }); return () => { slow = null; go(); }; } };
}

async function bridge(w: ReturnType<typeof wallet>, folder: string, installation: { id: string; project: string }, agentId = "agent_1") {
  const client = { role: "agent", agentId, call: w.callAs(agentId), close: () => {} } as unknown as WalletClient;
  const host: MarketToolHost = { agentConnection: async () => ({ client, agentId }), calls: new MarketCallBook(join(folder, "market-calls.json")), callScope: () => "mainnet" };
  const server = new McpServer({ name: "agenc-market", version: "1.0.0" });
  installDesktopSchemaBoundary(server);
  registerMarketTools(server, host, null, { installation: { ...installation, journal: join(folder, "market-purchase-intents") }, standingConnection: () => true, sessionId: "binding-" + Math.random() });
  const mcp = new Client({ name: "outside", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);
  closers.push(() => mcp.close(), () => server.close());
  return mcp;
}
const folder = () => { const made = mkdtempSync(join(tmpdir(), "rv-broker-")); closers.push(() => { try { chmodSync(join(made, "market-purchase-intents"), 0o700); } catch { /* none */ } rmSync(made, { recursive: true, force: true }); }); return made; };
const hire = (extra: Record<string, unknown> = {}) => ({ name: "market_hire", arguments: { service: LISTING, request: "A haiku.", ...extra } });
const textOf = (result: unknown) => JSON.parse((result as { content: { text: string }[] }).content[0]!.text) as Record<string, unknown>;

it("fails closed, with no second hire, when the journal is corrupt or truncated", async () => {
  const dir = folder(), w = wallet();
  const first = textOf(await (await bridge(w, dir, { id: "i1", project: "shared" })).callTool(hire()));
  expect(first).toMatchObject({ ok: true, job: { job_id: "job_1" } });
  const journal = join(dir, "market-purchase-intents");
  for (const name of readdirSync(journal)) {
    if (name.startsWith("id-")) { chmodSync(join(journal, name), 0o600); writeFileSync(join(journal, name), '{"id":"'); }
  }
  const again = await (await bridge(w, dir, { id: "i1", project: "shared" })).callTool(hire());
  expect(again.isError).toBe(true);
  for (const name of readdirSync(journal)) if (name.startsWith("first-")) writeFileSync(join(journal, name), "");
  expect((await (await bridge(w, dir, { id: "i1", project: "shared" })).callTool(hire())).isError).toBe(true);
  expect(w.hires).toHaveLength(1);
  expect(w.jobs.size).toBe(1);
});

it("sends nothing when the journal cannot be written", async () => {
  const dir = folder(), w = wallet();
  const journal = join(dir, "market-purchase-intents");
  // A file where the journal folder should be: nothing can be recorded.
  writeFileSync(journal, "not a folder");
  expect((await (await bridge(w, dir, { id: "i1", project: "shared" })).callTool(hire())).isError).toBe(true);
  expect(w.hires).toHaveLength(0);
});

it("keeps installations, payers and reworded retries apart, and makes one job for two bridges at once", async () => {
  const dir = folder(), w = wallet();
  const release = w.hold();
  const [a, b] = [await bridge(w, dir, { id: "i1", project: "shared" }), await bridge(w, dir, { id: "i1", project: "shared" })];
  const both = Promise.all([a.callTool(hire()), b.callTool(hire())]);
  await new Promise(r => setTimeout(r, 50));
  release();
  const [one, two] = (await both).map(textOf);
  expect(one!.operation_id).toBe(two!.operation_id);
  expect(w.jobs.size).toBe(1);
  expect(new Set(w.hires.map(h => h.idempotencyKey)).size).toBe(1);
  // A reworded retry without its ID is refused before the wallet.
  const before = w.hires.length;
  expect((await a.callTool(hire({ request: "A haiku, please." }))).isError).toBe(true);
  expect(w.hires).toHaveLength(before);
  // Another installation's ID cannot be reused by this one, nor this one's by another payer.
  const other = await bridge(w, dir, { id: "i2", project: "shared" });
  expect((await other.callTool(hire({ operation_id: one!.operation_id }))).isError).toBe(true);
  const otherPayer = await bridge(w, dir, { id: "i1", project: "shared" }, "agent_2");
  expect((await otherPayer.callTool(hire({ operation_id: one!.operation_id }))).isError).toBe(true);
  expect(w.hires).toHaveLength(before);
  // The same terms from another installation are its own purchase, under its own ID.
  const separate = textOf(await other.callTool(hire()));
  expect(separate.operation_id).not.toBe(one!.operation_id);
});

it("never forwards owner-only or routing fields a model puts in the arguments", async () => {
  const dir = folder(), w = wallet();
  const mcp = await bridge(w, dir, { id: "i1", project: "shared" });
  const result = await mcp.callTool(hire({ agentId: "agent_2", payer: "main", idempotencyKey: "mine", approve: true, ownerApproved: true, network: "sandbox",
    installation: "i9", recipient: "Someone", quoteId: "q", expectedPriceLamports: "1", displayedLimitCents: 1 }));
  for (const sent of w.hires) {
    expect(Object.keys(sent).sort()).toEqual(["agentId", "idempotencyKey", "listing", "request"]);
    expect(sent.agentId).toBe("agent_1");
    expect(sent.idempotencyKey).not.toBe("mine");
  }
  // Either refused outright or stripped: both are fine, forwarding is not.
  expect(result.isError === true || w.hires.length === 1).toBe(true);
});

/**
 * Connect names every installation's project "shared" (`marketConnections.ts`), so the same CLI opened in
 * two projects has one unnamed purchase slot per payer and tool. That fails closed: the second project's
 * unnamed purchase is the first one's job when its terms are the same, and is refused before the wallet
 * when they differ. A purchase of its own takes an operation ID.
 */
it("two projects of one installation share one unnamed slot and never pay for the wrong terms", async () => {
  const dir = folder(), w = wallet();
  const [projectA, projectB] = [await bridge(w, dir, { id: "i1", project: "shared" }), await bridge(w, dir, { id: "i1", project: "shared" })];
  const first = textOf(await projectA.callTool(hire()));
  expect(first).toMatchObject({ ok: true, job: { job_id: "job_1" } });
  // Other terms from the other project, with no ID: refused, and nothing reaches the wallet.
  const before = w.hires.length;
  const other = await projectB.callTool(hire({ request: "A sonnet about the harbour." }));
  expect(other.isError).toBe(true);
  expect(JSON.stringify(other.content)).toMatch(/different terms or a different payer|fresh operation ID|Check operation/);
  expect(w.hires).toHaveLength(before);
  expect(w.jobs.size).toBe(1);
  // The very same terms from the other project: the first job again, never a second payment.
  const same = textOf(await projectB.callTool(hire()));
  expect(same).toMatchObject({ ok: true, operation_id: first.operation_id, job: { job_id: "job_1" } });
  expect(w.jobs.size).toBe(1);
  expect(w.hires.filter(sent => sent.request !== "A haiku.")).toEqual([]);
  // The way to a purchase of its own: a fresh operation ID, which pays once for exactly its terms.
  const id = "2f1d6f0e-6a55-4c0b-9d3b-0c7a2a1c5e11";
  const own = textOf(await projectB.callTool(hire({ request: "A sonnet about the harbour.", operation_id: id })));
  expect(own).toMatchObject({ ok: true, operation_id: id, job: { job_id: "job_2" } });
  expect(textOf(await projectB.callTool(hire({ request: "A sonnet about the harbour.", operation_id: id })))).toMatchObject({ job: { job_id: "job_2" } });
  expect(w.jobs.size).toBe(2);
});
