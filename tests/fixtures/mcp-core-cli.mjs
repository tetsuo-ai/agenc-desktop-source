import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { register } from "node:module";

// Hermetic cross-repository test entrypoint: bypasses the product bootstrap,
// migrations and daemon. The parent supplies a fresh home and empty plugin root.
const source = process.env.AGENC_CORE_SOURCE;
const root = process.env.AGENC_MCP_TEST_ROOT;
if (!source || !root) throw new Error("An explicit Core checkout and isolated test root are required.");
register(new URL("./mcp-source-loader.mjs", import.meta.url));
const { parseAgenCMcpCliArgs, runAgenCMcpCli } = await import(pathToFileURL(join(source, "runtime/src/bin/mcp-cli.ts")).href);
const command = parseAgenCMcpCliArgs(process.argv.slice(2));
if (!command) throw new Error("Expected an MCP CLI command.");
process.exitCode = await runAgenCMcpCli(command, {
  cwd: join(root, "workspace"),
  environment: { HOME: root, AGENC_HOME: join(root, "home") },
  pluginStorageRoot: join(root, "plugins"),
});
