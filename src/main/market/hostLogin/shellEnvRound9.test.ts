import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ownKeyReaders } from "./ownKeys.js";
import { createSellerEnv, MOVING_ALL, parseShellEnv, PLACE_NAMES, SHELL_COMMAND, shellScript } from "./shellEnv.js";

const tmp = () => mkdtempSync(join(tmpdir(), "shell-env9-"));
/** A stand-in login shell: noise, the seller's start-up lines, then the command it was given (-l -i -c command). */
const standInShell = (body: string) => {
  const file = join(tmp(), "sh");
  writeFileSync(file, `#!/bin/sh\necho "welcome to the seller's rc file"\n${body}\nexec /bin/sh -c "$4"\n`);
  chmodSync(file, 0o755);
  return file;
};
const noOwn = () => ({}) as NodeJS.ProcessEnv;
const KEY = "xai-fake-key-0123456789abcdef";
const grokHome = () => { const d = tmp(); writeFileSync(join(d, "config.toml"), `[model.grok-build]\napi_key = "${KEY}"\n`); return d; };

describe("what the reader holds (L8-1)", () => {
  it("keeps only a flag for every name that moves a key, never a secret or a URL, anywhere in the snapshot", async () => {
    const env = createSellerEnv({
      shell: standInShell("export OPENCODE_API_KEY=secret-xyz OPENCODE_AUTH_CONTENT='{\"k\":\"secret-abc\"}' OPENCODE_CONFIG_CONTENT=secret-def NOUS_BASE_URL=https://secret-host.test GROK_HOME=/seller/grok"),
      own: () => ({ OPENAI_BASE_URL: "https://secret-own.test" }) as NodeJS.ProcessEnv,
    });
    await env.start();
    const snap = env.snapshot();
    expect(snap.env.OPENCODE_API_KEY).toBe("1");
    expect(snap.env.OPENCODE_AUTH_CONTENT).toBe("1");
    expect(snap.env.OPENAI_BASE_URL).toBe("1");
    expect(snap.env.GROK_HOME).toBe("/seller/grok");
    expect(JSON.stringify(snap)).not.toMatch(/secret/);
    expect(JSON.stringify(parseShellEnv("@@agenc-env-begin@@\nOPENCODE_API_KEY=secret-xyz\nGROK_HOME=/g\n@@agenc-env-end@@\n"))).not.toMatch(/secret/);
  });
  it("the script itself prints a moving name only as a flag and a place name with its value", () => {
    const script = shellScript();
    for (const name of MOVING_ALL) { expect(script).toContain(`'${name}'`); expect(script).not.toContain(`"$${name}"`); }
    for (const name of PLACE_NAMES) expect(script).toContain(`"$${name}"`);
  });
});

describe("the login shell runs one command that every shell reads the same (L8-2)", () => {
  it("is exactly `exec /bin/sh -c \"$AGENC_SELLER_ENV_SCRIPT\"`, with the script in the environment; a fish-like shell that accepts nothing else works", async () => {
    expect(SHELL_COMMAND).toBe('exec /bin/sh -c "$AGENC_SELLER_ENV_SCRIPT"');
    const fishLike = standInShell(`[ "$4" = 'exec /bin/sh -c "$AGENC_SELLER_ENV_SCRIPT"' ] || exit 9\nexport GROK_HOME=/fish/grok`);
    const env = createSellerEnv({ shell: fishLike, own: noOwn });
    await env.start();
    expect(env.snapshot()).toEqual({ ready: true, env: { GROK_HOME: "/fish/grok" } });
  });
  it("sees exactly the exported environment: a shell variable that is not exported is not seen", async () => {
    const env = createSellerEnv({ shell: standInShell("NOUS_BASE_URL=https://not-exported.test\nGROK_HOME=/not/exported\nexport XDG_DATA_HOME=/exported"), own: noOwn });
    await env.start();
    expect(env.snapshot()).toEqual({ ready: true, env: { XDG_DATA_HOME: "/exported" } });
  });
});

describe("a pending or failed read and the job path (L8-3)", () => {
  it("a job right after start waits for the pending read (within its limit) instead of finding no key", async () => {
    const d = grokHome();
    const env = createSellerEnv({ shell: standInShell(`sleep 0.4\nexport GROK_HOME=${d}`), own: noOwn });
    void env.start();
    const readers = ownKeyReaders(env);
    expect(readers.grok!.read()).toBeNull();
    expect(await readers.grok!.readAsync()).toBe(KEY);
    expect(readers.grok!.read()).toBe(KEY);
  });
  it("a failed read is tried again when a reader asks, at most once every 10 minutes", async () => {
    const d = grokHome(), flag = join(tmp(), "second-try");
    let clock = 1_000_000;
    const env = createSellerEnv({ shell: standInShell(`if [ ! -e ${flag} ]; then touch ${flag}; exit 1; fi\nexport GROK_HOME=${d}`), own: noOwn, now: () => clock });
    await env.start();
    expect(env.snapshot().ready).toBe(false);
    const readers = ownKeyReaders(env);
    clock += 9 * 60_000;
    expect(await readers.grok!.readAsync()).toBeNull();
    expect(env.snapshot().ready).toBe(false);
    clock += 2 * 60_000;
    expect(await readers.grok!.readAsync()).toBe(KEY);
    expect(env.snapshot().ready).toBe(true);
  });
  it("a hung read ends within its limit for the job path too", async () => {
    const env = createSellerEnv({ shell: standInShell("sleep 30"), timeoutMs: 300, own: noOwn });
    void env.start();
    const t = Date.now();
    expect(await ownKeyReaders(env).grok!.readAsync()).toBeNull();
    expect(Date.now() - t).toBeLessThan(5000);
  });
});

describe("the open row is told when the read ends (L8-4)", () => {
  it("calls the listeners when a read ends ready, and when it fails", async () => {
    const ok = createSellerEnv({ shell: standInShell("export GROK_HOME=/a"), own: noOwn });
    const seen: string[] = [];
    ok.onEnd(() => seen.push(ok.snapshot().ready ? "ready" : "failed"));
    await ok.start();
    expect(seen).toEqual(["ready"]);
    const bad = createSellerEnv({ shell: standInShell("exit 1"), own: noOwn });
    const seenBad: string[] = [];
    bad.onEnd(() => seenBad.push(bad.snapshot().ready ? "ready" : "failed"));
    await bad.start();
    expect(seenBad).toEqual(["failed"]);
  });
  it("marketBoot pushes the earning state to Settings when the shell read ends", () => {
    const boot = readFileSync(join(__dirname, "../marketBoot.ts"), "utf8");
    expect(boot).toContain("sellerShellEnv.onEnd(() => host.refreshEarning())");
    const host = readFileSync(join(__dirname, "../marketHost.ts"), "utf8");
    expect(host).toMatch(/refreshEarning\(\): void \{ this\.#tellEarning\(\); \}/);
  });
});

describe("the shell read is sealed in tests", () => {
  it("never starts the real login shell when a test names no stand-in", async () => {
    const env = createSellerEnv({ own: noOwn });
    await env.start();
    expect(env.snapshot()).toEqual({ ready: false, env: {} });
  });
  it("gives the login shell Desktop's own environment as given, not the host's", async () => {
    const before = process.env.NOUS_BASE_URL;
    process.env.NOUS_BASE_URL = "https://host-only.test";
    try {
      const env = createSellerEnv({ shell: standInShell("export GROK_HOME=/a"), own: noOwn });
      await env.start();
      expect(env.snapshot()).toEqual({ ready: true, env: { GROK_HOME: "/a" } });
    } finally {
      if (before === undefined) delete process.env.NOUS_BASE_URL; else process.env.NOUS_BASE_URL = before;
    }
  });
});
