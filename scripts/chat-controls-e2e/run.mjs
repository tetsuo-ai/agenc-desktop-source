// Run after npm run build. CHAT_CAPTURES optionally keeps the screenshots.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSync } from "esbuild";

const fixture = mkdtempSync(join(tmpdir(), "agenc-chat-fixture-"));
try {
  const script = join(fixture, "fixture.js");
  buildSync({ entryPoints: [join(import.meta.dirname, "bridge.ts")], outfile: script,
    bundle: true, platform: "browser", loader: { ".svg": "dataurl", ".png": "dataurl" } });
  const electron = createRequire(import.meta.url)("electron");
  const result = spawnSync(electron, ["--no-sandbox", "--use-mock-keychain", "--ozone-platform=headless", join(import.meta.dirname, "check.cjs")], {
    env: { ...process.env, CHAT_FIXTURE: script, ELECTRON_OZONE_PLATFORM_HINT: "headless" },
    stdio: "inherit", timeout: 180000,
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally { rmSync(fixture, { recursive: true, force: true }); }
