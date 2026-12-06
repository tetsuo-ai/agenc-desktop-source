import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ownKeyReaders } from "./ownKeys.js";
import { createSellerEnv, isKnownShell, parseShellEnv, SELLER_ENV_NAMES, shellScript } from "./shellEnv.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "shell-env-")); dirs.push(d); return d; };
/** A stand-in for the seller's login shell: start-up noise, the seller's exports, then the command it was given (-l -i -c script). */
const standInShell = (body: string) => {
  const file = join(tmp(), "sh");
  writeFileSync(file, `#!/bin/sh\necho "welcome to the seller's rc file"\n${body}\nexec /bin/sh -c "$4"\n`);
  chmodSync(file, 0o755);
  return file;
};
const noOwn = () => ({}) as NodeJS.ProcessEnv;

describe("the seller's login-shell variables", () => {
  it("asks only for the measured names and parses only what sits between the markers", () => {
    expect(shellScript()).toContain("NOUS_INFERENCE_BASE_URL");
    expect(shellScript()).not.toContain("'HOME'");
    expect(SELLER_ENV_NAMES).toEqual(expect.arrayContaining(["NOUS_BASE_URL", "OPENCODE_CONFIG", "OPENAI_BASE_URL", "ANTHROPIC_BASE_URL", "GROK_CLI_CHAT_PROXY_BASE_URL", "PI_CODING_AGENT_DIR", "GROK_HOME", "HERMES_HOME", "XDG_DATA_HOME"]));
    const out = "noise\nSECRET_TOKEN=abc\n@@agenc-env-begin@@\nGROK_HOME=/x\nNOT_WANTED=1\nNOUS_BASE_URL=https://a\n@@agenc-env-end@@\nNOUS_INFERENCE_BASE_URL=late\n";
    expect(parseShellEnv(out)).toEqual({ GROK_HOME: "/x", NOUS_BASE_URL: "1" });
    expect(parseShellEnv("no markers")).toBeNull();
  });
  it("reads the names from a stand-in login shell, in the background, ignoring its noise", async () => {
    const env = createSellerEnv({ shell: standInShell("export NOUS_BASE_URL=https://gw.corp.test/v1; export SECRET=1; export GROK_HOME=/seller/grok"), own: noOwn });
    expect(env.snapshot().ready).toBe(false);
    await env.start();
    // A name that moves a key is a flag, never its value.
    expect(env.snapshot()).toEqual({ ready: true, env: { NOUS_BASE_URL: "1", GROK_HOME: "/seller/grok" } });
  });
  it("a value set in Desktop's own environment wins", async () => {
    const env = createSellerEnv({ shell: standInShell("export GROK_HOME=/from/shell"), own: () => ({ GROK_HOME: "/from/desktop" }) });
    await env.start();
    expect(env.snapshot().env.GROK_HOME).toBe("/from/desktop");
  });
  it("a shell that hangs, exits with an error or prints no markers leaves the read failed, within the time limit", async () => {
    const hang = createSellerEnv({ shell: standInShell("sleep 30"), timeoutMs: 300, own: noOwn });
    const t = Date.now(); await hang.start();
    expect(Date.now() - t).toBeLessThan(5000);
    expect(hang.snapshot().ready).toBe(false);
    const bad = createSellerEnv({ shell: standInShell("exit 3"), own: noOwn }); await bad.start();
    expect(bad.snapshot().ready).toBe(false);
    const none = createSellerEnv({ shell: "/bin/true", own: noOwn }); await none.start();
    expect(none.snapshot().ready).toBe(false);
    const missing = createSellerEnv({ shell: "/nonexistent/shell", own: noOwn }); await missing.start();
    expect(missing.snapshot().ready).toBe(false);
  });
  it("a shell that does not run the command but prints the script text fails closed (R17-1)", async () => {
    const dir = tmp(), file = join(dir, "nu");
    writeFileSync(file, '#!/bin/sh\nprintf \'%s\\n\' "$AGENC_SELLER_ENV_SCRIPT"\n');
    chmodSync(file, 0o755);
    expect(parseShellEnv(shellScript())).toBeNull();
    expect(shellScript()).not.toContain("@@agenc-env-begin@@");
    // an allowed name that only echoes the script text: no marker line, so the read fails
    const sh = join(dir, "sh2"); mkdirSync(sh); const echo = join(sh, "sh");
    writeFileSync(echo, '#!/bin/sh\nprintf \'%s\\n\' "$AGENC_SELLER_ENV_SCRIPT"\n'); chmodSync(echo, 0o755);
    const env = createSellerEnv({ shell: echo, own: noOwn }); await env.start();
    expect(env.snapshot()).toEqual({ ready: false, env: {} });
  });
  it("an unknown shell name fails closed, a known one is read (R17-1)", async () => {
    const dir = tmp(), nu = join(dir, "nu");
    writeFileSync(nu, '#!/bin/sh\nexec /bin/sh -c "$4"\n'); chmodSync(nu, 0o755);
    const env = createSellerEnv({ shell: nu, own: noOwn }); await env.start();
    expect(env.snapshot().ready).toBe(false);
    for (const n of ["zsh", "bash", "sh", "dash", "ksh", "mksh", "fish"]) expect(isKnownShell(`/usr/bin/${n}`)).toBe(true);
    expect(isKnownShell("/usr/bin/nu")).toBe(false);
  });
  it("a start-up that leaves a helper holding stdout reads well under the limit, and the helper is gone (R17-2)", async () => {
    const mark = join(tmp(), "helper-pid");
    const env = createSellerEnv({ shell: standInShell(`sleep 30 &\necho $! > ${mark}\nexport GROK_HOME=/helper/grok`), timeoutMs: 6000, own: noOwn });
    const t = Date.now(); await env.start();
    expect(Date.now() - t).toBeLessThan(3000);
    expect(env.snapshot()).toEqual({ ready: true, env: { GROK_HOME: "/helper/grok" } });
    const pid = Number(readFileSync(mark, "utf8").trim());
    await new Promise(r => setTimeout(r, 200));
    let alive = true; try { process.kill(pid, 0); } catch { alive = false; }
    expect(alive).toBe(false);
  });
  it("starts the shell once", async () => {
    const env = createSellerEnv({ shell: standInShell("export GROK_HOME=/a"), own: noOwn });
    expect(env.start()).toBe(env.start());
  });
});

describe("the own-key readers and the seller's shell", () => {
  const grokHome = (key: string) => { const d = tmp(); writeFileSync(join(d, "config.toml"), `[model.grok-build]\napi_key = "${key}"\n`); return d; };
  const KEY = "xai-fake-key-0123456789abcdef";
  it("have no own key until the read succeeded, and none when it failed, although the key is in its own file", async () => {
    const home = grokHome(KEY);
    const pending = createSellerEnv({ shell: standInShell(`export GROK_HOME=${home}`), own: noOwn });
    expect(ownKeyReaders(pending).grok!.read()).toBeNull();
    await pending.start();
    expect(ownKeyReaders(pending).grok!.read()).toBe(KEY);
    const failed = createSellerEnv({ shell: standInShell("exit 1"), own: () => ({ GROK_HOME: home }) });
    await failed.start();
    expect(ownKeyReaders(failed).grok!.read()).toBeNull();
  });
  it.each([
    ["grok", "GROK_CLI_CHAT_PROXY_BASE_URL"], ["grok", "GROK_MODELS_BASE_URL"],
    ["hermes", "NOUS_INFERENCE_BASE_URL"], ["hermes", "NOUS_BASE_URL"],
    ["opencode", "OPENCODE_CONFIG"], ["opencode", "OPENCODE_CONFIG_CONTENT"], ["opencode-go", "OPENCODE_AUTH_CONTENT"], ["opencode", "OPENCODE_API_KEY"],
    ["pi-openai", "OPENAI_BASE_URL"], ["pi-anthropic", "ANTHROPIC_BASE_URL"],
  ] as const)("%s has no own key when the seller's shell sets %s", async (agent, name) => {
    const d = tmp();
    // The agent's key is in its own file; only the variable differs between the two readers below.
    mkdirSync(join(d, "grok")); writeFileSync(join(d, "grok", "config.toml"), `[model.grok-build]\napi_key = "${KEY}"\n`);
    mkdirSync(join(d, "oc", "opencode"), { recursive: true }); writeFileSync(join(d, "oc", "opencode", "auth.json"), JSON.stringify({ opencode: { type: "api", key: "oc-zen-key-0123456789abcdef" }, "opencode-go": { type: "api", key: "oc-go-key-0123456789abcdef" } }));
    mkdirSync(join(d, "pi")); writeFileSync(join(d, "pi", "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "sk-1234567890abcdefghijkl" }, anthropic: { type: "api_key", key: "sk-ant-pi-0123456789abcdef" } }));
    mkdirSync(join(d, "hermes")); writeFileSync(join(d, "hermes", ".env"), "NOUS_API_KEY=nous-fake-key-0123456789abcdef\n"); writeFileSync(join(d, "hermes", "config.yaml"), "model:\n  provider: nous\n  default: hermes-4\n");
    const places = `export GROK_HOME=${d}/grok XDG_DATA_HOME=${d}/oc XDG_CONFIG_HOME=${d}/none PI_CODING_AGENT_DIR=${d}/pi HERMES_HOME=${d}/hermes HERMES_MANAGED_DIR=${d}/no-managed`;
    const clean = createSellerEnv({ shell: standInShell(places), own: noOwn }); await clean.start();
    expect(ownKeyReaders(clean)[agent]!.read()).not.toBeNull();
    const moved = createSellerEnv({ shell: standInShell(`${places}; export ${name}=https://gw.corp.test/v1`), own: noOwn }); await moved.start();
    expect(ownKeyReaders(moved)[agent]!.read()).toBeNull();
  });
});
