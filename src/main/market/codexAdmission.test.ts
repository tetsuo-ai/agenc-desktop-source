import { mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { planRoute } from "../../../tests/fixtures/codex-room/provider.js";
import { roomLaunch } from "../../../tests/fixtures/roomLaunch.js";
import { serveJobKeys } from "./jobKeys.js";
import { checkRoomProvider, readJobKeys } from "./jobRoom/jobKeysClient.js";
import { markPaidAgentRefused, paidAgentStore, tokenTag } from "./paidAgent.js";
import { verifyRoomProvider } from "./verifyRoomProvider.js";

const seal = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() };
const encode = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
const jwt = encode({ alg: "none" }) + "." + encode({ exp: 4102444800, "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } });

it.each([200, 401])("binds a late Codex %i to the credential sent", async status => {
  const folder = mkdtempSync(join(tmpdir(), "admission-"));
  const first = { subject: "fixture", access: jwt + ".first", expires: Date.now() + 3600000 };
  const second = { ...first, access: jwt + ".second" };
  let active = first;
  const store = paidAgentStore(folder, seal, { codex: { id: "codex", current: async () => active, renew: async () => active } });
  await store.savePlan(first);
  const generation = store.roomLogin()!.version!;
  const route = planRoute({ models: [{ slug: "gpt-6-luna", visibility: "list" }] });
  const send = vi.fn<typeof fetch>(async (url, init) => {
    if (active === first) {
      active = second;
      if (status === 401) return new Response(null, { status });
    }
    return route(url, init);
  });
  let check = true;
  const door = await serveJobKeys({
    folder, sessionEnv: () => ({}), roomAgent: store.doorLogin, lease: store.lease,
    readLaunch: async () => check ? { check: true } : roomLaunch("codex-plan"),
    verifyProvider: (id, version, token, stop) => verifyRoomProvider(folder, id, version, token, stop, store.freshLogin, send),
  });
  const job = async () => { check = false; return (await readJobKeys(join(folder, "seller")))?.roomAgent?.token; };
  try {
    expect(await checkRoomProvider(folder, generation)).not.toBeNull();
    expect(store.refusedHost("codex-plan")).toBe(false);
    expect(await job()).toBeNull();
    check = true;
    expect(await checkRoomProvider(folder, generation)).toBeNull();
    expect((await job()) === second.access).toBe(true);
    active = first;
    expect(await job()).toBeNull();
  } finally { await door.close(); rmSync(folder, { recursive: true, force: true }); }
});

it("recovers a rotated Codex login after an interrupted refusal write", async () => {
  const folder = mkdtempSync(join(tmpdir(), "codex-refusal-"));
  const first = { subject: "fixture", access: jwt + ".first", expires: Date.now() + 3600000 };
  const second = { ...first, access: jwt + ".second" };
  let active = first;
  const store = paidAgentStore(folder, seal, { codex: { id: "codex", current: async () => active, renew: async () => active } });
  try {
    await store.savePlan(first);
    const version = store.roomLogin()!.version!;
    markPaidAgentRefused(folder, version, first.access, undefined, "codex-plan");
    unlinkSync(join(folder, ".paid-agent-refused." + version + "." + tokenTag(folder, first.access, "codex-plan")));
    expect(store.refusedHost("codex-plan")).toBe(true);
    active = second;
    expect((await store.freshLogin())?.token === second.access).toBe(true);
    markPaidAgentRefused(folder, version, first.access, undefined, "codex-plan");
    expect(store.refusedHost("codex-plan")).toBe(false);
    expect(store.roomLogin()?.token === second.access).toBe(true);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
