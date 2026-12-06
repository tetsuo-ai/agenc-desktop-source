import { readFile } from "node:fs/promises";

// Core's production bundler imports Markdown as text. Match that asset behavior
// when testing its source CLI under Node; do not replace any runtime modules.
export async function load(url, context, nextLoad) {
  if (url.startsWith("file:") && url.endsWith(".md")) {
    return { format: "module", shortCircuit: true, source: `export default ${JSON.stringify(await readFile(new URL(url), "utf8"))};` };
  }
  return nextLoad(url, context);
}
