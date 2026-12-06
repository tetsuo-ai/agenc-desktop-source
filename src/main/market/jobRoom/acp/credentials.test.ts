import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { paidAgentStore, PAID_AGENT_FILE, markPaidAgentRefused } from "../../paidAgent.js";

it("binds each encrypted login to its agent and refuses stale or swapped slots", () => {
  const root = mkdtempSync(join(tmpdir(), "acp-logins-"));
  const key = randomBytes(32);
  const sealer = {
    isEncryptionAvailable: () => true,
    encryptString: (clear: string) => {
      const iv = randomBytes(12),
        c = createCipheriv("aes-256-gcm", key, iv),
        data = Buffer.concat([c.update(clear, "utf8"), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), data]);
    },
    decryptString: (v: Buffer) => {
      const d = createDecipheriv("aes-256-gcm", key, v.subarray(0, 12));
      d.setAuthTag(v.subarray(12, 28));
      return Buffer.concat([d.update(v.subarray(28)), d.final()]).toString();
    },
  };
  try {
    const store = paidAgentStore(root, sealer);
    const a = "fake-grok-credential-for-tests",
      b = "fake-open-credential-for-tests";
    store.save("grok", a);
    const lease = store.roomLogin()!;
    const stored = readFileSync(join(root, PAID_AGENT_FILE), "utf8");
    expect(stored).not.toContain(a);
    store.save("opencode", b);
    expect(store.hasSaved("grok")).toBe(true);
    store.save("grok", undefined);
    expect(store.credential()).toBe(a);
    store.save("opencode", undefined);
    markPaidAgentRefused(root, lease.version!, a, undefined, "grok");
    expect(store.hasSaved("grok")).toBe(false);
    expect(store.credential()).toBe(b);
    const forgery = { ...JSON.parse(stored), agent: "hermes" };
    writeFileSync(join(root, PAID_AGENT_FILE), JSON.stringify(forgery));
    expect(store.credential()).toBeNull();
    expect(() => store.save("antigravity-business", a)).toThrow();
    store.save("core", undefined);
    expect(store.hasSaved("opencode")).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
