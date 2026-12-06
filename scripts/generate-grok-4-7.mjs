// Generate the new picker row from Core without changing older model metadata.
// Usage: node scripts/generate-grok-4-7.mjs /path/to/agenc-core/runtime
import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
if (!process.argv[2]) throw new Error("Pass the Core runtime source directory.");
const result = await build({ entryPoints: [resolve(process.argv[2], "src/llm/registry/model-catalog.ts")],
  bundle: true, format: "esm", platform: "node", write: false });
const { resolveRegisteredModelCatalogEntry } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`);
const entry = resolveRegisteredModelCatalogEntry({ provider: "grok", model: "grok-4.7" });
if (entry?.model !== "grok-4.7") throw new Error("Core must contain Grok 4.7.");
const row = { model: entry.model, label: entry.displayName, contextWindow: entry.contextWindow,
  efforts: entry.supportedReasoningLevels, defaultEffort: entry.defaultReasoningLevel,
  vision: entry.inputModalities.includes("image") };
const path = new URL("../src/renderer/src/modelCatalog.ts", import.meta.url);
let source = await readFile(path, "utf8");
source = source.replace(/^    \{\s*"model": "grok-4\.7".*\n/m, "");
source = source.replace(/^(    \{ model: "grok-4\.6",.*\n)/m,
  `$1    ${JSON.stringify(row).replaceAll(':', ': ').replaceAll(',', ', ')},\n`);
await writeFile(path, source);
