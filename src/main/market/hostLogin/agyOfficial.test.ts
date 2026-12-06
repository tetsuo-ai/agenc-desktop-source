import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { parseAgyToken } from "./agy.js";
import { startOauthStandIn, type StandIn } from "./testSupport/oauthStandIn.js";

// The official agy against a stand-in Secret Service and a stand-in Google token server, fake HOME only.
// Opt in with AGENC_TEST_AGY_BINARY=<pinned official agy> (the lead runs it on a machine that has it).
const agy = process.env.AGENC_TEST_AGY_BINARY;
const service = join(__dirname, "../../../../tests/fixtures/agy-login/secret-service.py");
const dirs: string[] = [];
const open: StandIn[] = [];
afterEach(async () => { for (const s of open.splice(0)) await s.close(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

it.skipIf(!agy || process.platform !== "linux")("`agy models` renews an expired token without a model call and writes it back to the same keyring item", async () => {
  const root = mkdtempSync(join(tmpdir(), "agy-official-")); dirs.push(root);
  mkdirSync(join(root, "h"));
  const si = await startOauthStandIn({ refresh: "1//fake-refresh-0", tokenPath: /\/token$/, body: "form", access: n => "ya29.renewed-access-" + n + "-0123456789",
    tlsHost: "oauth2.googleapis.com,cloudcode-pa.googleapis.com,www.googleapis.com,play.googleapis.com,aicode.googleapis.com,daily-cloudcode-pa.googleapis.com" });
  open.push(si);
  const token = { access_token: "ya29.fake-old-access-0123456789", token_type: "Bearer", refresh_token: "1//fake-refresh-0", expiry: "2000-01-01T00:00:00Z" };
  const items = join(root, "items.json");
  writeFileSync(items, JSON.stringify([{ attributes: { service: "gemini", username: "antigravity" },
    secret: JSON.stringify({ token, auth_method: "gcp", project_id: "my-project-123", region: "global", user_tier: "standard-tier" }) }]));
  writeFileSync(join(root, "run.sh"), `python3 -I ${service} ${items} >/dev/null 2>&1 &\nsleep 2\ntimeout 40 ${agy} models >/dev/null 2>&1 </dev/null\n`);
  await new Promise<void>(resolve => {
    const c = spawn("dbus-run-session", ["--", "bash", join(root, "run.sh")], { env: { PATH: "/usr/bin:/bin", HOME: join(root, "h"), HTTPS_PROXY: si.tls!.proxy, SSL_CERT_FILE: si.tls!.caFile }, stdio: "ignore" });
    c.once("close", () => resolve());
  });
  expect(si.refreshes()).toBeGreaterThanOrEqual(1);
  expect(si.seen.some(r => /generat|stream|chat|complet/i.test(r.path))).toBe(false);
  const now = parseAgyToken(JSON.parse(readFileSync(items, "utf8"))[0].secret)!;
  expect(now.access).toMatch(/^ya29\.renewed-access-/);
  expect(now.expires).toBeGreaterThan(Date.now());
  expect(existsSync(join(root, "h"))).toBe(true);
}, 90_000);
