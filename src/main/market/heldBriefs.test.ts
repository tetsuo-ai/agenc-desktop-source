import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it } from "vitest";
import { installDesktopSchemaBoundary } from "../desktopSchemaBoundary.js";
import type { WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import type { WorkerJobView } from "../../vendor/agenc-wallet/types.js";
import { HeldBriefBook, withJobBrief } from "./heldBriefs.js";
import { registerMarketTools, type MarketToolHost } from "./marketTools.js";

const usd = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0)) await close(); });

const WORDS = { request: "Write one friendly line about tea.", criteria: ["One line", "Mentions tea"], brief: "Request: Write one friendly line about tea.\nAcceptance: One line; Mentions tea" };

function view(task: string, over: Partial<WorkerJobView> = {}): WorkerJobView {
  return { task, title: "Write a line", reward: usd(50), payout: usd(48), deposit: usd(5), deadline: 1800000000,
    reviewSeconds: 3600, releaseBy: null, futureRent: usd(2), feeReserve: usd(1), worker: "", buyer: "Buyer1", treasury: "T",
    request: "", criteria: [], brief: "", canSubmit: false, canRelease: false, ...over } as unknown as WorkerJobView;
}
/** What the wallet answers for a claimed job: the claim's view, no words (worker-jobs.ts, `open ? ... : ""`). */
const held = (task: string) => view(task, { worker: "Worker1", canSubmit: true, canRelease: true });

async function session(call: (method: string, params: unknown) => Promise<unknown>) {
  const client = { role: "agent", agentId: "agent_1", call, close: () => {} } as unknown as WalletClient;
  const host: MarketToolHost = { supportsChosenWork: () => true, agentConnection: async () => ({ client, agentId: "agent_1" }) };
  const server = new McpServer({ name: "agenc-desktop-control", version: "1.0.0" });
  installDesktopSchemaBoundary(server);
  registerMarketTools(server, host, null, {});
  const mcp = new Client({ name: "test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);
  closers.push(() => mcp.close(), () => server.close());
  return mcp;
}
const textOf = (result: unknown): Record<string, any> =>
  JSON.parse((result as { content: { text: string }[] }).content[0]!.text);

describe("a taken job keeps its brief", () => {
  it("market_work list (held) and the submit quote keep the request, brief and checks after a claim", async () => {
    const task = "HeldTask1111111111111111111111111111111111";
    let claimed = false;
    const mcp = await session(async (method, params) => {
      const action = (params as { action?: string }).action;
      if (method === "work.list") return claimed ? { jobs: [], held: held(task), next: null } : { jobs: [view(task, WORDS)], held: null, next: null };
      if (method === "work.quote") return { id: "q", job: action === "claim" ? view(task, WORDS) : held(task), action, flows: [], balances: [],
        charge: usd(1), dailyRemaining: usd(10), expiresAt: 1800000000000 };
      if (method === "jobs.list") return { jobs: [] };
      throw new Error(`unexpected ${method}`);
    });
    const open = textOf(await mcp.callTool({ name: "market_work", arguments: { action: "list" } }));
    expect(open.jobs[0]).toMatchObject({ request: WORDS.request, verified_brief: WORDS.brief, acceptance: WORDS.criteria });
    await mcp.callTool({ name: "market_work", arguments: { action: "claim", task } });
    claimed = true;
    const list = textOf(await mcp.callTool({ name: "market_work", arguments: { action: "list" } }));
    expect(list.held).toMatchObject({ task, request: WORDS.request, verified_brief: WORDS.brief, acceptance: WORDS.criteria });
    const submit = textOf(await mcp.callTool({ name: "market_work", arguments: { action: "submit", task } }));
    expect(submit.job).toMatchObject({ task, request: WORDS.request, verified_brief: WORDS.brief, acceptance: WORDS.criteria });
  });

  it("keeps the words across a restart", async () => {
    const root = mkdtempSync(join(tmpdir(), "held-briefs-"));
    try {
      const file = join(root, "market-held-briefs.json");
      const task = "RestartTask11111111111111111111111111111111";
      await withJobBrief(view(task, WORDS), "agent_1", async () => ({ jobs: [] }), new HeldBriefBook(file));
      const after = new HeldBriefBook(file);
      const job = await withJobBrief(held(task), "agent_1", async () => { throw new Error("not asked"); }, after);
      expect(job).toMatchObject({ request: WORDS.request, brief: WORDS.brief, criteria: WORDS.criteria });
      // Another agent's claim of the same task is not this one's.
      expect(await withJobBrief(held(task), "agent_2", async () => ({ jobs: [] }), after)).toMatchObject({ request: "", criteria: [] });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("a job claimed without being seen open takes its request and checks from the wallet's worker record", async () => {
    const task = "AutoTask111111111111111111111111111111111111";
    const job = await withJobBrief(held(task), "agent_1", async () => ({ jobs: [
      { role: "working", task: "Other", request: "no", acceptance: ["no"] },
      { role: "working", task, request: WORDS.request, acceptance: WORDS.criteria },
    ] as never }), new HeldBriefBook(null));
    expect(job).toMatchObject({ request: WORDS.request, criteria: WORDS.criteria });
  });

  it("asks nothing more for an open job, and a failing record read leaves the view as it was", async () => {
    const book = new HeldBriefBook(null);
    let asked = 0;
    const open = view("OpenNoWords", {});
    expect(await withJobBrief(open, "agent_1", async () => { asked++; return { jobs: [] }; }, book)).toBe(open);
    expect(asked).toBe(0);
    const claim = held("FailTask");
    expect(await withJobBrief(claim, "agent_1", async () => { throw new Error("down"); }, book)).toBe(claim);
  });
});
