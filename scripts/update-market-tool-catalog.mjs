// Snapshot the installed bridge's offline MCP catalog from the same server that handles live calls.
// The catalog ships in every build (electron-builder.yml), so it is made with the ChatGPT plan's switch as a build
// compiles it (scripts/plan-paid-jobs.mjs). Vite reads --stdout into its own output. A direct run
// refreshes the source snapshot used by bridge tests.
import { build } from "esbuild";
import { writeFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { planDefine, planPaidJobsOn } from "./plan-paid-jobs.mjs";
const root = fileURLToPath(new URL("../", import.meta.url));
const temp = await mkdtemp(join(root, ".market-catalog-"));
// One reading of the switch for what the catalog says and what it records.
const codexPlanPaidJobs = planPaidJobsOn();
try {
  const out = join(temp, "catalog.mjs");
  await build({
    stdin: {
      contents: `
    import {Client} from "@modelcontextprotocol/sdk/client/index.js";
    import {McpServer} from "@modelcontextprotocol/sdk/server/mcp.js";
    import {InMemoryTransport} from "@modelcontextprotocol/sdk/inMemory.js";
    import {installDesktopSchemaBoundary} from "./src/main/desktopSchemaBoundary.ts";
    import {registerMarketTools,MARKET_TOOL_INSTRUCTIONS} from "./src/main/market/marketTools.ts";
    export async function catalog() {
      const server=new McpServer({name:"agenc-market",version:"1.0.0"},{instructions:MARKET_TOOL_INSTRUCTIONS});
      installDesktopSchemaBoundary(server);
      registerMarketTools(server,{agentConnection:()=>{throw Error("offline schema");}},null);
      const client=new Client({name:"catalog",version:"1"});
      const [left,right]=InMemoryTransport.createLinkedPair();
      try {
        await Promise.all([server.connect(left),client.connect(right)]);
        return {instructions:client.getInstructions(),tools:(await client.listTools()).tools};
      } finally {await client.close();await server.close();}
    }`,
      resolveDir: root,
    },
    outfile: out,
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    define: planDefine(codexPlanPaidJobs),
  });
  const snapshot = await (await import(pathToFileURL(out).href)).catalog();
  const json = JSON.stringify({ codexPlanPaidJobs, ...snapshot }, null, 2) + "\n";
  if (process.argv.includes("--stdout")) process.stdout.write(json);
  else await writeFile(join(root, "src/main/outsideAgents/market-tools.json"), json);
} finally {
  await rm(temp, { recursive: true, force: true });
}
