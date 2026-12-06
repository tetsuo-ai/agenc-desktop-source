// Run in a heavy slot. All data, profiles and mock files belong to this run.
import { build } from "esbuild";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const directory = mkdtempSync(join(tmpdir(), "desktop-picture-check-"));
const captures = resolve(process.argv[2] ?? "../captures/components");
mkdirSync(captures, { recursive: true });
try {
  await build({ entryPoints: ["scripts/timeline-e2e/pictures-preview.tsx"], bundle: true, outfile: join(directory, "preview.js"),
    platform: "browser", loader: { ".png": "dataurl", ".svg": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl", ".woff": "dataurl" },
    define: { "process.env.NODE_ENV": '"test"' } });
  await build({ entryPoints: ["src/main/pictureViewerIpc.ts"], bundle: true, outfile: join(directory, "ipc.cjs"), platform: "node", external: ["electron"] });
  writeFileSync(join(directory, "index.html"), '<html><head><link rel="stylesheet" href="preview.css"></head><body><div id="root"></div><script src="preview.js"></script></body></html>');
  const electron = createRequire(import.meta.url)("electron");
  const child = spawn(electron, ["--no-sandbox", "--ozone-platform=headless", resolve("scripts/timeline-e2e/check-pictures.cjs"), directory, captures],
    { stdio: "inherit", env: { ...process.env, HOME: directory, AGENC_DESKTOP_TIMELINE: "1" } });
  process.exitCode = await new Promise(resolve => child.once("exit", code => resolve(code ?? 1)));
} finally { rmSync(directory, { recursive: true, force: true }); }
