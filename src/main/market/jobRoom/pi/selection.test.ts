import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { isPaidRoomAgent, paidRoomAgents } from "../../../../shared/paidRoomAgents.js";
import { markPaidAgentRefused, paidAgentStore, paidLoginCurrent, PAID_AGENT_FILE } from "../../paidAgent.js";

it("recognizes each Pi credential choice and keeps CLI subscription tokens out of the selector", () => {
  for (const id of ["pi-openai", "pi-anthropic", "pi-opencode", "pi-opencode-go"]) {
    expect(isPaidRoomAgent(id)).toBe(true);
    expect(paidRoomAgents[id as keyof typeof paidRoomAgents]).toContain("Pi");
  }
  expect(isPaidRoomAgent("pi-claude-code")).toBe(false);
});

it("binds the sealed key to its Pi choice and revokes the old selection", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-login-"));
  const entries = new Map<string, string>();
  const sealer = {
    isEncryptionAvailable: () => true,
    encryptString(value: string) {
      const slot = String(entries.size + 1);
      entries.set(slot, value);
      return Buffer.from(slot);
    },
    decryptString: (b: Buffer) => entries.get(b.toString())!,
  };
  const key = "fake-pi-opencode-plan-only";
  try {
    const store = paidAgentStore(dir, sealer);
    store.save("pi-opencode-go", key);
    const previous = store.roomLogin()!.version!;
    expect(readFileSync(join(dir, PAID_AGENT_FILE), "utf8")).not.toContain(key);
    expect(() => store.save("pi-anthropic", "sk-ant-oat01-test-only")).toThrow();
    expect(store.choice()).toBe("pi-opencode-go");
    store.save("pi-openai", "fake-pi-openai-key-only");
    expect(paidLoginCurrent(dir, previous)).toBe(false);
    markPaidAgentRefused(dir, previous, key);
    const reopened = paidAgentStore(dir, sealer);
    expect(reopened.roomLogin()?.token).toBe("fake-pi-openai-key-only");
    expect(reopened.hasSaved("pi-opencode-go")).toBe(false);
    expect(() => reopened.save("pi-opencode-go", undefined)).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
