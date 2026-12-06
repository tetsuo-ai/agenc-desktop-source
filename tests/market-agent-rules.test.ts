/**
 * The agent takes a job only when asked, and leaves the work to the room
 * (owner real test 16, rt16-a):
 * - bug 2: after the person's yes on a Take card, the same DeepSeek turn asked
 *   to write sea.txt in the chat's folder with its own sentence, while the job
 *   room made the real result.
 * - bug 3: asked only to find paid work, the agent raised a Take card itself.
 * Core chats read MARKET_TOOL_POINTER and the tool descriptions; outside agents
 * read the bridge's offline catalog (market-tools.json), made from the same texts.
 */
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it } from "vitest";
import { installDesktopSchemaBoundary } from "../src/main/desktopSchemaBoundary.js";
import { MARKET_TOOL_INSTRUCTIONS, MARKET_TOOL_POINTER, registerMarketTools } from "../src/main/market/marketTools.js";
import { WorkAnswers } from "../src/main/market/workAnswers.js";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closers.splice(0)) await close(); });

async function coreTools(): Promise<Map<string, string>> {
  const server = new McpServer({ name: "t", version: "1" });
  installDesktopSchemaBoundary(server);
  registerMarketTools(server, { agentConnection: () => { throw new Error("offline"); } }, null, { guidanceInDescriptions: true });
  const client = new Client({ name: "c", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  closers.push(async () => { await client.close(); await server.close(); });
  return new Map((await client.listTools()).tools.map(tool => [tool.name, tool.description ?? ""]));
}

const OFFLINE = JSON.parse(readFileSync(new URL("../src/main/outsideAgents/market-tools.json", import.meta.url), "utf8")) as {
  instructions: string; tools: Array<{ name: string; description?: string }>;
};

/** Every text an agent reads before it takes work, per audience. */
async function texts(): Promise<Array<{ who: string; text: string }>> {
  const core = await coreTools();
  const offline = new Map(OFFLINE.tools.map(tool => [tool.name, tool.description ?? ""]));
  return [
    { who: "Core chat instructions", text: MARKET_TOOL_POINTER },
    { who: "Core market_work", text: core.get("market_work")! },
    { who: "outside agent instructions", text: OFFLINE.instructions },
    { who: "outside agent instructions (live)", text: MARKET_TOOL_INSTRUCTIONS },
    { who: "outside agent market_work", text: offline.get("market_work")! },
  ];
}

const TAKE_RULE = [
  /Finding, listing or looking at work never takes a job\./,
  /action claim only when the user asked to take that job, or asked to take paid work and named the job\./,
  /Otherwise tell the user what you found, with each job's pay, and ask which one, if any, to take\./,
];
const ROOM_RULE = [
  /A taken job is done by the job room, not by you/,
  /comes back to this chat as a Submit card/,
  /Do not do the job yourself: never write files, run commands or send your own result for it\./,
];

describe("finding work never takes a job (rt16-a bug 3)", () => {
  it("is in every text an agent reads before it takes work", async () => {
    for (const { who, text } of await texts()) for (const rule of TAKE_RULE) expect(text, who).toMatch(rule);
  });

  it("rides with the open tasks list too", async () => {
    const core = await coreTools();
    const offline = new Map(OFFLINE.tools.map(tool => [tool.name, tool.description ?? ""]));
    for (const text of [core.get("market_open_tasks")!, offline.get("market_open_tasks")!]) expect(text).toMatch(TAKE_RULE[0]!);
  });
});

describe("a taken job is the room's to do (rt16-a bug 2)", () => {
  it("is in every text an agent reads before it takes work", async () => {
    for (const { who, text } of await texts()) for (const rule of ROOM_RULE) expect(text, who).toMatch(rule);
  });

  it("is what the agent hears once the person approved its Take card", () => {
    const book = new WorkAnswers(() => 1000);
    book.asked("work_1", "agent_a", "claim", "Take job: Sea", 5000);
    book.answered("work_1", true);
    const [answer] = book.report("agent_a");
    expect(answer?.outcome).toBe("approved");
    for (const rule of ROOM_RULE) expect(answer?.message).toMatch(rule);
    // Not said for the other cards: a submit or give back is not a job to leave to the room.
    book.asked("work_2", "agent_a", "submit", "Submit room result: Sea", 5000);
    book.answered("work_2", true);
    expect(book.report("agent_a")[0]?.message).not.toMatch(/done by the job room/);
  });
});
