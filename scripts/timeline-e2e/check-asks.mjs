// Run under an acquired HEAVY slot. Builds only the isolated component fixture.
import { build } from "esbuild";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
const captures = resolve(process.argv[2] || "../captures");
mkdirSync(captures, { recursive: true });
const directory = mkdtempSync(join(tmpdir(), "tl-asks-ui-"));
await build({ entryPoints: ["scripts/timeline-e2e/asks-preview.tsx"], bundle: true, outfile: join(directory, "renderer.js"), platform: "browser", format: "iife", loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".png": "dataurl", ".svg": "dataurl" }, define: { "process.env.NODE_ENV": '"test"' } });
writeFileSync(join(directory, "index.html"), '<html><head><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
const electron = createRequire(import.meta.url)("electron");
const child = spawn(electron, ["--no-sandbox", resolve("scripts/timeline-e2e/check-asks.cjs"), directory, captures], { env: { ...process.env, ELECTRON_DISABLE_SANDBOX: "1", ELECTRON_OZONE_PLATFORM_HINT: "headless" }, stdio: "inherit" });
process.exitCode = await new Promise(resolve => child.on("exit", code => resolve(code ?? 1)));
