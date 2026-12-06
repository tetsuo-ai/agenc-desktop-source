import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findOnPath } from "../../../shared/commandLaunch.js";
import { codexLogin } from "./codex.js";
import { startOauthStandIn, type StandIn } from "./testSupport/oauthStandIn.js";

// The official Codex binary on this computer against a stand-in OAuth server and a fake CODEX_HOME.
const official = findOnPath("codex", process.env);
const dirs: string[] = [];
const open: StandIn[] = [];
afterEach(async () => { for (const s of open.splice(0)) await s.close(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const b = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (exp: number, tag: string) => b({ alg: "none" }) + "." + b({ exp, "https://api.openai.com/auth": { chatgpt_account_id: "acct-official", chatgpt_plan_type: "plus" }, email: "seller@example.test" }) + "." + tag;

describe.skipIf(!official)("the official codex binary renewing in the seller's own CODEX_HOME", () => {
  it("renews an expired login against a stand-in server that rotates refresh tokens, and the CLI stays signed in", async () => {
    const root = mkdtempSync(join(tmpdir(), "codex-official-")); dirs.push(root);
    const home = join(root, "codex-home"); mkdirSync(home);
    const s = await startOauthStandIn({ refresh: "fake-refresh-0", body: "json", access: n => jwt(Math.floor(Date.now() / 1000) + 3600, "access-" + n),
      extra: { id_token: jwt(Math.floor(Date.now() / 1000) + 3600, "id") } });
    open.push(s);
    const auth = join(home, "auth.json");
    const write = (exp: number) => writeFileSync(auth, JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: null,
      tokens: { id_token: jwt(exp, "id"), access_token: jwt(exp, "old"), refresh_token: s.current(), account_id: "acct-official" }, last_refresh: new Date(Date.now() - 864_000_000).toISOString() }), { mode: 0o600 });
    write(Math.floor(Date.now() / 1000) - 100);
    writeFileSync(join(home, "config.toml"), 'cli_auth_credentials_store = "file"\n');
    const env = { HOME: root, CODEX_REFRESH_TOKEN_URL_OVERRIDE: s.url + "/oauth/token" };
    const mine = codexLogin({ home: () => home, binaries: async () => [official!], env });
    const cred = await mine.renew();
    console.log("codex official: refreshes", s.refreshes(), "reused", s.reused(), "seen", JSON.stringify(s.seen.map(r => r.path)));
    expect(s.refreshes()).toBeGreaterThanOrEqual(1);
    expect(cred.expires).toBeGreaterThan(Date.now() + 3000_000);
    expect(JSON.parse(readFileSync(auth, "utf8")).tokens.refresh_token).toBe(s.current());
    expect(readFileSync(join(home, "config.toml"), "utf8")).toBe('cli_auth_credentials_store = "file"\n');
    // The seller's own CLI, run as the seller would, still reads the rotated login.
    const status = await new Promise<number | null>(resolve => {
      const c = spawn(official!, ["login", "status"], { env: { PATH: process.env.PATH!, HOME: root, CODEX_HOME: home }, stdio: "ignore" });
      c.once("close", resolve);
    });
    expect(status).toBe(0);
    expect(s.reused()).toBe(0);
  }, 60_000);
});
