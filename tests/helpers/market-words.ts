import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerMarketTools } from "../../src/main/market/marketTools.js";
import type { MarketChats } from "../../src/main/market/marketChat.js";
import type { WalletClient } from "../../src/vendor/agenc-wallet/socket-client.js";

const listing = "1".repeat(32);
export const send = { jobId: "job-1", action: "send", message: { kind: "progress", parent: null,
  id: "00000000-0000-4000-8000-000000000001", body: "Ready." } };
export const reply = { action: "reply", listing, question_id: "q", text: " Today. ", terms: [" One page "] };
export const calls = [
  ["market_job", { jobId: send.jobId, action: "history" }],
  ["market_job", send],
  ["market_inquiry", { action: "ask", listing, text: "When?" }],
  ["market_inquiry", reply],
] as const;
export const modes = ["default", "acceptEdits", "plan", "bypassPermissions"] as const;

/** The registered handlers, including MCP validation, with only the service calls replaced. */
export async function marketServer(chatSession?: string, marketChats?: MarketChats) {
  const writes: unknown[] = [];
  const server = new McpServer({ name: "market", version: "1" });
  const later = Date.now() + 600_000;
  const wallet = { call: async (method: string, args: { request?: typeof send; message?: unknown }) => {
    if (method === "jobs.reviewRecord") return { entries: [] };
    if (method === "agents.self") return { address: "provider" };
    if (method === "listings.inquiries") return { identity: { listing, provider: "provider" },
      heartbeat: { message: { inquiries: true, expires: later } },
      threads: [{ question: { signature: "q", message: { buyer: "buyer", expires: later } } }] };
    if (method === "listings.message") writes.push(args.message);
    if (method === "jobs.exchange" && args.request?.action === "send") writes.push(args.request.message);
    return {};
  } } as unknown as WalletClient;
  registerMarketTools(server, { agentConnection: async () => ({ client: wallet, agentId: "test" }) }, null,
    { sessionId: "binding", chatSession, marketChats });
  const client = new Client({ name: "chat", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { writes, close: async () => { await client.close(); await server.close(); },
    call: async (name: string, input: Record<string, unknown>, signal?: AbortSignal) => {
      const result = await client.callTool({ name, arguments: input }, undefined, { timeout: 86_400_000, signal });
      return JSON.parse((result.content as { text: string }[])[0]!.text) as { ok: boolean; message?: string };
    } };
}
