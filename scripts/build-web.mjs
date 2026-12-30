import { build as bundle } from "esbuild";
import { planPaidJobsOn } from "./plan-paid-jobs.mjs";
import { checkHeadlessInputs, excludeHeadlessMessages, excludeWebMessages } from "./exclude-headless-messages.mjs";
import { build } from "vite";
import { isBuiltin } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const out = resolve("out/agenc-web");
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const { sourceCommit: coreCommit } = JSON.parse(readFileSync("packaging/private-core-source.json", "utf8"));
mkdirSync(out, { recursive: true });
const host = await bundle({
  entryPoints: ["src/main/web/host.ts"], outfile: resolve(out, "host.mjs"),
  format: "esm", platform: "node", target: "node26", bundle: true, metafile: true,
  plugins: [{
    name: "no-native-bridge",
    setup(context) {
      // The web host shares the agent permission table, but has no native Messages approval UI.
      // Keep that table empty for Messages here, including its automatic prompt exceptions.
      context.onLoad({ filter: /[\\/]src[\\/]main[\\/]messageToolNames\.ts$/ }, () => ({
        contents: "export const MESSAGE_TOOL_NAMES = [];", loader: "js",
      }));
      context.onResolve({ filter: /^electron($|[-/])/ }, () => { throw new Error("Unexpected native import"); });
    },
  }],
});
// A different executable from the page host. No HTTP server or renderer imports.
const market = await bundle({
  entryPoints: ["src/main/headless/market.ts"], outfile: resolve(out, "market.mjs"),
  format: "esm", platform: "node", target: "node26", bundle: true, metafile: true,
  define: { __AGENC_CODEX_PLAN_PAID_JOBS__: JSON.stringify(planPaidJobsOn()) },
  banner: { js: 'import { createRequire as nodeRequire } from "node:module"; const require = nodeRequire(import.meta.url);' },
});
for (const { metafile } of [host, market]) {
  checkHeadlessInputs(metafile.inputs);
  for (const [file, output] of Object.entries(metafile.outputs)) {
    if (output.imports.some(dep => !isBuiltin(dep.path))) throw new Error("Host must only import Node built-ins");
    excludeHeadlessMessages(file, readFileSync(file));
  }
}
await build({
  configFile: false, root: resolve("src/renderer/web"), publicDir: false,
  plugins: [excludeWebMessages],
  esbuild: { jsx: "automatic" },
  define: { __AGENC_CODEX_PLAN_PAID_JOBS__: "false", __AGENC_TEST_CDP__: "false" },
  build: { outDir: resolve(out, "page"), emptyOutDir: true, target: "es2022" },
});
writeFileSync(resolve(out, "build.json"), JSON.stringify({ schemaVersion: 1, version, coreCommit }) + "\n");
