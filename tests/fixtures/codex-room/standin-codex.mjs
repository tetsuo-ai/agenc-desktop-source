#!/usr/bin/env node
// A stand-in for the official Codex executable. It keeps the real program's contract:
// `codex login` leaves auth.json in CODEX_HOME, and app-server's account/read with
// refreshToken renews it. It makes no network call and holds only fake tokens.
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";

const home = process.env.CODEX_HOME;
if (!home) { console.error("CODEX_HOME is not set"); process.exit(2); }
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (exp, tag) => b64({ alg: "none" }) + "." + b64({ exp, email: "seller@example.test",
  "https://api.openai.com/auth": { chatgpt_plan_type: "plus", chatgpt_account_id: process.env.STANDIN_ACCOUNT ?? "acct-standin" } }) + "." + tag;
const now = () => Math.floor(Date.now() / 1000);
// STANDIN_ACCESS_FIRST and STANDIN_ACCESS_RENEWED let a test pick the exact fake access tokens.
const write = (ttl, tag) => writeFileSync(join(home, "auth.json"), JSON.stringify({
  auth_mode: "chatgpt", OPENAI_API_KEY: null,
  tokens: { id_token: jwt(now() + ttl, "id" + tag),
    access_token: (tag === "first" ? process.env.STANDIN_ACCESS_FIRST : process.env.STANDIN_ACCESS_RENEWED) ?? jwt(now() + ttl, "access-" + tag),
    refresh_token: process.env.STANDIN_REFRESH ?? "standin-refresh-" + tag, account_id: process.env.STANDIN_ACCOUNT ?? "acct-standin" },
  last_refresh: new Date().toISOString() }), { mode: 0o600 });
const log = (line) => process.env.STANDIN_LOG && appendFileSync(process.env.STANDIN_LOG, line + "\n");
log(["argv", ...process.argv.slice(2)].join(" ") + " home=" + home);

const [command] = process.argv.slice(2);
if (command === "login") {
  if (process.env.STANDIN_LOGIN === "apikey") {
    writeFileSync(join(home, "auth.json"), JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "sk-standin-key-0000" }));
  } else if (process.env.STANDIN_LOGIN !== "fail") write(Number(process.env.STANDIN_TTL ?? 3600), "first");
  process.exit(process.env.STANDIN_LOGIN === "fail" ? 1 : 0);
} else if (command === "app-server") {
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const m = JSON.parse(line);
    if (m.method === "initialize") console.log(JSON.stringify({ id: m.id, result: { codexHome: home } }));
    // A keyring store: the stand-in's "keyring" is the file named by STANDIN_KEYRING_FILE (the real program asks the OS keyring).
    if (m.method === "getAuthStatus") {
      let token = null;
      try { token = JSON.parse(readFileSync(process.env.STANDIN_KEYRING_FILE, "utf8")).tokens.access_token; } catch {}
      log("getAuthStatus includeToken=" + m.params?.includeToken + " refresh=" + m.params?.refreshToken);
      if (m.params?.refreshToken) { console.log(JSON.stringify({ id: m.id, result: { authMethod: null, authToken: null, requiresOpenaiAuth: true } })); return; }
      console.log(JSON.stringify({ id: m.id, result: token ? { authMethod: "chatgpt", authToken: token, requiresOpenaiAuth: true } : { authMethod: null, authToken: null, requiresOpenaiAuth: true } }));
    }
    if (m.method === "account/read") {
      if (m.params?.refreshToken) {
        log("refresh");
        if (process.env.STANDIN_REVOKE === "1") rmSync(join(home, "auth.json"), { force: true });
        // STANDIN_RENEW_DELAY_MS: the real program writes late. Like it, make the folder when it is gone.
        else if (process.env.STANDIN_RENEW_DELAY_MS) {
          setTimeout(() => {
            mkdirSync(home, { recursive: true }); write(3600, "renewed");
            console.log(JSON.stringify({ id: m.id, result: { account: null, requiresOpenaiAuth: true } }));
          }, Number(process.env.STANDIN_RENEW_DELAY_MS));
          return;
        }
        else write(3600, "renewed");
      }
      console.log(JSON.stringify({ id: m.id, result: { account: null, requiresOpenaiAuth: true } }));
    }
  });
} else process.exit(2);
